import type { RepairTask, Reproduction, Revision, Verification } from '../contracts/worker-v1.js';

type IdentityFields = 'schema_version' | 'run_id' | 'incident_id' | 'idempotency_key';
export type ReproduceInput = Pick<Reproduction, IdentityFields | 'reproduction_id' | 'revision' |
  'test_id' | 'cohort' | 'control_cohort' | 'expected' | 'evidence_refs'>;
export type RepairInput = Extract<RepairTask, { status: 'requested' }>;
export type VerifyInput = Pick<Verification, IdentityFields | 'verification_id' | 'candidate_revision' | 'evidence_refs'> & {
  readonly required: CheckPlan;
};

export interface CheckPlan {
  readonly targeted: readonly string[];
  readonly healthyControl: readonly string[];
  readonly regression: readonly string[];
}

export interface WorkerPort<Input, Receipt> {
  readonly id: string;
  // The worker must durably accept this key before applying any side effects.
  submit(input: Input, signal: AbortSignal): Promise<Receipt>;
  // Read-only reconciliation. No result never authorizes another submission.
  lookup(idempotencyKey: string, signal: AbortSignal): Promise<Receipt | undefined>;
}

export interface WorkerIntegration {
  readonly mode: 'synthetic';
  readonly profile: string;
  readonly baseRevision: Revision;
  readonly branch: string;
  readonly testId: string;
  readonly expected: string;
  readonly checks: CheckPlan;
  readonly reproduce: WorkerPort<ReproduceInput, Reproduction>;
  readonly repair: WorkerPort<RepairInput, RepairTask>;
  readonly verify: WorkerPort<VerifyInput, Verification>;
}
