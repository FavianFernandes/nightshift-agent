import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createProviderFromModel } from '@future-agi/omega-core';
import { createDashboardServer } from '../dist/dashboard/server.js';
import { dashboardData } from '../dist/dashboard/data.js';
import { answer, omegaTopicRouter } from '../dist/dashboard/friday.js';
import { openMonitoringWorkflow } from '../dist/workflows/monitoring.js';
import { openSyntheticWorkers } from '../dist/workflows/synthetic-workers.js';

function router(reply, requests) {
  return omegaTopicRouter(createProviderFromModel('groq:openai/gpt-oss-120b', {
    env: { GROQ_API_KEY: 'test-key-not-real' }, retry: false,
    fetch: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return Response.json({ id: 'fixture', object: 'chat.completion', created: 0, model: 'openai/gpt-oss-120b',
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(reply) }, finish_reason: 'stop' }] });
    },
  }));
}

test('FRIDAY reads a persisted run, cites evidence and never gives Groq records or tools', async t => {
  const root = mkdtempSync(join(tmpdir(), 'nightshift-friday-'));
  const dir = join(root, 'synthetic-integration');
  const identity = 'friday-fixture';
  const workers = openSyntheticWorkers(join(dir, 'workers.sqlite'), 'success');
  const workflow = await openMonitoringWorkflow(dir, undefined, undefined, workers.integration);
  try {
    await workflow.run({ workflowId: identity, scenario: 'india-android', rounds: 1, intervalMs: 1 });
  } finally { workflow.close(); workers.close(); }
  const requests = [];
  const server = createDashboardServer(root, router({ topics: ['verification', 'causes'] }, requests));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(root, { recursive: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const [run] = dashboardData(root).runs;
  const before = dashboardData(root).runs;
  const brief = await (await fetch(`${origin}/api/friday/briefing?run=${encodeURIComponent(run.key)}`)).json();
  assert.match(brief.facts[0].text, /synthetic/);
  assert.match(brief.facts[1].text, /9 observations/);
  assert.equal(requests.length, 0);
  const voice = `${origin}/api/friday/voice?run=${encodeURIComponent(run.key)}&topic=`;
  const regional = await (await fetch(`${voice}regions`)).json();
  assert.equal(regional.provenance, 'synthetic');
  assert.ok(regional.facts.some(item => /India.*fail/.test(item.text) && item.refs.includes('synthetic-geo-india-1')));
  assert.equal((await fetch(`${voice}repair-now`)).status, 400);
  assert.equal((await fetch(`${voice}regions&run=other`)).status, 400);
  assert.equal((await fetch(`${voice}regions`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${voice}regions`, { headers: { Origin: 'https://example.invalid' } })).status, 403);
  assert.equal(requests.length, 0);
  const ask = `${origin}/api/friday/ask`;
  const init = { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Nightshift-Action': 'friday-question' } };
  const body = JSON.stringify({ run: run.key, question: 'Was the candidate verified and what caused it?' });
  assert.equal((await fetch(ask, { ...init, body, headers: { ...init.headers, Origin: 'https://example.invalid' } })).status, 403);
  assert.equal((await fetch(ask, { ...init, body: JSON.stringify({ run: run.key, question: 'x'.repeat(501) }) })).status, 400);
  assert.equal((await fetch(ask, { ...init, body: JSON.stringify({ run: 'missing', question: 'did tests pass?' }) })).status, 404);
  const response = await (await fetch(ask, { ...init, body })).json();
  assert.equal(response.mode, 'omega_groq');
  assert.match(response.facts[0].text, /not an actual SonarQube result/);
  assert.match(response.facts[1].text, /no verified root cause/);
  assert.ok(response.facts.every(item => item.refs.includes(run.incidents[0].incident_id)));
  assert.equal(requests.length, 1);
  assert.ok(!requests[0].tools?.length);
  assert.doesNotMatch(JSON.stringify(requests[0]), /friday-fixture|synthetic-geo-india|test-key-not-real/);
  assert.deepEqual(dashboardData(root).runs, before);

  const fallback = await answer(run, 'What about Android devices?', router({ topics: ['invented'] }, requests));
  assert.equal(fallback.mode, 'local_after_provider_failure');
  assert.match(fallback.facts[1].text, /India, mobile, android.*fail/);
  assert.match((await answer(run, 'Did the agents resume?')).facts[0].text, /No recovery events/);
  assert.match((await answer(run, 'What is the weather?')).facts[0].text, /^Unknown/);
  const event = { kind: 'process_restart', at: run.started_at, invocation: 'restart-evidence' };
  const replayed = { ...run, recovery: { ...run.recovery, events: [event,
    ...Array.from({ length: 10 }, () => ({ ...event, kind: 'completed_task_skipped' }))] } };
  const recovery = await answer(replayed, 'What happened during recovery?');
  assert.match(recovery.facts[1].text, /process restart/);
  assert.deepEqual(recovery.facts[1].refs, ['restart-evidence']);
});
