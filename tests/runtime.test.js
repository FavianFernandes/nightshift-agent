import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { checkRuntime } from '../dist/agents/runtime.js';
import { liveConfig } from '../dist/config.js';

test('Omega executes the local tool and returns its version to the scripted model', async () => {
  const result = await checkRuntime();
  assert.equal(result.toolResults.length, 1);
  assert.equal(result.toolResults[0].name, 'node_version');
  assert.equal(result.toolResults[0].ok, true);
  assert.equal(result.toolResults[0].content, process.version);
  assert.ok(result.content.includes(process.version));
});

test('live mode without a key fails rather than falling back to scripted output', () => {
  const run = spawnSync(process.execPath, ['dist/index.js', '--live'], {
    env: { OPENAI_MODEL: 'test', OPENAI_API_KEY: '' },
    encoding: 'utf8',
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /requires OPENAI_MODEL and OPENAI_API_KEY/);
  assert.equal(run.stdout, '');
});

test('live configuration selects the official SDK model string', () => {
  assert.deepEqual(liveConfig({ OMEGA_LIVE_PROVIDER: ' groq ', GROQ_API_KEY: 'fixture' }), {
    provider: 'groq', model: 'groq:openai/gpt-oss-120b',
  });
  const openAI = { OPENAI_MODEL: ' gpt-4o-mini ', OPENAI_API_KEY: 'fixture' };
  const expected = { provider: 'openai', model: 'openai:gpt-4o-mini' };
  assert.deepEqual(liveConfig({ ...openAI, OMEGA_LIVE_PROVIDER: 'openai' }), expected);
  assert.deepEqual(liveConfig(openAI), expected);
});

test('live configuration rejects a missing selected-provider key, model or invalid provider', () => {
  assert.throws(() => liveConfig({ OMEGA_LIVE_PROVIDER: 'groq', OPENAI_API_KEY: 'fixture' }),
    /requires GROQ_API_KEY/);
  assert.throws(() => liveConfig({ OPENAI_API_KEY: 'fixture' }), /requires OPENAI_MODEL/);
  assert.throws(() => liveConfig({ OPENAI_MODEL: 'openai:gpt-4o-mini', OPENAI_API_KEY: 'fixture' }),
    /without the openai: prefix/);
  assert.throws(() => liveConfig({ OMEGA_LIVE_PROVIDER: 'invalid' }), /must be groq or openai/);
});
