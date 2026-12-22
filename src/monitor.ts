import { openMonitoringWorkflow } from './workflows/monitoring.js';
import { planFromEnv } from './workflows/plan.js';
import { groqInvestigator, type Investigator } from './workflows/live-investigation.js';
import { liveConfig } from './config.js';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseSourceConfig } from './monitoring/source-config.js';

const smoke = process.argv.includes('--investigation-smoke');
const live = smoke || process.argv.includes('--live-investigation');
let investigator: Investigator | undefined;
let plan: ReturnType<typeof planFromEnv> | undefined;
let collection: Parameters<typeof openMonitoringWorkflow>[4];
try {
  if (process.argv.includes('--collection')) {
    const configFile = process.env.NIGHTSHIFT_SOURCE_CONFIG;
    if (live || !configFile) throw new Error('NIGHTSHIFT_SOURCE_CONFIG is required for deterministic collection mode.');
    collection = { config: parseSourceConfig(JSON.parse(readFileSync(configFile, 'utf8'))), baseDirectory: dirname(configFile) };
  }
  if (live) {
    const provider = process.env.OMEGA_LIVE_PROVIDER?.trim() || 'groq';
    if (provider !== 'groq') throw new Error('Live investigation requires OMEGA_LIVE_PROVIDER=groq.');
    const config = liveConfig({ OMEGA_LIVE_PROVIDER: provider, GROQ_API_KEY: process.env.GROQ_API_KEY });
    investigator = groqInvestigator(config.model);
  }
  plan = planFromEnv(smoke ? {
    NIGHTSHIFT_WORKFLOW_ID: process.env.NIGHTSHIFT_WORKFLOW_ID, NIGHTSHIFT_SCENARIO: 'localized', NIGHTSHIFT_ROUNDS: '1',
  } : collection ? { ...process.env, NIGHTSHIFT_SCENARIO: 'healthy' } : process.env);
} catch (error) {
  // Never print provider exceptions, which can contain request data.
  const message = error instanceof Error ? error.message : '';
  console.error(/^(NIGHTSHIFT_|Live investigation requires|Groq live mode requires)/.test(message)
    ? message : 'Invalid monitoring configuration. Check the provider and workflow settings.');
  process.exitCode = 1;
}

if (plan) {
  try {
    const directory = collection ? 'runs/recurring-collection' : live ? 'runs/live-investigation' : undefined;
    const workflow = await openMonitoringWorkflow(directory, (role, runId) => {
      console.log(`[${collection ? 'authorized_collection' : 'synthetic'}] ${new Date().toISOString()} ${runId} starting ${role}`);
    }, investigator, undefined, collection);
    try {
      const result = await workflow.run(plan);
      if (smoke && !result.some(round => round.findings.some(finding => finding.analysis))) {
        throw new Error('No validated investigation result');
      }
      console.log(JSON.stringify(result, null, 2));
    } finally {
      workflow.close();
    }
  } catch {
    console.error('Monitoring workflow failed. Use the same workflow ID, scenario, round count and interval to resume.');
    process.exitCode = 1;
  }
}
