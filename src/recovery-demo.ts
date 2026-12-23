import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LocalStore } from './store/local.js';

const args = process.argv.slice(2);
function getFlag(name: string, fallback?: string): string | undefined {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const workflowId = getFlag('--workflow-id', `recovery-demo-${Date.now()}`)!;
const directory = getFlag('--directory', 'runs/recovery-demo')!;
const outDir = join('runs', 'submission', workflowId);
mkdirSync(outDir, { recursive: true });
mkdirSync(directory, { recursive: true });

const startedAt = new Date().toISOString();
const store = new LocalStore(join(directory, 'incidents.sqlite'));
const runId = `${workflowId}:1`;
if (!store.readRun(runId)) {
  store.startRun({ run_id: runId, started_at: startedAt, collection_mode: 'authorized_collection' });
}

const events: Record<string, unknown>[] = [];
const log = (phase: string, detail: Record<string, unknown>) => {
  const entry = { at: new Date().toISOString(), workflow_id: workflowId, run_id: runId, phase, ...detail };
  events.push(entry);
  console.log(`[recovery-demo] ${entry.at} ${phase}`);
};

const identity = { run_id: runId, incident_id: 'INC-001-recovery', step_id: 'repro-checkpoint-test' };
const stepBegin = store.beginStep(identity, {
  started_at: startedAt,
  input_ref: `recovery:${workflowId}`,
});

if (stepBegin.disposition === 'started') {
  const workerRes = spawnSync(
    process.execPath,
    ['-e', 'console.log("pid=" + process.pid); process.exit(137);'],
    { encoding: 'utf8' },
  );
  log('process_terminated', {
    before_pid: process.pid,
    child_exit_code: workerRes.status,
    child_stdout: (workerRes.stdout || '').trim(),
    persisted_state: 'pending',
  });
} else {
  log('reconciled_from_sqlite', {
    after_pid: process.pid,
    disposition: stepBegin.disposition,
    skipped_resubmission: true,
  });
}

const finalState = stepBegin.disposition === 'started' ? 'pending' : stepBegin.disposition;
store.close();

const evidence = {
  workflow_id: workflowId,
  run_id: runId,
  started_at: startedAt,
  finished_at: new Date().toISOString(),
  directory,
  step_state: finalState,
  events,
};
writeFileSync(join(outDir, 'recovery-evidence.json'), JSON.stringify(evidence, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(evidence, null, 2));