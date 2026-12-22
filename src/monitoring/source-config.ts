import { SCHEMA_VERSION, type Cohort } from '../contracts/v1.js';

interface SourceBase {
  readonly id: string;
  readonly comparison_key: string;
  readonly application_revision?: string;
  readonly cohort: Cohort;
}

export interface HealthSource extends SourceBase {
  readonly type: 'api_probe';
  readonly url: string;
  readonly expected_status: number;
  readonly timeout_ms: number;
  readonly attempts: number;
  readonly bearer_token_env?: string;
}

export interface FileSource extends SourceBase {
  readonly type: 'structured_log' | 'external_complaint';
  readonly file: string;
}

export interface SourceConfig {
  readonly sources: readonly (HealthSource | FileSource)[];
  readonly correlation_window_ms: number;
  readonly critical_comparison_keys: readonly string[];
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid monitoring configuration object');
  return value as Record<string, unknown>;
}

function label(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value)) throw new Error('Invalid monitoring label');
  return value;
}

function bounded(value: unknown, fallback: number, min: number, max: number): number {
  const n = value === undefined ? fallback : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) throw new Error('Monitoring setting out of bounds');
  return n;
}

export function parseSourceConfig(value: unknown): SourceConfig {
  const raw = record(value);
  if (!Array.isArray(raw.sources) || raw.sources.length < 1 || raw.sources.length > 16) {
    throw new Error('Configure 1 to 16 monitoring sources');
  }
  const ids = new Set<string>();
  const sources = raw.sources.map((value: unknown): HealthSource | FileSource => {
    const source = record(value);
    const id = label(source.id);
    if (ids.has(id)) throw new Error('Monitoring source labels must be unique');
    ids.add(id);
    const cohort = record(source.cohort);
    if (cohort.schema_version !== SCHEMA_VERSION || typeof cohort.simulated !== 'boolean') {
      throw new Error('Source requires a v1 cohort and explicit simulation label');
    }
    const dimension = (key: string) => cohort[key] === null ? null : label(cohort[key]);
    const base: SourceBase = { id, comparison_key: label(source.comparison_key),
      ...(source.application_revision === undefined ? {} : { application_revision: label(source.application_revision) }), cohort: {
      schema_version: SCHEMA_VERSION, simulated: cohort.simulated, journey: label(cohort.journey),
      region: dimension('region'), device: dimension('device'), os: dimension('os'), browser: dimension('browser'),
    } };
    if (source.type === 'structured_log' || source.type === 'external_complaint') {
      if (typeof source.file !== 'string' || source.file.length > 512 ||
          !source.file.split(/[\\/]/).every(part => /^[a-zA-Z0-9_.-]+$/.test(part) && part !== '.' && part !== '..')) {
        throw new Error('Source requires a config-relative local file');
      }
      return { ...base, type: source.type, file: source.file };
    }
    if (source.type !== 'api_probe' || typeof source.url !== 'string') throw new Error('Unknown monitoring source type');
    let target: URL;
    try { target = new URL(source.url); } catch { throw new Error('Invalid monitoring endpoint'); }
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname);
    const bearer = source.bearer_token_env === undefined ? undefined : label(source.bearer_token_env);
    if ((target.protocol !== 'https:' && !(target.protocol === 'http:' && loopback)) ||
        target.username || target.password || target.search || target.hash || (bearer && target.protocol !== 'https:')) {
      throw new Error('Use a credential-free HTTPS endpoint, or HTTP loopback without credentials');
    }
    return { ...base, type: 'api_probe', url: target.href, bearer_token_env: bearer,
      expected_status: bounded(source.expected_status, 200, 200, 299),
      attempts: bounded(source.attempts, 2, 1, 3), timeout_ms: bounded(source.timeout_ms, 1500, 10, 10_000),
    };
  });
  const critical = raw.critical_comparison_keys ?? [];
  if (!Array.isArray(critical) || critical.length > 16) throw new Error('Invalid critical comparison list');
  return { sources, critical_comparison_keys: critical.map(label),
    correlation_window_ms: bounded(raw.correlation_window_ms, 60_000, 1, 300_000) };
}
