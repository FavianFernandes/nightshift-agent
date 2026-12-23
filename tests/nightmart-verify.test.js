import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openNightMartVerifyWorkflow } from '../dist/workflows/nightmart-verify.js';
import { LocalStore, operationId } from '../dist/store/local.js';
import { makeOperationIdempotencyKey } from '../dist/contracts/nightmart-adapter.js';

const BASE_SHA = '532f04924b5c203765bea5d07f56878b9e277e7b';
const CAND_SHA = 'd27752d111111111111111111111111111111111';
const OTHER_SHA = '0f11f7b3218e42a5fc4e57ca97fdd86efbe306c0';

function makeChecks(sonarStatus = 'PASS') {
  return {
    build: { status: 'PASS', duration_ms: 1000, details: 'ok' },
    lint: { status: 'PASS', duration_ms: 500, details: 'ok' },
    unit_api_tests: { status: 'PASS', duration_ms: 1200, details: 'ok' },
    original_failing_test: { status: 'PASS', duration_ms: 3000, details: 'ok' },
    healthy_control: { status: 'PASS', duration_ms: 2500, details: 'ok' },
    regression_suite: { status: 'PASS', duration_ms: 4000, details: 'ok' },
    diff_guard: { status: 'PASS', duration_ms: 200, details: 'ok' },
    sonarqube_gate: { status: sonarStatus, duration_ms: 100, details: sonarStatus },
  };
}

function writeSummary(repoDir, attempt, overrides = {}) {
  const dir = join(repoDir, 'artifacts', 'INC-001', 'verification', `attempt-${attempt}`);
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, 'summary.json');
  const checks = overrides.checks ?? makeChecks('PASS');
  const sonarPass = checks.sonarqube_gate.status === 'PASS';
  const payload = {
    incident_id: 'INC-001',
    attempt,
    branch: `repair/INC-001-attempt-${attempt}`,
    base_revision: BASE_SHA,
    candidate_revision: CAND_SHA,
    local_checks_status: 'PASS',
    sonarqube_merge_gate_clear: sonarPass,
    final_status: sonarPass ? 'VERIFIED_AWAITING_REVIEW' : 'ESCALATED',
    checks,
    evidence_refs: [`artifacts/INC-001/verification/attempt-${attempt}/mobile-safari-emulated.json`],
    timestamp: '2026-12-22T20:30:00.000Z',
    ...overrides,
  };
  writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
  return filePath;
}

function makePlan(overrides = {}) {
  return {
    workflowId: 'ver-ok-01',
    incidentId: 'INC-001',
    targetRepo: '',
    repository: 'Kushalsamantri/nightmart-demo',
    attempt: 2,
    baseRef: 'incident/INC-001-webkit-checkout',
    expectedCandidateSha: CAND_SHA,
    prNumber: '3',
    sonarProjectKey: 'Kushalsamantri_nightmart-demo',
    envFile: null,
    ...overrides,
  };
}

test('all 8 checks PASS returns verified_awaiting_review and replays without re-running verify.mjs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nm-ver-ok-'));
  const repo = join(root, 'repo');
  const runDir = join(root, 'run');
  let calls = 0;
  try {
    const plan = makePlan({ targetRepo: repo });
    const opts = {
      gitRevisionReader: () => CAND_SHA,
      verifyRunner: ({ summaryPath, attempt }) => {
        calls++;
        writeSummary(repo, attempt);
        return { ok: true, exitCode: 0, summaryPath, detail: 'ok' };
      },
    };
    const wf1 = await openNightMartVerifyWorkflow(runDir, opts);
    try {
      const out1 = await wf1.run(plan);
      assert.equal(out1.stage, 'verified_awaiting_review');
      assert.equal(out1.verification?.sonar_gate, 'pass');
      assert.equal(out1.verification?.failure_code, null);
    } finally {
      wf1.close();
    }
    assert.equal(calls, 1);

    const wf2 = await openNightMartVerifyWorkflow(runDir, opts);
    try {
      const out2 = await wf2.run(plan);
      assert.equal(out2.stage, 'verified_awaiting_review');
    } finally {
      wf2.close();
    }
    assert.equal(calls, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing SONAR_TOKEN (exit 1 + UNAVAILABLE) fails closed as blocked', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nm-ver-blk-'));
  const repo = join(root, 'repo');
  try {
    const wf = await openNightMartVerifyWorkflow(join(root, 'run'), {
      gitRevisionReader: () => CAND_SHA,
      verifyRunner: ({ summaryPath, attempt }) => {
        writeSummary(repo, attempt, { checks: makeChecks('UNAVAILABLE') });
        return { ok: false, exitCode: 1, summaryPath, detail: 'Missing SONAR_TOKEN' };
      },
    });
    try {
      const out = await wf.run(makePlan({ workflowId: 'ver-blk-01', targetRepo: repo }));
      assert.equal(out.stage, 'verification_blocked');
      assert.equal(out.verification?.sonar_gate, 'unavailable');
      assert.equal(out.verification?.failure_code, 'tool_unavailable');
    } finally {
      wf.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pending SonarCloud gate stays pending and wrong candidate SHA fails closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nm-ver-sha-'));
  const repo = join(root, 'repo');
  try {
    const wf1 = await openNightMartVerifyWorkflow(join(root, 'run1'), {
      gitRevisionReader: () => CAND_SHA,
      verifyRunner: ({ summaryPath, attempt }) => {
        writeSummary(repo, attempt, { checks: makeChecks('PENDING') });
        return { ok: false, exitCode: 1, summaryPath, detail: 'pending' };
      },
    });
    try {
      const out = await wf1.run(makePlan({ workflowId: 'ver-pend-01', targetRepo: repo }));
      assert.equal(out.stage, 'verification_pending');
      assert.equal(out.verification?.sonar_gate, 'pending');
    } finally {
      wf1.close();
    }

    const wf2 = await openNightMartVerifyWorkflow(join(root, 'run2'), {
      gitRevisionReader: () => CAND_SHA,
      verifyRunner: ({ summaryPath, attempt }) => {
        writeSummary(repo, attempt, { candidate_revision: OTHER_SHA, checks: makeChecks('PASS') });
        return { ok: true, exitCode: 0, summaryPath, detail: 'wrong sha' };
      },
    });
    try {
      const out = await wf2.run(makePlan({ workflowId: 'ver-sha-01', targetRepo: repo }));
      assert.equal(out.stage, 'verification_failed');
      assert.equal(out.verification?.failure_code, 'invalid_input');
    } finally {
      wf2.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pending verification step reconciles from saved summary without re-running verify.mjs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nm-ver-rec-'));
  const repo = join(root, 'repo');
  const runDir = join(root, 'run');
  let calls = 0;
  try {
    const runId = 'ver-rec-01:1';
    const key = makeOperationIdempotencyKey({ run_id: runId, incident_id: 'INC-001', step: 'verify', attempt: 2, commit_sha: CAND_SHA });
    writeSummary(repo, 2, { checks: makeChecks('UNAVAILABLE') });
    mkdirSync(join(repo, 'artifacts', 'checkpoints'), { recursive: true });
    writeFileSync(join(repo, 'artifacts', 'checkpoints', 'INC-001.json'), JSON.stringify({ verification_idempotency_key: key }), 'utf8');

    const store = new LocalStore(join(runDir, 'incidents.sqlite'));
    store.startRun({ run_id: runId, started_at: new Date().toISOString(), collection_mode: 'authorized_collection' });
    const identity = { run_id: runId, incident_id: 'INC-001', step_id: 'nightmart-verify-attempt-2' };
    store.beginStep(identity, { started_at: new Date().toISOString(), input_ref: `nightmart-verify:${key}` });
    assert.ok(operationId(identity));
    store.close();

    const wf = await openNightMartVerifyWorkflow(runDir, {
      gitRevisionReader: () => CAND_SHA,
      verifyRunner: ({ summaryPath }) => {
        calls++;
        return { ok: false, exitCode: 1, summaryPath, detail: 'should not run' };
      },
    });
    try {
      const out = await wf.run(makePlan({ workflowId: 'ver-rec-01', targetRepo: repo }));
      assert.equal(out.stage, 'verification_blocked');
      assert.equal(calls, 0);
    } finally {
      wf.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing summary.json rejects cleanly instead of faking verification', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nm-ver-nosum-'));
  const repo = join(root, 'repo');
  try {
    const wf = await openNightMartVerifyWorkflow(join(root, 'run'), {
      gitRevisionReader: () => CAND_SHA,
      verifyRunner: ({ summaryPath }) => ({ ok: false, exitCode: 2, summaryPath, detail: 'crashed' }),
    });
    try {
      await assert.rejects(
        () => wf.run(makePlan({ workflowId: 'ver-nosum-01', targetRepo: repo })),
        /NIGHTSHIFT_VERIFY_NO_SUMMARY/,
      );
    } finally {
      wf.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});