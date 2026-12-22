import { SCHEMA_VERSION, type Cohort } from './v1.js';

export interface EvidenceRef {
  readonly kind: 'observation' | 'artifact';
  readonly ref: string;
}

export interface Revision {
  readonly repository: string;
  readonly commit_sha: string;
}

export type WorkerFailureCode = 'tool_unavailable' | 'timeout' | 'invalid_input' | 'execution_error' | 'retry_requested';

interface WorkEnvelope {
  readonly schema_version: typeof SCHEMA_VERSION;
  readonly run_id: string;
  readonly incident_id: string;
  // Stable for one logical operation, across retries; never reuse for changed inputs.
  readonly idempotency_key: string;
  readonly evidence_refs: readonly EvidenceRef[];
}

export type Reproduction = WorkEnvelope & {
  readonly reproduction_id: string;
  readonly test_id: string;
  readonly cohort: Cohort;
  readonly control_cohort: Cohort;
  readonly expected: string;
  readonly actual: string | null;
  readonly revision: Revision;
} & (
  | { readonly status: 'reproduced'; readonly control_result: 'pass'; readonly failure_code: null }
  | { readonly status: 'not_reproduced' | 'inconclusive'; readonly control_result: 'pass' | 'fail' | 'unknown'; readonly failure_code: null }
  | { readonly status: 'blocked' | 'failed'; readonly control_result: 'pass' | 'fail' | 'unknown'; readonly failure_code: WorkerFailureCode }
);

export type RepairTask = WorkEnvelope & {
  readonly task_id: string;
  readonly reproduction_ref: string;
  readonly base_revision: Revision;
  readonly branch: string;
  readonly failure_summary: string;
  readonly constraints: readonly string[];
  readonly acceptance_check_ids: readonly string[];
  readonly attempt_limit: number;
} & (
  | { readonly status: 'requested'; readonly candidate_revision: null; readonly pr_ref: null; readonly failure_code: null }
  | { readonly status: 'candidate_ready'; readonly candidate_revision: Revision; readonly pr_ref: string | null; readonly failure_code: null }
  | { readonly status: 'blocked' | 'failed'; readonly candidate_revision: null; readonly pr_ref: null; readonly failure_code: WorkerFailureCode }
);

export interface VerificationCheck {
  readonly check_id: string;
  readonly result: 'pass' | 'fail' | 'not_run' | 'unavailable';
  readonly evidence_refs: readonly EvidenceRef[];
}

export type Verification = WorkEnvelope & {
  readonly verification_id: string;
  readonly candidate_revision: Revision;
  readonly targeted_checks: readonly VerificationCheck[];
  readonly healthy_control_checks: readonly VerificationCheck[];
  readonly regression_checks: readonly VerificationCheck[];
  readonly timestamp: string;
} & (
  | { readonly verdict: 'verified_awaiting_review'; readonly sonar_gate: 'pass'; readonly failure_code: null }
  | { readonly verdict: 'failed' | 'blocked' | 'pending'; readonly sonar_gate: 'pass' | 'fail' | 'pending' | 'unavailable'; readonly failure_code: WorkerFailureCode | null }
);
