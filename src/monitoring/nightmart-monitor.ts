import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { SCHEMA_VERSION, type Cohort, type Observation } from '../contracts/v1.js';
import { assertFullCommitSha, redactSensitiveText } from '../contracts/nightmart-adapter.js';
import { uniqueObservations } from './detect.js';
import type { CollectionIssue } from '../store/types.js';
import type {
  NightMartBrowserCohortConfig,
  NightMartMonitorConfig,
  NightMartProject,
} from './nightmart-config.js';

export const CHECKOUT_COMPARISON_KEY = 'nightmart_checkout_journey';

export interface ResolvedBrowserExecution {
  readonly configured_project: NightMartProject;
  readonly executed_project: NightMartProject;
  readonly actual_engine: 'chromium' | 'firefox' | 'webkit';
  readonly emulated: boolean;
  readonly cohort: Cohort;
}

export interface BrowserJourneyRunResult {
  readonly status: 'pass' | 'fail' | 'unknown';
  readonly duration_ms: number;
  readonly error_code: string | null;
  readonly actual_engine: 'chromium' | 'firefox' | 'webkit';
  readonly executed_project: NightMartProject;
  readonly emulated: boolean;
  readonly detail: string;
}

export interface NightMartCollectionOptions {
  readonly baseDirectory?: string;
  readonly evidenceDirectory?: string;
  readonly skipPlaywright?: boolean;
  readonly persistEvidence?: boolean;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchImpl?: typeof fetch;
  readonly gitRevisionOverride?: string | null;
  readonly playwrightRunner?: (
    cohort: NightMartBrowserCohortConfig,
    resolved: ResolvedBrowserExecution,
    baseUrl: string,
    config: NightMartMonitorConfig,
  ) => Promise<BrowserJourneyRunResult>;
  readonly now?: () => Date;
}

export interface NightMartRunSummary {
  readonly run_id: string;
  readonly application_revision: string | null;
  readonly server_mode: NightMartMonitorConfig['server_mode'];
  readonly browser_executions: readonly {
    readonly id: string;
    readonly configured_project: NightMartProject;
    readonly executed_project: NightMartProject;
    readonly actual_engine: string;
    readonly emulated: boolean;
    readonly simulated: boolean;
    readonly result: Observation['result'];
    readonly error_code: string | null;
    readonly duration_ms: number;
  }[];
  readonly observations_count: number;
  readonly issues: readonly CollectionIssue[];
  readonly evidence_file: string | null;
}

function stableObsId(runId: string, sourceId: string, eventKey: string): string {
  const hash = createHash('sha256').update(JSON.stringify([runId, sourceId, eventKey])).digest('hex');
  return `obs-${hash}`;
}

function safeFileName(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
}

export function readTargetGitRevision(repoPath: string): string | null {
  try {
    const res = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoPath, encoding: 'utf8', timeout: 5000 });
    if (res.status !== 0) return null;
    return assertFullCommitSha(res.stdout.trim(), 'target_repo HEAD');
  } catch {
    return null;
  }
}

export function resolveBrowserExecution(
  cohort: NightMartBrowserCohortConfig,
  config: NightMartMonitorConfig,
  platform: NodeJS.Platform = process.platform,
): ResolvedBrowserExecution {
  const needsWinEmulation =
    platform === 'win32' &&
    config.windows_webkit_fallback &&
    cohort.project === 'mobile-safari';

  const executedProject: NightMartProject = needsWinEmulation ? 'mobile-safari-emulated' : cohort.project;
  const emulated =
    executedProject === 'mobile-safari-emulated' ||
    (cohort.browser === 'webkit' && executedProject === 'chromium');

  let actualEngine: 'chromium' | 'firefox' | 'webkit' = 'chromium';
  if (executedProject === 'firefox') actualEngine = 'firefox';
  else if (executedProject === 'webkit' || executedProject === 'mobile-safari') actualEngine = 'webkit';
  else actualEngine = 'chromium';

  const browserLabel = emulated ? `${actualEngine}-emulating-webkit` : actualEngine;
  const matchedSimulated = config.simulated_environment || cohort.simulated || emulated;

  return {
    configured_project: cohort.project,
    executed_project: executedProject,
    actual_engine: actualEngine,
    emulated,
    cohort: {
      schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
      journey: 'checkout',
      region: cohort.region ?? null,
      device: cohort.device,
      os: cohort.os ?? null,
      browser: browserLabel,
      simulated: matchedSimulated,
    },
  };
}

async function runHttpProbe(params: {
  readonly id: string;
  readonly url: string;
  readonly expected_status: number;
  readonly timeout_ms: number;
  readonly attempts: number;
  readonly run_id: string;
  readonly comparison_key: string;
  readonly journey: string;
  readonly region: string | null;
  readonly simulated: boolean;
  readonly application_revision: string | null;
  readonly bearerToken?: string;
  readonly fetchImpl: typeof fetch;
  readonly now: () => Date;
}): Promise<{ observation: Observation; issue?: CollectionIssue }> {
  let result: Observation['result'] = 'unknown';
  let errorCode: string | null = null;
  for (let attempt = 1; attempt <= params.attempts; attempt++) {
    const signal = AbortSignal.timeout(params.timeout_ms);
    let retry = false;
    try {
      const response = await params.fetchImpl(params.url, {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: params.bearerToken ? { authorization: `Bearer ${params.bearerToken}` } : {},
      });
      void response.body?.cancel().catch(() => {});
      const status = response.status;
      retry = (status >= 500 && status <= 599) || status === 408;
      if (status === params.expected_status) {
        result = 'pass';
        errorCode = null;
      } else if (status >= 200 && status <= 299) {
        result = 'fail';
        errorCode = `HTTP_${status}`;
      } else if (status >= 500 && status <= 599) {
        result = 'fail';
        errorCode = `HTTP_${status}`;
      } else {
        result = 'unknown';
        errorCode = `HTTP_${status}`;
      }
    } catch {
      retry = true;
      result = 'unknown';
      errorCode = signal.aborted ? 'PROBE_TIMEOUT' : 'PROBE_TRANSPORT_ERROR';
    }
    if (!retry || attempt === params.attempts) break;
    await sleep(50);
  }

  const cohort: Cohort = {
    schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
    journey: params.journey,
    region: params.region,
    device: null,
    os: null,
    browser: null,
    simulated: params.simulated,
  };

  const observation: Observation = {
    schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
    observation_id: stableObsId(params.run_id, params.id, 'probe'),
    run_id: params.run_id,
    timestamp: params.now().toISOString(),
    source_type: 'api_probe',
    source_ref: `nightmart:${params.id}`,
    comparison_key: params.comparison_key,
    ...(params.application_revision ? { application_revision: params.application_revision } : {}),
    cohort,
    result,
    error_code: errorCode,
    raw_evidence_ref: null,
  };

  const issue = result === 'unknown' && errorCode
    ? { source_ref: `nightmart:${params.id}`, code: errorCode }
    : undefined;
  return { observation, ...(issue ? { issue } : {}) };
}

export function ingestStructuredLogs(params: {
  readonly filePath: string;
  readonly run_id: string;
  readonly comparison_key: string;
  readonly application_revision: string | null;
  readonly simulated: boolean;
}): { observations: Observation[]; issue?: CollectionIssue } {
  if (!existsSync(params.filePath)) {
    return {
      observations: [],
      issue: { source_ref: 'nightmart:structured_logs', code: 'log_file_unavailable' },
    };
  }
  try {
    const raw = readFileSync(params.filePath, 'utf8');
    if (raw.length > 512_000) {
      return {
        observations: [],
        issue: { source_ref: 'nightmart:structured_logs', code: 'log_file_too_large' },
      };
    }
    const trimmed = raw.trim();
    if (!trimmed) return { observations: [] };

    let entries: unknown[];
    if (trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!Array.isArray(parsed)) throw new Error('Expected JSON array');
      entries = parsed;
    } else {
      entries = trimmed.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as unknown);
    }

    const observations: Observation[] = [];
    for (let i = 0; i < Math.min(entries.length, 256); i++) {
      const entry = entries[i];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const obj = entry as Record<string, unknown>;
      const tsRaw = typeof obj['timestamp'] === 'string' ? obj['timestamp'] : '';
      const tsMs = Date.parse(tsRaw);
      if (!tsRaw || !Number.isFinite(tsMs)) continue;
      const level = typeof obj['level'] === 'string' ? obj['level'].toLowerCase() : 'info';
      const outcome = typeof obj['outcome'] === 'string' ? obj['outcome'].toLowerCase() : level;
      const isError = outcome === 'error' || level === 'error' || level === 'fatal';
      const eventId = redactSensitiveText(
        String(obj['requestId'] ?? obj['id'] ?? `${i}-${obj['event'] ?? 'log'}`),
      ).slice(0, 128);
      const errCode = isError
        ? redactSensitiveText(String(obj['errorCode'] ?? obj['event'] ?? 'LOG_FAILURE')).slice(0, 64)
        : null;

      const cohortObj = obj['cohort'] && typeof obj['cohort'] === 'object' && !Array.isArray(obj['cohort'])
        ? (obj['cohort'] as Record<string, unknown>)
        : null;

      const cohort: Cohort = {
        schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
        journey: typeof cohortObj?.['journey'] === 'string' ? cohortObj['journey'] : 'checkout',
        region: typeof cohortObj?.['region'] === 'string' ? cohortObj['region'] : null,
        device: typeof cohortObj?.['device'] === 'string' ? cohortObj['device'] : null,
        os: typeof cohortObj?.['os'] === 'string' ? cohortObj['os'] : null,
        browser: typeof cohortObj?.['browser'] === 'string' ? cohortObj['browser'] : null,
        simulated: params.simulated,
      };

      observations.push({
        schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
        observation_id: stableObsId(params.run_id, 'structured_logs', eventId),
        run_id: params.run_id,
        timestamp: new Date(tsMs).toISOString(),
        source_type: 'structured_log',
        source_ref: 'nightmart:structured_logs',
        comparison_key: params.comparison_key,
        ...(params.application_revision ? { application_revision: params.application_revision } : {}),
        cohort,
        result: isError ? 'fail' : 'unknown',
        error_code: errCode,
        raw_evidence_ref: null,
      });
    }
    return { observations: uniqueObservations(observations) };
  } catch {
    return {
      observations: [],
      issue: { source_ref: 'nightmart:structured_logs', code: 'log_parse_error' },
    };
  }
}

function killProcessTree(proc: ChildProcess | undefined): void {
  if (!proc || proc.pid === undefined || proc.exitCode !== null) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    // Ignore cleanup errors.
  }
}

async function waitForHttp(url: string, timeoutMs: number, fetchImpl: typeof fetch): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetchImpl(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(2000) });
      void res.body?.cancel().catch(() => {});
      if (res.status >= 200 && res.status < 400) return true;
    } catch {
      // Wait and retry.
    }
    await sleep(500);
  }
  return false;
}

function writeTempPlaywrightConfig(params: {
  readonly outputDir: string;
  readonly targetRepo: string;
  readonly baseUrl: string;
  readonly spec: string;
  readonly timeoutMs: number;
}): string {
  mkdirSync(params.outputDir, { recursive: true });
  const cfgPath = join(params.outputDir, 'nightmart-monitor.pw.config.mjs');
  const content = [
    `import fs from 'node:fs';`,
    `import { createRequire } from 'node:module';`,
    `const require = createRequire(${JSON.stringify(join(params.targetRepo, 'package.json'))});`,
    `const { defineConfig, devices } = require('@playwright/test');`,
    `const iPhone14 = devices['iPhone 14'];`,
    `const winChannel = process.platform === 'win32'`,
    `  ? process.env.PW_CHANNEL || (fs.existsSync('C:\\\\Program Files\\\\Google\\\\Chrome\\\\Application\\\\chrome.exe') ? 'chrome' : fs.existsSync('C:\\\\Program Files (x86)\\\\Microsoft\\\\Edge\\\\Application\\\\msedge.exe') ? 'msedge' : undefined)`,
    `  : undefined;`,
    `export default defineConfig({`,
    `  testDir: ${JSON.stringify(join(params.targetRepo, 'tests', 'e2e'))},`,
    `  testMatch: ${JSON.stringify(params.spec.replace(/^tests\/e2e\//, ''))},`,
    `  fullyParallel: false,`,
    `  workers: 1,`,
    `  timeout: ${params.timeoutMs},`,
    `  expect: { timeout: 15000 },`,
    `  use: { baseURL: ${JSON.stringify(params.baseUrl)}, trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'off' },`,
    `  projects: [`,
    `    { name: 'chromium', use: { ...devices['Desktop Chrome'], ...(winChannel ? { channel: winChannel } : {}) } },`,
    `    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },`,
    `    { name: 'webkit', use: { ...devices['Desktop Safari'] } },`,
    `    { name: 'mobile-chrome', use: { ...devices['Pixel 7'], ...(winChannel ? { channel: winChannel } : {}) } },`,
    `    { name: 'mobile-safari', use: { ...iPhone14 } },`,
    `    { name: 'mobile-safari-emulated', use: { userAgent: iPhone14.userAgent, viewport: iPhone14.viewport, screen: iPhone14.screen, deviceScaleFactor: iPhone14.deviceScaleFactor, isMobile: iPhone14.isMobile, hasTouch: iPhone14.hasTouch, browserName: 'chromium', ...(winChannel ? { channel: winChannel } : {}) } },`,
    `  ],`,
    `});`,
    ``,
  ].join('\n');
  writeFileSync(cfgPath, content, 'utf8');
  return cfgPath;
}

async function runPlaywrightCohortDefault(
  cohort: NightMartBrowserCohortConfig,
  resolved: ResolvedBrowserExecution,
  baseUrl: string,
  config: NightMartMonitorConfig,
  pwDir: string,
  simToken: string | null,
): Promise<BrowserJourneyRunResult> {
  const cliPath = join(config.target_repo, 'node_modules', '@playwright', 'test', 'cli.js');
  if (!existsSync(cliPath)) {
    return {
      status: 'unknown',
      duration_ms: 0,
      error_code: 'PLAYWRIGHT_UNAVAILABLE',
      actual_engine: resolved.actual_engine,
      executed_project: resolved.executed_project,
      emulated: resolved.emulated,
      detail: 'Playwright CLI not found in target_repo/node_modules',
    };
  }
  const cfgPath = writeTempPlaywrightConfig({
    outputDir: pwDir,
    targetRepo: config.target_repo,
    baseUrl,
    spec: config.playwright_spec,
    timeoutMs: config.playwright_timeout_ms,
  });
  const reportPath = join(pwDir, `${safeFileName(cohort.id)}.json`);
  const artifactsOut = join(pwDir, `artifacts-${safeFileName(cohort.id)}`);
  const start = Date.now();
  const proc = spawnSync(
    process.execPath,
    [
      cliPath,
      'test',
      `--config=${cfgPath}`,
      `--project=${resolved.executed_project}`,
      '--reporter=json',
      `--output=${artifactsOut}`,
    ],
    {
      cwd: config.target_repo,
      encoding: 'utf8',
      timeout: config.playwright_timeout_ms + 30_000,
      env: {
        ...process.env,
        PLAYWRIGHT_JSON_OUTPUT_NAME: reportPath,
        ...(simToken ? { CHECKOUT_SIMULATION_TOKEN: simToken } : {}),
      },
    },
  );
  const durationMs = Date.now() - start;

  if (existsSync(reportPath)) {
    try {
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
        stats?: { unexpected?: number; expected?: number; skipped?: number };
      };
      const unexpected = report.stats?.unexpected ?? 0;
      const expected = report.stats?.expected ?? 0;
      if (unexpected > 0) {
        return {
          status: 'fail',
          duration_ms: durationMs,
          error_code: 'PLAYWRIGHT_CHECKOUT_FAILED',
          actual_engine: resolved.actual_engine,
          executed_project: resolved.executed_project,
          emulated: resolved.emulated,
          detail: redactSensitiveText(`Unexpected failures: ${unexpected}`),
        };
      }
      if (expected > 0 && proc.status === 0) {
        return {
          status: 'pass',
          duration_ms: durationMs,
          error_code: null,
          actual_engine: resolved.actual_engine,
          executed_project: resolved.executed_project,
          emulated: resolved.emulated,
          detail: `Expected passes: ${expected}`,
        };
      }
    } catch {
      // Fall through to status handling.
    }
  }

  return {
    status: proc.status === 0 ? 'pass' : 'unknown',
    duration_ms: durationMs,
    error_code: proc.status === 0 ? null : 'PLAYWRIGHT_EXECUTION_ERROR',
    actual_engine: resolved.actual_engine,
    executed_project: resolved.executed_project,
    emulated: resolved.emulated,
    detail: redactSensitiveText(proc.status === 0 ? 'ok' : `exit=${String(proc.status)} stderr=${(proc.stderr || proc.stdout || '').slice(0, 300)}`),
  };
}

export async function collectNightMartObservations(
  config: NightMartMonitorConfig,
  runId: string,
  options: NightMartCollectionOptions = {},
): Promise<{ observations: Observation[]; issues: CollectionIssue[]; summary: NightMartRunSummary }> {
  const now = options.now ?? (() => new Date());
  const fetchImpl = options.fetchImpl ?? fetch;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const baseDir = options.baseDirectory ?? config.target_repo;
  const evidenceDir = resolve(options.evidenceDirectory ?? 'runs/nightmart-monitoring/evidence');
  const persistEvidence = options.persistEvidence ?? true;
  const gitRevision =
    options.gitRevisionOverride !== undefined
      ? options.gitRevisionOverride
      : readTargetGitRevision(config.target_repo);

  const observations: Observation[] = [];
  const issues: CollectionIssue[] = [];
  const browserExecutions: NightMartRunSummary['browser_executions'][number][] = [];

  for (const probe of config.health_probes) {
    const res = await runHttpProbe({
      id: probe.id,
      url: probe.url,
      expected_status: probe.expected_status,
      timeout_ms: probe.timeout_ms,
      attempts: probe.attempts,
      run_id: runId,
      comparison_key: probe.comparison_key,
      journey: probe.journey,
      region: probe.region,
      simulated: config.simulated_environment,
      application_revision: gitRevision,
      fetchImpl,
      now,
    });
    observations.push(res.observation);
    if (res.issue) issues.push(res.issue);
  }

  for (const rp of config.regional_probes) {
    const token = rp.bearer_token_env ? env[rp.bearer_token_env] : undefined;
    if (rp.bearer_token_env && (!token || !token.trim())) {
      issues.push({ source_ref: `nightmart:${rp.id}`, code: 'credential_missing_or_invalid' });
      observations.push({
        schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
        observation_id: stableObsId(runId, rp.id, 'probe'),
        run_id: runId,
        timestamp: now().toISOString(),
        source_type: 'api_probe',
        source_ref: `nightmart:${rp.id}`,
        comparison_key: rp.comparison_key,
        ...(gitRevision ? { application_revision: gitRevision } : {}),
        cohort: {
          schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
          journey: rp.journey,
          region: rp.region,
          device: null,
          os: null,
          browser: null,
          simulated: false,
        },
        result: 'unknown',
        error_code: 'PROBE_CREDENTIAL_UNAVAILABLE',
        raw_evidence_ref: null,
      });
      continue;
    }
    const res = await runHttpProbe({
      id: rp.id,
      url: rp.url,
      expected_status: rp.expected_status,
      timeout_ms: rp.timeout_ms,
      attempts: rp.attempts,
      run_id: runId,
      comparison_key: rp.comparison_key,
      journey: rp.journey,
      region: rp.region,
      simulated: false,
      application_revision: gitRevision,
      bearerToken: token,
      fetchImpl,
      now,
    });
    observations.push(res.observation);
    if (res.issue) issues.push(res.issue);
  }

  if (config.structured_log_file) {
    const logRes = ingestStructuredLogs({
      filePath: resolve(baseDir, config.structured_log_file),
      run_id: runId,
      comparison_key: config.log_comparison_key,
      application_revision: gitRevision,
      simulated: config.simulated_environment,
    });
    observations.push(...logRes.observations);
    if (logRes.issue) issues.push(logRes.issue);
  }

  if (!options.skipPlaywright && config.browser_cohorts.length > 0) {
    const pwDir = join(evidenceDir, 'playwright', safeFileName(runId));
    let backendProc: ChildProcess | undefined;
    let frontendProc: ChildProcess | undefined;
    let baseUrl = config.frontend_url;
    let serverReady = true;
    const simToken = env['CHECKOUT_SIMULATION_TOKEN'] || randomBytes(16).toString('hex');

    try {
      if (!options.playwrightRunner && config.server_mode === 'isolated') {
        const backendUrl = `http://localhost:${config.isolated_backend_port}`;
        baseUrl = `http://localhost:${config.isolated_frontend_port}`;
        const dbEnv = {
          ...env,
          NODE_ENV: 'test',
          PORT: String(config.isolated_backend_port),
          CORS_ORIGIN: baseUrl,
          SQLITE_DB_PATH: config.isolated_db_path,
          ENABLE_CHECKOUT_FAILURE_SIMULATION: 'true',
          CHECKOUT_SIMULATION_TOKEN: simToken,
        };
        backendProc = spawn(
          process.platform === 'win32' ? 'npm.cmd' : 'npm',
          ['--prefix', 'backend', 'run', 'dev'],
          { cwd: config.target_repo, env: dbEnv, stdio: 'ignore', shell: process.platform === 'win32' },
        );
        mkdirSync(pwDir, { recursive: true });
        const viteCfgPath = join(pwDir, 'nightmart-monitor.vite.config.mjs');
        writeFileSync(
          viteCfgPath,
          [
            `export default {`,
            `  root: ${JSON.stringify(join(config.target_repo, 'frontend'))},`,
            `  envDir: ${JSON.stringify(config.target_repo)},`,
            `  esbuild: { jsx: 'automatic' },`,
            `  server: {`,
            `    port: ${config.isolated_frontend_port},`,
            `    strictPort: true,`,
            `    proxy: { '/api': { target: ${JSON.stringify(backendUrl)}, changeOrigin: true } },`,
            `  },`,
            `};`,
            ``,
          ].join('\n'),
          'utf8',
        );
        frontendProc = spawn(
          process.platform === 'win32' ? 'npm.cmd' : 'npm',
          ['--prefix', 'frontend', 'run', 'dev', '--', '--config', viteCfgPath, '--port', String(config.isolated_frontend_port), '--strictPort'],
          {
            cwd: config.target_repo,
            env: { ...env, VITE_API_BASE_URL: `${backendUrl}/api` },
            stdio: 'ignore',
            shell: process.platform === 'win32',
          },
        );
        const [bOk, fOk, pOk] = await Promise.all([
          waitForHttp(`${backendUrl}/api/health`, 45_000, fetchImpl),
          waitForHttp(baseUrl, 45_000, fetchImpl),
          waitForHttp(`${baseUrl}/api/health`, 45_000, fetchImpl),
        ]);
        serverReady = bOk && fOk && pOk;
        if (!serverReady) {
          issues.push({ source_ref: 'nightmart:isolated_server', code: 'server_start_timeout' });
        }
      }

      for (const cohort of config.browser_cohorts) {
        const resolved = resolveBrowserExecution(cohort, config, platform);
        const outcome: BrowserJourneyRunResult = !serverReady
          ? {
              status: 'unknown',
              duration_ms: 0,
              error_code: 'ISOLATED_SERVER_UNAVAILABLE',
              actual_engine: resolved.actual_engine,
              executed_project: resolved.executed_project,
              emulated: resolved.emulated,
              detail: 'Isolated NightMart server failed to start',
            }
          : options.playwrightRunner
            ? await options.playwrightRunner(cohort, resolved, baseUrl, config)
            : await runPlaywrightCohortDefault(cohort, resolved, baseUrl, config, pwDir, simToken);

        browserExecutions.push({
          id: cohort.id,
          configured_project: resolved.configured_project,
          executed_project: outcome.executed_project,
          actual_engine: outcome.actual_engine,
          emulated: outcome.emulated,
          simulated: resolved.cohort.simulated,
          result: outcome.status,
          error_code: outcome.error_code,
          duration_ms: outcome.duration_ms,
        });

        observations.push({
          schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
          observation_id: stableObsId(runId, cohort.id, CHECKOUT_COMPARISON_KEY),
          run_id: runId,
          timestamp: now().toISOString(),
          source_type: 'browser_journey',
          source_ref: `nightmart:pw:${cohort.id}:${outcome.actual_engine}${outcome.emulated ? ':emulated' : ''}`,
          comparison_key: CHECKOUT_COMPARISON_KEY,
          ...(gitRevision ? { application_revision: gitRevision } : {}),
          cohort: resolved.cohort,
          result: outcome.status,
          error_code: outcome.error_code,
          raw_evidence_ref: null,
        });
        if (outcome.status === 'unknown' && outcome.error_code) {
          issues.push({ source_ref: `nightmart:pw:${cohort.id}`, code: outcome.error_code });
        }
      }
    } finally {
      killProcessTree(frontendProc);
      killProcessTree(backendProc);
    }
  } else if (options.skipPlaywright && config.browser_cohorts.length > 0) {
    issues.push({ source_ref: 'nightmart:playwright', code: 'skipped_by_flag' });
  }

  const deduped = uniqueObservations(observations);
  let evidenceFile: string | null = null;
  if (persistEvidence) {
    mkdirSync(evidenceDir, { recursive: true });
    evidenceFile = join(evidenceDir, `${safeFileName(runId)}.json`);
    writeFileSync(
      evidenceFile,
      JSON.stringify(
        {
          run_id: runId,
          recorded_at: now().toISOString(),
          application_revision: gitRevision,
          server_mode: config.server_mode,
          browser_executions: browserExecutions,
          issues,
          observation_count: deduped.length,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
  }

  return {
    observations: deduped,
    issues,
    summary: {
      run_id: runId,
      application_revision: gitRevision,
      server_mode: config.server_mode,
      browser_executions: browserExecutions,
      observations_count: deduped.length,
      issues,
      evidence_file: evidenceFile,
    },
  };
}