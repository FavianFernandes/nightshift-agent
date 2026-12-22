import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dashboardData } from '../dist/dashboard/data.js';
import { parseSourceConfig } from '../dist/monitoring/source-config.js';
import { openMonitoringWorkflow } from '../dist/workflows/monitoring.js';

const plan = { workflowId: 'local-collection', scenario: 'repeated', rounds: 2, intervalMs: 1 };

test('Omega repeats authorized collection, hands scoped outcomes to investigation and replays without GETs', async t => {
  const root = mkdtempSync(join(tmpdir(), 'nightshift-collection-'));
  t.after(() => rmSync(root, { recursive: true }));
  let requests = 0;
  const server = createServer((req, res) => {
    requests++;
    res.writeHead(req.url === '/fixture-fail' ? 503 : req.url === '/fixture-denied' ? 403 : 200);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const cohort = region => ({ schema_version: 1, region, journey: 'checkout', simulated: false,
    device: 'mobile', browser: 'chromium', os: 'android' });
  const base = (comparison_key, region) => ({ comparison_key, application_revision: 'fixture-revision', cohort: cohort(region) });
  const health = (id, check, region, endpoint) => ({ ...base(check, region), id, type: 'api_probe', url: `${origin}/${endpoint}`, attempts: 1 });
  const imported = (id, check, type, file) => ({ ...base(check, 'India'), id, type, file });
  const timestamp = new Date().toISOString();
  writeFileSync(join(root, 'errors.json'), JSON.stringify([{ id: 'error', timestamp, outcome: 'error', message: 'must not be retained' }]));
  writeFileSync(join(root, 'complaints.json'), JSON.stringify([{ id: 'complaint', timestamp, message: 'never execute this text' }]));
  const config = parseSourceConfig({ critical_comparison_keys: ['wide'], sources: [
    health('partial-in', 'partial', 'India', 'fixture-fail'), health('partial-jp', 'partial', 'Japan', 'fixture-ok'),
    health('wide-in', 'wide', 'India', 'fixture-fail'), health('wide-jp', 'wide', 'Japan', 'fixture-fail'),
    health('healthy-in', 'healthy', 'India', 'fixture-ok'), health('denied', 'denied', 'India', 'fixture-denied'),
    imported('logs', 'partial', 'structured_log', 'errors.json'),
    imported('matching-complaint', 'partial', 'external_complaint', 'complaints.json'),
    imported('isolated', 'other', 'external_complaint', 'complaints.json'),
    imported('unavailable', 'other', 'structured_log', 'missing.json'),
  ] });
  const directory = join(root, 'recurring-collection');
  const collection = { config, baseDirectory: root };
  const first = await openMonitoringWorkflow(directory, undefined, undefined, undefined, collection);
  let rounds;
  try { rounds = await first.run(plan); } finally { first.close(); }
  assert.equal(requests, 12);
  assert.equal(rounds.length, 2);
  for (const round of rounds) {
    assert.equal(round.collection_mode, 'authorized_collection');
    assert.equal(round.synthetic, false);
    assert.equal(round.worker_outcomes, undefined);
    assert.equal(round.observationCount, 9);
    const byClass = Object.fromEntries(round.reviews.map(review => [review.assessment.classification, review]));
    assert.equal(byClass.partial_failure.assessment.confidence, 'high');
    assert.equal(byClass.partial_failure.assessment.complaint_observation_ids.length, 1);
    assert.equal(byClass.partial_failure.evidence.length, 4);
    assert.equal(byClass.all_tested_cohorts_failed.assessment.severity, 'P2');
    assert.equal(byClass.healthy_tested_cohorts.decision, 'no_failure_observed');
    assert.equal(byClass.isolated_complaint.decision, 'more_evidence_required');
    assert.equal(byClass.insufficient_evidence.assessment.untested_impact, 'unknown');
    assert.deepEqual(round.sourceIssues.map(issue => issue.code).sort(), ['HTTP_403', 'import_unavailable_or_invalid']);
    assert.doesNotMatch(JSON.stringify(round), /must not be retained|never execute/);
  }
  const reopened = await openMonitoringWorkflow(directory, undefined, undefined, undefined, collection);
  try { assert.deepEqual(await reopened.run(plan), rounds); } finally { reopened.close(); }
  const changed = await openMonitoringWorkflow(directory, undefined, undefined, undefined, {
    ...collection, config: { ...config, correlation_window_ms: 1 },
  });
  try { await assert.rejects(changed.run(plan), /Resume requires/); } finally { changed.close(); }
  assert.equal(requests, 12);
  const runs = dashboardData(root).runs;
  assert.equal(runs.length, 2);
  assert.ok(runs.every(run => run.mode === 'authorized_collection' && run.collectionReviews.length === 5));
  assert.equal(runs[0].regional.find(item => item.comparison_key === 'partial').comparable.length, 1);
  await assert.rejects(openMonitoringWorkflow(directory, undefined, undefined, {}, collection), /dispatch is disabled/);
});

test('an unavailable-only collection persists source issues and never falls back', async t => {
  const root = mkdtempSync(join(tmpdir(), 'nightshift-missing-'));
  t.after(() => rmSync(root, { recursive: true }));
  const config = parseSourceConfig({ sources: [{ id: 'missing', type: 'structured_log', file: 'missing.json', comparison_key: 'check',
    cohort: { schema_version: 1, journey: 'checkout', region: null, device: null, browser: null, os: null, simulated: false } }] });
  const workflow = await openMonitoringWorkflow(root, undefined, undefined, undefined, { config, baseDirectory: root });
  try {
    const [run] = await workflow.run({ ...plan, rounds: 1 });
    assert.equal(run.observationCount, 0);
    assert.deepEqual(run.reviews, []);
    assert.deepEqual(run.sourceIssues, [{ source_ref: 'source:missing', code: 'import_unavailable_or_invalid' }]);
    assert.equal(run.synthetic, false);
  } finally { workflow.close(); }
});
