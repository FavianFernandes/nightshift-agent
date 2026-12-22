import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { regionalEvidence } from '../dist/monitoring/geography.js';
import { detectPartialOutages } from '../dist/monitoring/detect.js';
import { syntheticObservations } from '../dist/workflows/fixtures.js';
import { openMonitoringWorkflow } from '../dist/workflows/monitoring.js';
import { dashboardData } from '../dist/dashboard/data.js';

const scenarios = [
  ['india-failure', 3, item => item.cohort.region === 'India'],
  ['mobile-only', 6, item => item.cohort.device === 'mobile'],
  ['india-android', 1, item => item.cohort.region === 'India' && item.cohort.os === 'android'],
  ['geo-insufficient', 1, () => true],
  ['geo-healthy', 0, () => false],
];

for (const [scenario, failed, expected] of scenarios) {
  test(`geographic fixture: ${scenario} scopes failures and matched controls`, () => {
    const observations = syntheticObservations(scenario, 'test');
    const rows = regionalEvidence(observations);
    assert.equal(rows.length, scenario === 'geo-insufficient' ? 1 : 9);
    assert.equal(rows.filter(item => item.result === 'fail').length, failed);
    for (const row of rows) {
      assert.equal(row.result === 'fail', expected(row));
      assert.equal(row.provenance, 'simulated_label');
      assert.equal(row.comparable.length, scenario === 'geo-insufficient' ? 0 : 2);
      if (scenario === 'mobile-only') assert.ok(row.comparable.every(item => item.result === row.result));
      if (row.result === 'fail' && ['india-failure', 'india-android'].includes(scenario)) {
        assert.deepEqual(row.comparable.map(item => [item.region, item.result]), [['Germany', 'pass'], ['Japan', 'pass']]);
      }
    }
    assert.equal(detectPartialOutages(observations).length, failed && scenario !== 'geo-insufficient' ? 1 : 0);
  });
}

test('geography cannot compare incompatible or unknown revisions, journeys and configurations', () => {
  const rows = syntheticObservations('india-android', 'test');
  const fail = rows.find(item => item.result === 'fail');
  const control = rows.find(item => item.cohort.region === 'Japan' && item.cohort.os === 'android');
  for (const other of [
    { ...control, application_revision: 'other' }, { ...control, application_revision: undefined },
    { ...control, comparison_key: 'another-case' }, { ...control, cohort: { ...control.cohort, journey: 'catalog' } },
    ...['os', 'browser', 'device'].flatMap(field => [
      { ...control, cohort: { ...control.cohort, [field]: 'other' } },
      { ...control, cohort: { ...control.cohort, [field]: null } },
    ]),
  ]) assert.ok(regionalEvidence([fail, other]).every(item => item.comparable.length === 0));
  assert.deepEqual(detectPartialOutages([fail, { ...control, application_revision: 'other' }]), []);
  const unverified = [fail, control].map(item => ({ ...item, cohort: { ...item.cohort, simulated: false } }));
  assert.ok(regionalEvidence(unverified).every(item => item.provenance === 'location_not_verified'));
});

test('Omega persists regional evidence and hands the same failing cohort to investigation', async t => {
  const root = mkdtempSync(join(tmpdir(), 'nightshift-geo-'));
  t.after(() => rmSync(root, { recursive: true }));
  const workflow = await openMonitoringWorkflow(join(root, 'monitoring'));
  const plan = { workflowId: 'geo-fixture', scenario: 'india-android', rounds: 1, intervalMs: 10 };
  try {
    const [run] = await workflow.run(plan);
    assert.deepEqual(run.findings[0].failing_observation_ids, ['synthetic-geo-india-1']);
    assert.deepEqual(await workflow.run(plan), [run]);
  } finally { workflow.close(); }
  const [saved] = dashboardData(root).runs;
  assert.equal(saved.regional.length, 9);
  assert.equal(saved.incidents[0].affected_cohorts[0].os, 'android');
  assert.equal(saved.incidents[0].affected_cohorts[0].region, 'India');
  assert.equal(saved.incidents[0].healthy_controls.length, 8);
});
