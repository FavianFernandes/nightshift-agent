import { createHash, randomUUID } from 'node:crypto';
import { incidentSignature, readHistory, writeHistory, type LifecycleStatus, type RecoveryEvent } from './history.js';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { SCHEMA_VERSION, type Incident, type Observation } from '../contracts/v1.js';
import type { RepairTask, Reproduction, Verification } from '../contracts/worker-v1.js';
import type { Checkpoint, CollectionIssue, EvidenceReference, OperationIdentity, RunRecord, RunSnapshot,
  RunWrites, StepCompletion, StepStart } from './types.js';

const STORE_VERSION = 1;
const DEFAULT_PATH = 'runs/nightshift.sqlite';

type Records = {
  run: RunRecord;
  observation: Observation;
  incident: Incident;
  evidence: EvidenceReference;
  checkpoint: Checkpoint;
  collection_issue: CollectionIssue;
  worker_receipt: Reproduction | RepairTask | Verification;
};

export function operationId({ run_id, incident_id, step_id }: OperationIdentity): string {
  if (!run_id.trim() || !step_id.trim() || incident_id?.trim() === '') {
    throw new Error('Operation requires nonempty identity fields');
  }
  const key = JSON.stringify(['nightshift-operation-v1', run_id, incident_id, step_id]);
  return `op-${createHash('sha256').update(key).digest('hex')}`;
}

export class LocalStore {
  private readonly db: DatabaseSync;

  constructor(path = DEFAULT_PATH) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL');
      this.transaction(() => {
        const version = this.db.prepare('PRAGMA user_version').get()?.user_version;
        if (version === STORE_VERSION) return;
        if (version !== 0) throw new Error('Unsupported local store version');
        this.db.exec(`
          CREATE TABLE records (
            run_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            id TEXT NOT NULL,
            payload TEXT NOT NULL,
            PRIMARY KEY (run_id, kind, id)
          ) STRICT;
          PRAGMA user_version = ${STORE_VERSION};
        `);
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  startRun(run: RunRecord): void {
    if (!run.run_id.trim()) throw new Error('Run requires a nonempty ID');
    this.transaction(() => this.writeOnce('run', run.run_id, run.run_id, run));
  }

  saveBatch(runId: string, writes: RunWrites): void {
    this.transaction(() => {
      this.requireRun(runId);
      this.writeBatch(runId, writes);
    });
  }

  readRun(runId: string): RunSnapshot | undefined {
    const rows = this.db.prepare('SELECT kind, payload FROM records WHERE run_id = ? ORDER BY kind, id').all(runId);
    if (!rows.length) return undefined;
    const run = rows.find(row => row.kind === 'run');
    if (!run) throw new Error('Local store records are missing their run');
    const list = <K extends keyof Records>(kind: K): Records[K][] =>
      rows.filter(row => row.kind === kind).map(row => JSON.parse(row.payload as string) as Records[K]);
    return {
      run: JSON.parse(run.payload as string) as RunRecord,
      observations: list('observation'),
      incidents: list('incident'),
      evidence: list('evidence'),
      checkpoints: list('checkpoint'),
    };
  }

  beginStep(identity: OperationIdentity, start: StepStart): {
    disposition: 'started' | 'pending' | 'completed'; checkpoint: Checkpoint;
  } {
    const id = operationId(identity);
    return this.transaction(() => {
      this.requireRun(identity.run_id);
      const saved = this.get('checkpoint', identity.run_id, id);
      if (saved) {
        if (saved.input_ref !== start.input_ref) throw new Error('Operation input conflicts with saved checkpoint');
        return { disposition: saved.state === 'completed' ? 'completed' : 'pending', checkpoint: saved };
      }
      const checkpoint: Checkpoint = { ...identity, ...start, operation_id: id, state: 'started' };
      this.put('checkpoint', identity.run_id, id, checkpoint);
      return { disposition: 'started', checkpoint };
    });
  }

  completeStep(identity: OperationIdentity, completion: StepCompletion, writes: RunWrites = {}): Checkpoint {
    return this.transaction(() => this.finishStep(identity, completion, writes));
  }

  recordOccurrence(incident: Incident, observations: readonly Observation[], scope: string): void {
    const signature = incidentSignature(incident, observations, scope);
    this.transaction(() => {
      writeHistory(this.db, 'occurrence', incident.run_id, incident.incident_id, { signature, incident });
      this.transition(incident, 'observed', incident.evidence_observation_ids);
      this.transition(incident, 'triaged', incident.evidence_observation_ids);
    });
  }

  transition(incident: Pick<Incident, 'incident_id' | 'run_id' | 'simulated'>, status: LifecycleStatus,
    evidence_ids: readonly string[] = [], detail?: string): void {
    writeHistory(this.db, 'transition', incident.run_id, `${incident.incident_id}:${status}`, {
      incident_id: incident.incident_id, status, at: new Date().toISOString(), synthetic: incident.simulated, evidence_ids, detail,
    });
  }

  audit(thread: string, event: RecoveryEvent): void {
    writeHistory(this.db, 'recovery_event', thread, randomUUID(), event);
  }

  lastInvocation(thread: string): RecoveryEvent | undefined {
    return readHistory<RecoveryEvent>(this.db, 'recovery_event', thread).findLast(event => event.kind === 'invocation_started');
  }

  readCollectionIssues(runId: string): CollectionIssue[] {
    return this.db.prepare("SELECT payload FROM records WHERE run_id = ? AND kind = 'collection_issue' ORDER BY id")
      .all(runId).map(row => JSON.parse(String(row.payload)) as CollectionIssue);
  }

  readWorkerReceipt(identity: OperationIdentity): Records['worker_receipt'] | undefined {
    return this.get('worker_receipt', identity.run_id, operationId(identity));
  }

  completeWorkerStep(identity: OperationIdentity, receipt: Records['worker_receipt']): void {
    const id = operationId(identity);
    if (receipt.run_id !== identity.run_id || receipt.incident_id !== identity.incident_id || receipt.idempotency_key !== id) {
      throw new Error('Worker receipt does not match the operation');
    }
    this.transaction(() => {
      this.writeOnce('worker_receipt', identity.run_id, id, receipt);
      const saved = this.get('checkpoint', identity.run_id, id);
      this.finishStep(identity, {
        completed_at: saved?.state === 'completed' ? saved.completed_at : new Date().toISOString(),
        output_ref: id, next_step: null,
      }, {});
    });
  }

  private finishStep(identity: OperationIdentity, completion: StepCompletion, writes: RunWrites): Checkpoint {
    const id = operationId(identity);
    const saved = this.get('checkpoint', identity.run_id, id);
    if (!saved) throw new Error('Cannot complete an operation that was not started');
    if (saved.state === 'completed') {
      if (saved.completed_at !== completion.completed_at || saved.output_ref !== completion.output_ref ||
          saved.next_step !== completion.next_step) throw new Error('Operation completion conflicts with saved checkpoint');
      return saved;
    }
    this.writeBatch(identity.run_id, writes);
    const checkpoint: Checkpoint = { ...saved, ...completion, state: 'completed' };
    this.put('checkpoint', identity.run_id, id, checkpoint);
    return checkpoint;
  }

  private writeBatch(runId: string, writes: RunWrites): void {
    for (const issue of writes.collectionIssues ?? []) this.writeOnce('collection_issue', runId, issue.source_ref, issue);
    for (const item of writes.observations ?? []) {
      this.checkRecordScope(runId, item.run_id, item.observation_id);
      if (item.schema_version !== SCHEMA_VERSION || item.cohort.schema_version !== SCHEMA_VERSION) {
        throw new Error('Unsupported monitoring schema version');
      }
      this.writeOnce('observation', runId, item.observation_id, item);
    }
    for (const item of writes.evidence ?? []) {
      this.checkRecordScope(runId, item.run_id, item.evidence_id);
      if (!item.ref.trim() || !this.get('observation', runId, item.observation_id)) {
        throw new Error('Evidence requires a reference and an observation in the same run');
      }
      this.writeOnce('evidence', runId, item.evidence_id, item);
    }
    for (const item of writes.incidents ?? []) {
      this.checkRecordScope(runId, item.run_id, item.incident_id);
      if (item.schema_version !== SCHEMA_VERSION ||
          [...item.affected_cohorts, ...item.healthy_controls].some(cohort => cohort.schema_version !== SCHEMA_VERSION)) {
        throw new Error('Unsupported monitoring schema version');
      }
      const prior = this.get('incident', runId, item.incident_id);
      if (prior) {
        if (isDeepStrictEqual(prior, item)) continue;
        if (prior.journey !== item.journey || prior.source_type !== item.source_type ||
            prior.comparison_key !== item.comparison_key || prior.simulated !== item.simulated) {
          throw new Error('Incident identity conflicts with saved snapshot');
        }
        if (item.observed_at < prior.observed_at) continue;
        if (item.observed_at === prior.observed_at) throw new Error('Conflicting incident snapshot for the same time');
      }
      if (!item.evidence_observation_ids.every(id => this.get('observation', runId, id))) {
        throw new Error('Incident evidence must refer to observations in the same run');
      }
      this.put('incident', runId, item.incident_id, item);
    }
  }

  private checkRecordScope(runId: string, recordRun: string, id: string): void {
    if (recordRun !== runId || !id.trim()) throw new Error('Record requires a nonempty ID in the requested run');
  }

  private requireRun(runId: string): void {
    if (!this.get('run', runId, runId)) throw new Error('Run must be started before writing records');
  }

  private get<K extends keyof Records>(kind: K, runId: string, id: string): Records[K] | undefined {
    const row = this.db.prepare('SELECT payload FROM records WHERE run_id = ? AND kind = ? AND id = ?')
      .get(runId, kind, id);
    return row ? JSON.parse(row.payload as string) as Records[K] : undefined;
  }

  private put<K extends keyof Records>(kind: K, runId: string, id: string, record: Records[K]): void {
    this.db.prepare(`
      INSERT INTO records (run_id, kind, id, payload) VALUES (?, ?, ?, ?)
      ON CONFLICT (run_id, kind, id) DO UPDATE SET payload = excluded.payload
    `).run(runId, kind, id, JSON.stringify(record));
  }

  private writeOnce<K extends keyof Records>(kind: K, runId: string, id: string, record: Records[K]): void {
    const prior = this.get(kind, runId, id);
    if (!prior) this.put(kind, runId, id, record);
    else if (!isDeepStrictEqual(prior, record)) throw new Error(`Conflicting ${kind} record for saved ID`);
  }

  private transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      // A SQLite I/O error may have already rolled back the transaction.
      try { this.db.exec('ROLLBACK'); } catch { /* Keep the original error. */ }
      throw error;
    }
  }
}
