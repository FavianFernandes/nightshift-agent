import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseNightMartConfig } from '../dist/monitoring/nightmart-config.js';
import {
  CHECKOUT_COMPARISON_KEY,
  collectNightMartObservations,
  ingestStructuredLogs,
  resolveBrowserExecution,
} from '../dist/monitoring/nightmart-monitor.js';
import { assessObservations } from '../dist/monitoring/classify.js';
import { detectPartialOutages } from '../dist/monitoring/detect.js';
import { openNightMartMonitoringWorkflow } from '../dist/workflows/nightmart-workflow.js';
import { dashboardData } from '../dist/dashboard/data.js';

const REV_A = '532f04924b5c203765bea5d07f56878b9e277e7b';
const REV_B = '0f11f7b111111111111111111111111111111111';

function makeConfig(overrides = {}) {
  return parseNightMartConfig({
    schema_version: 1,
    target_repo: 'D:\\nightmart-demo',
    server_mode: 'external',
    frontend_url: 'http://localhost:5173',
    backend_url: 'http://localhost:4000',
    windows_webkit_fallback: true,
    simulated_environment: true,
    health_probes: [
      { id: 'backend_health', url: 'http://localhost:4000/api/health', comparison_key: 'nightmart_api_health', journey: 'api_health', expected_status: 200, timeout_ms: 1000, attempts: 1, region: null },
      { id: 'frontend_root', url: 'http://localhost:5173', comparison_key: 'nightmart_frontend', journey: 'storefront_load', expected_status: 200, timeout_ms: 1000, attempts: 1, region: null },
    ],
    browser_cohorts: [
      { id: 'desktop_chromium', project: 'chromium', browser: 'chromium', device: 'Desktop_Chrome', os: 'windows', region: null, simulated: true },
      { id: 'mobile_safari', project: 'mobile-safari', browser: 'webkit', device: 'iPhone_14', os: 'ios', region: null, simulated: true },
    ],
    regional_probes: [],
    ...overrides,
  });
}

const okFetch = async () => new Response('', { status: 200 });
const failFetch = async () => { throw new Error('ECONNREFUSED'); };

test('healthy application produces zero incidents and keeps regions unknown', async () => {
  const cfg = makeConfig();
  const res = await collectNightMartObservations(cfg, 'nm-ok:1', {
    fetchImpl: okFetch,
    persistEvidence: false,
    gitRevisionOverride: REV_A,
    platform: 'win32',
    playwrightRunner: async (_c, resolved) => ({
      status: 'pass',
      duration_ms: 100,
      error_code: null,
      actual_engine: resolved.actual_engine,
      executed_project: resolved.executed_project,
      emulated: resolved.emulated,
      detail: 'ok',
    }),
  });
  assert.equal(detectPartialOutages(res.observations).length, 0);
  const checkout = assessObservations(res.observations).find((a) => a.comparison_key === CHECKOUT_COMPARISON_KEY);
  assert.equal(checkout?.classification, 'healthy_tested_cohorts');
  const safari = res.summary.browser_executions.find((b) => b.id === 'mobile_safari');
  assert.equal(safari?.emulated, true);
  assert.equal(safari?.actual_engine, 'chromium');
  assert.equal(safari?.executed_project, 'mobile-safari-emulated');
  assert.ok(res.observations.every((o) => o.cohort.region === null));
});

test('partial checkout failure detects outage and never lets health probe act as checkout control', async () => {
  const cfg = makeConfig();
  const res = await collectNightMartObservations(cfg, 'nm-partial:1', {
    fetchImpl: okFetch,
    persistEvidence: false,
    gitRevisionOverride: REV_A,
    platform: 'win32',
    playwrightRunner: async (c, resolved) => ({
      status: c.id === 'mobile_safari' ? 'fail' : 'pass',
      duration_ms: 120,
      error_code: c.id === 'mobile_safari' ? 'PLAYWRIGHT_CHECKOUT_FAILED' : null,
      actual_engine: resolved.actual_engine,
      executed_project: resolved.executed_project,
      emulated: resolved.emulated,
      detail: 'test',
    }),
  });
  const incidents = detectPartialOutages(res.observations);
  assert.equal(incidents.length, 1);
  assert.equal(incidents[0].comparison_key, CHECKOUT_COMPARISON_KEY);
  assert.match(incidents[0].affected_cohorts[0].browser ?? '', /emulating-webkit/);
  assert.equal(incidents[0].healthy_controls[0].browser, 'chromium');
});

test('incomplete control: passing /api/health NEVER turns a lone failing checkout into partial outage', async () => {
  const cfg = makeConfig({
    browser_cohorts: [
      { id: 'mobile_safari', project: 'mobile-safari', browser: 'webkit', device: 'iPhone_14', os: 'ios', region: null, simulated: true },
    ],
  });
  const res = await collectNightMartObservations(cfg, 'nm-incomplete:1', {
    fetchImpl: okFetch,
    persistEvidence: false,
    gitRevisionOverride: REV_A,
    platform: 'win32',
    playwrightRunner: async (_c, resolved) => ({
      status: 'fail',
      duration_ms: 120,
      error_code: 'PLAYWRIGHT_CHECKOUT_FAILED',
      actual_engine: resolved.actual_engine,
      executed_project: resolved.executed_project,
      emulated: resolved.emulated,
      detail: 'fail',
    }),
  });
  assert.equal(detectPartialOutages(res.observations).length, 0);
  const checkout = assessObservations(res.observations).find((a) => a.comparison_key === CHECKOUT_COMPARISON_KEY);
  assert.equal(checkout?.classification, 'insufficient_evidence');
});

test('unavailable application records transport errors and source issues', async () => {
  const cfg = makeConfig({ browser_cohorts: [] });
  const res = await collectNightMartObservations(cfg, 'nm-down:1', {
    fetchImpl: failFetch,
    persistEvidence: false,
    gitRevisionOverride: null,
  });
  assert.equal(res.observations.every((o) => o.result === 'unknown'), true);
  assert.equal(res.issues.length, 2);
  assert.equal(res.issues[0].code, 'PROBE_TRANSPORT_ERROR');
});

test('deduplicates observations and rejects mismatched config keys/env paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nm-logs-'));
  try {
    const logPath = join(dir, 'backend.jsonl');
    const lines = [
      JSON.stringify({ timestamp: '2026-12-22T19:00:00.000Z', level: 'error', event: 'checkout.fail', requestId: 'req-1' }),
      JSON.stringify({ timestamp: '2026-12-22T19:00:00.000Z', level: 'error', event: 'checkout.fail', requestId: 'req-1' }),
    ].join('\n');
    writeFileSync(logPath, lines, 'utf8');
    const parsed = ingestStructuredLogs({
      filePath: logPath,
      run_id: 'nm-dup:1',
      comparison_key: CHECKOUT_COMPARISON_KEY,
      application_revision: REV_A,
      simulated: true,
    });
    assert.equal(parsed.observations.length, 1);

    assert.throws(() => makeConfig({ structured_log_file: '../.env' }), /NIGHTSHIFT_CONFIG_INVALID/);
    assert.throws(() =>
      makeConfig({
        health_probes: [
          { id: 'bad', url: 'http://localhost:4000/api/health', comparison_key: CHECKOUT_COMPARISON_KEY, journey: 'checkout', expected_status: 200, timeout_ms: 1000, attempts: 1, region: null },
        ],
      }),
      /cannot reuse/,
    );
    const linuxSafari = resolveBrowserExecution(
      { id: 'mobile_safari', project: 'mobile-safari', browser: 'webkit', device: 'iPhone_14', os: 'ios', region: null, simulated: true },
      makeConfig(),
      'linux',
    );
    assert.equal(linuxSafari.emulated, false);
    assert.equal(linuxSafari.actual_engine, 'webkit');
    assert.notEqual(REV_A, REV_B);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('durable Omega NightMart workflow persists to SQLite and appears on dashboard', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nm-wf-'));
  const dir = join(root, 'nightmart-monitoring');
  try {
    const cfg = makeConfig();
    const wf = await openNightMartMonitoringWorkflow(cfg, dir, {
      collectionOptions: {
        fetchImpl: okFetch,
        persistEvidence: true,
        gitRevisionOverride: REV_A,
        platform: 'win32',
        playwrightRunner: async (c, resolved) => ({
          status: c.id === 'mobile_safari' ? 'fail' : 'pass',
          duration_ms: 50,
          error_code: c.id === 'mobile_safari' ? 'PLAYWRIGHT_CHECKOUT_FAILED' : null,
          actual_engine: resolved.actual_engine,
          executed_project: resolved.executed_project,
          emulated: resolved.emulated,
          detail: 'partial',
        }),
      },
    });
    try {
      const rounds = await wf.run({ workflowId: 'nm-e2e-01', rounds: 1, intervalMs: 100, skipPlaywright: false });
      assert.equal(rounds.length, 1);
      assert.equal(rounds[0].findings.length, 1);
    } finally {
      wf.close();
    }

    const dash = dashboardData(root);
    const run = dash.runs.find((r) => r.source === 'nightmart-monitoring');
    assert.ok(run, 'dashboard must include nightmart-monitoring run');
    assert.equal(run.counts.incidents, 1);
    assert.equal(run.activity.filter((a) => a.source === 'Omega journal').length >= 3, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});