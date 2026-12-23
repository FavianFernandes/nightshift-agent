import { loadNightMartConfig } from './monitoring/nightmart-config.js';
import { readTargetGitRevision } from './monitoring/nightmart-monitor.js';
import {
  openNightMartMonitoringWorkflow,
  validateNightMartPlan,
} from './workflows/nightmart-workflow.js';

const args = process.argv.slice(2);
function getFlag(name: string, fallback?: string): string | undefined {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const configPath = getFlag('--config', process.env.NIGHTSHIFT_NIGHTMART_CONFIG ?? 'config/nightmart-monitor.example.json')!;
const workflowId = getFlag(
  '--workflow-id',
  process.env.NIGHTSHIFT_WORKFLOW_ID || `nightmart-mon-${Date.now()}`,
)!;
const once = args.includes('--once');
const dryRun = args.includes('--dry-run');
const skipPlaywright = args.includes('--skip-playwright');
const rounds = once ? 1 : Number(getFlag('--rounds', process.env.NIGHTSHIFT_ROUNDS ?? '1'));
const intervalMs = Number(getFlag('--interval-ms', process.env.NIGHTSHIFT_INTERVAL_MS ?? '300000'));
const directory = getFlag('--directory', 'runs/nightmart-monitoring')!;

try {
  const config = loadNightMartConfig(configPath);
  const plan = { workflowId, rounds, intervalMs, skipPlaywright };
  validateNightMartPlan(plan);

  if (dryRun) {
    const rev = readTargetGitRevision(config.target_repo);
    const probeStatuses: Record<string, string> = {};
    for (const p of config.health_probes) {
      try {
        const res = await fetch(p.url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(p.timeout_ms) });
        void res.body?.cancel().catch(() => {});
        probeStatuses[p.id] = `HTTP_${res.status}`;
      } catch {
        probeStatuses[p.id] = 'UNREACHABLE';
      }
    }
    console.log(JSON.stringify({
      mode: 'dry-run',
      workflowId,
      target_repo: config.target_repo,
      application_revision: rev,
      server_mode: config.server_mode,
      health_probes: probeStatuses,
      browser_cohorts: config.browser_cohorts.map((c) => `${c.id}:${c.project}`),
      regional_probes_configured: config.regional_probes.length,
      repairs_dispatched: false,
    }, null, 2));
  } else {
    const workflow = await openNightMartMonitoringWorkflow(config, directory, {
      onRoleStart: (role, runId) => {
        console.log(`[nightmart] ${new Date().toISOString()} ${runId} starting ${role}`);
      },
    });
    try {
      const result = await workflow.run(plan);
      console.log(JSON.stringify(result, null, 2));
    } finally {
      workflow.close();
    }
  }
} catch (error) {
  const msg = error instanceof Error ? error.message : 'NightMart monitoring failed';
  console.error(msg.startsWith('NIGHTSHIFT_') ? msg : `NightMart monitoring error: ${msg}`);
  process.exitCode = 1;
}