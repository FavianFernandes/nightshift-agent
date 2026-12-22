import assert from 'node:assert/strict';
import test from 'node:test';
import healthy from '../fixtures/synthetic/healthy-baseline.json' with { type: 'json' };
import localized from '../fixtures/synthetic/mobile-checkout-failure.json' with { type: 'json' };
import repeated from '../fixtures/synthetic/repeated-alerts.json' with { type: 'json' };
import { detectPartialOutages } from '../dist/monitoring/detect.js';

const [desktop, mobile] = localized;

test('empty and healthy runs do not produce partial outages', () => {
  assert.deepEqual(detectPartialOutages([]), []);
  assert.deepEqual(detectPartialOutages(healthy), []);
});

test('localized checkout failure retains tested scope and evidence', () => {
  const incidents = detectPartialOutages(localized);
  assert.equal(incidents.length, 1);
  assert.deepEqual(incidents[0], {
    schema_version: 1,
    incident_id: incidents[0].incident_id,
    run_id: mobile.run_id,
    kind: 'potential_partial_outage',
    status: 'OBSERVED',
    journey: 'checkout',
    source_type: 'browser_journey',
    comparison_key: 'checkout-submit',
    simulated: true,
    observed_at: mobile.timestamp,
    affected_cohorts: [mobile.cohort],
    healthy_controls: [desktop.cohort],
    evidence_observation_ids: [desktop.observation_id, mobile.observation_id],
  });
  assert.match(incidents[0].incident_id, /^partial-[a-f0-9]{64}$/);
});

test('replay and fresh repeats do not create duplicate incidents or inflate cohort counts', () => {
  const base = detectPartialOutages(localized);
  assert.deepEqual(detectPartialOutages([...localized, repeated[0]]), base);
  const input = [...localized, ...repeated];
  const incidents = detectPartialOutages(input);
  assert.deepEqual(incidents, [{
    ...base[0],
    observed_at: repeated[1].timestamp,
    evidence_observation_ids: [desktop.observation_id, repeated[1].observation_id],
  }]);
  assert.deepEqual(detectPartialOutages(input.toReversed()), incidents);
});

test('failure-only and unknown controls are not partial outage evidence', () => {
  for (const observations of [[mobile], [mobile, { ...desktop, result: 'fail' }],
    [mobile, { ...desktop, result: 'unknown' }]]) {
    assert.deepEqual(detectPartialOutages(observations), []);
  }
});

test('pass and fail must share a run, type of check, comparison key, journey and simulation mode', () => {
  const incompatibleControls = [
    { ...desktop, run_id: 'other-run' },
    { ...desktop, source_type: 'api_probe' },
    { ...desktop, comparison_key: 'checkout-start' },
    { ...desktop, cohort: { ...desktop.cohort, journey: 'catalog' } },
    { ...desktop, cohort: { ...desktop.cohort, simulated: false } },
  ];
  for (const control of incompatibleControls) assert.deepEqual(detectPartialOutages([mobile, control]), []);
});

test('latest samples supersede stale outcomes; tied contradictory samples are inconclusive', () => {
  const recovered = { ...repeated[1], result: 'pass', error_code: null };
  assert.deepEqual(detectPartialOutages([...localized, recovered]), []);
  assert.deepEqual(detectPartialOutages([...localized, { ...recovered, result: 'unknown' }]), []);
  const tied = { ...recovered, timestamp: mobile.timestamp };
  assert.deepEqual(detectPartialOutages([...localized, tied]), []);
  assert.deepEqual(detectPartialOutages([tied, mobile, desktop]), []);
});

test('rejects ambiguous IDs, unsupported schema versions and noncanonical timestamps', () => {
  assert.throws(() => detectPartialOutages([mobile, { ...mobile, result: 'pass' }]), /Conflicting observations/);
  assert.throws(() => detectPartialOutages([{ ...mobile, schema_version: 2 }]), /Unsupported monitoring schema/);
  assert.throws(() => detectPartialOutages([{ ...mobile, cohort: { ...mobile.cohort, schema_version: 2 } }]), /Unsupported monitoring schema/);
  assert.throws(() => detectPartialOutages([{ ...mobile, timestamp: 'invalid' }]), /canonical UTC/);
  assert.throws(() => detectPartialOutages([{ ...mobile, timestamp: '2026-12-19T01:02:00Z' }]), /canonical UTC/);
});
