import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ALLOWED_NIGHTMART_PROJECTS } from '../contracts/nightmart-adapter.js';

export type NightMartProject = (typeof ALLOWED_NIGHTMART_PROJECTS)[number];
export type NightMartServerMode = 'external' | 'isolated';

export interface NightMartProbeConfig {
  readonly id: string;
  readonly url: string;
  readonly comparison_key: string;
  readonly journey: string;
  readonly expected_status: number;
  readonly timeout_ms: number;
  readonly attempts: number;
  readonly region: string | null;
}

export interface NightMartBrowserCohortConfig {
  readonly id: string;
  readonly project: NightMartProject;
  readonly browser: string;
  readonly device: string;
  readonly os: string | null;
  readonly region: string | null;
  readonly simulated: boolean;
}

export interface NightMartRegionalProbeConfig {
  readonly id: string;
  readonly region: string;
  readonly url: string;
  readonly comparison_key: string;
  readonly journey: string;
  readonly expected_status: number;
  readonly timeout_ms: number;
  readonly attempts: number;
  readonly authorized: true;
  readonly bearer_token_env?: string;
}

export interface NightMartMonitorConfig {
  readonly schema_version: 1;
  readonly target_repo: string;
  readonly server_mode: NightMartServerMode;
  readonly frontend_url: string;
  readonly backend_url: string;
  readonly isolated_backend_port: number;
  readonly isolated_frontend_port: number;
  readonly isolated_db_path: string;
  readonly windows_webkit_fallback: boolean;
  readonly simulated_environment: boolean;
  readonly playwright_spec: string;
  readonly playwright_timeout_ms: number;
  readonly correlation_window_ms: number;
  readonly critical_comparison_keys: readonly string[];
  readonly health_probes: readonly NightMartProbeConfig[];
  readonly browser_cohorts: readonly NightMartBrowserCohortConfig[];
  readonly regional_probes: readonly NightMartRegionalProbeConfig[];
  readonly structured_log_file: string | null;
  readonly log_comparison_key: string;
}

const LABEL_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const PROJECT_SET = new Set<string>(ALLOWED_NIGHTMART_PROJECTS);

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function reqLabel(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  if (typeof val !== 'string' || !LABEL_RE.test(val)) {
    throw new Error(`NIGHTSHIFT_CONFIG_INVALID: invalid label for ${key}`);
  }
  return val;
}

function optNullableLabel(obj: Record<string, unknown>, key: string): string | null {
  const val = obj[key];
  if (val === undefined || val === null || val === '') return null;
  if (typeof val !== 'string' || !LABEL_RE.test(val)) {
    throw new Error(`NIGHTSHIFT_CONFIG_INVALID: invalid label for ${key}`);
  }
  return val;
}

function boundedInt(value: unknown, fallback: number, min: number, max: number, label: string): number {
  const n = value === undefined ? fallback : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(`NIGHTSHIFT_CONFIG_INVALID: ${label} must be an integer between ${min} and ${max}`);
  }
  return n;
}

function validateUrl(raw: unknown, label: string, allowBearer = false): string {
  if (typeof raw !== 'string') throw new Error(`NIGHTSHIFT_CONFIG_INVALID: ${label} must be a URL string`);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`NIGHTSHIFT_CONFIG_INVALID: invalid URL for ${label}`);
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  if (
    (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(`NIGHTSHIFT_CONFIG_INVALID: ${label} must be credential-free HTTPS or loopback HTTP`);
  }
  if (allowBearer && parsed.protocol !== 'https:') {
    throw new Error(`NIGHTSHIFT_CONFIG_INVALID: ${label} with bearer_token_env must use HTTPS`);
  }
  return parsed.href.replace(/\/$/, '');
}

function validateRelativeSafePath(raw: string, label: string): string {
  const norm = raw.trim().replace(/\\/g, '/');
  if (!norm || norm.startsWith('/') || /^[a-zA-Z]:/.test(norm) || /(^|\/)\.\.(\/|$)/.test(norm)) {
    throw new Error(`NIGHTSHIFT_CONFIG_INVALID: ${label} must be a safe relative path`);
  }
  if (/(^|\/)\.env(\.|$)/i.test(norm)) {
    throw new Error(`NIGHTSHIFT_CONFIG_INVALID: ${label} must not reference .env files`);
  }
  return norm;
}

export function parseNightMartConfig(raw: unknown): NightMartMonitorConfig {
  if (!isObj(raw)) throw new Error('NIGHTSHIFT_CONFIG_INVALID: root must be a JSON object');
  if (raw['schema_version'] !== 1) throw new Error('NIGHTSHIFT_CONFIG_INVALID: schema_version must be 1');

  const targetRepo = typeof raw['target_repo'] === 'string' && raw['target_repo'].trim()
    ? raw['target_repo'].trim()
    : '';
  if (!targetRepo) throw new Error('NIGHTSHIFT_CONFIG_INVALID: target_repo is required');

  const serverMode = raw['server_mode'] ?? 'isolated';
  if (serverMode !== 'external' && serverMode !== 'isolated') {
    throw new Error('NIGHTSHIFT_CONFIG_INVALID: server_mode must be external or isolated');
  }

  const frontendUrl = validateUrl(raw['frontend_url'] ?? 'http://localhost:5173', 'frontend_url');
  const backendUrl = validateUrl(raw['backend_url'] ?? 'http://localhost:4000', 'backend_url');
  const simulatedEnv = raw['simulated_environment'] === undefined ? true : raw['simulated_environment'];
  if (typeof simulatedEnv !== 'boolean') {
    throw new Error('NIGHTSHIFT_CONFIG_INVALID: simulated_environment must be boolean');
  }

  const windowsFallback = raw['windows_webkit_fallback'] === undefined ? true : raw['windows_webkit_fallback'];
  if (typeof windowsFallback !== 'boolean') {
    throw new Error('NIGHTSHIFT_CONFIG_INVALID: windows_webkit_fallback must be boolean');
  }

  const rawProbes = raw['health_probes'];
  if (!Array.isArray(rawProbes) || rawProbes.length < 1 || rawProbes.length > 16) {
    throw new Error('NIGHTSHIFT_CONFIG_INVALID: configure 1 to 16 health_probes');
  }
  const seenIds = new Set<string>();
  const healthProbes: NightMartProbeConfig[] = rawProbes.map((item) => {
    if (!isObj(item)) throw new Error('NIGHTSHIFT_CONFIG_INVALID: health probe must be an object');
    const id = reqLabel(item, 'id');
    if (seenIds.has(id)) throw new Error(`NIGHTSHIFT_CONFIG_INVALID: duplicate probe id ${id}`);
    seenIds.add(id);
    return {
      id,
      url: validateUrl(item['url'], `health_probes.${id}.url`),
      comparison_key: reqLabel(item, 'comparison_key'),
      journey: reqLabel(item, 'journey'),
      expected_status: boundedInt(item['expected_status'], 200, 200, 299, `${id}.expected_status`),
      timeout_ms: boundedInt(item['timeout_ms'], 3000, 100, 30_000, `${id}.timeout_ms`),
      attempts: boundedInt(item['attempts'], 2, 1, 3, `${id}.attempts`),
      region: optNullableLabel(item, 'region'),
    };
  });

  const probeKeys = new Set(healthProbes.map((p) => p.comparison_key));

  const rawCohorts = raw['browser_cohorts'];
  if (!Array.isArray(rawCohorts) || rawCohorts.length > 12) {
    throw new Error('NIGHTSHIFT_CONFIG_INVALID: browser_cohorts must be an array (max 12)');
  }
  const browserCohorts: NightMartBrowserCohortConfig[] = rawCohorts.map((item) => {
    if (!isObj(item)) throw new Error('NIGHTSHIFT_CONFIG_INVALID: browser cohort must be an object');
    const id = reqLabel(item, 'id');
    if (seenIds.has(id)) throw new Error(`NIGHTSHIFT_CONFIG_INVALID: duplicate id ${id}`);
    seenIds.add(id);
    const project = item['project'];
    if (typeof project !== 'string' || !PROJECT_SET.has(project)) {
      throw new Error(`NIGHTSHIFT_CONFIG_INVALID: unsupported Playwright project ${String(project)}`);
    }
    const simulated = item['simulated'] === undefined ? simulatedEnv : item['simulated'];
    if (typeof simulated !== 'boolean') {
      throw new Error(`NIGHTSHIFT_CONFIG_INVALID: browser_cohorts.${id}.simulated must be boolean`);
    }
    return {
      id,
      project: project as NightMartProject,
      browser: reqLabel(item, 'browser'),
      device: reqLabel(item, 'device'),
      os: optNullableLabel(item, 'os'),
      region: optNullableLabel(item, 'region'),
      simulated,
    };
  });

  const rawRegional = raw['regional_probes'] ?? [];
  if (!Array.isArray(rawRegional) || rawRegional.length > 16) {
    throw new Error('NIGHTSHIFT_CONFIG_INVALID: regional_probes must be an array (max 16)');
  }
  const regionalProbes: NightMartRegionalProbeConfig[] = rawRegional.map((item) => {
    if (!isObj(item)) throw new Error('NIGHTSHIFT_CONFIG_INVALID: regional probe must be an object');
    if (item['authorized'] !== true) {
      throw new Error('NIGHTSHIFT_CONFIG_INVALID: regional_probes entries require authorized: true');
    }
    const id = reqLabel(item, 'id');
    if (seenIds.has(id)) throw new Error(`NIGHTSHIFT_CONFIG_INVALID: duplicate id ${id}`);
    seenIds.add(id);
    const region = reqLabel(item, 'region');
    const bearer = item['bearer_token_env'] === undefined ? undefined : reqLabel(item, 'bearer_token_env');
    return {
      id,
      region,
      url: validateUrl(item['url'], `regional_probes.${id}.url`, bearer !== undefined),
      comparison_key: reqLabel(item, 'comparison_key'),
      journey: reqLabel(item, 'journey'),
      expected_status: boundedInt(item['expected_status'], 200, 200, 299, `${id}.expected_status`),
      timeout_ms: boundedInt(item['timeout_ms'], 3000, 100, 30_000, `${id}.timeout_ms`),
      attempts: boundedInt(item['attempts'], 2, 1, 3, `${id}.attempts`),
      authorized: true,
      ...(bearer ? { bearer_token_env: bearer } : {}),
    };
  });

  const logFileRaw = raw['structured_log_file'];
  const structuredLogFile =
    logFileRaw === undefined || logFileRaw === null || logFileRaw === ''
      ? null
      : validateRelativeSafePath(String(logFileRaw), 'structured_log_file');

  const logComparisonKey = raw['log_comparison_key'] === undefined
    ? 'nightmart_checkout_journey'
    : reqLabel(raw, 'log_comparison_key');

  const playwrightSpec = validateRelativeSafePath(
    typeof raw['playwright_spec'] === 'string' ? raw['playwright_spec'] : 'tests/e2e/shopping.spec.ts',
    'playwright_spec',
  );

  if (probeKeys.has('nightmart_checkout_journey')) {
    throw new Error('NIGHTSHIFT_CONFIG_INVALID: health probe cannot reuse comparison_key nightmart_checkout_journey');
  }

  const criticalRaw = raw['critical_comparison_keys'] ?? ['nightmart_checkout_journey'];
  if (!Array.isArray(criticalRaw) || criticalRaw.length > 16) {
    throw new Error('NIGHTSHIFT_CONFIG_INVALID: critical_comparison_keys must be an array (max 16)');
  }
  const criticalKeys = criticalRaw.map((k) => {
    if (typeof k !== 'string' || !LABEL_RE.test(k)) {
      throw new Error('NIGHTSHIFT_CONFIG_INVALID: invalid critical_comparison_key');
    }
    return k;
  });

  return {
    schema_version: 1,
    target_repo: targetRepo,
    server_mode: serverMode,
    frontend_url: frontendUrl,
    backend_url: backendUrl,
    isolated_backend_port: boundedInt(raw['isolated_backend_port'], 4101, 1024, 65535, 'isolated_backend_port'),
    isolated_frontend_port: boundedInt(raw['isolated_frontend_port'], 5274, 1024, 65535, 'isolated_frontend_port'),
    isolated_db_path: validateRelativeSafePath(
      typeof raw['isolated_db_path'] === 'string' ? raw['isolated_db_path'] : 'backend/data/nightmart-monitor-e2e.db',
      'isolated_db_path',
    ),
    windows_webkit_fallback: windowsFallback,
    simulated_environment: simulatedEnv,
    playwright_spec: playwrightSpec,
    playwright_timeout_ms: boundedInt(raw['playwright_timeout_ms'], 60_000, 5_000, 180_000, 'playwright_timeout_ms'),
    correlation_window_ms: boundedInt(raw['correlation_window_ms'], 120_000, 1_000, 300_000, 'correlation_window_ms'),
    critical_comparison_keys: criticalKeys,
    health_probes: healthProbes,
    browser_cohorts: browserCohorts,
    regional_probes: regionalProbes,
    structured_log_file: structuredLogFile,
    log_comparison_key: logComparisonKey,
  };
}

export function loadNightMartConfig(configPath: string): NightMartMonitorConfig {
  const full = resolve(configPath);
  if (!existsSync(full)) {
    throw new Error(`NIGHTSHIFT_CONFIG_INVALID: config file not found at ${full}`);
  }
  const parsed = JSON.parse(readFileSync(full, 'utf8')) as unknown;
  return parseNightMartConfig(parsed);
}