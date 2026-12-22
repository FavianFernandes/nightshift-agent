import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { task } from '@future-agi/omega-core';
import { SCHEMA_VERSION, type Incident } from '../contracts/v1.js';
import type { RepairTask, Reproduction, Verification } from '../contracts/worker-v1.js';
import { operationId, type LocalStore } from '../store/local.js';
import type { RecoveryEvent } from '../store/history.js';
import type { OperationIdentity } from '../store/types.js';
import { fullRevision, reproduced, validCandidate, verified } from './worker-gates.js';
import type { RepairInput, ReproduceInput, VerifyInput, WorkerIntegration, WorkerPort } from './worker-ports.js';

type Receipt = Reproduction | RepairTask | Verification;
type Request = ReproduceInput | RepairInput | VerifyInput;
type Investigation = { incident_id: string; failing_observation_ids: readonly string[]; healthy_observation_ids: readonly string[] };

export function createWorkerPipeline(store: LocalStore, integration: WorkerIntegration,
  audit: (kind: RecoveryEvent['kind'], step: string, detail?: string) => void = () => {}) {
  const { mode, profile, baseRevision, branch, testId, expected, checks, reproduce, repair, verify } = integration;
  const workerIds = [reproduce.id, repair.id, verify.id];
  const checkIds = [...checks.targeted, ...checks.healthyControl, ...checks.regression];
  if (mode !== 'synthetic' || workerIds.some(id => !id.trim()) || new Set(workerIds).size !== 3 ||
      !fullRevision(baseRevision) || !profile.trim() || !branch.trim() || !testId.trim() || !expected.trim() ||
      [checks.targeted, checks.healthyControl, checks.regression].some(group => !group.length) ||
      checkIds.some(id => !id.trim()) || new Set(checkIds).size !== checkIds.length) {
    throw new Error('Invalid worker configuration: distinct role IDs, revision, and complete check policy are required');
  }
  const plan = { mode, profile, baseRevision, branch, testId, expected, checks, workerIds };
  const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

  async function execute<Input extends Request, Output extends Receipt>(identity: OperationIdentity,
    input: Input, worker: WorkerPort<Input, Output>): Promise<{ receipt?: Output; reason?: string }> {
    const start = store.beginStep(identity, {
      started_at: new Date().toISOString(), input_ref: `worker-input:${digest([plan, input])}`,
    });
    if (start.disposition === 'completed') {
      const saved = store.readWorkerReceipt(identity);
      if (!saved) throw new Error('Completed operation is missing its worker receipt');
      audit('completed_task_skipped', identity.step_id, input.idempotency_key);
      return { receipt: saved as Output };
    }
    const pending = start.disposition === 'pending';
    const unresolved = (reason: string) => {
      if (pending) audit('reconciliation_unresolved', identity.step_id, reason);
      return { reason };
    };
    if (pending) audit('reconciliation_started', identity.step_id, input.idempotency_key);
    let receipt: Output | undefined;
    try {
      const signal = AbortSignal.timeout(30_000);
      receipt = start.disposition === 'pending'
        ? await worker.lookup(input.idempotency_key, signal)
        : await worker.submit(input, signal);
    } catch {
      return unresolved('worker_call_unresolved');
    }
    if (!receipt) return unresolved('worker_receipt_not_found');
    if (receipt.schema_version !== SCHEMA_VERSION || receipt.run_id !== input.run_id ||
        receipt.incident_id !== input.incident_id || receipt.idempotency_key !== input.idempotency_key) {
      return unresolved('worker_receipt_mismatch');
    }
    store.completeWorkerStep(identity, receipt);
    if (pending) audit('reconciliation_resolved', identity.step_id, input.idempotency_key);
    return { receipt };
  }

  const runReproduction = task('worker-reproduction', (identity: OperationIdentity, input: ReproduceInput) =>
    execute(identity, input, reproduce));
  const runRepair = task('worker-repair', (identity: OperationIdentity, input: RepairInput) => execute(identity, input, repair));
  const runVerification = task('worker-verification', (identity: OperationIdentity, input: VerifyInput) =>
    execute(identity, input, verify));

  return {
    plan,
    async process(incident: Incident, finding: Investigation | undefined) {
      const summary = { incident_id: incident.incident_id, synthetic: true as const };
      const escalate = (stage: string, reason: string) => {
        store.transition(incident, 'escalated', incident.evidence_observation_ids, `${stage}: ${reason}`);
        return { ...summary, status: 'escalated' as const, stage, reason };
      };
      if (!incident.simulated || !finding || finding.incident_id !== incident.incident_id ||
          !finding.failing_observation_ids.length || !finding.healthy_observation_ids.length ||
          !isDeepStrictEqual([...finding.failing_observation_ids, ...finding.healthy_observation_ids].sort(),
            [...incident.evidence_observation_ids].sort())) {
        return escalate('investigation', 'missing_comparison_evidence');
      }
      const cohort = incident.affected_cohorts[0];
      const control_cohort = incident.healthy_controls.find(control => cohort && control.device === cohort.device &&
        control.os === cohort.os && control.browser === cohort.browser) ?? incident.healthy_controls[0];
      if (incident.application_revision !== undefined && incident.application_revision !== baseRevision.commit_sha) {
        return escalate('reproduction', 'worker_base_revision_mismatch');
      }
      if (!cohort || !control_cohort || !cohort.simulated || !control_cohort.simulated || isDeepStrictEqual(cohort, control_cohort)) {
        return escalate('reproduction', 'missing_distinct_cohorts');
      }
      const identity = (step_id: string) => ({ run_id: incident.run_id, incident_id: incident.incident_id, step_id });
      const envelope = (step: OperationIdentity) => ({
        schema_version: SCHEMA_VERSION, run_id: incident.run_id, incident_id: incident.incident_id,
        idempotency_key: operationId(step),
      } as const);
      const reproStep = identity('worker-reproduction');
      const reproInput: ReproduceInput = {
        ...envelope(reproStep), reproduction_id: operationId(reproStep), revision: baseRevision, test_id: testId,
        cohort, control_cohort, expected,
        evidence_refs: incident.evidence_observation_ids.map(ref => ({ kind: 'observation', ref })),
      };
      store.transition(incident, 'reproducing', [reproInput.idempotency_key]);
      const reproduction = await runReproduction(reproStep, reproInput);
      if (!reproduction.receipt || !reproduced(reproduction.receipt, reproInput)) {
        return escalate('reproduction', reproduction.reason ?? 'failure_not_confirmed_against_control');
      }
      store.transition(incident, 'reproduced', [reproInput.idempotency_key]);
      const repairStep = identity('worker-repair');
      const repairInput: RepairInput = {
        ...envelope(repairStep), task_id: operationId(repairStep), reproduction_ref: reproduction.receipt.reproduction_id,
        base_revision: baseRevision, branch, failure_summary: reproduction.receipt.actual,
        constraints: ['Synthetic worker only', 'Isolated revision; no merge or deployment'], acceptance_check_ids: checkIds,
        attempt_limit: 1, status: 'requested', candidate_revision: null, pr_ref: null, failure_code: null,
        evidence_refs: reproduction.receipt.evidence_refs,
      };
      store.transition(incident, 'repairing', [repairInput.idempotency_key]);
      const candidate = await runRepair(repairStep, repairInput);
      if (!candidate.receipt || !validCandidate(candidate.receipt, repairInput)) {
        return escalate('repair', candidate.reason ?? 'no_valid_candidate');
      }
      store.transition(incident, 'candidate_ready', [repairInput.idempotency_key]);
      const verifyStep = identity('worker-verification');
      const verifyInput: VerifyInput = {
        ...envelope(verifyStep), verification_id: operationId(verifyStep), candidate_revision: candidate.receipt.candidate_revision,
        required: checks, evidence_refs: candidate.receipt.evidence_refs,
      };
      store.transition(incident, 'verifying', [verifyInput.idempotency_key]);
      const verification = await runVerification(verifyStep, verifyInput);
      if (!verification.receipt || !verified(verification.receipt, verifyInput)) {
        return escalate('verification', verification.reason ?? 'required_checks_or_gate_not_passing');
      }
      store.transition(incident, 'awaiting_review', [verifyInput.idempotency_key], 'Synthetic candidate only; no real repair or gate result');
      return { ...summary, status: 'synthetic_verified_awaiting_review' as const,
        reproduction_id: reproInput.reproduction_id, repair_task_id: repairInput.task_id, verification_id: verifyInput.verification_id };
    },
  };
}
