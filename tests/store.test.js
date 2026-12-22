import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import localized from '../fixtures/synthetic/mobile-checkout-failure.json' with { type: 'json' };
import { LocalStore, operationId } from '../dist/store/local.js';

function databasePath(t) {
  const dir = mkdtempSync(join(tmpdir(), 'nightshift-store-'));
  t.after(() => rmSync(dir, { recursive: true }));
  return join(dir, 'db', 'run.sqlite');
}

const helper = fileURLToPath(new URL('./helpers/restart-store.js', import.meta.url));

test('another process recovers run, evidence, incident and checkpoints without replaying completion', (t) => {
  const path = databasePath(t);
  const results = ['seed', 'resume'].map(mode => {
    const child = spawnSync(process.execPath, [helper, mode, path], { encoding: 'utf8', timeout: 20_000 });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    return child.stdout.trim();
  });
  assert.match(results[0], /^op-[a-f0-9]{64}$/);
  assert.equal(results[1], results[0]);
});

test('operation identity is scoped to run, incident and step', () => {
  const identity = { run_id: 'run', incident_id: null, step_id: 'detect' };
  const id = operationId(identity);
  assert.equal(id, operationId({ ...identity }));
  assert.notEqual(id, operationId({ ...identity, run_id: 'other' }));
  assert.notEqual(id, operationId({ ...identity, incident_id: 'incident' }));
  assert.notEqual(id, operationId({ ...identity, step_id: 'review' }));
  assert.throws(() => operationId({ ...identity, step_id: ' ' }), /nonempty identity/);
});

test('failed completion rolls back its writes and leaves the step pending', (t) => {
  const store = new LocalStore(databasePath(t));
  try {
    const [observation] = localized;
    const runId = observation.run_id;
    const identity = { run_id: runId, incident_id: null, step_id: 'detect' };
    const completion = { completed_at: observation.timestamp, output_ref: 'fixture:report', next_step: null };
    const evidence = { run_id: runId, evidence_id: 'e1', observation_id: observation.observation_id, ref: 'fixture:report' };
    assert.equal(store.readRun(runId), undefined);
    assert.throws(() => store.completeStep(identity, completion), /not started/);
    assert.throws(() => store.saveBatch(runId, { observations: [observation] }), /must be started/);
    store.startRun({ run_id: runId, started_at: observation.timestamp });
    const start = { started_at: observation.timestamp, input_ref: null };
    store.beginStep(identity, start);
    assert.throws(() => store.beginStep(identity, { ...start, input_ref: 'different' }), /input conflicts/);
    assert.throws(() => store.completeStep(identity, completion, {
      observations: [observation], evidence: [{ ...evidence, observation_id: 'missing' }],
    }), /Evidence requires/);
    assert.deepEqual(store.readRun(runId).observations, []);
    assert.deepEqual(store.readRun(runId).evidence, []);
    assert.equal(store.beginStep(identity, start).disposition, 'pending');

    const checkpoint = store.completeStep(identity, completion, { observations: [observation], evidence: [evidence] });
    assert.equal(checkpoint.state, 'completed');
    assert.deepEqual(store.readRun(runId).observations, [observation]);
    assert.deepEqual(store.readRun(runId).evidence, [evidence]);
    assert.throws(() => store.saveBatch(runId, { observations: [{ ...observation, result: 'fail' }] }), /Conflicting observation/);
    assert.throws(() => store.saveBatch(runId, { observations: [{ ...observation, run_id: 'wrong-run' }] }), /requested run/);
    assert.deepEqual(store.readRun(runId).observations, [observation]);
  } finally {
    store.close();
  }
});
