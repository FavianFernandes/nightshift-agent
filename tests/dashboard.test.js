import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDashboardServer } from '../dist/dashboard/server.js';
import { openMonitoringWorkflow } from '../dist/workflows/monitoring.js';
import { openSyntheticWorkers } from '../dist/workflows/synthetic-workers.js';

 test('localhost dashboard is read-only and refreshes from actual persisted workflow results', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'nightshift-dashboard-'));
  const root = join(temp, 'runs');
  const server = createDashboardServer(root);
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(temp, { recursive: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const api = `${origin}/api/dashboard`;
  const initial = await fetch(api);
  assert.equal(initial.status, 200);
  assert.deepEqual((await initial.json()).runs, []);
  assert.equal(existsSync(root), false, 'reading must not create a store');
  assert.equal((await fetch(api, { method: 'POST' })).status, 405);
  assert.equal((await fetch(api, { headers: { Origin: 'https://example.invalid' } })).status, 403);
  assert.equal((await fetch(`${origin}/package.json`)).status, 404);
  assert.match(await (await fetch(origin)).text(), /Morning report/);
  for (const name of ['dashboard.css', 'dashboard.js']) assert.equal((await fetch(`${origin}/${name}`)).status, 200);

  const dir = join(root, 'synthetic-integration');
  const workers = openSyntheticWorkers(join(dir, 'workers.sqlite'), 'success');
  const workflow = await openMonitoringWorkflow(dir, undefined, undefined, workers.integration);
  let round;
  try {
    [round] = await workflow.run({ workflowId: 'dashboard-fixture', scenario: 'repeated', rounds: 1, intervalMs: 10 });
  } finally { workflow.close(); workers.close(); }
  const data = await (await fetch(api)).json();
  assert.deepEqual(data.unavailable, []);
  assert.equal(data.runs.length, 1);
  const [run] = data.runs;
  assert.equal(run.run_id, round.runId);
  assert.equal(run.simulation, 'synthetic');
  assert.deepEqual(run.counts, { observations: 3, passing: 1, failing: 2, incidents: 1, awaitingReview: 1, escalated: 0, pending: 0 });
  const [incident] = run.incidents;
  assert.equal(incident.affected_cohorts[0].device, 'mobile');
  assert.equal(incident.healthy_controls[0].device, 'desktop');
  assert.deepEqual(incident.finding, round.findings[0]);
  assert.deepEqual(incident.outcome, round.worker_outcomes[0]);
  assert.equal(incident.receipts.length, 3);
  assert.ok(incident.receipts.some(receipt => receipt.verdict === 'verified_awaiting_review'));
  assert.ok(run.activity.some(item => item.step === 'investigate' && item.source === 'Omega journal'));
  assert.ok(run.activity.some(item => item.step === 'worker-repair' && item.state === 'completed'));
  assert.deepEqual(run.recovery.pending_checkpoints, []);
  assert.match(run.recovery.note, /not proof of a restart/);
});

test('demo action admits only fixed same-origin requests and serializes synthetic execution', async t => {
  const root = mkdtempSync(join(tmpdir(), 'nightshift-demo-'));
  const server = createDashboardServer(root);
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(root, { recursive: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const url = `${origin}/api/demo`;
  const post = { method: 'POST', headers: { Origin: origin, 'X-Nightshift-Action': 'synthetic-demo' } };
  assert.equal((await fetch(url, { method: 'POST' })).status, 403);
  assert.equal((await fetch(url, { ...post, headers: { ...post.headers, Origin: 'https://example.invalid' } })).status, 403);
  assert.equal((await fetch(url, { ...post, body: '{"command":"anything"}' })).status, 400);
  assert.equal((await fetch(`${url}?profile=other`, post)).status, 405);
  assert.equal(await (await fetch(url)).json(), null);
  const starts = await Promise.all([fetch(url, post), fetch(url, post)]);
  assert.deepEqual(starts.map(result => result.status).sort(), [202, 409]);
  const launched = await starts.find(result => result.status === 202).json();
  assert.match(launched.run_id, /^dashboard-demo-[a-f0-9-]{36}:1$/);
  assert.equal(launched.state, 'running');

  let status;
  for (let i = 0; i < 100; i++) {
    status = await (await fetch(url)).json();
    if (status.state !== 'running') break;
    await sleep(100);
  }
  assert.equal(status.state, 'completed');
  assert.equal(status.run_id, launched.run_id);
  assert.ok(Date.parse(status.finished_at) >= Date.parse(status.started_at));
  const { runs } = await (await fetch(`${origin}/api/dashboard`)).json();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].run_id, launched.run_id);
  assert.equal(runs[0].simulation, 'synthetic');
  const [incident] = runs[0].incidents;
  assert.equal(incident.observed_at, '2026-12-19T01:02:15.000Z');
  assert.equal(incident.outcome.status, 'synthetic_verified_awaiting_review');
  assert.equal(runs[0].activity.find(event => event.step === 'monitor').source, 'Omega journal');
});
