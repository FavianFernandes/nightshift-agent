import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_OMEGA_POLICY,
  VERIFIED_CLEAN_INC001_DEFECT_SHA,
  adaptNightMartCohort,
  adaptNightMartIncident,
  adaptNightMartObservation,
  adaptRepairToV1,
  adaptReproductionToV1,
  adaptVerificationToV1,
  buildNightMartRepairTask,
  makeOperationIdempotencyKey,
  redactSensitiveText,
  sanitizeEvidencePath,
  validateCheckpointRecord,
  validateEvidenceLayout,
  validateGitHubPrRef,
  validateNightMartIncident,
  validateNightMartRepairReceipt,
  validateNightMartReproductionResult,
  validateNightMartVerificationSummary,
  validateOmegaPolicy,
  validateSonarGateResult,
} from '../dist/contracts/nightmart-adapter.js';

const BASE_SHA = '3abf82dd71326dc486589246fc11e33442c66e43';
const CANDIDATE_SHA = '0ba522a959d26deede92d823646efcb66dc731fb';

const INC_001_RAW = {
  incident_id: 'INC-001',
  defect_fixture_id: 'CHECKOUT-MOBILE-001',
  repository: 'nightmart-demo',
  base_revision: BASE_SHA,
  defect_branch: 'incident/INC-001-webkit-checkout',
  severity: 'high',
  health_component: 'checkout',
  target_cohort: { project: 'mobile-safari', browser: 'webkit', device: 'iPhone 14', simulated: true },
  control_cohort: { project: 'chromium', browser: 'chromium', device: 'Desktop Chrome', simulated: true },
  detected_at: '2026-12-19T18:05:22.738Z',
};

function makePassingChecks() {
  return {
    build: { status: 'PASS', duration_ms: 1000, details: 'ok' },
    lint: { status: 'PASS', duration_ms: 500, details: 'ok' },
    unit_api_tests: { status: 'PASS', duration_ms: 800, details: 'ok' },
    original_failing_test: { status: 'PASS', duration_ms: 2000, details: 'ok' },
    healthy_control: { status: 'PASS', duration_ms: 1500, details: 'ok' },
    regression_suite: { status: 'PASS', duration_ms: 3000, details: 'ok' },
    diff_guard: { status: 'PASS', duration_ms: 100, details: 'ok' },
    sonarqube_gate: { status: 'PASS', duration_ms: 400, details: 'ok' },
  };
}

test('validates INC-001 and preserves emulated/unknown provenance', () => {
  const spec = validateNightMartIncident(INC_001_RAW);
  const adapted = adaptNightMartIncident(spec, 'run-1', 'cmp-1', ['obs-1']);
  assert.equal(adapted.journey, 'checkout');
  assert.equal(adapted.simulated, true);
  assert.equal(adapted.application_revision, BASE_SHA);

  const emulated = adaptNightMartCohort(
    {
      project: 'mobile-safari',
      browser: 'webkit',
      device: 'iPhone 14',
      simulated: true,
      executed_project: 'mobile-safari-emulated',
      engine_used: 'chromium',
    },
    'checkout',
    'controlled_real_app',
  );
  assert.equal(emulated.emulated, true);
  assert.equal(emulated.actual_engine, 'chromium');
  assert.equal(emulated.cohort.region, null);
  assert.equal(emulated.region_verified, false);
  assert.match(emulated.cohort.browser ?? '', /emulating webkit/);

  assert.throws(() => validateNightMartIncident({ ...INC_001_RAW, base_revision: 'abc' }), /40-char/);
  assert.throws(() =>
    adaptNightMartCohort(INC_001_RAW.target_cohort, 'checkout', 'production'),
    /production/,
  );
});

test('distinguishes synthetic, controlled real, and production observations', () => {
  const obs = adaptNightMartObservation({
    observation_id: 'obs-1',
    run_id: 'run-1',
    timestamp: '2026-12-22T18:00:00.000Z',
    source_type: 'browser_journey',
    source_ref: 'playwright://checkout',
    comparison_key: 'checkout:v1',
    cohort: { project: 'chromium', browser: 'chromium', device: 'Desktop Chrome', simulated: false, region: 'in-south' },
    journey: 'checkout',
    result: 'pass',
    error_code: null,
    raw_evidence_ref: 'artifacts/INC-001/reproduction/chromium.json',
    origin: 'production',
    application_revision: VERIFIED_CLEAN_INC001_DEFECT_SHA,
  });
  assert.equal(obs.origin, 'production');
  assert.equal(obs.provenance.region_verified, true);
  assert.equal(obs.observation.application_revision, VERIFIED_CLEAN_INC001_DEFECT_SHA);
});

test('adapts reproduction results and blocks repair when control fails', () => {
  const raw = {
    incident_id: 'INC-001',
    test_id: 'shopping.spec.ts::checkout',
    git_revision: VERIFIED_CLEAN_INC001_DEFECT_SHA,
    cohort: { project: 'mobile-safari', browser: 'webkit', device: 'iPhone 14', simulated: true, executed_project: 'mobile-safari-emulated', engine_used: 'chromium' },
    control_cohort: INC_001_RAW.control_cohort,
    expected: 'Order confirmed',
    actual: 'Crash with Authorization: Bearer secret123',
    reproduced: true,
    control_result: 'passed',
    request_ids: ['req-1'],
    console_errors: ['gsk_1234567890abcdef'],
    failed_requests: [{ method: 'POST', url: 'http://localhost:5173/api/checkout?token=xyz', status: 500 }],
    duration_ms: 21000,
    retries: 0,
    evidence_refs: ['artifacts\\INC-001\\reproduction\\result.json'],
    timestamp: '2026-12-22T18:05:00.000Z',
  };
  const valid = validateNightMartReproductionResult(raw);
  assert.match(valid.actual, /\[REDACTED\]/);
  assert.equal(valid.console_errors[0], '[REDACTED_GROQ_KEY]');
  assert.match(valid.failed_requests[0].url, /token=\[REDACTED\]/);
  assert.equal(valid.evidence_refs[0], 'artifacts/INC-001/reproduction/result.json');

  const ok = adaptReproductionToV1({ result: valid, run_id: 'r1', reproduction_id: 'rep1', idempotency_key: 'k1', repository: 'nightmart-demo' });
  assert.equal(ok.status, 'reproduced');
  assert.equal(ok.control_result, 'pass');

  const badControl = adaptReproductionToV1({
    result: { ...valid, control_result: 'failed' },
    run_id: 'r1',
    reproduction_id: 'rep2',
    idempotency_key: 'k2',
    repository: 'nightmart-demo',
  });
  assert.equal(badControl.status, 'inconclusive');
});

test('enforces max 2 repair attempts, forbidden paths, and receipt mapping', () => {
  const task = buildNightMartRepairTask({
    incident_id: 'INC-001',
    attempt: 2,
    run_id: 'run-1',
    repository: 'nightmart-demo',
    base_revision: VERIFIED_CLEAN_INC001_DEFECT_SHA,
    failing_test_id: 'shopping.spec.ts::checkout',
    reproduction_command: 'node scripts/reproduce.mjs --incident-id INC-001',
    control_result: 'passed',
    expected: 'confirmed',
    actual: 'failed',
    request_ids: ['req-1'],
    acceptance_criteria: ['passes target + control'],
    policy: DEFAULT_OMEGA_POLICY,
  });
  assert.ok(task.forbidden_paths.includes('backend/src/routes/checkout.ts'));
  assert.ok(task.forbidden_paths.includes('scripts/**'));

  assert.throws(() =>
    buildNightMartRepairTask({
      incident_id: 'INC-001',
      attempt: 3,
      run_id: 'run-1',
      repository: 'nightmart-demo',
      base_revision: VERIFIED_CLEAN_INC001_DEFECT_SHA,
      failing_test_id: 't1',
      reproduction_command: 'cmd',
      control_result: 'passed',
      expected: 'e',
      actual: 'a',
      request_ids: [],
      acceptance_criteria: ['c'],
    }),
    /exceeds max_repair_attempts/,
  );

  const receipt = validateNightMartRepairReceipt({
    task_id: 'task-1',
    incident_id: 'INC-001',
    run_id: 'run-1',
    idempotency_key: task.idempotency_key,
    attempt: 2,
    repository: 'nightmart-demo',
    base_revision: VERIFIED_CLEAN_INC001_DEFECT_SHA,
    branch: 'repair/INC-001-attempt-2',
    status: 'candidate_ready',
    candidate_revision: CANDIDATE_SHA,
    pr_ref: null,
    failure_code: null,
    evidence_refs: ['artifacts/INC-001/repair/attempt-2/candidate.patch'],
  });
  const v1Task = adaptRepairToV1({
    receipt,
    reproduction_ref: 'artifacts/INC-001/reproduction/result.json',
    failure_summary: 'Mobile Safari crash',
    constraints: ['no test edits'],
    acceptance_check_ids: ['original_failing_test'],
  });
  assert.equal(v1Task.status, 'candidate_ready');
  assert.equal(v1Task.candidate_revision?.commit_sha, CANDIDATE_SHA);
});

test('fails closed on verification when gate unavailable, pending, or wrong SHA', () => {
  const baseSummary = {
    incident_id: 'INC-001',
    attempt: 3,
    branch: 'repair/INC-001-attempt-3',
    base_revision: VERIFIED_CLEAN_INC001_DEFECT_SHA,
    candidate_revision: CANDIDATE_SHA,
    local_checks_status: 'PASS',
    sonarqube_merge_gate_clear: true,
    final_status: 'VERIFIED_AWAITING_REVIEW',
    checks: makePassingChecks(),
    evidence_refs: ['artifacts/INC-001/verification/attempt-3/summary.json'],
    timestamp: '2026-12-22T18:10:00.000Z',
  };

  const passV1 = adaptVerificationToV1({
    summary: validateNightMartVerificationSummary(baseSummary),
    run_id: 'run-1',
    verification_id: 'ver-1',
    idempotency_key: 'vk-1',
    repository: 'nightmart-demo',
    expected_candidate_sha: CANDIDATE_SHA,
  });
  assert.equal(passV1.verdict, 'verified_awaiting_review');
  assert.equal(passV1.sonar_gate, 'pass');

  const unavailChecks = makePassingChecks();
  unavailChecks.sonarqube_gate = { status: 'UNAVAILABLE', duration_ms: 0, details: 'SONAR_TOKEN missing' };
  const blocked = adaptVerificationToV1({
    summary: validateNightMartVerificationSummary({ ...baseSummary, sonarqube_merge_gate_clear: false, checks: unavailChecks }),
    run_id: 'run-1',
    verification_id: 'ver-2',
    idempotency_key: 'vk-2',
    repository: 'nightmart-demo',
  });
  assert.equal(blocked.verdict, 'blocked');
  assert.equal(blocked.sonar_gate, 'unavailable');

  const mismatch = adaptVerificationToV1({
    summary: validateNightMartVerificationSummary(baseSummary),
    run_id: 'run-1',
    verification_id: 'ver-3',
    idempotency_key: 'vk-3',
    repository: 'nightmart-demo',
    expected_candidate_sha: BASE_SHA,
  });
  assert.equal(mismatch.verdict, 'failed');
  assert.equal(mismatch.failure_code, 'invalid_input');
});

test('redacts secrets, blocks unsafe evidence paths, and validates PR/Sonar/policy/checkpoint', () => {
  const dirty = 'SESSION_SECRET=supersecret ghp_abcdefghijklmnopqrst squ_1234567890abcd x-nightmart-simulation-token: tok123';
  const clean = redactSensitiveText(dirty);
  assert.ok(!clean.includes('supersecret'));
  assert.ok(!clean.includes('ghp_abcdefghijklmnopqrst'));
  assert.ok(!clean.includes('squ_1234567890abcd'));
  assert.ok(!clean.includes('tok123'));
  assert.throws(() => sanitizeEvidencePath('../secret.txt'), /traversal/);
  assert.throws(() => sanitizeEvidencePath('backend/.env'), /env file/);

  const pr3 = validateGitHubPrRef({
    repository: 'Kushalsamantri/nightmart-demo',
    number: 3,
    url: 'https://github.com/Kushalsamantri/nightmart-demo/pull/3',
    head_sha: CANDIDATE_SHA,
    base_branch: 'main',
    head_branch: 'repair/INC-001-attempt-3',
    draft: false,
    state: 'open',
  });
  assert.equal(pr3.is_historical_pr3, true);

  const sonar = validateSonarGateResult({
    project_key: 'Kushalsamantri_nightmart-demo',
    status: 'PASS',
    pull_request: 3,
    branch: null,
    commit_sha: CANDIDATE_SHA,
    quality_gate_url: 'https://sonarcloud.io/project/overview?id=Kushalsamantri_nightmart-demo',
    new_issues: 0,
    security_hotspots: 0,
    coverage_new_code: 0,
    details: 'OK',
  });
  assert.equal(sonar.status, 'PASS');

  const key = makeOperationIdempotencyKey({ run_id: 'r1', incident_id: 'INC-001', step: 'verify', attempt: 1, commit_sha: CANDIDATE_SHA });
  assert.ok(key.endsWith(CANDIDATE_SHA));

  const policy = validateOmegaPolicy({
    retry: { max_repair_attempts: 2, max_reproduction_retries: 1, sonarqube_poll_interval_seconds: 15, sonarqube_max_wait_seconds: 300 },
    timeouts_seconds: { reproduce: 300, repair_worker: 600, verify: 600 },
    idempotency: { require_idempotency_key: true, resume_from_checkpoint: true, skip_completed_steps: true },
  });
  assert.equal(policy.retry.max_repair_attempts, 2);

  const layout = validateEvidenceLayout({
    root_dir: 'artifacts',
    paths: {
      reproduction: 'artifacts/<incident_id>/reproduction',
      reproduction_json: 'artifacts/<incident_id>/reproduction/result.json',
      repair_attempt: 'artifacts/<incident_id>/repair/attempt-<n>',
      repair_diff: 'artifacts/<incident_id>/repair/attempt-<n>/candidate.patch',
      verification_attempt: 'artifacts/<incident_id>/verification/attempt-<n>',
      verification_json: 'artifacts/<incident_id>/verification/attempt-<n>/summary.json',
      checkpoint: 'artifacts/checkpoints/<incident_id>.json',
    },
  });
  assert.equal(layout.redaction_required, true);

  const cp = validateCheckpointRecord({
    incident_id: 'INC-001',
    workflow_id: 'wf-1',
    step: 'repair',
    idempotency_key: key,
    status: 'accepted',
    commit_sha: CANDIDATE_SHA,
    updated_at: '2026-12-22T18:10:00.000Z',
  });
  assert.equal(cp.status, 'accepted');
});