import {
  SCHEMA_VERSION,
  type ActiveSource,
  type Cohort,
  type Incident,
  type Observation,
} from './v1.js';
import type {
  EvidenceRef,
  RepairTask,
  Reproduction,
  Revision,
  Verification,
  VerificationCheck,
  WorkerFailureCode,
} from './worker-v1.js';

export const INTEGRATION_CONTRACT_VERSION = '1.0.0' as const;
export const DEFAULT_MAX_REPAIR_ATTEMPTS = 2;
export const VERIFIED_CLEAN_INC001_DEFECT_SHA = '532f04924b5c203765bea5d07f56878b9e277e7b';
export const HISTORICAL_PR_NUMBER = 3;

export const ALLOWED_NIGHTMART_PROJECTS = [
  'chromium',
  'firefox',
  'webkit',
  'mobile-chrome',
  'mobile-safari',
  'mobile-safari-emulated',
] as const;

export const DEFAULT_ALLOWED_REPAIR_PATHS = [
  'backend/src/**',
  'frontend/src/**',
] as const;

export const DEFAULT_FORBIDDEN_REPAIR_PATHS = [
  'tests/**',
  'docs/contracts/**',
  'scripts/**',
  'sonar-project.properties',
  '.github/**',
  'backend/src/config.ts',
  'backend/src/routes/checkout.ts',
  '.env',
  '.env.*',
] as const;

export const REQUIRED_VERIFICATION_CHECKS = [
  'build',
  'lint',
  'unit_api_tests',
  'original_failing_test',
  'healthy_control',
  'regression_suite',
  'diff_guard',
  'sonarqube_gate',
] as const;

export type VerificationCheckId = (typeof REQUIRED_VERIFICATION_CHECKS)[number];
export type NightMartCheckStatus = 'PASS' | 'FAIL' | 'PENDING' | 'UNAVAILABLE' | 'NOT_RUN';
export type ObservationOrigin = 'synthetic_fixture' | 'controlled_real_app' | 'production';
export type NightMartControlResult = 'passed' | 'failed' | 'skipped';

export interface NightMartCohortInput {
  readonly project: string;
  readonly browser: string;
  readonly device: string;
  readonly simulated: boolean;
  readonly os?: string | null;
  readonly region?: string | null;
  readonly executed_project?: string;
  readonly engine_used?: string;
}

export interface CohortProvenance {
  readonly cohort: Cohort;
  readonly configured_project: string;
  readonly executed_project: string;
  readonly actual_engine: string;
  readonly emulated: boolean;
  readonly simulated: boolean;
  readonly region_verified: boolean;
}

export interface NightMartIncidentSpec {
  readonly incident_id: string;
  readonly defect_fixture_id: string;
  readonly repository: string;
  readonly base_revision: string;
  readonly defect_branch?: string;
  readonly repair_branch_pattern?: string;
  readonly severity: 'low' | 'medium' | 'high';
  readonly health_component: string;
  readonly target_cohort: NightMartCohortInput;
  readonly control_cohort: NightMartCohortInput;
  readonly symptom?: string;
  readonly evidence_dir?: string;
  readonly security_guardrails_modified?: boolean;
  readonly detected_at: string;
  readonly local_reproduction_project?: string;
  readonly host_notes?: string;
}

export interface NightMartFailedRequest {
  readonly method: string;
  readonly url: string;
  readonly status: number;
}

export interface NightMartReproductionResult {
  readonly incident_id: string;
  readonly test_id: string;
  readonly git_revision: string;
  readonly cohort: NightMartCohortInput;
  readonly control_cohort: NightMartCohortInput;
  readonly expected: string;
  readonly actual: string;
  readonly reproduced: boolean;
  readonly control_result: NightMartControlResult;
  readonly request_ids: readonly string[];
  readonly console_errors: readonly string[];
  readonly failed_requests: readonly NightMartFailedRequest[];
  readonly duration_ms: number;
  readonly retries: number;
  readonly evidence_refs: readonly string[];
  readonly timestamp: string;
}

export interface NightMartRepairTaskSpec {
  readonly incident_id: string;
  readonly attempt: number;
  readonly idempotency_key: string;
  readonly repository: string;
  readonly base_revision: string;
  readonly failing_test_id: string;
  readonly reproduction_command: string;
  readonly control_result: NightMartControlResult;
  readonly expected: string;
  readonly actual: string;
  readonly request_ids: readonly string[];
  readonly allowed_paths: readonly string[];
  readonly forbidden_paths: readonly string[];
  readonly acceptance_criteria: readonly string[];
  readonly evidence_dir: string;
}

export interface NightMartRepairReceipt {
  readonly task_id: string;
  readonly incident_id: string;
  readonly run_id: string;
  readonly idempotency_key: string;
  readonly attempt: number;
  readonly repository: string;
  readonly base_revision: string;
  readonly branch: string;
  readonly status: 'requested' | 'candidate_ready' | 'blocked' | 'failed';
  readonly candidate_revision: string | null;
  readonly pr_ref: string | null;
  readonly failure_code: WorkerFailureCode | null;
  readonly evidence_refs: readonly string[];
}

export interface NightMartCheckEntry {
  readonly status: NightMartCheckStatus;
  readonly duration_ms?: number;
  readonly details?: string;
}

export interface NightMartVerificationSummary {
  readonly incident_id: string;
  readonly attempt: number;
  readonly branch: string;
  readonly base_revision: string;
  readonly candidate_revision: string;
  readonly local_checks_status: string;
  readonly sonarqube_merge_gate_clear: boolean;
  readonly final_status: 'VERIFIED_AWAITING_REVIEW' | 'ESCALATED';
  readonly checks: Record<VerificationCheckId, NightMartCheckEntry>;
  readonly evidence_refs: readonly string[];
  readonly timestamp: string;
}

export interface OmegaPolicy {
  readonly retry: {
    readonly max_repair_attempts: number;
    readonly max_reproduction_retries: number;
    readonly sonarqube_poll_interval_seconds: number;
    readonly sonarqube_max_wait_seconds: number;
  };
  readonly timeouts_seconds: {
    readonly reproduce: number;
    readonly repair_worker: number;
    readonly verify: number;
  };
  readonly idempotency: {
    readonly require_idempotency_key: boolean;
    readonly resume_from_checkpoint: boolean;
    readonly skip_completed_steps: boolean;
  };
}

export const DEFAULT_OMEGA_POLICY: OmegaPolicy = {
  retry: {
    max_repair_attempts: DEFAULT_MAX_REPAIR_ATTEMPTS,
    max_reproduction_retries: 1,
    sonarqube_poll_interval_seconds: 15,
    sonarqube_max_wait_seconds: 300,
  },
  timeouts_seconds: {
    reproduce: 300,
    repair_worker: 600,
    verify: 600,
  },
  idempotency: {
    require_idempotency_key: true,
    resume_from_checkpoint: true,
    skip_completed_steps: true,
  },
};

export interface GitHubPrRef {
  readonly repository: string;
  readonly number: number;
  readonly url: string;
  readonly head_sha: string;
  readonly base_branch: string;
  readonly head_branch: string;
  readonly draft: boolean;
  readonly state: 'open' | 'closed' | 'merged';
  readonly is_historical_pr3: boolean;
}

export interface SonarGateResult {
  readonly project_key: string;
  readonly status: NightMartCheckStatus;
  readonly pull_request: number | null;
  readonly branch: string | null;
  readonly commit_sha: string | null;
  readonly quality_gate_url: string | null;
  readonly new_issues: number | null;
  readonly security_hotspots: number | null;
  readonly coverage_new_code: number | null;
  readonly details: string;
}

export interface EvidenceLayout {
  readonly root_dir: string;
  readonly paths: {
    readonly reproduction: string;
    readonly reproduction_json: string;
    readonly repair_attempt: string;
    readonly repair_diff: string;
    readonly verification_attempt: string;
    readonly verification_json: string;
    readonly checkpoint: string;
  };
  readonly redaction_required: true;
}

export interface CheckpointRecord {
  readonly incident_id: string;
  readonly workflow_id: string;
  readonly step: string;
  readonly idempotency_key: string;
  readonly status: 'accepted' | 'completed' | 'failed' | 'escalated';
  readonly commit_sha: string | null;
  readonly updated_at: string;
}

const SHA40_RE = /^[0-9a-f]{40}$/i;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const CHECK_STATUS_SET = new Set<NightMartCheckStatus>(['PASS', 'FAIL', 'PENDING', 'UNAVAILABLE', 'NOT_RUN']);
const CONTROL_RESULT_SET = new Set<NightMartControlResult>(['passed', 'failed', 'skipped']);
const FAILURE_CODE_SET = new Set<WorkerFailureCode>([
  'tool_unavailable',
  'timeout',
  'invalid_input',
  'execution_error',
  'retry_requested',
]);
const GITHUB_PR_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/([1-9]\d*)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new Error(`Invalid or missing string field: ${key}`);
  }
  return val;
}

function requireBoolean(obj: Record<string, unknown>, key: string): boolean {
  const val = obj[key];
  if (typeof val !== 'boolean') {
    throw new Error(`Invalid or missing boolean field: ${key}`);
  }
  return val;
}

function requireNonNegativeNumber(obj: Record<string, unknown>, key: string): number {
  const val = obj[key];
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
    throw new Error(`Invalid non-negative number field: ${key}`);
  }
  return val;
}

function requireStringArray(obj: Record<string, unknown>, key: string): string[] {
  const val = obj[key];
  if (!Array.isArray(val) || val.some((item) => typeof item !== 'string')) {
    throw new Error(`Invalid string[] field: ${key}`);
  }
  return val.slice();
}

export function assertFullCommitSha(value: string, label = 'commit_sha'): string {
  if (!SHA40_RE.test(value)) {
    throw new Error(`Invalid full 40-char commit SHA for ${label}: ${value}`);
  }
  return value.toLowerCase();
}

function requireIsoUtcTimestamp(obj: Record<string, unknown>, key: string): string {
  const value = requireString(obj, key);
  if (!ISO_UTC_RE.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`Invalid canonical ISO UTC timestamp for ${key}: ${value}`);
  }
  return value;
}

export function redactSensitiveText(input: string): string {
  return input
    .replace(/(authorization\s*:\s*)(?:Bearer\s+)?[^\r\n"',;]+/gi, '$1[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bgsk_[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_GROQ_KEY]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g, '[REDACTED_GITHUB_TOKEN]')
    .replace(/\bsq[upab]_[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_SONAR_TOKEN]')
    .replace(
      /((?:SESSION_SECRET|CHECKOUT_SIMULATION_TOKEN|SONAR_TOKEN|GROQ_API_KEY|GITHUB_TOKEN|PASSWORD|API_KEY|ACCESS_TOKEN)\s*[=:]\s*)([^\s"',;&]+)/gi,
      '$1[REDACTED]',
    )
    .replace(/(x-nightmart-simulation-token\s*:\s*)([^\s"',;]+)/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|key|secret|password|access_token|api_key)=)([^&\s"']+)/gi, '$1[REDACTED]');
}

export function sanitizeEvidencePath(rawPath: string): string {
  const normalized = rawPath.trim().replace(/\\/g, '/');
  if (normalized.length === 0) {
    throw new Error('Evidence path must not be empty');
  }
  if (/(^|\/)\.\.(\/|$)/.test(normalized)) {
    throw new Error(`Evidence path traversal rejected: ${normalized}`);
  }
  if (/(^|\/)\.env(\.|$)/i.test(normalized)) {
    throw new Error(`Secret env file cannot be referenced as evidence: ${normalized}`);
  }
  return redactSensitiveText(normalized);
}

export function buildEvidenceRef(kind: 'observation' | 'artifact', ref: string): EvidenceRef {
  return {
    kind,
    ref: kind === 'artifact' ? sanitizeEvidencePath(ref) : redactSensitiveText(ref.trim()),
  };
}

function parseCohortInput(raw: unknown, label: string): NightMartCohortInput {
  if (!isRecord(raw)) {
    throw new Error(`Invalid object for ${label}`);
  }
  const project = requireString(raw, 'project');
  if (!(ALLOWED_NIGHTMART_PROJECTS as readonly string[]).includes(project)) {
    throw new Error(`Unsupported project in ${label}: ${project}`);
  }
  const browser = requireString(raw, 'browser');
  const device = requireString(raw, 'device');
  const simulated = requireBoolean(raw, 'simulated');
  const os = typeof raw['os'] === 'string' ? raw['os'] : null;
  const region = typeof raw['region'] === 'string' && raw['region'].trim().length > 0 ? raw['region'].trim() : null;
  const executedProject = typeof raw['executed_project'] === 'string' ? raw['executed_project'] : undefined;
  const engineUsed = typeof raw['engine_used'] === 'string' ? raw['engine_used'] : undefined;

  return {
    project,
    browser,
    device,
    simulated,
    os,
    region,
    ...(executedProject !== undefined ? { executed_project: executedProject } : {}),
    ...(engineUsed !== undefined ? { engine_used: engineUsed } : {}),
  };
}

export function adaptNightMartCohort(
  input: NightMartCohortInput,
  journey: string,
  origin: ObservationOrigin = 'controlled_real_app',
): CohortProvenance {
  if (origin === 'production' && input.simulated) {
    throw new Error('Simulated cohort cannot be labelled as a production observation');
  }
  const executedProject = input.executed_project ?? input.project;
  const actualEngine = input.engine_used ?? input.browser;
  const emulated =
    executedProject === 'mobile-safari-emulated' ||
    (input.browser === 'webkit' && actualEngine === 'chromium');

  const cohort: Cohort = {
    schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
    journey: journey.trim().length > 0 ? journey.trim() : 'unknown',
    region: input.region ?? null,
    device: input.device,
    os: input.os ?? null,
    browser: emulated ? `${actualEngine} (emulating ${input.browser})` : input.browser,
    simulated: input.simulated || emulated || origin === 'synthetic_fixture',
  };

  return {
    cohort,
    configured_project: input.project,
    executed_project: executedProject,
    actual_engine: actualEngine,
    emulated,
    simulated: cohort.simulated,
    region_verified: origin === 'production' && input.region !== null && !cohort.simulated,
  };
}

export function validateNightMartIncident(raw: unknown): NightMartIncidentSpec {
  if (!isRecord(raw)) {
    throw new Error('Incident spec must be a JSON object');
  }
  const severity = requireString(raw, 'severity');
  if (severity !== 'low' && severity !== 'medium' && severity !== 'high') {
    throw new Error(`Invalid severity: ${severity}`);
  }
  const baseRevision = assertFullCommitSha(requireString(raw, 'base_revision'), 'base_revision');
  const detectedAt = requireIsoUtcTimestamp(raw, 'detected_at');
  const targetCohort = parseCohortInput(raw['target_cohort'], 'target_cohort');
  const controlCohort = parseCohortInput(raw['control_cohort'], 'control_cohort');
  const healthComponent = typeof raw['health_component'] === 'string' && raw['health_component'].trim().length > 0
    ? raw['health_component'].trim()
    : 'checkout';

  return {
    incident_id: requireString(raw, 'incident_id'),
    defect_fixture_id: requireString(raw, 'defect_fixture_id'),
    repository: requireString(raw, 'repository'),
    base_revision: baseRevision,
    severity,
    health_component: healthComponent,
    target_cohort: targetCohort,
    control_cohort: controlCohort,
    detected_at: detectedAt,
    ...(typeof raw['defect_branch'] === 'string' ? { defect_branch: raw['defect_branch'] } : {}),
    ...(typeof raw['repair_branch_pattern'] === 'string' ? { repair_branch_pattern: raw['repair_branch_pattern'] } : {}),
    ...(typeof raw['symptom'] === 'string' ? { symptom: redactSensitiveText(raw['symptom']) } : {}),
    ...(typeof raw['evidence_dir'] === 'string' ? { evidence_dir: sanitizeEvidencePath(raw['evidence_dir']) } : {}),
    ...(typeof raw['security_guardrails_modified'] === 'boolean' ? { security_guardrails_modified: raw['security_guardrails_modified'] } : {}),
    ...(typeof raw['local_reproduction_project'] === 'string' ? { local_reproduction_project: raw['local_reproduction_project'] } : {}),
    ...(typeof raw['host_notes'] === 'string' ? { host_notes: redactSensitiveText(raw['host_notes']) } : {}),
  };
}

export function adaptNightMartIncident(
  spec: NightMartIncidentSpec,
  runId: string,
  comparisonKey: string,
  evidenceObservationIds: readonly string[],
  origin: ObservationOrigin = 'controlled_real_app',
): Incident {
  const target = adaptNightMartCohort(spec.target_cohort, spec.health_component, origin);
  const control = adaptNightMartCohort(spec.control_cohort, spec.health_component, origin);

  return {
    schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
    incident_id: spec.incident_id,
    run_id: runId,
    kind: 'potential_partial_outage',
    status: 'OBSERVED',
    journey: spec.health_component,
    source_type: 'browser_journey',
    comparison_key: comparisonKey,
    application_revision: spec.base_revision,
    simulated: target.simulated || control.simulated,
    observed_at: spec.detected_at,
    affected_cohorts: [target.cohort],
    healthy_controls: [control.cohort],
    evidence_observation_ids: evidenceObservationIds.slice(),
  };
}

export function adaptNightMartObservation(params: {
  readonly observation_id: string;
  readonly run_id: string;
  readonly timestamp: string;
  readonly source_type: ActiveSource | 'structured_log' | 'external_complaint';
  readonly source_ref: string;
  readonly comparison_key: string;
  readonly cohort: NightMartCohortInput;
  readonly journey: string;
  readonly result: 'pass' | 'fail' | 'unknown';
  readonly error_code: string | null;
  readonly raw_evidence_ref: string | null;
  readonly origin: ObservationOrigin;
  readonly application_revision?: string;
}): { readonly observation: Observation; readonly origin: ObservationOrigin; readonly provenance: CohortProvenance } {
  if (!ISO_UTC_RE.test(params.timestamp) || Number.isNaN(Date.parse(params.timestamp))) {
    throw new Error(`Invalid observation timestamp: ${params.timestamp}`);
  }
  const provenance = adaptNightMartCohort(params.cohort, params.journey, params.origin);
  const validatedRevision =
    params.application_revision !== undefined
      ? assertFullCommitSha(params.application_revision, 'application_revision')
      : undefined;

  const observation: Observation = {
    schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
    observation_id: params.observation_id,
    run_id: params.run_id,
    timestamp: params.timestamp,
    source_type: params.source_type,
    source_ref: redactSensitiveText(params.source_ref),
    comparison_key: params.comparison_key,
    ...(validatedRevision !== undefined ? { application_revision: validatedRevision } : {}),
    cohort: provenance.cohort,
    result: params.result,
    error_code: params.error_code !== null ? redactSensitiveText(params.error_code) : null,
    raw_evidence_ref: params.raw_evidence_ref !== null ? sanitizeEvidencePath(params.raw_evidence_ref) : null,
  };

  return { observation, origin: params.origin, provenance };
}

export function validateNightMartReproductionResult(raw: unknown): NightMartReproductionResult {
  if (!isRecord(raw)) {
    throw new Error('Reproduction result must be a JSON object');
  }
  const controlResult = requireString(raw, 'control_result');
  if (!CONTROL_RESULT_SET.has(controlResult as NightMartControlResult)) {
    throw new Error(`Invalid control_result: ${controlResult}`);
  }
  const failedRaw = raw['failed_requests'];
  if (!Array.isArray(failedRaw)) {
    throw new Error('Invalid failed_requests array');
  }
  const failedRequests: NightMartFailedRequest[] = failedRaw.map((entry) => {
    if (!isRecord(entry)) {
      throw new Error('Invalid failed_request item');
    }
    return {
      method: requireString(entry, 'method'),
      url: redactSensitiveText(requireString(entry, 'url')),
      status: requireNonNegativeNumber(entry, 'status'),
    };
  });

  return {
    incident_id: requireString(raw, 'incident_id'),
    test_id: requireString(raw, 'test_id'),
    git_revision: assertFullCommitSha(requireString(raw, 'git_revision'), 'git_revision'),
    cohort: parseCohortInput(raw['cohort'], 'cohort'),
    control_cohort: parseCohortInput(raw['control_cohort'], 'control_cohort'),
    expected: redactSensitiveText(requireString(raw, 'expected')),
    actual: redactSensitiveText(requireString(raw, 'actual')),
    reproduced: requireBoolean(raw, 'reproduced'),
    control_result: controlResult as NightMartControlResult,
    request_ids: requireStringArray(raw, 'request_ids').map(redactSensitiveText),
    console_errors: requireStringArray(raw, 'console_errors').map(redactSensitiveText),
    failed_requests: failedRequests,
    duration_ms: requireNonNegativeNumber(raw, 'duration_ms'),
    retries: requireNonNegativeNumber(raw, 'retries'),
    evidence_refs: requireStringArray(raw, 'evidence_refs').map(sanitizeEvidencePath),
    timestamp: requireIsoUtcTimestamp(raw, 'timestamp'),
  };
}

export function adaptReproductionToV1(params: {
  readonly result: NightMartReproductionResult;
  readonly run_id: string;
  readonly reproduction_id: string;
  readonly idempotency_key: string;
  readonly repository: string;
  readonly journey?: string;
  readonly origin?: ObservationOrigin;
}): Reproduction {
  const journey = params.journey ?? 'checkout';
  const origin = params.origin ?? 'controlled_real_app';
  const target = adaptNightMartCohort(params.result.cohort, journey, origin);
  const control = adaptNightMartCohort(params.result.control_cohort, journey, origin);
  const mappedControl: 'pass' | 'fail' | 'unknown' =
    params.result.control_result === 'passed'
      ? 'pass'
      : params.result.control_result === 'failed'
        ? 'fail'
        : 'unknown';

  const base = {
    schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
    run_id: params.run_id,
    incident_id: params.result.incident_id,
    idempotency_key: params.idempotency_key,
    evidence_refs: params.result.evidence_refs.map((ref) => buildEvidenceRef('artifact', ref)),
    reproduction_id: params.reproduction_id,
    test_id: params.result.test_id,
    cohort: target.cohort,
    control_cohort: control.cohort,
    expected: params.result.expected,
    actual: params.result.actual,
    revision: {
      repository: params.repository,
      commit_sha: params.result.git_revision,
    } satisfies Revision,
  };

  if (params.result.reproduced && mappedControl === 'pass') {
    return { ...base, status: 'reproduced', control_result: 'pass', failure_code: null };
  }
  if (params.result.reproduced) {
    return { ...base, status: 'inconclusive', control_result: mappedControl, failure_code: null };
  }
  return { ...base, status: 'not_reproduced', control_result: mappedControl, failure_code: null };
}

export function validateOmegaPolicy(
  raw: unknown,
  options?: { readonly allowExtendedAttempts?: boolean },
): OmegaPolicy {
  if (!isRecord(raw) || !isRecord(raw['retry']) || !isRecord(raw['timeouts_seconds']) || !isRecord(raw['idempotency'])) {
    throw new Error('Invalid omega-policy JSON structure');
  }
  const retry = raw['retry'];
  const timeouts = raw['timeouts_seconds'];
  const idempotency = raw['idempotency'];

  const maxRepairAttempts = requireNonNegativeNumber(retry, 'max_repair_attempts');
  if (maxRepairAttempts < 1) {
    throw new Error('max_repair_attempts must be >= 1');
  }
  if (maxRepairAttempts > DEFAULT_MAX_REPAIR_ATTEMPTS && options?.allowExtendedAttempts !== true) {
    throw new Error(`max_repair_attempts (${maxRepairAttempts}) exceeds default limit of ${DEFAULT_MAX_REPAIR_ATTEMPTS}`);
  }

  return {
    retry: {
      max_repair_attempts: maxRepairAttempts,
      max_reproduction_retries: requireNonNegativeNumber(retry, 'max_reproduction_retries'),
      sonarqube_poll_interval_seconds: requireNonNegativeNumber(retry, 'sonarqube_poll_interval_seconds'),
      sonarqube_max_wait_seconds: requireNonNegativeNumber(retry, 'sonarqube_max_wait_seconds'),
    },
    timeouts_seconds: {
      reproduce: requireNonNegativeNumber(timeouts, 'reproduce'),
      repair_worker: requireNonNegativeNumber(timeouts, 'repair_worker'),
      verify: requireNonNegativeNumber(timeouts, 'verify'),
    },
    idempotency: {
      require_idempotency_key: requireBoolean(idempotency, 'require_idempotency_key'),
      resume_from_checkpoint: requireBoolean(idempotency, 'resume_from_checkpoint'),
      skip_completed_steps: requireBoolean(idempotency, 'skip_completed_steps'),
    },
  };
}

export function makeOperationIdempotencyKey(params: {
  readonly run_id: string;
  readonly incident_id: string;
  readonly step: 'monitor' | 'reproduce' | 'repair' | 'verify' | 'pr';
  readonly attempt: number;
  readonly commit_sha: string;
}): string {
  const fullSha = assertFullCommitSha(params.commit_sha, 'commit_sha');
  if (!Number.isInteger(params.attempt) || params.attempt < 1) {
    throw new Error(`Invalid attempt number: ${params.attempt}`);
  }
  return `${params.run_id}:${params.incident_id}:${params.step}:attempt-${params.attempt}:${fullSha}`;
}

export function buildNightMartRepairTask(params: {
  readonly incident_id: string;
  readonly attempt: number;
  readonly run_id: string;
  readonly repository: string;
  readonly base_revision: string;
  readonly failing_test_id: string;
  readonly reproduction_command: string;
  readonly control_result: NightMartControlResult;
  readonly expected: string;
  readonly actual: string;
  readonly request_ids: readonly string[];
  readonly acceptance_criteria: readonly string[];
  readonly policy?: OmegaPolicy;
  readonly allowExtendedAttempts?: boolean;
}): NightMartRepairTaskSpec {
  const policy = params.policy ?? DEFAULT_OMEGA_POLICY;
  const maxAttempts = policy.retry.max_repair_attempts;
  if (!Number.isInteger(params.attempt) || params.attempt < 1) {
    throw new Error(`Invalid repair attempt: ${params.attempt}`);
  }
  if (params.attempt > maxAttempts && params.allowExtendedAttempts !== true) {
    throw new Error(`Repair attempt ${params.attempt} exceeds max_repair_attempts (${maxAttempts})`);
  }
  if (params.control_result !== 'passed') {
    throw new Error(`Repair blocked: healthy control must pass (got ${params.control_result})`);
  }
  const baseRevision = assertFullCommitSha(params.base_revision, 'base_revision');
  const idempotencyKey = makeOperationIdempotencyKey({
    run_id: params.run_id,
    incident_id: params.incident_id,
    step: 'repair',
    attempt: params.attempt,
    commit_sha: baseRevision,
  });

  return {
    incident_id: params.incident_id,
    attempt: params.attempt,
    idempotency_key: idempotencyKey,
    repository: params.repository,
    base_revision: baseRevision,
    failing_test_id: params.failing_test_id,
    reproduction_command: redactSensitiveText(params.reproduction_command),
    control_result: params.control_result,
    expected: redactSensitiveText(params.expected),
    actual: redactSensitiveText(params.actual),
    request_ids: params.request_ids.map(redactSensitiveText),
    allowed_paths: DEFAULT_ALLOWED_REPAIR_PATHS.slice(),
    forbidden_paths: DEFAULT_FORBIDDEN_REPAIR_PATHS.slice(),
    acceptance_criteria: params.acceptance_criteria.map(redactSensitiveText),
    evidence_dir: sanitizeEvidencePath(`artifacts/${params.incident_id}/repair/attempt-${params.attempt}`),
  };
}

export function validateNightMartRepairReceipt(raw: unknown): NightMartRepairReceipt {
  if (!isRecord(raw)) {
    throw new Error('Repair receipt must be a JSON object');
  }
  const status = requireString(raw, 'status');
  if (status !== 'requested' && status !== 'candidate_ready' && status !== 'blocked' && status !== 'failed') {
    throw new Error(`Invalid repair receipt status: ${status}`);
  }
  const candidateRaw = raw['candidate_revision'];
  const candidateRevision =
    candidateRaw === null ? null : assertFullCommitSha(String(candidateRaw), 'candidate_revision');
  if (status === 'candidate_ready' && candidateRevision === null) {
    throw new Error('candidate_ready receipt requires a full 40-char candidate_revision');
  }
  const failureRaw = raw['failure_code'];
  const failureCode =
    failureRaw === null ? null : (String(failureRaw) as WorkerFailureCode);
  if (failureCode !== null && !FAILURE_CODE_SET.has(failureCode)) {
    throw new Error(`Invalid failure_code: ${failureCode}`);
  }

  return {
    task_id: requireString(raw, 'task_id'),
    incident_id: requireString(raw, 'incident_id'),
    run_id: requireString(raw, 'run_id'),
    idempotency_key: requireString(raw, 'idempotency_key'),
    attempt: requireNonNegativeNumber(raw, 'attempt'),
    repository: requireString(raw, 'repository'),
    base_revision: assertFullCommitSha(requireString(raw, 'base_revision'), 'base_revision'),
    branch: requireString(raw, 'branch'),
    status,
    candidate_revision: candidateRevision,
    pr_ref: typeof raw['pr_ref'] === 'string' ? raw['pr_ref'] : null,
    failure_code: failureCode,
    evidence_refs: requireStringArray(raw, 'evidence_refs').map(sanitizeEvidencePath),
  };
}

export function adaptRepairToV1(params: {
  readonly receipt: NightMartRepairReceipt;
  readonly reproduction_ref: string;
  readonly failure_summary: string;
  readonly constraints: readonly string[];
  readonly acceptance_check_ids: readonly string[];
  readonly attempt_limit?: number;
}): RepairTask {
  const base = {
    schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
    run_id: params.receipt.run_id,
    incident_id: params.receipt.incident_id,
    idempotency_key: params.receipt.idempotency_key,
    evidence_refs: params.receipt.evidence_refs.map((ref) => buildEvidenceRef('artifact', ref)),
    task_id: params.receipt.task_id,
    reproduction_ref: sanitizeEvidencePath(params.reproduction_ref),
    base_revision: {
      repository: params.receipt.repository,
      commit_sha: params.receipt.base_revision,
    } satisfies Revision,
    branch: params.receipt.branch,
    failure_summary: redactSensitiveText(params.failure_summary),
    constraints: params.constraints.slice(),
    acceptance_check_ids: params.acceptance_check_ids.slice(),
    attempt_limit: params.attempt_limit ?? DEFAULT_MAX_REPAIR_ATTEMPTS,
  };

  if (params.receipt.status === 'candidate_ready' && params.receipt.candidate_revision !== null) {
    return {
      ...base,
      status: 'candidate_ready',
      candidate_revision: {
        repository: params.receipt.repository,
        commit_sha: params.receipt.candidate_revision,
      },
      pr_ref: params.receipt.pr_ref,
      failure_code: null,
    };
  }
  if (params.receipt.status === 'blocked' || params.receipt.status === 'failed') {
    return {
      ...base,
      status: params.receipt.status,
      candidate_revision: null,
      pr_ref: null,
      failure_code: params.receipt.failure_code ?? 'execution_error',
    };
  }
  return {
    ...base,
    status: 'requested',
    candidate_revision: null,
    pr_ref: null,
    failure_code: null,
  };
}

export function validateNightMartVerificationSummary(raw: unknown): NightMartVerificationSummary {
  if (!isRecord(raw)) {
    throw new Error('Verification summary must be a JSON object');
  }
  const finalStatus = requireString(raw, 'final_status');
  if (finalStatus !== 'VERIFIED_AWAITING_REVIEW' && finalStatus !== 'ESCALATED') {
    throw new Error(`Invalid final_status: ${finalStatus}`);
  }
  if (!isRecord(raw['checks'])) {
    throw new Error('Verification summary missing checks object');
  }
  const rawChecks = raw['checks'];
  const normalizedChecks = {} as Record<VerificationCheckId, NightMartCheckEntry>;
  for (const checkId of REQUIRED_VERIFICATION_CHECKS) {
    const entry = rawChecks[checkId];
    if (!isRecord(entry)) {
      throw new Error(`Missing required verification check: ${checkId}`);
    }
    const status = requireString(entry, 'status');
    if (!CHECK_STATUS_SET.has(status as NightMartCheckStatus)) {
      throw new Error(`Invalid check status for ${checkId}: ${status}`);
    }
    normalizedChecks[checkId] = {
      status: status as NightMartCheckStatus,
      ...(typeof entry['duration_ms'] === 'number' ? { duration_ms: entry['duration_ms'] } : {}),
      ...(typeof entry['details'] === 'string' ? { details: redactSensitiveText(entry['details']) } : {}),
    };
  }

  return {
    incident_id: requireString(raw, 'incident_id'),
    attempt: requireNonNegativeNumber(raw, 'attempt'),
    branch: requireString(raw, 'branch'),
    base_revision: assertFullCommitSha(requireString(raw, 'base_revision'), 'base_revision'),
    candidate_revision: assertFullCommitSha(requireString(raw, 'candidate_revision'), 'candidate_revision'),
    local_checks_status: requireString(raw, 'local_checks_status'),
    sonarqube_merge_gate_clear: requireBoolean(raw, 'sonarqube_merge_gate_clear'),
    final_status: finalStatus,
    checks: normalizedChecks,
    evidence_refs: requireStringArray(raw, 'evidence_refs').map(sanitizeEvidencePath),
    timestamp: requireIsoUtcTimestamp(raw, 'timestamp'),
  };
}

function mapCheckResult(status: NightMartCheckStatus): 'pass' | 'fail' | 'not_run' | 'unavailable' {
  if (status === 'PASS') return 'pass';
  if (status === 'FAIL') return 'fail';
  if (status === 'NOT_RUN') return 'not_run';
  return 'unavailable';
}

export function adaptVerificationToV1(params: {
  readonly summary: NightMartVerificationSummary;
  readonly run_id: string;
  readonly verification_id: string;
  readonly idempotency_key: string;
  readonly repository: string;
  readonly expected_candidate_sha?: string;
}): Verification {
  const expectedSha =
    params.expected_candidate_sha !== undefined
      ? assertFullCommitSha(params.expected_candidate_sha, 'expected_candidate_sha')
      : undefined;
  const revisionMismatch = expectedSha !== undefined && params.summary.candidate_revision !== expectedSha;

  const evidenceRefs = params.summary.evidence_refs.map((ref) => buildEvidenceRef('artifact', ref));
  const toCheck = (checkId: VerificationCheckId): VerificationCheck => ({
    check_id: checkId,
    result: mapCheckResult(params.summary.checks[checkId].status),
    evidence_refs: evidenceRefs,
  });

  const sonarRaw = params.summary.checks.sonarqube_gate.status;
  const sonarGate: 'pass' | 'fail' | 'pending' | 'unavailable' =
    sonarRaw === 'PASS'
      ? 'pass'
      : sonarRaw === 'FAIL'
        ? 'fail'
        : sonarRaw === 'PENDING'
          ? 'pending'
          : 'unavailable';

  const allChecksPass = REQUIRED_VERIFICATION_CHECKS.every((id) => params.summary.checks[id].status === 'PASS');
  const base = {
    schema_version: SCHEMA_VERSION as typeof SCHEMA_VERSION,
    run_id: params.run_id,
    incident_id: params.summary.incident_id,
    idempotency_key: params.idempotency_key,
    evidence_refs: evidenceRefs,
    verification_id: params.verification_id,
    candidate_revision: {
      repository: params.repository,
      commit_sha: params.summary.candidate_revision,
    } satisfies Revision,
    targeted_checks: [toCheck('original_failing_test')],
    healthy_control_checks: [toCheck('healthy_control')],
    regression_checks: [
      toCheck('build'),
      toCheck('lint'),
      toCheck('unit_api_tests'),
      toCheck('regression_suite'),
      toCheck('diff_guard'),
      toCheck('sonarqube_gate'),
    ],
    timestamp: params.summary.timestamp,
  };

  // Fail closed: never trust summary.final_status if any gate, check, or SHA check fails.
  if (allChecksPass && params.summary.sonarqube_merge_gate_clear && sonarGate === 'pass' && !revisionMismatch) {
    return {
      ...base,
      verdict: 'verified_awaiting_review',
      sonar_gate: 'pass',
      failure_code: null,
    };
  }

  const hasFail = REQUIRED_VERIFICATION_CHECKS.some((id) => params.summary.checks[id].status === 'FAIL');
  const hasPending = REQUIRED_VERIFICATION_CHECKS.some((id) => params.summary.checks[id].status === 'PENDING');
  const hasUnavailable = REQUIRED_VERIFICATION_CHECKS.some((id) => {
    const s = params.summary.checks[id].status;
    return s === 'UNAVAILABLE' || s === 'NOT_RUN';
  });

  if (revisionMismatch) {
    return { ...base, verdict: 'failed', sonar_gate: sonarGate, failure_code: 'invalid_input' };
  }
  if (hasFail) {
    return { ...base, verdict: 'failed', sonar_gate: sonarGate, failure_code: 'execution_error' };
  }
  if (hasPending) {
    return { ...base, verdict: 'pending', sonar_gate: sonarGate, failure_code: null };
  }
  return {
    ...base,
    verdict: 'blocked',
    sonar_gate: sonarGate,
    failure_code: hasUnavailable ? 'tool_unavailable' : 'execution_error',
  };
}

export function validateGitHubPrRef(raw: unknown): GitHubPrRef {
  if (!isRecord(raw)) {
    throw new Error('GitHub PR ref must be a JSON object');
  }
  const repository = requireString(raw, 'repository');
  const number = requireNonNegativeNumber(raw, 'number');
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`Invalid PR number: ${number}`);
  }
  const url = requireString(raw, 'url');
  const match = GITHUB_PR_URL_RE.exec(url);
  if (!match || !match[1] || !match[2]) {
    throw new Error(`Invalid GitHub PR URL: ${url}`);
  }
  if (match[1].toLowerCase() !== repository.toLowerCase() || Number(match[2]) !== number) {
    throw new Error(`GitHub PR URL mismatch: ${url} vs ${repository}#${number}`);
  }
  const state = requireString(raw, 'state');
  if (state !== 'open' && state !== 'closed' && state !== 'merged') {
    throw new Error(`Invalid PR state: ${state}`);
  }
  return {
    repository,
    number,
    url,
    head_sha: assertFullCommitSha(requireString(raw, 'head_sha'), 'head_sha'),
    base_branch: requireString(raw, 'base_branch'),
    head_branch: requireString(raw, 'head_branch'),
    draft: requireBoolean(raw, 'draft'),
    state,
    is_historical_pr3: number === HISTORICAL_PR_NUMBER && repository.toLowerCase() === 'kushalsamantri/nightmart-demo',
  };
}

export function validateSonarGateResult(raw: unknown): SonarGateResult {
  if (!isRecord(raw)) {
    throw new Error('SonarQube gate result must be a JSON object');
  }
  const status = requireString(raw, 'status');
  if (!CHECK_STATUS_SET.has(status as NightMartCheckStatus)) {
    throw new Error(`Invalid SonarQube status: ${status}`);
  }
  const prRaw = raw['pull_request'];
  const pullRequest = prRaw === null || prRaw === undefined ? null : Number(prRaw);
  if (pullRequest !== null && (!Number.isInteger(pullRequest) || pullRequest < 1)) {
    throw new Error(`Invalid SonarQube pull_request: ${String(prRaw)}`);
  }
  const branch = typeof raw['branch'] === 'string' && raw['branch'].trim().length > 0 ? raw['branch'].trim() : null;
  const commitSha =
    raw['commit_sha'] === null || raw['commit_sha'] === undefined
      ? null
      : assertFullCommitSha(String(raw['commit_sha']), 'commit_sha');

  return {
    project_key: requireString(raw, 'project_key'),
    status: status as NightMartCheckStatus,
    pull_request: pullRequest,
    branch,
    commit_sha: commitSha,
    quality_gate_url: typeof raw['quality_gate_url'] === 'string' ? raw['quality_gate_url'] : null,
    new_issues: typeof raw['new_issues'] === 'number' ? raw['new_issues'] : null,
    security_hotspots: typeof raw['security_hotspots'] === 'number' ? raw['security_hotspots'] : null,
    coverage_new_code: typeof raw['coverage_new_code'] === 'number' ? raw['coverage_new_code'] : null,
    details: redactSensitiveText(requireString(raw, 'details')),
  };
}

export function validateEvidenceLayout(raw: unknown): EvidenceLayout {
  if (!isRecord(raw) || !isRecord(raw['paths'])) {
    throw new Error('Invalid evidence-layout JSON structure');
  }
  const paths = raw['paths'];
  return {
    root_dir: sanitizeEvidencePath(requireString(raw, 'root_dir')),
    paths: {
      reproduction: sanitizeEvidencePath(requireString(paths, 'reproduction')),
      reproduction_json: sanitizeEvidencePath(requireString(paths, 'reproduction_json')),
      repair_attempt: sanitizeEvidencePath(requireString(paths, 'repair_attempt')),
      repair_diff: sanitizeEvidencePath(requireString(paths, 'repair_diff')),
      verification_attempt: sanitizeEvidencePath(requireString(paths, 'verification_attempt')),
      verification_json: sanitizeEvidencePath(requireString(paths, 'verification_json')),
      checkpoint: sanitizeEvidencePath(requireString(paths, 'checkpoint')),
    },
    redaction_required: true,
  };
}

export function validateCheckpointRecord(raw: unknown): CheckpointRecord {
  if (!isRecord(raw)) {
    throw new Error('Checkpoint record must be a JSON object');
  }
  const status = requireString(raw, 'status');
  if (status !== 'accepted' && status !== 'completed' && status !== 'failed' && status !== 'escalated') {
    throw new Error(`Invalid checkpoint status: ${status}`);
  }
  const commitRaw = raw['commit_sha'];
  const commitSha = commitRaw === null || commitRaw === undefined
    ? null
    : assertFullCommitSha(String(commitRaw), 'commit_sha');

  return {
    incident_id: requireString(raw, 'incident_id'),
    workflow_id: requireString(raw, 'workflow_id'),
    step: requireString(raw, 'step'),
    idempotency_key: requireString(raw, 'idempotency_key'),
    status,
    commit_sha: commitSha,
    updated_at: requireIsoUtcTimestamp(raw, 'updated_at'),
  };
}