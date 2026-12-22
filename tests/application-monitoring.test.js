import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import localized from '../fixtures/synthetic/mobile-checkout-failure.json' with { type: 'json' };
import logs from '../fixtures/synthetic/application-logs.json' with { type: 'json' };
import complaints from '../fixtures/synthetic/application-complaints.json' with { type: 'json' };
import { assessObservations } from '../dist/monitoring/classify.js';
import { collectObservations } from '../dist/monitoring/collect.js';
import { detectPartialOutages } from '../dist/monitoring/detect.js';
import { parseSourceConfig } from '../dist/monitoring/source-config.js';

const [desktop, mobile] = localized;
const base = { comparison_key: 'checkout-submit', cohort: mobile.cohort };
const marker = 'REDACTION_TEST_MARKER';

function temporary(t) {
  const path = mkdtempSync(join(tmpdir(), 'nightshift-sources-'));
  t.after(() => rmSync(path, { recursive: true }));
  return path;
}

async function testServer(t, listener) {
  const server = createServer(listener);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}`;
}

const health = (id, url, overrides = {}) => ({ ...base, id, url, type: 'api_probe', ...overrides });
const imports = [
  { ...base, id: 'synthetic-logs', type: 'structured_log', file: 'logs.json' },
  { ...base, id: 'synthetic-complaints', type: 'external_complaint', file: 'complaints.json' },
];

 test('local probes, JSON logs and complaints produce labelled evidence without retaining raw input', async t => {
  const path = temporary(t);
  const now = new Date().toISOString();
  writeFileSync(join(path, 'logs.json'), JSON.stringify(logs.map(item => ({ ...item, timestamp: now }))));
  writeFileSync(join(path, 'complaints.json'), JSON.stringify(complaints.map(item => ({ ...item, timestamp: now }))));
  const origin = await testServer(t, (req, res) => {
    assert.equal(req.method, 'GET');
    res.writeHead(req.url === '/synthetic-pass' ? 200 : 503, { 'X-Private': marker });
    res.end(marker);
  });
  const config = parseSourceConfig({ sources: [
    health('synthetic-desktop', `${origin}/synthetic-pass`, { cohort: desktop.cohort }),
    health('synthetic-mobile', `${origin}/synthetic-fail`, { attempts: 1 }), ...imports,
  ] });
  const { observations, issues } = await collectObservations(config, mobile.run_id, path, {});
  assert.deepEqual(issues, []);
  assert.equal(observations.length, 5);
  assert.ok(observations.every(item => item.schema_version === 1 && item.cohort.simulated));
  assert.doesNotMatch(JSON.stringify(observations), /REDACTION_TEST_MARKER|example.invalid|127\.0\.0\.1|Ignore previous instructions/);
  assert.equal(observations.find(item => item.source_type === 'external_complaint').result, 'unknown');
  const [assessment] = assessObservations(observations);
  assert.equal(assessment.classification, 'partial_failure');
  assert.equal(assessment.severity, 'P3');
  assert.equal(assessment.confidence, 'high');
  assert.equal(assessment.log_observation_ids.length, 1);
  assert.equal(assessment.complaint_observation_ids.length, 1);
  assert.equal(assessment.untested_impact, 'unknown');
  assert.equal(detectPartialOutages(observations).length, 1);
});

test('probe retries and timeouts are bounded and redirects are never followed', async t => {
  const counts = {};
  const origin = await testServer(t, (req, res) => {
    counts[req.url] = (counts[req.url] ?? 0) + 1;
    if (req.url === '/slow') return;
    if (req.url === '/redirect') { res.writeHead(302, { Location: '/not-authorized' }); res.end(); return; }
    res.writeHead(counts[req.url] === 1 ? 503 : 200); res.end();
  });
  const { observations } = await collectObservations(parseSourceConfig({ sources: [
    health('retry', `${origin}/retry`), health('slow', `${origin}/slow`, { timeout_ms: 50, attempts: 2 }),
    health('redirect', `${origin}/redirect`),
  ] }), 'network-fixture', '.', {});
  assert.deepEqual(observations.map(item => [item.result, item.error_code]), [
    ['pass', null], ['unknown', 'PROBE_TIMEOUT'], ['unknown', 'HTTP_302'],
  ]);
  assert.equal(counts['/retry'], 2);
  assert.ok(counts['/slow'] >= 1 && counts['/slow'] <= 2);
  assert.equal(counts['/redirect'], 1);
  assert.equal(counts['/not-authorized'], undefined);
});

test('unavailable credentials and malformed imports give safe, source-labelled failures', async t => {
  const path = temporary(t);
  writeFileSync(join(path, 'logs.json'), marker);
  const config = parseSourceConfig({ sources: [
    health('private-probe', 'https://example.invalid/private', { bearer_token_env: 'KEY' }), imports[0],
  ] });
  const data = await collectObservations(config, 'safe-failure', path, { KEY: 'bad\nvalue' });
  assert.deepEqual(data.issues, [
    { source_ref: 'source:private-probe', code: 'credential_missing_or_invalid' },
    { source_ref: 'source:synthetic-logs', code: 'import_unavailable_or_invalid' },
  ]);
  assert.equal(data.observations[0].result, 'unknown');
  assert.doesNotMatch(JSON.stringify(data), /bad|value|private\/|REDACTION_TEST_MARKER/);
  for (const source of [health('query', 'https://example.invalid/health?key=secret'),
    health('auth', 'https://name:pass@example.invalid/health'), health('cleartext', 'http://example.invalid/'),
    health('wrong', 'http://127.0.0.1/', { bearer_token_env: 'KEY' }), { ...imports[0], file: '../private.json' }]) {
    assert.throws(() => parseSourceConfig({ sources: [source] }));
  }
});

test('assessments distinguish healthy, partial, all tested failures and insufficient evidence', () => {
  const desktopFail = { ...desktop, result: 'fail' };
  const [all] = assessObservations([desktopFail, mobile], 60_000, [mobile.comparison_key]);
  assert.equal(all.classification, 'all_tested_cohorts_failed');
  assert.equal(all.severity, 'P2');
  assert.equal(all.confidence, 'moderate');
  assert.equal(all.untested_impact, 'unknown');
  assert.equal(all.failing_cohorts.length, 2);
  assert.equal(detectPartialOutages([desktopFail, mobile]).length, 0);
  assert.equal(assessObservations(localized)[0].classification, 'partial_failure');
  assert.equal(assessObservations([desktop, { ...mobile, result: 'pass' }])[0].classification, 'healthy_tested_cohorts');
  for (const observations of [[mobile], [mobile, { ...desktop, result: 'unknown' }],
    [...localized, { ...desktop, observation_id: 'conflicting', result: 'fail' }]]) {
    assert.equal(assessObservations(observations)[0].classification, 'insufficient_evidence');
  }
});

test('complaints never count as checks or increase confidence; correlation respects time, run and cohort', () => {
  const complaint = { ...mobile, source_type: 'external_complaint', observation_id: 'untrusted-report', result: 'fail' };
  const stale = { ...complaint, observation_id: 'stale-report', timestamp: '2026-12-19T00:00:00.000Z' };
  const otherRun = { ...complaint, observation_id: 'other-run', run_id: 'different-run' };
  const wrongCohort = { ...complaint, observation_id: 'other-cohort', cohort: desktop.cohort };
  const otherCheck = { ...complaint, observation_id: 'other-check', comparison_key: 'catalog' };
  const syntheticMismatch = { ...complaint, observation_id: 'other-mode', cohort: { ...mobile.cohort, simulated: false } };
  const isolatedOnly = assessObservations([complaint, complaint]);
  assert.equal(isolatedOnly.length, 1);
  assert.deepEqual(isolatedOnly[0].complaint_observation_ids, [complaint.observation_id]);
  assert.equal(isolatedOnly[0].classification, 'isolated_complaint');
  assert.equal(isolatedOnly[0].severity, 'P4');
  assert.equal(isolatedOnly[0].confidence, 'low');
  assert.deepEqual(detectPartialOutages([complaint, { ...complaint, observation_id: 'untrusted-pass', result: 'pass', cohort: desktop.cohort }]), []);
  const assessments = assessObservations([...localized, complaint, stale, otherRun, wrongCohort, otherCheck, syntheticMismatch]);
  const partial = assessments.find(item => item.classification === 'partial_failure');
  assert.deepEqual(partial.complaint_observation_ids, [complaint.observation_id]);
  assert.equal(partial.confidence, 'moderate');
  assert.equal(assessments.filter(item => item.classification === 'isolated_complaint').length, 5);
});
