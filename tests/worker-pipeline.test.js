import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalStore } from '../dist/store/local.js';
import { DatabaseSync } from 'node:sqlite';
import { readHistory } from '../dist/store/history.js';
import { openMonitoringWorkflow } from '../dist/workflows/monitoring.js';
import { openSyntheticWorkers } from '../dist/workflows/synthetic-workers.js';

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'nightshift-workers-'));
  t.after(() => rmSync(dir, { recursive: true }));
  return dir;
}
const plan = { workflowId: 'workers', scenario: 'repeated', rounds: 1, intervalMs: 10 };
const profiles = [
  ['success', null], ['not-reproduced', 'reproduction'], ['unhealthy-control', 'reproduction'],
  ['verification-failed', 'verification'], ['gate-pending', 'verification'],
  ['gate-unavailable', 'verification'], ['missing-check', 'verification'],
];

for (const [profile, stoppedAt] of profiles) {
  test(`synthetic ${profile}: ${stoppedAt ? `escalates at ${stoppedAt}` : 'awaits review after independent verification'}`, async t => {
    const dir = directory(t);
    const events = [];
    const workers = openSyntheticWorkers(join(dir, 'workers.sqlite'), profile, (event, stage, key) => {
      events.push({ event, stage, key });
    });
    const workflow = await openMonitoringWorkflow(dir, undefined, undefined, workers.integration);
    try {
      const [round] = await workflow.run(plan);
      assert.equal(round.findings.length, 1);
      assert.equal(round.worker_outcomes.length, 1);
      const [outcome] = round.worker_outcomes;
      assert.equal(outcome.synthetic, true);
      assert.equal(outcome.incident_id, round.findings[0].incident_id);
      assert.equal(outcome.status, stoppedAt ? 'escalated' : 'synthetic_verified_awaiting_review');
      assert.equal(outcome.stage, stoppedAt ?? undefined);
      const stages = stoppedAt === 'reproduction' ? ['reproduction'] : ['reproduction', 'repair', 'verification'];
      assert.deepEqual(events.map(item => [item.event, item.stage]), stages.map(stage => ['accepted', stage]));
      assert.equal(new Set(events.map(item => item.key)).size, stages.length);
      assert.deepEqual(await workflow.run(plan), [round]);
      assert.equal(events.length, stages.length);
      if (!stoppedAt) {
        const store = new LocalStore(join(dir, 'incidents.sqlite'));
        try {
          const key = step_id => ({ run_id: round.runId, incident_id: outcome.incident_id, step_id });
          const repair = store.readWorkerReceipt(key('worker-repair'));
          const verification = store.readWorkerReceipt(key('worker-verification'));
          assert.equal(repair.pr_ref, null);
          assert.equal(repair.attempt_limit, 1);
          assert.deepEqual(repair.candidate_revision, verification.candidate_revision);
          assert.ok(verification.evidence_refs.every(item => item.kind !== 'artifact' || item.ref.startsWith('fixture:')));
        } finally {
          store.close();
        }
      }
    } finally {
      workflow.close();
      workers.close();
    }
  });
}

test('healthy observations do not call workers; verification for the wrong revision fails closed', async t => {
  const dir = directory(t);
  const events = [];
  const workers = openSyntheticWorkers(join(dir, 'workers.sqlite'), 'success', (_, stage) => events.push(stage));
  const original = workers.integration.verify;
  const workflow = await openMonitoringWorkflow(dir, undefined, undefined, {
    ...workers.integration,
    verify: { ...original, async submit(input, signal) {
      const response = await original.submit(input, signal);
      return { ...response, candidate_revision: workers.integration.baseRevision };
    } },
  });
  try {
    const [healthy] = await workflow.run({ ...plan, workflowId: 'healthy', scenario: 'healthy' });
    assert.deepEqual(healthy.worker_outcomes, []);
    assert.deepEqual(events, []);
    const [round] = await workflow.run(plan);
    assert.equal(round.worker_outcomes[0].stage, 'verification');
    assert.equal(round.worker_outcomes[0].status, 'escalated');
  } finally {
    workflow.close();
    workers.close();
  }
});

function runChild(mode, dir, t) {
  const child = fork(new URL('./helpers/worker-process.js', import.meta.url), [mode, dir], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  return new Promise((resolve, reject) => {
    const messages = [];
    let stderr = '';
    const timeout = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
    child.on('message', message => {
      messages.push(message);
      if (mode === 'interrupt' && message.event === 'accepted' && message.stage === 'repair') child.kill('SIGKILL');
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal, messages, stderr });
    });
  });
}

test('after termination following accepted repair, Omega resumes via lookup without resubmitting', async t => {
  const dir = directory(t);
  const first = await runChild('interrupt', dir, t);
  assert.equal(first.signal, 'SIGKILL', first.stderr);
  const effects = first.messages.filter(message => message.event);
  assert.deepEqual(effects.map(item => [item.event, item.stage]), [['accepted', 'reproduction'], ['accepted', 'repair']]);
  const resumed = await runChild('resume', dir, t);
  assert.equal(resumed.code, 0, resumed.stderr);
  const { before } = resumed.messages[0];
  assert.equal(before.tasks.find(task => task.stepId.includes('worker-reproduction'))?.status, 'succeeded');
  assert.equal(before.tasks.find(task => task.stepId.includes('worker-repair'))?.status, 'started');
  const resumedEffects = resumed.messages.filter(message => message.event);
  assert.deepEqual(resumedEffects.map(item => [item.event, item.stage]), [['lookup', 'repair'], ['accepted', 'verification']]);
  assert.equal(resumedEffects[0].key, effects[1].key);
  const [round] = resumed.messages.at(-1).result;
  const [outcome] = round.worker_outcomes;
  assert.equal(outcome.repair_task_id, effects[1].key);
  const db = new DatabaseSync(join(dir, 'incidents.sqlite'), { readOnly: true });
  try {
    const events = readHistory(db, 'recovery_event', 'repair-restart');
    const invocations = events.filter(event => event.kind === 'invocation_started');
    assert.equal(invocations.length, 2);
    assert.notEqual(invocations[0].process_instance, invocations[1].process_instance);
    assert.ok(events.some(event => event.kind === 'process_restart' && event.invocation === invocations[1].invocation));
    assert.ok(events.some(event => event.kind === 'resume_started'));
    assert.ok(events.some(event => event.kind === 'completed_task_skipped' && event.step.includes('worker-reproduction')));
    assert.ok(events.some(event => event.kind === 'retry_started' && event.step.includes('worker-repair')));
    assert.ok(events.some(event => event.kind === 'reconciliation_resolved' && event.detail === effects[1].key));
  } finally { db.close(); }
  assert.equal(outcome.status, 'synthetic_verified_awaiting_review');
});
