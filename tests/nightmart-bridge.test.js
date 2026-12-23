import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openNightMartBridgeWorkflow } from '../dist/workflows/nightmart-workers.js';
import { LocalStore, operationId } from '../dist/store/local.js';
import { makeOperationIdempotencyKey } from '../dist/contracts/nightmart-adapter.js';

const BASE_SHA = '532f04924b5c203765bea5d07f56878b9e277e7b';
const CAND_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER_SHA = '0f11f7b3218e42a5fc4e57ca97fdd86efbe306c0';

function writeReproFile(repoDir, overrides = {}) {
  const path = join(repoDir, 'artifacts', 'INC-001', 'reproduction', 'result.json');
  mkdirSync(join(repoDir, 'artifacts', 'INC-001', 'reproduction'), { recursive: true });
  const payload = {
    incident_id: 'INC-001',
    test_id: 'tests/e2e/reproduce-checkout.spec.ts::mobile checkout',
    git_revision: BASE_SHA,
    cohort: { project: 'mobile-safari', browser: 'webkit', device: 'iPhone 14', simulated: true, executed_project: 'mobile-safari-emulated', engine_used: 'chromium' },
    control_cohort: { project: 'chromium', browser: 'chromium', device: 'Desktop Chrome', simulated: true },
    expected: 'Order confirmed',
    actual: 'Checkout failed',
    reproduced: true,
    control_result: 'passed',
    request_ids: ['req-123'],
    console_errors: ['TypeError'],
    failed_requests: [],
    duration_ms: 4200,
    retries: 0,
    evidence_refs: ['artifacts/INC-001/reproduction/mobile-safari-emulated.json'],
    timestamp: '2026-12-22T20:00:00.000Z',
    ...overrides,
  };
  writeFileSync(path, JSON.stringify(payload, null, 2), 'utf8');
  return path;
}

function writeRepairFile(repoDir, attempt, idempotencyKey, overrides = {}) {
  const dir = join(repoDir, 'artifacts', 'INC-001', 'repair', `attempt-${attempt}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'result.json');
  const payload = {
    incident_id: 'INC-001',
    attempt,
    idempotency_key: idempotencyKey,
    branch: `repair/INC-001-attempt-${attempt}`,
    base_revision: BASE_SHA,
    candidate_revision: CAND_SHA,
    status: 'CANDIDATE_READY',
    violations: [],
    patch_ref: `artifacts/INC-001/repair/attempt-${attempt}/candidate.patch`,
    log_ref: `artifacts/INC-001/repair/attempt-${attempt}/tirion.log`,
    ...overrides,
  };
  writeFileSync(path, JSON.stringify(payload, null, 2), 'utf8');
  return path;
}

test('bridge reproduces INC-001, executes bounded repair, and replays without re-running workers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nm-bridge-ok-'));
  const repo = join(root, 'repo');
  const runDir = join(root, 'run');
  let reproCalls = 0;
  let repairCalls = 0;
  try {
    const plan = {
      workflowId: 'br-ok-01',
      incidentId: 'INC-001',
      targetRepo: repo,
      repository: 'Kushalsamantri/nightmart-demo',
      attempt: 1,
      mode: 'live_repair',
      expectedBaseSha: BASE_SHA,
      tirionPromptFlag: '--prompt',
    };
    const opts = {
      gitRevisionReader: () => BASE_SHA,
      reproduceRunner: ({ resultPath }) => {
        reproCalls++;
        writeReproFile(repo);
        return { ok: true, exitCode: 0, resultPath, detail: 'ok' };
      },
      repairRunner: ({ taskPath, resultPath }) => {
        repairCalls++;
        const taskSpec = JSON.parse(readFileSync(taskPath, 'utf8'));
        writeRepairFile(repo, 1, taskSpec.idempotency_key);
        return { ok: true, exitCode: 0, dryRun: false, resultPath, detail: 'ok' };
      },
    };
    const wf1 = await openNightMartBridgeWorkflow(runDir, opts);
    try {
      const out1 = await wf1.run(plan);
      assert.equal(out1.stage, 'candidate_ready');
      assert.equal(out1.reproduction.status, 'reproduced');
      assert.equal(out1.reproduction.control_result, 'pass');
      assert.equal(out1.repair?.candidate_revision?.commit_sha, CAND_SHA);
    } finally {
      wf1.close();
    }
    assert.equal(reproCalls, 1);
    assert.equal(repairCalls, 1);

    // Replay reuses Omega journal and LocalStore receipts — zero duplicate calls.
    const wf2 = await openNightMartBridgeWorkflow(runDir, opts);
    try {
      const out2 = await wf2.run(plan);
      assert.equal(out2.stage, 'candidate_ready');
    } finally {
      wf2.close();
    }
    assert.equal(reproCalls, 1);
    assert.equal(repairCalls, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('bridge blocks repair when control fails or incident is not reproduced', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nm-bridge-blk-'));
  const repo = join(root, 'repo');
  let repairCalls = 0;
  try {
    const wf = await openNightMartBridgeWorkflow(join(root, 'run'), {
      gitRevisionReader: () => BASE_SHA,
      reproduceRunner: ({ resultPath }) => {
        writeReproFile(repo, { reproduced: false, control_result: 'failed' });
        return { ok: true, exitCode: 0, resultPath, detail: 'control failed' };
      },
      repairRunner: ({ resultPath }) => {
        repairCalls++;
        return { ok: true, exitCode: 0, dryRun: false, resultPath, detail: 'should not run' };
      },
    });
    try {
      const out = await wf.run({
        workflowId: 'br-blk-01',
        incidentId: 'INC-001',
        targetRepo: repo,
        repository: 'Kushalsamantri/nightmart-demo',
        attempt: 1,
        mode: 'live_repair',
        expectedBaseSha: BASE_SHA,
        tirionPromptFlag: '--prompt',
      });
      assert.equal(out.stage, 'reproduction_blocked');
      assert.equal(repairCalls, 0);
    } finally {
      wf.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('bridge rejects attempt > 2, SHA mismatch, and forbidden-path violations', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nm-bridge-grd-'));
  const repo = join(root, 'repo');
  try {
    const wf = await openNightMartBridgeWorkflow(join(root, 'run1'), {
      gitRevisionReader: () => OTHER_SHA,
    });
    try {
      await assert.rejects(
        () => wf.run({ workflowId: 'br-att-03', incidentId: 'INC-001', targetRepo: repo, repository: 'org/repo', attempt: 3, mode: 'live_repair', expectedBaseSha: null, tirionPromptFlag: '--prompt' }),
        /attempt must be between 1 and 2/,
      );
      await assert.rejects(
        () => wf.run({ workflowId: 'br-sha-01', incidentId: 'INC-001', targetRepo: repo, repository: 'org/repo', attempt: 1, mode: 'reproduce_only', expectedBaseSha: BASE_SHA, tirionPromptFlag: '--prompt' }),
        /SHA_MISMATCH/,
      );
    } finally {
      wf.close();
    }

    const wf2 = await openNightMartBridgeWorkflow(join(root, 'run2'), {
      gitRevisionReader: () => BASE_SHA,
      reproduceRunner: ({ resultPath }) => {
        writeReproFile(repo);
        return { ok: true, exitCode: 0, resultPath, detail: 'ok' };
      },
      repairRunner: ({ taskPath, resultPath }) => {
        const taskSpec = JSON.parse(readFileSync(taskPath, 'utf8'));
        writeRepairFile(repo, 1, taskSpec.idempotency_key, { violations: ['Forbidden path: tests/e2e/foo.ts'] });
        return { ok: false, exitCode: 1, dryRun: false, resultPath, detail: 'violation' };
      },
    });
    try {
      const out = await wf2.run({ workflowId: 'br-viol-01', incidentId: 'INC-001', targetRepo: repo, repository: 'org/repo', attempt: 1, mode: 'live_repair', expectedBaseSha: BASE_SHA, tirionPromptFlag: '--prompt' });
      assert.equal(out.stage, 'repair_blocked_or_failed');
      assert.equal(out.repair?.candidate_revision, null);
    } finally {
      wf2.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('bridge reconciles pending reproduction step via read-only lookup without re-running script', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nm-bridge-rec-'));
  const repo = join(root, 'repo');
  const runDir = join(root, 'run');
  let reproCalls = 0;
  try {
    const runId = 'br-rec-01:1';
    const key = makeOperationIdempotencyKey({ run_id: runId, incident_id: 'INC-001', step: 'reproduce', attempt: 1, commit_sha: BASE_SHA });
    writeReproFile(repo);
    mkdirSync(join(repo, 'artifacts', 'checkpoints'), { recursive: true });
    writeFileSync(join(repo, 'artifacts', 'checkpoints', 'INC-001.json'), JSON.stringify({ reproduction_idempotency_key: key }), 'utf8');

    const store = new LocalStore(join(runDir, 'incidents.sqlite'));
    store.startRun({ run_id: runId, started_at: new Date().toISOString(), collection_mode: 'authorized_collection' });
    const identity = { run_id: runId, incident_id: 'INC-001', step_id: 'nightmart-reproduce' };
    store.beginStep(identity, { started_at: new Date().toISOString(), input_ref: `nightmart-repro:${key}` });
    assert.ok(operationId(identity));
    store.close();

    const wf = await openNightMartBridgeWorkflow(runDir, {
      gitRevisionReader: () => BASE_SHA,
      reproduceRunner: ({ resultPath }) => {
        reproCalls++;
        return { ok: true, exitCode: 0, resultPath, detail: 'should never run' };
      },
    });
    try {
      const out = await wf.run({ workflowId: 'br-rec-01', incidentId: 'INC-001', targetRepo: repo, repository: 'org/repo', attempt: 1, mode: 'reproduce_only', expectedBaseSha: BASE_SHA, tirionPromptFlag: '--prompt' });
      assert.equal(out.stage, 'reproduced_only');
      assert.equal(reproCalls, 0);
    } finally {
      wf.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});