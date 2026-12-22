import assert from 'node:assert/strict';
import localized from '../../fixtures/synthetic/mobile-checkout-failure.json' with { type: 'json' };
import repeated from '../../fixtures/synthetic/repeated-alerts.json' with { type: 'json' };
import { detectPartialOutages } from '../../dist/monitoring/detect.js';
import { LocalStore, operationId } from '../../dist/store/local.js';

const [mode, path] = process.argv.slice(2);
const store = new LocalStore(path);
const [incident] = detectPartialOutages(localized);
const runId = incident.run_id;
const run = { run_id: runId, started_at: incident.observed_at };
const detect = { run_id: runId, incident_id: null, step_id: 'detect' };
const followUp = { run_id: runId, incident_id: incident.incident_id, step_id: 'review-evidence' };
const start = { started_at: incident.observed_at, input_ref: 'fixture:checkout' };
const evidence = {
  run_id: runId, evidence_id: 'checkout-result', observation_id: localized[1].observation_id, ref: 'fixture:checkout-report',
};
const completed = { completed_at: incident.observed_at, output_ref: evidence.ref, next_step: followUp.step_id };
const writes = { observations: localized, incidents: [incident], evidence: [evidence] };

if (mode === 'seed') {
  store.startRun(run);
  assert.equal(store.beginStep(detect, start).disposition, 'started');
  store.completeStep(detect, completed, writes);
  assert.equal(store.beginStep(followUp, start).disposition, 'started');
  console.log(operationId(detect));
  // Exit with an open database to test already committed data, not a shutdown flush.
  process.exit(0);
}

assert.equal(mode, 'resume');
const saved = store.readRun(runId);
assert.deepEqual(saved.run, run);
assert.deepEqual(saved.observations, localized);
assert.deepEqual(saved.incidents, [incident]);
assert.deepEqual(saved.evidence, [evidence]);
assert.equal(saved.checkpoints.length, 2);
store.startRun(run);
const replay = store.beginStep(detect, { ...start, started_at: repeated[1].timestamp });
assert.equal(replay.disposition, 'completed');
assert.equal(replay.checkpoint.operation_id, operationId(detect));
assert.equal(replay.checkpoint.started_at, start.started_at);
assert.equal(replay.checkpoint.output_ref, evidence.ref);
assert.equal(replay.checkpoint.next_step, followUp.step_id);
assert.equal(store.beginStep(followUp, start).disposition, 'pending');

const fresh = [...localized, ...repeated];
const incidents = detectPartialOutages(fresh);
store.saveBatch(runId, { observations: fresh, incidents, evidence: [evidence] });
store.saveBatch(runId, writes); // Older snapshots must not overwrite newer evidence.
assert.deepEqual(store.completeStep(detect, completed, {
  observations: [{ ...localized[1], observation_id: 'must-not-be-saved' }],
}), replay.checkpoint);
const updated = store.readRun(runId);
assert.equal(updated.observations.length, 3);
assert.deepEqual(updated.evidence, [evidence]);
assert.deepEqual(updated.incidents, incidents);
assert.equal(updated.incidents[0].incident_id, incident.incident_id);
assert.deepEqual(updated.checkpoints, saved.checkpoints);
assert.throws(() => store.completeStep(detect, { ...completed, output_ref: 'different' }), /conflicts/);
store.close();
console.log(operationId(detect));
