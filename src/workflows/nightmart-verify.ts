import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  entrypoint,
  isFunctionalSuspended,
  SqliteOmegaDurableTaskJournalStore,
  task,
} from '@future-agi/omega-core';
import type { Verification } from '../contracts/worker-v1.js';
import {
  adaptVerificationToV1,
  assertFullCommitSha,
  DEFAULT_MAX_REPAIR_ATTEMPTS,
  makeOperationIdempotencyKey,
  redactSensitiveText,
  validateNightMartVerificationSummary,
} from '../contracts/nightmart-adapter.js';
import { readTargetGitRevision } from '../monitoring/nightmart-monitor.js';
import { processInstance, type RecoveryEvent } from '../store/history.js';
import { LocalStore, operationId } from '../store/local.js';
import type { OperationIdentity } from '../store/types.js';

export interface NightMartVerifyPlan {
  readonly workflowId: string;
  readonly incidentId: string;
  readonly targetRepo: string;
  readonly repository: string;
  readonly attempt: number;
  readonly baseRef: string;
  readonly expectedCandidateSha: string | null;
  readonly prNumber: string | null;
  readonly sonarProjectKey: string | null;
  readonly envFile: string | null;
}

export interface VerifyRunnerResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly summaryPath: string;
  readonly detail: string;
}

export interface NightMartVerifyOptions {
  readonly onStage?: (stage: string, detail: string) => void;
  readonly gitRevisionReader?: (repoPath: string) => string | null;
  readonly verifyRunner?: (params: {
    readonly targetRepo: string;
    readonly incidentId: string;
    readonly attempt: number;
    readonly baseRef: string;
    readonly idempotencyKey: string;
    readonly summaryPath: string;
    readonly prNumber: string | null;
    readonly sonarProjectKey: string | null;
    readonly envFile: string | null;
  }) => VerifyRunnerResult;
}

export interface VerifyOutcome {
  readonly workflow_id: string;
  readonly run_id: string;
  readonly incident_id: string;
  readonly attempt: number;
  readonly candidate_revision: string;
  readonly verification: Verification | null;
  readonly stage:
    | 'verified_awaiting_review'
    | 'verification_failed'
    | 'verification_blocked'
    | 'verification_pending'
    | 'reconciliation_unresolved';
  readonly reason: string | null;
}

export function validateVerifyPlan(plan: NightMartVerifyPlan): void {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(plan.workflowId)) {
    throw new Error('NIGHTSHIFT_VERIFY_INVALID: workflowId must use 1-80 letters, digits, underscores or hyphens');
  }
  if (!/^INC-[0-9A-Za-z_-]{1,32}$/.test(plan.incidentId)) {
    throw new Error('NIGHTSHIFT_VERIFY_INVALID: incidentId must start with INC-');
  }
  if (!plan.targetRepo.trim() || !plan.repository.trim() || !plan.baseRef.trim()) {
    throw new Error('NIGHTSHIFT_VERIFY_INVALID: targetRepo, repository, and baseRef are required');
  }
  if (!Number.isInteger(plan.attempt) || plan.attempt < 1 || plan.attempt > DEFAULT_MAX_REPAIR_ATTEMPTS) {
    throw new Error(`NIGHTSHIFT_VERIFY_INVALID: attempt must be between 1 and ${DEFAULT_MAX_REPAIR_ATTEMPTS}`);
  }
  if (plan.expectedCandidateSha !== null) {
    assertFullCommitSha(plan.expectedCandidateSha, 'expectedCandidateSha');
  }
  if (plan.prNumber !== null && !/^\d+$/.test(plan.prNumber)) {
    throw new Error('NIGHTSHIFT_VERIFY_INVALID: prNumber must be digits only');
  }
}

function defaultVerifyRunner(params: {
  readonly targetRepo: string;
  readonly incidentId: string;
  readonly attempt: number;
  readonly baseRef: string;
  readonly idempotencyKey: string;
  readonly summaryPath: string;
  readonly prNumber: string | null;
  readonly sonarProjectKey: string | null;
  readonly envFile: string | null;
}): VerifyRunnerResult {
  const script = join(params.targetRepo, 'scripts', 'verify.mjs');
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (params.prNumber) env['SONAR_PR_NUMBER'] = params.prNumber;
  if (params.sonarProjectKey) env['SONAR_PROJECT_KEY'] = params.sonarProjectKey;

  const nodeArgs: string[] = [];
  if (params.envFile && existsSync(params.envFile)) {
    nodeArgs.push(`--env-file-if-exists=${params.envFile}`);
  }
  nodeArgs.push(
    script,
    '--incident-id',
    params.incidentId,
    '--attempt',
    String(params.attempt),
    '--base',
    params.baseRef,
    '--idempotency-key',
    params.idempotencyKey,
  );

  const proc = spawnSync(process.execPath, nodeArgs, {
    cwd: params.targetRepo,
    env,
    encoding: 'utf8',
    timeout: 600_000,
    maxBuffer: 25 * 1024 * 1024,
  });
  const rawDetail = `${proc.stdout || ''}\n${proc.stderr || ''}`.trim();
  return {
    ok: proc.status === 0,
    exitCode: proc.status ?? -1,
    summaryPath: params.summaryPath,
    detail: redactSensitiveText(rawDetail.slice(-500)),
  };
}

function readJsonIfExists(filePath: string): unknown | undefined {
  if (!existsSync(filePath)) return undefined;
  return JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
}

function stageFromVerification(v: Verification): VerifyOutcome['stage'] {
  if (v.verdict === 'verified_awaiting_review') return 'verified_awaiting_review';
  if (v.verdict === 'pending') return 'verification_pending';
  if (v.verdict === 'blocked') return 'verification_blocked';
  return 'verification_failed';
}

export async function openNightMartVerifyWorkflow(
  directory = 'runs/nightmart-verify',
  options: NightMartVerifyOptions = {},
) {
  const store = new LocalStore(join(directory, 'incidents.sqlite'));
  let invocation: { thread: string; id: string } | undefined;
  const audit = (kind: RecoveryEvent['kind'], step?: string, detail?: string) => {
    if (invocation) {
      store.audit(invocation.thread, {
        kind,
        at: new Date().toISOString(),
        invocation: invocation.id,
        process_instance: processInstance,
        pid: process.pid,
        step,
        detail,
      });
    }
  };

  const journal = await SqliteOmegaDurableTaskJournalStore.open(join(directory, 'omega.sqlite')).catch((err) => {
    store.close();
    throw err;
  });

  const savePlan = task('verify-plan', (plan: NightMartVerifyPlan, headSha: string) => ({ plan, headSha }));

  const runVerifyStep = task(
    'verify-candidate',
    async (plan: NightMartVerifyPlan, runId: string, headSha: string) => {
      const targetRepo = resolve(plan.targetRepo);
      const identity: OperationIdentity = {
        run_id: runId,
        incident_id: plan.incidentId,
        step_id: `nightmart-verify-attempt-${plan.attempt}`,
      };
      const verifyId = operationId(identity);
      const nmIdempotencyKey = makeOperationIdempotencyKey({
        run_id: runId,
        incident_id: plan.incidentId,
        step: 'verify',
        attempt: plan.attempt,
        commit_sha: headSha,
      });
      const summaryPath = join(
        targetRepo,
        'artifacts',
        plan.incidentId,
        'verification',
        `attempt-${plan.attempt}`,
        'summary.json',
      );
      const expectedSha = plan.expectedCandidateSha ?? headSha;

      const start = store.beginStep(identity, {
        started_at: new Date().toISOString(),
        input_ref: `nightmart-verify:${nmIdempotencyKey}`,
      });

      if (start.disposition === 'completed') {
        const saved = store.readWorkerReceipt(identity) as Verification | undefined;
        if (!saved) throw new Error('Completed verification step is missing its persisted receipt');
        audit('completed_task_skipped', identity.step_id, nmIdempotencyKey);
        return { receipt: saved, unresolvedReason: null as string | null };
      }

      if (start.disposition === 'pending') {
        audit('reconciliation_started', identity.step_id, nmIdempotencyKey);
        const existingRaw = readJsonIfExists(summaryPath);
        if (!existingRaw) {
          audit('reconciliation_unresolved', identity.step_id, 'verification_summary_not_found');
          return { receipt: null as Verification | null, unresolvedReason: 'verification_summary_not_found' };
        }
        const cpRaw = readJsonIfExists(join(targetRepo, 'artifacts', 'checkpoints', `${plan.incidentId}.json`)) as
          | { verification_idempotency_key?: unknown }
          | undefined;
        if (cpRaw?.verification_idempotency_key !== nmIdempotencyKey) {
          audit('reconciliation_unresolved', identity.step_id, 'verification_idempotency_mismatch');
          return { receipt: null as Verification | null, unresolvedReason: 'verification_idempotency_mismatch' };
        }
        const validated = validateNightMartVerificationSummary(existingRaw);
        const adapted = adaptVerificationToV1({
          summary: validated,
          run_id: runId,
          verification_id: verifyId,
          idempotency_key: verifyId,
          repository: plan.repository,
          expected_candidate_sha: expectedSha,
        });
        store.completeWorkerStep(identity, adapted);
        audit('reconciliation_resolved', identity.step_id, nmIdempotencyKey);
        return { receipt: adapted, unresolvedReason: null as string | null };
      }

      options.onStage?.('verify', `${plan.incidentId} attempt ${plan.attempt} at ${headSha.slice(0, 7)}`);
      const runner = options.verifyRunner ?? defaultVerifyRunner;
      const runRes = runner({
        targetRepo,
        incidentId: plan.incidentId,
        attempt: plan.attempt,
        baseRef: plan.baseRef,
        idempotencyKey: nmIdempotencyKey,
        summaryPath,
        prNumber: plan.prNumber,
        sonarProjectKey: plan.sonarProjectKey,
        envFile: plan.envFile,
      });

      const raw = readJsonIfExists(runRes.summaryPath);
      if (!raw) {
        throw new Error(`NIGHTSHIFT_VERIFY_NO_SUMMARY: exit=${runRes.exitCode} ${runRes.detail}`);
      }
      const validated = validateNightMartVerificationSummary(raw);
      const adapted = adaptVerificationToV1({
        summary: validated,
        run_id: runId,
        verification_id: verifyId,
        idempotency_key: verifyId,
        repository: plan.repository,
        expected_candidate_sha: expectedSha,
      });
      store.completeWorkerStep(identity, adapted);
      return { receipt: adapted, unresolvedReason: null as string | null };
    },
  );

  const name = 'nightshift-nightmart-verify-v1';
  const workflow = entrypoint({ name, journal }, async (requested: NightMartVerifyPlan): Promise<VerifyOutcome> => {
    const readHead = options.gitRevisionReader ?? readTargetGitRevision;
    const headSha = readHead(resolve(requested.targetRepo));
    if (!headSha) {
      throw new Error(`NIGHTSHIFT_VERIFY_GIT_ERROR: cannot read 40-char HEAD SHA for ${requested.targetRepo}`);
    }
    const savedPlan = await savePlan(requested, headSha);
    if (!isDeepStrictEqual(savedPlan.plan, requested) || savedPlan.headSha !== headSha) {
      throw new Error('NIGHTSHIFT_VERIFY_RESUME_MISMATCH: resume requires identical plan and candidate SHA');
    }

    const runId = `${requested.workflowId}:1`;
    if (!store.readRun(runId)) {
      store.startRun({ run_id: runId, started_at: new Date().toISOString(), collection_mode: 'authorized_collection' });
    }

    const res = await runVerifyStep(requested, runId, headSha);
    if (!res.receipt) {
      return {
        workflow_id: requested.workflowId,
        run_id: runId,
        incident_id: requested.incidentId,
        attempt: requested.attempt,
        candidate_revision: headSha,
        verification: null,
        stage: 'reconciliation_unresolved',
        reason: res.unresolvedReason,
      };
    }

    return {
      workflow_id: requested.workflowId,
      run_id: runId,
      incident_id: requested.incidentId,
      attempt: requested.attempt,
      candidate_revision: res.receipt.candidate_revision.commit_sha,
      verification: res.receipt,
      stage: stageFromVerification(res.receipt),
      reason: res.receipt.failure_code,
    };
  });

  return {
    async run(plan: NightMartVerifyPlan): Promise<VerifyOutcome> {
      validateVerifyPlan(plan);
      if (invocation) throw new Error('NightMart verify workflow is already running on this handle');
      const previous = store.lastInvocation(plan.workflowId);
      invocation = { thread: plan.workflowId, id: randomUUID() };
      try {
        audit('invocation_started');
        if (previous && previous.process_instance !== processInstance) {
          audit('process_restart', undefined, `Previous verify invocation ran in process ${previous.pid}`);
        }
        if (previous) audit('resume_started');
        const result = await workflow.invoke(plan, { threadId: plan.workflowId });
        if (isFunctionalSuspended(result)) throw new Error('Unexpected Omega verify suspension');
        return result;
      } finally {
        invocation = undefined;
      }
    },
    close() {
      try {
        journal.close();
      } finally {
        store.close();
      }
    },
  };
}