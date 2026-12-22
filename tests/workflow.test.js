import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalStore } from '../dist/store/local.js';
import { openMonitoringWorkflow } from '../dist/workflows/monitoring.js';
import { planFromEnv } from '../dist/workflows/plan.js';

function workDirectory(t) {
  const path = mkdtempSync(join(tmpdir(), 'nightshift-workflow-'));
  t.after(() => rmSync(path, { recursive: true }));
  return path;
}

const scenarios = [
  { scenario: 'healthy', count: 2, failing: null },
  { scenario: 'localized', count: 2, failing: 'synthetic-checkout-mobile-1' },
  { scenario: 'repeated', count: 3, failing: 'synthetic-checkout-mobile-2' },
];

for (const { scenario, count, failing } of scenarios) {
  test(`Omega passes structured ${scenario} results between three SDK agents`, async (t) => {
    const directory = workDirectory(t);
    const roles = [];
    const workflow = await openMonitoringWorkflow(directory, role => { roles.push(role); });
    const plan = { workflowId: scenario, scenario, rounds: 1, intervalMs: 10 };
    try {
      const result = await workflow.run(plan);
      assert.deepEqual(roles, ['monitor', 'triage', 'investigate']);
      assert.equal(result.length, 1);
      assert.equal(result[0].synthetic, true);
      assert.equal(result[0].observationCount, count);
      const store = new LocalStore(join(directory, 'incidents.sqlite'));
      try {
        const saved = store.readRun(result[0].runId);
        assert.equal(saved.observations.length, count);
        assert.equal(saved.evidence.length, count);
        assert.equal(saved.incidents.length, failing ? 1 : 0);
        assert.deepEqual(result[0].findings, failing ? [{
          incident_id: saved.incidents[0].incident_id,
          failing_observation_ids: [failing],
          healthy_observation_ids: ['synthetic-checkout-desktop-1'],
          untested_scope: 'unknown', root_cause: null,
        }] : []);
      } finally {
        store.close();
      }
      const state = await workflow.state(plan.workflowId);
      assert.equal(state.tasks.filter(task => task.status === 'succeeded').length, 5);
      assert.deepEqual(await workflow.run(plan), result);
      assert.deepEqual(roles, ['monitor', 'triage', 'investigate']);
      await assert.rejects(workflow.run({ ...plan, rounds: 2 }), /original monitoring plan/);
    } finally {
      workflow.close();
    }
  });
}

test('recurring rounds use separate run IDs and wait between finished rounds', async (t) => {
  const seen = [];
  const workflow = await openMonitoringWorkflow(workDirectory(t), (role, runId) => {
    if (role === 'monitor') seen.push({ runId, time: Date.now() });
  });
  const intervalMs = 40;
  try {
    const results = await workflow.run({ workflowId: 'cadence', scenario: 'healthy', rounds: 2, intervalMs });
    assert.deepEqual(seen.map(item => item.runId), ['cadence:1', 'cadence:2']);
    // A timer can wake a fraction of a tick early on Windows.
    assert.ok(seen[1].time >= results[0].finishedAt + intervalMs - 2);
  } finally {
    workflow.close();
  }
  assert.throws(() => planFromEnv({ NIGHTSHIFT_WORKFLOW_ID: 'case', NIGHTSHIFT_ROUNDS: '0' }), /NIGHTSHIFT_ROUNDS/);
  assert.throws(() => planFromEnv({ NIGHTSHIFT_WORKFLOW_ID: 'case', NIGHTSHIFT_INTERVAL_MS: 'Infinity' }), /NIGHTSHIFT_INTERVAL_MS/);
});

function worker(mode, directory, t) {
  const child = fork(new URL('./helpers/monitoring-process.js', import.meta.url), [mode, directory], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const messages = [];
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const closed = new Promise((resolve, reject) => {
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, 60_000);
    child.on('message', message => {
      messages.push(message);
      if (mode === 'interrupt' && message.role === 'triage') child.kill('SIGKILL');
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      clearTimeout(timeout);
      if (timedOut) reject(new Error(`Workflow child timed out (${mode}): ${stderr}`));
      else resolve({ pid: child.pid, code, signal, messages, stderr });
    });
  });
  return closed;
}

test('a killed workflow resumes from the real Omega journal without rerunning monitor', async (t) => {
  const directory = workDirectory(t);
  const first = await worker('interrupt', directory, t);
  assert.equal(first.signal, 'SIGKILL', first.stderr);
  assert.deepEqual(first.messages.flatMap(message => message.role ?? []), ['monitor', 'triage']);
  const resumed = await worker('resume', directory, t);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.notEqual(first.pid, resumed.pid);
  assert.deepEqual(resumed.messages.flatMap(message => message.role ?? []), ['triage', 'investigate']);
  const { before } = resumed.messages[0];
  assert.equal(before.tasks.find(task => task.stepId.includes('monitor'))?.status, 'succeeded');
  assert.equal(before.tasks.find(task => task.stepId.includes('triage'))?.status, 'started');
  const { result } = resumed.messages.at(-1);
  assert.equal(result[0].findings.length, 1);
  const store = new LocalStore(join(directory, 'incidents.sqlite'));
  try {
    const saved = store.readRun('restart:1');
    assert.equal(saved.observations.length, 3);
    assert.equal(saved.incidents.length, 1);
    assert.deepEqual(saved.checkpoints.map(checkpoint => checkpoint.state), ['completed', 'completed']);
    assert.equal(result[0].findings[0].incident_id, saved.incidents[0].incident_id);
  } finally {
    store.close();
  }
});
