import { isDeepStrictEqual } from 'node:util';
import type { EvidenceRef, RepairTask, Reproduction, Revision, Verification, VerificationCheck } from '../contracts/worker-v1.js';
import type { RepairInput, ReproduceInput, VerifyInput } from './worker-ports.js';

export function fullRevision(revision: Revision | null | undefined): revision is Revision {
  return typeof revision?.repository === 'string' && !!revision.repository.trim() &&
    typeof revision.commit_sha === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision.commit_sha);
}

function evidence(refs: readonly EvidenceRef[], artifactRequired = false): boolean {
  return Array.isArray(refs) && refs.length > 0 && refs.every(item => item &&
    ['artifact', 'observation'].includes(item.kind) && typeof item.ref === 'string' && !!item.ref.trim()) &&
    (!artifactRequired || refs.some(item => item.kind === 'artifact'));
}

export function reproduced(receipt: Reproduction, input: ReproduceInput):
  receipt is Extract<Reproduction, { status: 'reproduced' }> & { actual: string } {
  return receipt.status === 'reproduced' && receipt.control_result === 'pass' && receipt.failure_code === null &&
    receipt.reproduction_id === input.reproduction_id && receipt.test_id === input.test_id &&
    isDeepStrictEqual(receipt.revision, input.revision) && isDeepStrictEqual(receipt.cohort, input.cohort) &&
    isDeepStrictEqual(receipt.control_cohort, input.control_cohort) && receipt.expected === input.expected &&
    typeof receipt.actual === 'string' && !!receipt.actual.trim() && receipt.actual.trim() !== input.expected.trim() &&
    evidence(receipt.evidence_refs, true);
}

export function validCandidate(receipt: RepairTask, input: RepairInput): receipt is Extract<RepairTask, { status: 'candidate_ready' }> {
  return receipt.status === 'candidate_ready' && receipt.failure_code === null &&
    receipt.task_id === input.task_id && receipt.reproduction_ref === input.reproduction_ref &&
    isDeepStrictEqual(receipt.base_revision, input.base_revision) && receipt.branch === input.branch &&
    isDeepStrictEqual(receipt.acceptance_check_ids, input.acceptance_check_ids) &&
    fullRevision(receipt.candidate_revision) && receipt.candidate_revision.repository === input.base_revision.repository &&
    receipt.candidate_revision.commit_sha !== input.base_revision.commit_sha && receipt.pr_ref === null &&
    evidence(receipt.evidence_refs, true);
}

function passed(checks: readonly VerificationCheck[], required: readonly string[]): boolean {
  return Array.isArray(checks) && checks.length === required.length &&
    new Set(checks.map(check => check?.check_id)).size === required.length &&
    required.every(id => checks.some(check => check?.check_id === id && check.result === 'pass' && evidence(check.evidence_refs)));
}

export function verified(receipt: Verification, input: VerifyInput): boolean {
  return receipt.verdict === 'verified_awaiting_review' && receipt.sonar_gate === 'pass' && receipt.failure_code === null &&
    receipt.verification_id === input.verification_id && isDeepStrictEqual(receipt.candidate_revision, input.candidate_revision) &&
    passed(receipt.targeted_checks, input.required.targeted) && passed(receipt.healthy_control_checks, input.required.healthyControl) &&
    passed(receipt.regression_checks, input.required.regression) && evidence(receipt.evidence_refs, true);
}
