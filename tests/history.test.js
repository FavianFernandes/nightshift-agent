import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { incidentSignature } from '../dist/store/history.js';
import { dashboardData } from '../dist/dashboard/data.js';
import { openMonitoringWorkflow } from '../dist/workflows/monitoring.js';
import { openSyntheticWorkers } from '../dist/workflows/synthetic-workers.js';
import { syntheticObservations } from '../dist/workflows/fixtures.js';
import { detectPartialOutages } from '../dist/monitoring/detect.js';

function signature(observations, scope = 'fixture') {
  return incidentSignature(detectPartialOutages(observations)[0], observations, scope);
}

test('signatures ignore detection order and run IDs when revision is known, but separate unrelated failures', () => {
  const observations = syntheticObservations('india-android', 'fixture:1');
  const reference = signature(observations);
  assert.equal(reference, signature(observations.toReversed().map(item => ({ ...item, run_id: 'fixture:2' }))));
  assert.notEqual(reference, signature(observations, 'other-scope'));
  for (const change of [item => ({ ...item, application_revision: 'other-revision' }),
    item => ({ ...item, comparison_key: 'other-check' }), item => ({ ...item, source_ref: 'other-source' }),
    item => ({ ...item, cohort: { ...item.cohort, simulated: false } }),
    item => item.result === 'fail' ? { ...item, error_code: 'OTHER-SYMPTOM' } : item]) {
    assert.notEqual(signature(observations.map(change)), reference);
  }
  assert.notEqual(signature(syntheticObservations('india-failure', 'fixture:1')), reference);
  const legacy = syntheticObservations('localized', 'legacy:1');
  assert.equal(signature(legacy), signature(legacy.map(item => ({ ...item, run_id: 'legacy:2' }))));
  assert.notEqual(signature(legacy), signature(legacy.map(item => ({ ...item, run_id: 'different:1' }))));
  const unknown = observations.map(item => ({ ...item, error_code: null }));
  assert.notEqual(signature(unknown), signature(unknown.map(item => ({ ...item, run_id: 'fixture:2' }))));
});

for (const profile of ['success', 'verification-failed']) {
  test(`recurrence preserves both occurrences, evidence and ${profile} lifecycle after replay`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'nightshift-history-'));
    t.after(() => rmSync(root, { recursive: true }));
    const path = join(root, 'synthetic-integration');
    const workers = openSyntheticWorkers(join(path, 'workers.sqlite'), profile);
    const workflow = await openMonitoringWorkflow(path, undefined, undefined, workers.integration);
    const plan = { workflowId: 'history', scenario: 'india-android', rounds: 2, intervalMs: 1 };
    try {
      const result = await workflow.run(plan);
      assert.deepEqual(await workflow.run(plan), result);
    } finally { workflow.close(); workers.close(); }
    const [latest, older] = dashboardData(root).runs;
    const history = latest.incidents[0].history;
    assert.equal(history.signature, older.incidents[0].history.signature);
    assert.deepEqual(history.occurrences.map(item => item.incident.run_id), ['history:1', 'history:2']);
    for (const item of history.occurrences) {
      assert.equal(item.observations.length, 9);
      assert.equal(item.incident.affected_cohorts[0].os, 'android');
      assert.ok(item.incident.application_revision);
      assert.equal(new Set(item.transitions.map(event => event.status)).size, item.transitions.length);
      assert.ok(item.transitions.every(event => event.synthetic));
      assert.deepEqual(item.transitions.map(event => event.status), ['observed', 'triaged', 'investigating', 'investigated',
        'reproducing', 'reproduced', 'repairing', 'candidate_ready', 'verifying', profile === 'success' ? 'awaiting_review' : 'escalated']);
    }
    assert.ok(latest.recovery.events.some(event => event.kind === 'completed_task_skipped'));
    assert.ok(latest.recovery.events.some(event => event.kind === 'resume_started'));
    assert.ok(!latest.recovery.events.some(event => event.kind === 'process_restart'));
  });
}
