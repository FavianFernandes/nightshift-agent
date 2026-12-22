import type { Incident, Observation } from '../contracts/v1.js';

export interface RunRecord {
  readonly run_id: string;
  readonly started_at: string;
  readonly collection_mode?: 'authorized_collection';
}

export interface CollectionIssue {
  readonly source_ref: string;
  readonly code: string;
}

export interface EvidenceReference {
  readonly run_id: string;
  readonly evidence_id: string;
  readonly observation_id: string;
  readonly ref: string;
}

export interface OperationIdentity {
  readonly run_id: string;
  readonly incident_id: string | null;
  readonly step_id: string;
}

export interface StepStart {
  readonly started_at: string;
  readonly input_ref: string | null;
}

export interface StepCompletion {
  readonly completed_at: string;
  readonly output_ref: string | null;
  readonly next_step: string | null;
}

type CheckpointBase = OperationIdentity & StepStart & { readonly operation_id: string };
export type Checkpoint = CheckpointBase & (
  | { readonly state: 'started' }
  | ({ readonly state: 'completed' } & StepCompletion)
);

export interface RunWrites {
  readonly observations?: readonly Observation[];
  readonly incidents?: readonly Incident[];
  readonly evidence?: readonly EvidenceReference[];
  readonly collectionIssues?: readonly CollectionIssue[];
}

export interface RunSnapshot {
  readonly run: RunRecord;
  readonly observations: readonly Observation[];
  readonly incidents: readonly Incident[];
  readonly evidence: readonly EvidenceReference[];
  readonly checkpoints: readonly Checkpoint[];
}
