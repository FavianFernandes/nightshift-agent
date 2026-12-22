import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Incident, Observation } from '../contracts/v1.js';
import { regionalEvidence } from '../monitoring/geography.js';
import { occurrenceHistory, readHistory, type Occurrence, type RecoveryEvent } from '../store/history.js';
import type { RepairTask, Reproduction, Verification } from '../contracts/worker-v1.js';
import type { Checkpoint, CollectionIssue, EvidenceReference, RunRecord } from '../store/types.js';

const sources = [
  ['integration', 'synthetic-integration', 'incidents.sqlite', true],
  ['investigation', 'live-investigation', 'incidents.sqlite', true],
  ['monitoring', 'monitoring', 'incidents.sqlite', true],
  ['recurring-collection', 'recurring-collection', 'incidents.sqlite', false],
  ['nightmart-monitoring', 'nightmart-monitoring', 'incidents.sqlite', false],
  ['collection', 'application-monitoring', 'observations.sqlite', false],
  ['local', '', 'nightshift.sqlite', false],
] as const;

type Findings = { incident_id: string; failing_observation_ids: string[]; healthy_observation_ids: string[];
  untested_scope: string; root_cause: null; analysis?: { confidence: string; evidence_gaps: string[];
    hypotheses: { possibility: string; reproduction_test: string; evidence_observation_ids: string[] }[];
    baseline_reproduction_test: string } }[];
type Outcome = { incident_id: string; status: string; stage?: string; reason?: string };

function read<T>(path: string, action: (db: DatabaseSync) => T, fallback: T): T {
  if (!existsSync(path)) return fallback;
  const db = new DatabaseSync(path, { readOnly: true });
  try { return action(db); } finally { db.close(); }
}

function journal(path: string, runId: string) {
  const match = /^(.+):([1-9]\d*)$/.exec(runId);
  if (!match) return null;
  const round = Number(match[2]) - 1;
  return read(path, db => {
    const rows = db.prepare(`SELECT step_id, status, created_at, updated_at, payload_json
      FROM omega_durable_task_journal WHERE epoch_id = ?`).all(match[1]);
    let findings: Findings = [];
    let outcomes: Outcome[] = [];
    let reviews: Awaited<ReturnType<Awaited<ReturnType<typeof import('../workflows/monitoring.js').openMonitoringWorkflow>>['run']>>[number]['reviews'];
    const activity = rows.flatMap(row => {
      const step = String(row.step_id);
      const [name, index] = JSON.parse(step.split(']/', 1)[0] + (step.includes(']/') ? ']' : '')) as [string, number];
      if (index !== round || !['monitor', 'triage', 'investigate', 'integrate-round'].includes(name)) return [];
      const result = JSON.parse(String(row.payload_json)).result;
      // Nested worker tasks have their own LocalStore checkpoints; keep one timeline entry per stage.
      if (step.includes(']/')) return [];
      if (name === 'investigate' && result?.runId === runId) {
        findings = result.findings ?? [];
        reviews = result.reviews;
      }
      if (name === 'integrate-round') outcomes = result?.outcomes ?? [];
      return [{ step: name, state: String(row.status), at: String(row.created_at), updated: String(row.updated_at), source: 'Omega journal' }];
    });
    return { findings, outcomes, activity, reviews };
  }, null);
}

function runRecords(db: DatabaseSync, runId: string) {
  const rows = db.prepare('SELECT kind, payload FROM records WHERE run_id = ? ORDER BY kind, id').all(runId);
  const list = <T>(kind: string) => rows.filter(row => row.kind === kind).map(row => JSON.parse(String(row.payload)) as T);
  return { run: list<RunRecord>('run')[0], observations: list<Observation>('observation'), incidents: list<Incident>('incident'),
    evidence: list<EvidenceReference>('evidence'), checkpoints: list<Checkpoint>('checkpoint'),
    collectionIssues: list<CollectionIssue>('collection_issue'), receipts: list<Reproduction | RepairTask | Verification>('worker_receipt') };
}

export function dashboardData(root: string) {
  const unavailable: string[] = [];
  let truncated = false;
  const runs = sources.flatMap(([source, directory, file, synthetic]) => {
    const base = join(root, directory);
    try {
      return read(join(base, file), db => {
        const ids = db.prepare(`SELECT run_id FROM records WHERE kind = 'run'
          ORDER BY json_extract(payload, '$.started_at') DESC, run_id LIMIT 31`).all();
        if (ids.length > 30) truncated = true;
        return ids.slice(0, 30).map(({ run_id }) => {
          const { run, observations, incidents, evidence, checkpoints, receipts, collectionIssues } = runRecords(db, String(run_id));
          let omega = null;
          try { if (synthetic || source === 'recurring-collection' || source === 'nightmart-monitoring') omega = journal(join(base, 'omega.sqlite'), run.run_id); }
          catch { if (!unavailable.includes(`${source}:omega`)) unavailable.push(`${source}:omega`); }
          const simulation = synthetic || (observations.length > 0 && observations.every(o => o.cohort.simulated)) ? 'synthetic' :
            observations.some(o => o.cohort.simulated) ? 'mixed' : observations.length ? 'non-synthetic' : 'not recorded';
          const journalActivity = omega?.activity ?? [];
          const activity = [...checkpoints.filter(cp => !journalActivity.some(event => event.step === cp.step_id))
            .map(cp => ({ step: cp.step_id, state: cp.state, at: cp.started_at,
              updated: cp.state === 'completed' ? cp.completed_at : null, source: 'Local checkpoint', incident_id: cp.incident_id })), ...journalActivity]
            .sort((a, b) => a.at.localeCompare(b.at));
          const occurrences = readHistory<Occurrence>(db, 'occurrence', run.run_id);
          const thread = run.run_id.match(/^(.+):[1-9]\d*$/)?.[1];
          const recoveryEvents = thread ? readHistory<RecoveryEvent>(db, 'recovery_event', thread)
            .filter(event => event.kind !== 'invocation_started') : [];
          const linked = incidents.map(incident => ({ ...incident,
            history: (() => {
              const occurrence = occurrences.find(item => item.incident.incident_id === incident.incident_id);
              return occurrence ? { signature: occurrence.signature, occurrences: occurrenceHistory(db, occurrence.signature) } : null;
            })(),
            observations: observations.filter(o => incident.evidence_observation_ids.includes(o.observation_id))
              .map(({ observation_id, timestamp, source_type, source_ref, result, error_code, cohort }) =>
                ({ observation_id, timestamp, source_type, source_ref, result, error_code, cohort })),
            evidence: evidence.filter(item => incident.evidence_observation_ids.includes(item.observation_id)),
            finding: omega?.findings.find(item => item.incident_id === incident.incident_id) ?? null,
            outcome: omega?.outcomes.find(item => item.incident_id === incident.incident_id) ?? null,
            receipts: receipts.filter(item => item.incident_id === incident.incident_id),
          }));
          const counts = { observations: observations.length, passing: observations.filter(o => o.result === 'pass').length,
            failing: observations.filter(o => o.result === 'fail').length, incidents: incidents.length,
            awaitingReview: linked.filter(item => item.simulated && item.outcome?.status === 'synthetic_verified_awaiting_review').length,
            escalated: linked.filter(item => item.outcome?.status === 'escalated').length,
            pending: activity.filter(item => item.state === 'started').length };
          return { key: `${source}/${run.run_id}`, source, simulation, ...run, counts, incidents: linked, activity, regional: regionalEvidence(observations),
            mode: run.collection_mode ?? (synthetic ? 'synthetic' : source === 'collection' ? 'standalone_collection' : 'not_recorded'),
            collectionIssues, collectionReviews: omega?.reviews ?? null,
            last_recorded_at: [run.started_at, ...activity.flatMap(item => [item.at, item.updated ?? ''])].sort().at(-1),
            recovery: { pending_checkpoints: checkpoints.filter(cp => cp.state === 'started'), events: recoveryEvents,
              note: 'Recovery events are workflow-wide. Checkpoints show persisted progress, not proof of a restart.' } };
        });
      }, []);
    } catch { unavailable.push(source); return []; }
  }).sort((a, b) => b.started_at.localeCompare(a.started_at) || a.key.localeCompare(b.key));
  return { fetched_at: new Date().toISOString(), runs, unavailable, truncated };
}
