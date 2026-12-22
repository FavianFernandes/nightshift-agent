import { createHash, randomUUID } from 'node:crypto';
import type { Incident, Observation } from '../contracts/v1.js';

export type LifecycleStatus = 'observed' | 'triaged' | 'investigating' | 'investigated' | 'reproducing' |
  'reproduced' | 'repairing' | 'candidate_ready' | 'verifying' | 'awaiting_review' | 'escalated';

export interface Occurrence {
  signature: string;
  incident: Incident;
}

export interface Transition {
  status: LifecycleStatus;
  at: string;
  synthetic: boolean;
  evidence_ids: readonly string[];
  detail?: string;
}

export interface RecoveryEvent {
  kind: 'invocation_started' | 'process_restart' | 'resume_started' | 'completed_task_skipped' |
    'retry_started' | 'reconciliation_started' | 'reconciliation_resolved' | 'reconciliation_unresolved';
  at: string;
  invocation: string;
  process_instance: string;
  pid: number;
  step?: string;
  detail?: string;
}

export const processInstance = randomUUID();

export function incidentSignature(incident: Incident, observations: readonly Observation[], scope: string): string {
  const failing = observations.filter(item => item.result === 'fail' &&
    incident.evidence_observation_ids.includes(item.observation_id));
  const fingerprints = [...new Set(failing.map(item => {
    const { region, device, os, browser } = item.cohort;
    return JSON.stringify([region, device, os, browser, item.source_ref, item.error_code]);
  }))].sort();
  const hasSymptoms = failing.length > 0 && failing.every(item => item.error_code);
  // With unknown symptoms, do not link occurrences. With no revision, limit matching to one workflow thread.
  const partition = !hasSymptoms ? [incident.run_id, incident.incident_id] : incident.application_revision ??
    [null, incident.run_id.replace(/:[1-9]\d*$/, '')];
  return `sig-${createHash('sha256').update(JSON.stringify(['v1', scope, incident.kind, incident.journey,
    incident.comparison_key, incident.source_type, incident.simulated, partition, fingerprints])).digest('hex')}`;
}

export function writeHistory(db: import('node:sqlite').DatabaseSync, kind: string, runId: string, id: string, value: unknown) {
  db.prepare('INSERT OR IGNORE INTO records (run_id, kind, id, payload) VALUES (?, ?, ?, ?)')
    .run(runId, kind, id, JSON.stringify(value));
}

export function readHistory<T>(db: import('node:sqlite').DatabaseSync, kind: string, runId: string): T[] {
  return db.prepare('SELECT payload FROM records WHERE kind = ? AND run_id = ? ORDER BY rowid').all(kind, runId)
    .map(row => JSON.parse(String(row.payload)) as T);
}

export function occurrenceHistory(db: import('node:sqlite').DatabaseSync, signature: string) {
  return db.prepare(`SELECT payload FROM records WHERE kind = 'occurrence'
    AND json_extract(payload, '$.signature') = ? ORDER BY rowid`).all(signature).map(row => {
    const occurrence = JSON.parse(String(row.payload)) as Occurrence;
    const { incident } = occurrence;
    return { ...occurrence, transitions: readHistory<Transition & { incident_id: string }>(db, 'transition', incident.run_id)
      .filter(event => event.incident_id === incident.incident_id),
      observations: readHistory<Observation>(db, 'observation', incident.run_id)
        .filter(item => incident.evidence_observation_ids.includes(item.observation_id))
        .map(({ observation_id, timestamp, cohort, result, source_ref, error_code }) =>
          ({ observation_id, timestamp, cohort, result, source_ref, error_code })) };
  });
}
