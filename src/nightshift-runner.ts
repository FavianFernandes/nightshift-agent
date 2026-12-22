import { existsSync, mkdirSync, readFileSync, statfsSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const cmd = process.argv[2] || 'status';
const workflowId = process.env.NIGHTSHIFT_WORKFLOW_ID || 'face-galaxy-final-01';
const durationHours = Number(process.env.NIGHTSHIFT_DURATION_HOURS || '7');
const intervalMs = Number(process.env.NIGHTSHIFT_INTERVAL_MS || '300000');
const targetRepo = resolve(process.env.NIGHTSHIFT_TARGET_REPO || 'D:\\nightmart-demo');
const subDir = join('runs', 'submission', workflowId);
const statePath = join(subDir, 'state.json');
const logPath = join(subDir, 'execution.log');

interface RunnerState {
  workflow_id: string;
  target_repo: string;
  duration_hours: number;
  interval_ms: number;
  started_at: string;
  updated_at: string;
  ended_at: string | null;
  rounds_completed: number;
  healthy_checks: number;
  failed_checks: number;
  incidents: string[];
  status: 'running' | 'completed' | 'stopped';
}

function appendLog(line: string) {
  mkdirSync(subDir, { recursive: true });
  const stamped = `[${new Date().toISOString()}] [${workflowId}] ${line}\n`;
  writeFileSync(logPath, stamped, { flag: 'a', encoding: 'utf8' });
  console.log(stamped.trim());
}

function readState(): RunnerState | null {
  if (!existsSync(statePath)) return null;
  return JSON.parse(readFileSync(statePath, 'utf8')) as RunnerState;
}

function writeState(s: RunnerState) {
  mkdirSync(subDir, { recursive: true });
  writeFileSync(statePath, JSON.stringify(s, null, 2) + '\n', 'utf8');
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function runPreflight() {
  const checks: { name: string; ok: boolean; detail: string }[] = [];
  checks.push({ name: 'node_version', ok: true, detail: process.version });
  checks.push({ name: 'target_repo', ok: existsSync(targetRepo), detail: targetRepo });
  checks.push({ name: 'omega_core', ok: existsSync(join('node_modules', '@future-agi', 'omega-core')), detail: 'node_modules/@future-agi/omega-core' });
  const tirionPath = join(process.env.LOCALAPPDATA || '', 'Programs', 'tirion', 'tirion.exe');
  checks.push({ name: 'tirion_cli', ok: existsSync(tirionPath), detail: existsSync(tirionPath) ? 'found' : 'missing' });
  const gitRes = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: targetRepo, encoding: 'utf8' });
  checks.push({ name: 'git_head', ok: gitRes.status === 0, detail: (gitRes.stdout || gitRes.stderr || '').trim().slice(0, 12) });
  checks.push({ name: 'groq_api_key', ok: Boolean(process.env.GROQ_API_KEY?.trim()), detail: process.env.GROQ_API_KEY?.trim() ? 'configured' : 'missing' });
  const envPath = join(targetRepo, '.env');
  const hasSonar = existsSync(envPath) && /SONAR_TOKEN\s*=\s*\S+/.test(readFileSync(envPath, 'utf8'));
  checks.push({ name: 'sonar_token_in_target_env', ok: hasSonar, detail: hasSonar ? 'configured' : 'missing' });
  let diskOk = true;
  let diskDetail = 'unknown';
  try {
    const st = statfsSync('.');
    const freeGb = (st.bavail * st.bsize) / (1024 ** 3);
    diskOk = freeGb >= 2;
    diskDetail = `${freeGb.toFixed(1)} GB free`;
  } catch { /* ignore */ }
  checks.push({ name: 'disk_space', ok: diskOk, detail: diskDetail });

  const allOk = checks.every((c) => c.ok);
  console.log(JSON.stringify({ workflow_id: workflowId, preflight: allOk ? 'PASS' : 'FAIL', checks }, null, 2));
  if (!allOk) process.exitCode = 1;
}

async function runLoop(resume: boolean) {
  let state = resume ? readState() : null;
  if (!state) {
    const now = new Date().toISOString();
    state = {
      workflow_id: workflowId,
      target_repo: targetRepo,
      duration_hours: durationHours,
      interval_ms: intervalMs,
      started_at: now,
      updated_at: now,
      ended_at: null,
      rounds_completed: 0,
      healthy_checks: 0,
      failed_checks: 0,
      incidents: [],
      status: 'running',
    };
    writeState(state);
    appendLog(`START duration_hours=${durationHours} interval_ms=${intervalMs} target=${targetRepo}`);
  } else {
    state.status = 'running';
    state.updated_at = new Date().toISOString();
    writeState(state);
    appendLog(`RESUME rounds_completed=${state.rounds_completed}`);
  }

  const deadline = new Date(state.started_at).getTime() + state.duration_hours * 3_600_000;
  while (Date.now() < deadline) {
    const round = state.rounds_completed + 1;
    const probe = await fetch('http://localhost:4000/api/health', { signal: AbortSignal.timeout(5000) })
      .then((r) => ({ ok: r.ok, status: r.status }))
      .catch((err) => ({ ok: false, status: err instanceof Error ? err.message : 'unreachable' }));

    state.rounds_completed = round;
    if (probe.ok) state.healthy_checks += 1;
    else state.failed_checks += 1;
    state.updated_at = new Date().toISOString();
    writeState(state);

    appendLog(`round=${round} agent=monitor op=health_check outcome=${probe.ok ? 'PASS' : 'FAIL'} status=${probe.status} next=${Date.now() + state.interval_ms < deadline ? 'wait' : 'complete'}`);
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(state.interval_ms, remaining));
  }

  state.status = 'completed';
  state.ended_at = new Date().toISOString();
  state.updated_at = state.ended_at;
  writeState(state);
  appendLog(`COMPLETE rounds=${state.rounds_completed} healthy=${state.healthy_checks} failed=${state.failed_checks}`);
}

function writeReport() {
  const s = readState();
  if (!s) {
    console.error(`No state found at ${statePath}`);
    process.exitCode = 1;
    return;
  }
  const elapsedMin = ((new Date(s.ended_at || s.updated_at).getTime() - new Date(s.started_at).getTime()) / 60000).toFixed(1);
  const report = [
    `# NightShift Execution Report: ${s.workflow_id}`,
    '',
    `- **Status:** ${s.status}`,
    `- **Target Repo:** \`${s.target_repo}\``,
    `- **Started (UTC):** ${s.started_at}`,
    `- **Updated/Ended (UTC):** ${s.ended_at || s.updated_at}`,
    `- **Elapsed:** ${elapsedMin} minutes`,
    `- **Rounds Completed:** ${s.rounds_completed}`,
    `- **Healthy Checks:** ${s.healthy_checks}`,
    `- **Failed Checks:** ${s.failed_checks}`,
    `- **Incidents:** ${s.incidents.length ? s.incidents.join(', ') : 'None recorded'}`,
    '',
    `Raw sanitized log: \`${logPath}\``,
    '',
  ].join('\n');
  const reportPath = join(subDir, 'morning-report.md');
  writeFileSync(reportPath, report, 'utf8');
  console.log(report);
  console.log(`Wrote ${reportPath}`);
}

if (cmd === 'preflight') runPreflight();
else if (cmd === 'start') await runLoop(false);
else if (cmd === 'resume') await runLoop(true);
else if (cmd === 'status') console.log(JSON.stringify(readState() ?? { workflow_id: workflowId, status: 'not_started' }, null, 2));
else if (cmd === 'report') writeReport();
else {
  console.error(`Unknown command: ${cmd}`);
  process.exitCode = 1;
}