import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { SCHEMA_VERSION, type Observation } from '../contracts/v1.js';
import type { FileSource, HealthSource, SourceConfig } from './source-config.js';

import { uniqueObservations } from './detect.js';

const sourceRef = (id: string) => `source:${id}`;
const ISSUE = { badImport: 'import_unavailable_or_invalid', missingCredential: 'credential_missing_or_invalid' } as const;

function normalize(runId: string, source: HealthSource | FileSource, eventId: string, timestamp: string,
  result: Observation['result'], errorCode: string | null): Observation {
  const observation_id = `obs-${createHash('sha256').update(JSON.stringify([runId, source.id, eventId])).digest('hex')}`;
  return { schema_version: SCHEMA_VERSION, observation_id, run_id: runId, timestamp, source_type: source.type,
    source_ref: sourceRef(source.id), comparison_key: source.comparison_key, cohort: source.cohort,
    ...(source.application_revision === undefined ? {} : { application_revision: source.application_revision }),
    result, error_code: errorCode, raw_evidence_ref: null };
}

async function probe(source: HealthSource, runId: string, env: NodeJS.ProcessEnv) {
  const token = source.bearer_token_env ? env[source.bearer_token_env] : undefined;
  if (source.bearer_token_env && (!token || !/^[!-~]{1,4096}$/.test(token))) {
    return { observations: [normalize(runId, source, 'probe', new Date().toISOString(), 'unknown', 'PROBE_CREDENTIAL_UNAVAILABLE')],
      issue: ISSUE.missingCredential };
  }
  let result: Observation['result'] = 'unknown';
  let code: string | null = null;
  for (let attempt = 1; attempt <= source.attempts; attempt++) {
    const signal = AbortSignal.timeout(source.timeout_ms);
    let retry = false;
    try {
      const response = await fetch(source.url, { method: 'GET', redirect: 'manual', signal,
        headers: token ? { authorization: `Bearer ${token}` } : {}, });
      // Probe status only; response bodies and headers are untrusted and not retained.
      void response.body?.cancel().catch(() => {});
      const status = response.status;
      retry = status >= 500 && status <= 599 || status === 408;
      result = status === source.expected_status ? 'pass' : (status >= 200 && status <= 299 || status >= 500 && status <= 599)
        ? 'fail' : 'unknown';
      code = result === 'pass' ? null : `HTTP_${status}`;
    } catch {
      retry = true;
      result = 'unknown';
      code = signal.aborted ? 'PROBE_TIMEOUT' : 'PROBE_TRANSPORT_ERROR';
    }
    if (!retry || attempt === source.attempts) break;
    await sleep(50);
  }
  return { observations: [normalize(runId, source, 'probe', new Date().toISOString(), result, code)] };
}

/** Imports already-exported JSON. Never follows a URL supplied by a log or complaint. */
function importSignals(source: FileSource, runId: string, baseDirectory: string) {
  try {
    const fd = openSync(resolve(baseDirectory, source.file), 'r');
    let value: unknown;
    try {
      if (!fstatSync(fd).isFile()) throw new Error('Import must be a regular file');
      const buffer = Buffer.alloc(65_537);
      let size = 0;
      while (size < buffer.length) {
        const count = readSync(fd, buffer, size, buffer.length - size, null);
        if (count === 0) break;
        size += count;
      }
      if (size > 65_536) throw new Error('Import too large');
      value = JSON.parse(buffer.toString('utf8', 0, size));
    } finally {
      closeSync(fd);
    }
    if (!Array.isArray(value) || value.length > 128) throw new Error('Invalid import batch');
    const observations = value.map((event: unknown): Observation => {
      if (!event || typeof event !== 'object') throw new Error('Invalid import entry');
      const { id, timestamp, outcome } = event as Record<string, unknown>;
      if (typeof id !== 'string' || !id.trim() || id.length > 128 || typeof timestamp !== 'string' ||
          timestamp.length !== 24 || !Number.isFinite(Date.parse(timestamp)) || new Date(timestamp).toISOString() !== timestamp ||
          (source.type === 'structured_log' && outcome !== 'error' && outcome !== 'info')) throw new Error('Invalid imported metadata');
      const failure = source.type === 'structured_log' && outcome === 'error';
      return normalize(runId, source, id, timestamp, failure ? 'fail' : 'unknown', failure ? 'LOG_FAILURE' : null);
    });
    return { observations: uniqueObservations(observations) };
  } catch {
    return { observations: [] as Observation[], issue: ISSUE.badImport };
  }
}

export async function collectObservations(config: SourceConfig, runId: string, baseDirectory = '.', env = process.env) {
  if (!/^[a-zA-Z0-9_-]{1,80}(?::[1-9]\d{0,3})?$/.test(runId)) throw new Error('Invalid monitoring run ID');
  const results = await Promise.all(config.sources.map(source => source.type === 'api_probe'
    ? probe(source, runId, env) : importSignals(source, runId, baseDirectory)));
  return {
    observations: results.flatMap(result => result.observations),
    issues: results.flatMap((result, index) => {
      const source = config.sources[index];
      const code = 'issue' in result && result.issue ||
        (source.type === 'api_probe' && result.observations[0]?.result === 'unknown' ? result.observations[0].error_code : null);
      return code ? [{ source_ref: sourceRef(source.id), code }] : [];
    }),
  };
}
