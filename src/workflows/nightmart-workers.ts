import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  entrypoint,
  isFunctionalSuspended,
  SqliteOmegaDurableTaskJournalStore,
  task,
} from '@future-agi/omega-core';
import type { RepairTask, Reproduction, WorkerFailureCode } from '../contracts/worker-v1.js';
import {
  adaptRepairToV1,
  adaptReproductionToV1,
  assertFullCommitSha,
  buildNightMartRepairTask,
  DEFAULT_MAX_REPAIR_ATTEMPTS,
  makeOperationIdempotencyKey,
  redactSensitiveText,
  REQUIRED_VERIFICATION_CHECKS,
  validateNightMartReproductionResult,
  type NightMartRepairReceipt,
  type NightMartRepairTaskSpec,
} from '../contracts/nightmart-adapter.js';
import { readTargetGitRevision } from '../monitoring/nightmart-monitor.js';
import { processInstance, type RecoveryEvent } from '../store/history.js';
import { LocalStore, operationId } from '../store/local.js';
import type { OperationIdentity } from '../store/types.js';

export type BridgeExecutionMode = 'reproduce_only' | 'repair_dry_run' | 'live_repair';

export interface NightMartBridgePlan {
  readonly workflowId: string;
  readonly incidentId: string;
  readonly targetRepo: string;
  readonly repository: string;
  readonly attempt: number;
  readonly mode: BridgeExecutionMode;
  readonly expectedBaseSha: string | null;
  readonly tirionPromptFlag: string;
}

export interface ReproduceRunnerResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly resultPath: string;
  readonly detail: string;
}

export interface RepairRunnerResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly dryRun: boolean;
  readonly resultPath: string;
  readonly detail: string;
}

export interface NightMartBridgeOptions {
  readonly onStage?: (stage: string, detail: string) => void;
  readonly gitRevisionReader?: (repoPath: string) => string | null;
  readonly reproduceRunner?: (params: {
    readonly targetRepo: string;
    readonly incidentId: string;
    readonly idempotencyKey: string;
    readonly resultPath: string;
  }) => ReproduceRunnerResult;
  readonly repairRunner?: (params: {
    readonly targetRepo: string;
    readonly taskPath: string;
    readonly resultPath: string;
    readonly dryRun: boolean;
    readonly tirionPromptFlag: string;
  }) => RepairRunnerResult;
}

interface RawRepairWorkerResult {
  readonly incident_id?: unknown;
  readonly attempt?: unknown;
  readonly idempotency_key?: unknown;
  readonly branch?: unknown;
  readonly base_revision?: unknown;
  readonly candidate_revision?: unknown;
  readonly status?: unknown;
  readonly violations?: unknown;
  readonly patch_ref?: unknown;
  readonly log_ref?: unknown;
}

export interface BridgeOutcome {
  readonly workflow_id: string;
  readonly run_id: string;
  readonly incident_id: string;
  readonly mode: BridgeExecutionMode;
  readonly base_revision: string;
  readonly reproduction: Reproduction;
  readonly repair: RepairTask | null;
  readonly repair_dry_run_task: NightMartRepairTaskSpec | null;
  readonly stage:
    | 'reproduction_blocked'
    | 'reproduced_only'
    | 'repair_dry_run_ready'
    | 'candidate_ready'
    | 'repair_blocked_or_failed'
    | 'reconciliation_unresolved';
  readonly reason: string | null;
}

export function validateBridgePlan(plan: NightMartBridgePlan): void {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(plan.workflowId)) {
    throw new Error('NIGHTSHIFT_BRIDGE_INVALID: workflowId must use 1-80 letters, digits, underscores or hyphens');
  }
  if (!/^INC-[0-9A-Za-z_-]{1,32}$/.test(plan.incidentId)) {
    throw new Error('NIGHTSHIFT_BRIDGE_INVALID: incidentId must start with INC-');
  }
  if (!plan.targetRepo.trim()) {
    throw new Error('NIGHTSHIFT_BRIDGE_INVALID: targetRepo is required');
  }
  if (!plan.repository.trim()) {
    throw new Error('NIGHTSHIFT_BRIDGE_INVALID: repository is required');
  }
  if (!Number.isInteger(plan.attempt) || plan.attempt < 1 || plan.attempt > DEFAULT_MAX_REPAIR_ATTEMPTS) {
    throw new Error(`NIGHTSHIFT_BRIDGE_INVALID: attempt must be between 1 and ${DEFAULT_MAX_REPAIR_ATTEMPTS}`);
  }
  if (plan.expectedBaseSha !== null) {
    assertFullCommitSha(plan.expectedBaseSha, 'expectedBaseSha');
  }
  if (!['reproduce_only', 'repair_dry_run', 'live_repair'].includes(plan.mode)) {
    throw new Error('NIGHTSHIFT_BRIDGE_INVALID: mode must be reproduce_only, repair_dry_run, or live_repair');
  }
}

function defaultReproduceRunner(params: {
  readonly targetRepo: string;
  readonly incidentId: string;
  readonly idempotencyKey: string;
  readonly resultPath: string;
}): ReproduceRunnerResult {
  const script = join(params.targetRepo, 'scripts', 'reproduce.mjs');
  const proc = spawnSync(
    process.execPath,
    [script, '--incident-id', params.incidentId, '--idempotency-key', params.idempotencyKey],
    {
      cwd: params.targetRepo,
      encoding: 'utf8',
      timeout: 300_000,
      maxBuffer: 25 * 1024 * 1024,
    },
  );
  const rawDetail = `${proc.stdout || ''}\n${proc.stderr || ''}`.trim();
  return {
    ok: proc.status === 0,
    exitCode: proc.status ?? -1,
    resultPath: params.resultPath,
    detail: redactSensitiveText(rawDetail.slice(-500)),
  };
}

function defaultRepairRunner(params: {
  readonly targetRepo: string;
  readonly taskPath: string;
  readonly resultPath: string;
  readonly dryRun: boolean;
  readonly tirionPromptFlag: string;
}): RepairRunnerResult {
  const script = join(params.targetRepo, 'scripts', 'repair-worker.mjs');
  const cliArgs = [script, '--task', params.taskPath, '--tirion-flag', params.tirionPromptFlag];
  if (params.dryRun) cliArgs.push('--dry-run');
  const proc = spawnSync(process.execPath, cliArgs, {
    cwd: params.targetRepo,
    encoding: 'utf8',
    timeout: params.dryRun ? 60_000 : 660_000,
    maxBuffer: 25 * 1024 * 1024,
  });
  const rawDetail = `${proc.stdout || ''}\n${proc.stderr || ''}`.trim();
  return {
    ok: proc.status === 0,
    exitCode: proc.status ?? -1,
    dryRun: params.dryRun,
    resultPath: params.resultPath,
    detail: redactSensitiveText(rawDetail.slice(-500)),
  };
}

function readJsonIfExists(filePath: string): unknown | undefined {
  if (!existsSync(filePath)) return undefined;
  return JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
}

function mapRawRepairToReceipt(params: {
  readonly raw: RawRepairWorkerResult;
  readonly taskId: string;
  readonly runId: string;
  readonly incidentId: string;
  readonly attempt: number;
  readonly repository: string;
  readonly baseRevision: string;
  readonly idempotencyKey: string;
  readonly branch: string;
}): NightMartRepairReceipt {
  const raw = params.raw;
  const violations = Array.isArray(raw.violations) ? raw.violations.map(String) : [];
  const candidate = typeof raw.candidate_revision === 'string' && raw.candidate_revision.length === 40
    ? raw.candidate_revision
    : null;
  const evidenceRefs: string[] = [];
  if (typeof raw.patch_ref === 'string' && raw.patch_ref.trim()) evidenceRefs.push(raw.patch_ref.trim());
  if (typeof raw.log_ref === 'string' && raw.log_ref.trim()) evidenceRefs.push(raw.log_ref.trim());

  const ready =
    raw.idempotency_key === params.idempotencyKey &&
    raw.status === 'CANDIDATE_READY' &&
    candidate !== null &&
    violations.length === 0;

  const failureCode: WorkerFailureCode | null = ready
    ? null
    : violations.length > 0
      ? 'invalid_input'
      : raw.idempotency_key !== params.idempotencyKey
        ? 'invalid_input'
        : 'execution_error';

  return validateNightMartRepairReceiptSafe({
    task_id: params.taskId,
    incident_id: params.incidentId,
    run_id: params.runId,
    idempotency_key: params.idempotencyKey,
    attempt: params.attempt,
    repository: params.repository,
    base_revision: params.baseRevision,
    branch: typeof raw.branch === 'string' && raw.branch.trim() ? raw.branch.trim() : params.branch,
    status: ready ? 'candidate_ready' : 'failed',
    candidate_revision: ready ? candidate : null,
    pr_ref: null,
    failure_code: failureCode,
    evidence_refs: evidenceRefs,
  });
}

function validateNightMartRepairReceiptSafe(candidate: NightMartRepairReceipt): NightMartRepairReceipt {
  assertFullCommitSha(candidate.base_revision, 'base_revision');
  if (candidate.status === 'candidate_ready') {
    if (!candidate.candidate_revision) throw new Error('candidate_ready requires candidate_revision');
    assertFullCommitSha(candidate.candidate_revision, 'candidate_revision');
  }
  return candidate;
}

export async function openNightMartBridgeWorkflow(
  directory = 'runs/nightmart-bridge',
  options: NightMartBridgeOptions = {},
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

  const savePlan = task('bridge-plan', (plan: NightMartBridgePlan, baseSha: string) => ({ plan, baseSha }));

  const runReproduceStep = task(
    'bridge-reproduce',
    async (plan: NightMartBridgePlan, runId: string, baseSha: string) => {
      const targetRepo = resolve(plan.targetRepo);
      const identity: OperationIdentity = {
        run_id: runId,
        incident_id: plan.incidentId,
        step_id: 'nightmart-reproduce',
      };
      const reproId = operationId(identity);
      const idempotencyKey = makeOperationIdempotencyKey({
        run_id: runId,
        incident_id: plan.incidentId,
        step: 'reproduce',
        attempt: 1,
        commit_sha: baseSha,
      });
      const resultPath = join(targetRepo, 'artifacts', plan.incidentId, 'reproduction', 'result.json');
      const start = store.beginStep(identity, {
        started_at: new Date().toISOString(),
        input_ref: `nightmart-repro:${idempotencyKey}`,
      });

      if (start.disposition === 'completed') {
        const saved = store.readWorkerReceipt(identity) as Reproduction | undefined;
        if (!saved) throw new Error('Completed reproduction step is missing its persisted receipt');
        audit('completed_task_skipped', identity.step_id, idempotencyKey);
        return { receipt: saved, unresolvedReason: null as string | null, resultPath };
      }

      const pending = start.disposition === 'pending';
      if (pending) {
        audit('reconciliation_started', identity.step_id, idempotencyKey);
        const existingRaw = readJsonIfExists(resultPath);
        if (!existingRaw) {
          audit('reconciliation_unresolved', identity.step_id, 'reproduction_receipt_not_found');
          return {
            receipt: null as Reproduction | null,
            unresolvedReason: 'reproduction_receipt_not_found',
            resultPath,
          };
        }
        const cpRaw = readJsonIfExists(join(targetRepo, 'artifacts', 'checkpoints', `${plan.incidentId}.json`)) as
          | { reproduction_idempotency_key?: unknown }
          | undefined;
        if (cpRaw?.reproduction_idempotency_key !== idempotencyKey) {
          audit('reconciliation_unresolved', identity.step_id, 'reproduction_idempotency_mismatch');
          return {
            receipt: null as Reproduction | null,
            unresolvedReason: 'reproduction_idempotency_mismatch',
            resultPath,
          };
        }
        const validated = validateNightMartReproductionResult(existingRaw);
        const adapted = adaptReproductionToV1({
          result: validated,
          run_id: runId,
          reproduction_id: reproId,
          idempotency_key: reproId,
          repository: plan.repository,
        });
        store.completeWorkerStep(identity, adapted);
        audit('reconciliation_resolved', identity.step_id, idempotencyKey);
        return { receipt: adapted, unresolvedReason: null as string | null, resultPath };
      }

      options.onStage?.('reproduce', `${plan.incidentId} at ${baseSha.slice(0, 7)}`);
      const runner = options.reproduceRunner ?? defaultReproduceRunner;
      const runRes = runner({ targetRepo, incidentId: plan.incidentId, idempotencyKey, resultPath });
      const raw = readJsonIfExists(runRes.resultPath);
      if (!runRes.ok || !raw) {
        throw new Error(`NIGHTSHIFT_REPRO_FAILED: exit=${runRes.exitCode} ${runRes.detail}`);
      }
      const validated = validateNightMartReproductionResult(raw);
      if (validated.git_revision !== baseSha) {
        throw new Error(
          `NIGHTSHIFT_REPRO_SHA_MISMATCH: expected ${baseSha}, got ${validated.git_revision}`,
        );
      }
      const adapted = adaptReproductionToV1({
        result: validated,
        run_id: runId,
        reproduction_id: reproId,
        idempotency_key: reproId,
        repository: plan.repository,
      });
      store.completeWorkerStep(identity, adapted);
      return { receipt: adapted, unresolvedReason: null as string | null, resultPath };
    },
  );

  const runRepairStep = task(
    'bridge-repair',
    async (
      plan: NightMartBridgePlan,
      runId: string,
      baseSha: string,
      reproduction: Reproduction,
    ) => {
      const targetRepo = resolve(plan.targetRepo);
      const branch = `repair/${plan.incidentId}-attempt-${plan.attempt}`;
      const identity: OperationIdentity = {
        run_id: runId,
        incident_id: plan.incidentId,
        step_id: `nightmart-repair-attempt-${plan.attempt}`,
      };
      const taskId = operationId(identity);
      const taskSpec = buildNightMartRepairTask({
        incident_id: plan.incidentId,
        attempt: plan.attempt,
        run_id: runId,
        repository: plan.repository,
        base_revision: baseSha,
        failing_test_id: reproduction.test_id,
        reproduction_command: `node scripts/reproduce.mjs --incident-id ${plan.incidentId}`,
        control_result: reproduction.control_result === 'pass' ? 'passed' : 'failed',
        expected: reproduction.expected,
        actual: reproduction.actual ?? 'Checkout journey failed without message',
        request_ids: [],
        acceptance_criteria: [
          'Minimal fix strictly inside allowed_paths (backend/src/**, frontend/src/**)',
          'Do not modify checkout.ts simulation guardrail checks',
          'Independent verification (8 checks + fresh PR SonarCloud gate) runs after worker exit',
        ],
      });
      const resultPath = join(
        targetRepo,
        'artifacts',
        plan.incidentId,
        'repair',
        `attempt-${plan.attempt}`,
        'result.json',
      );
      const taskDir = join(resolve(directory), 'tasks', runId.replace(/[^a-zA-Z0-9_-]/g, '_'));
      mkdirSync(taskDir, { recursive: true });
      const taskPath = join(taskDir, `${plan.incidentId}-attempt-${plan.attempt}.task.json`);
      writeFileSync(taskPath, JSON.stringify(taskSpec, null, 2) + '\n', 'utf8');

      const runner = options.repairRunner ?? defaultRepairRunner;
      if (plan.mode === 'repair_dry_run') {
        options.onStage?.('repair_dry_run', `${plan.incidentId} attempt ${plan.attempt}`);
        const dryRes = runner({
          targetRepo,
          taskPath,
          resultPath,
          dryRun: true,
          tirionPromptFlag: plan.tirionPromptFlag,
        });
        if (!dryRes.ok) {
          throw new Error(`NIGHTSHIFT_REPAIR_DRY_RUN_FAILED: exit=${dryRes.exitCode} ${dryRes.detail}`);
        }
        return {
          receipt: null as RepairTask | null,
          dryRunTask: taskSpec,
          unresolvedReason: null as string | null,
        };
      }

      const start = store.beginStep(identity, {
        started_at: new Date().toISOString(),
        input_ref: `nightmart-repair:${taskSpec.idempotency_key}`,
      });
      if (start.disposition === 'completed') {
        const saved = store.readWorkerReceipt(identity) as RepairTask | undefined;
        if (!saved) throw new Error('Completed repair step is missing its persisted receipt');
        audit('completed_task_skipped', identity.step_id, taskSpec.idempotency_key);
        return { receipt: saved, dryRunTask: null as NightMartRepairTaskSpec | null, unresolvedReason: null as string | null };
      }

      const pending = start.disposition === 'pending';
      if (pending) {
        audit('reconciliation_started', identity.step_id, taskSpec.idempotency_key);
        const existing = readJsonIfExists(resultPath) as RawRepairWorkerResult | undefined;
        if (!existing || existing.idempotency_key !== taskSpec.idempotency_key) {
          audit('reconciliation_unresolved', identity.step_id, 'repair_receipt_not_found_or_mismatch');
          return {
            receipt: null as RepairTask | null,
            dryRunTask: null as NightMartRepairTaskSpec | null,
            unresolvedReason: 'repair_receipt_not_found_or_mismatch',
          };
        }
        const mapped = mapRawRepairToReceipt({
          raw: existing,
          taskId,
          runId,
          incidentId: plan.incidentId,
          attempt: plan.attempt,
          repository: plan.repository,
          baseRevision: baseSha,
          idempotencyKey: taskSpec.idempotency_key,
          branch,
        });
        const adapted = adaptRepairToV1({
          receipt: { ...mapped, idempotency_key: taskId },
          reproduction_ref: `artifacts/${plan.incidentId}/reproduction/result.json`,
          failure_summary: reproduction.actual ?? 'Checkout journey failed',
          constraints: ['Bounded repair inside allowed_paths', 'Never touch simulation guardrails'],
          acceptance_check_ids: [...REQUIRED_VERIFICATION_CHECKS],
          attempt_limit: DEFAULT_MAX_REPAIR_ATTEMPTS,
        });
        store.completeWorkerStep(identity, adapted);
        audit('reconciliation_resolved', identity.step_id, taskSpec.idempotency_key);
        return { receipt: adapted, dryRunTask: null as NightMartRepairTaskSpec | null, unresolvedReason: null as string | null };
      }

      options.onStage?.('repair', `${plan.incidentId} attempt ${plan.attempt} (branch ${branch})`);
      runner({
        targetRepo,
        taskPath,
        resultPath,
        dryRun: false,
        tirionPromptFlag: plan.tirionPromptFlag,
      });
      const raw = readJsonIfExists(resultPath) as RawRepairWorkerResult | undefined;
      if (!raw) {
        throw new Error('NIGHTSHIFT_REPAIR_NO_RECEIPT: repair-worker did not write result.json');
      }
      const mapped = mapRawRepairToReceipt({
        raw,
        taskId,
        runId,
        incidentId: plan.incidentId,
        attempt: plan.attempt,
        repository: plan.repository,
        baseRevision: baseSha,
        idempotencyKey: taskSpec.idempotency_key,
        branch,
      });
      const adapted = adaptRepairToV1({
        receipt: { ...mapped, idempotency_key: taskId },
        reproduction_ref: `artifacts/${plan.incidentId}/reproduction/result.json`,
        failure_summary: reproduction.actual ?? 'Checkout journey failed',
        constraints: ['Bounded repair inside allowed_paths', 'Never touch simulation guardrails'],
        acceptance_check_ids: [...REQUIRED_VERIFICATION_CHECKS],
        attempt_limit: DEFAULT_MAX_REPAIR_ATTEMPTS,
      });
      store.completeWorkerStep(identity, adapted);
      return { receipt: adapted, dryRunTask: null as NightMartRepairTaskSpec | null, unresolvedReason: null as string | null };
    },
  );

  const name = 'nightshift-nightmart-bridge-v1';
  const workflow = entrypoint({ name, journal }, async (requested: NightMartBridgePlan): Promise<BridgeOutcome> => {
    const readHead = options.gitRevisionReader ?? readTargetGitRevision;
    const headSha = readHead(resolve(requested.targetRepo));
    if (!headSha) {
      throw new Error(`NIGHTSHIFT_BRIDGE_GIT_ERROR: cannot read 40-char HEAD SHA for ${requested.targetRepo}`);
    }
    if (requested.expectedBaseSha && headSha !== requested.expectedBaseSha) {
      throw new Error(
        `NIGHTSHIFT_BRIDGE_SHA_MISMATCH: expected ${requested.expectedBaseSha}, target repo HEAD is ${headSha}`,
      );
    }
    const savedPlan = await savePlan(requested, headSha);
    if (!isDeepStrictEqual(savedPlan.plan, requested) || savedPlan.baseSha !== headSha) {
      throw new Error('NIGHTSHIFT_BRIDGE_RESUME_MISMATCH: resume requires identical plan and base SHA');
    }

    const runId = `${requested.workflowId}:1`;
    if (!store.readRun(runId)) store.startRun({ run_id: runId, started_at: new Date().toISOString(), collection_mode: 'authorized_collection' });

    const repro = await runReproduceStep(requested, runId, headSha);
    if (!repro.receipt) {
      return {
        workflow_id: requested.workflowId,
        run_id: runId,
        incident_id: requested.incidentId,
        mode: requested.mode,
        base_revision: headSha,
        reproduction: {
          schema_version: 1,
          run_id: runId,
          incident_id: requested.incidentId,
          idempotency_key: 'unresolved',
          evidence_refs: [],
          reproduction_id: 'unresolved',
          test_id: 'unresolved',
          cohort: { schema_version: 1, journey: 'checkout', region: null, device: null, os: null, browser: null, simulated: true },
          control_cohort: { schema_version: 1, journey: 'checkout', region: null, device: null, os: null, browser: null, simulated: true },
          expected: '',
          actual: null,
          revision: { repository: requested.repository, commit_sha: headSha },
          status: 'blocked',
          control_result: 'unknown',
          failure_code: 'execution_error',
        },
        repair: null,
        repair_dry_run_task: null,
        stage: 'reconciliation_unresolved',
        reason: repro.unresolvedReason,
      };
    }

    if (repro.receipt.status !== 'reproduced' || repro.receipt.control_result !== 'pass') {
      return {
        workflow_id: requested.workflowId,
        run_id: runId,
        incident_id: requested.incidentId,
        mode: requested.mode,
        base_revision: headSha,
        reproduction: repro.receipt,
        repair: null,
        repair_dry_run_task: null,
        stage: 'reproduction_blocked',
        reason: `status=${repro.receipt.status} control_result=${repro.receipt.control_result}`,
      };
    }

    if (requested.mode === 'reproduce_only') {
      return {
        workflow_id: requested.workflowId,
        run_id: runId,
        incident_id: requested.incidentId,
        mode: requested.mode,
        base_revision: headSha,
        reproduction: repro.receipt,
        repair: null,
        repair_dry_run_task: null,
        stage: 'reproduced_only',
        reason: null,
      };
    }

    const rep = await runRepairStep(requested, runId, headSha, repro.receipt);
    if (rep.dryRunTask) {
      return {
        workflow_id: requested.workflowId,
        run_id: runId,
        incident_id: requested.incidentId,
        mode: requested.mode,
        base_revision: headSha,
        reproduction: repro.receipt,
        repair: null,
        repair_dry_run_task: rep.dryRunTask,
        stage: 'repair_dry_run_ready',
        reason: null,
      };
    }
    if (!rep.receipt) {
      return {
        workflow_id: requested.workflowId,
        run_id: runId,
        incident_id: requested.incidentId,
        mode: requested.mode,
        base_revision: headSha,
        reproduction: repro.receipt,
        repair: null,
        repair_dry_run_task: null,
        stage: 'reconciliation_unresolved',
        reason: rep.unresolvedReason,
      };
    }

    return {
      workflow_id: requested.workflowId,
      run_id: runId,
      incident_id: requested.incidentId,
      mode: requested.mode,
      base_revision: headSha,
      reproduction: repro.receipt,
      repair: rep.receipt,
      repair_dry_run_task: null,
      stage: rep.receipt.status === 'candidate_ready' ? 'candidate_ready' : 'repair_blocked_or_failed',
      reason: rep.receipt.failure_code,
    };
  });

  return {
    async run(plan: NightMartBridgePlan): Promise<BridgeOutcome> {
      validateBridgePlan(plan);
      if (invocation) throw new Error('NightMart bridge workflow is already running on this handle');
      const previous = store.lastInvocation(plan.workflowId);
      invocation = { thread: plan.workflowId, id: randomUUID() };
      try {
        audit('invocation_started');
        if (previous && previous.process_instance !== processInstance) {
          audit('process_restart', undefined, `Previous bridge invocation ran in process ${previous.pid}`);
        }
        if (previous) audit('resume_started');
        const result = await workflow.invoke(plan, { threadId: plan.workflowId });
        if (isFunctionalSuspended(result)) throw new Error('Unexpected Omega bridge suspension');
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