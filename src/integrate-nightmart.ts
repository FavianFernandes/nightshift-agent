import {
  openNightMartBridgeWorkflow,
  validateBridgePlan,
  type BridgeExecutionMode,
  type NightMartBridgePlan,
} from './workflows/nightmart-workers.js';

const args = process.argv.slice(2);
function getFlag(name: string, fallback?: string): string | undefined {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const mode: BridgeExecutionMode = args.includes('--live-repair')
  ? 'live_repair'
  : args.includes('--repair-dry-run')
    ? 'repair_dry_run'
    : 'reproduce_only';

const plan: NightMartBridgePlan = {
  workflowId: getFlag('--workflow-id', process.env.NIGHTSHIFT_WORKFLOW_ID || `nm-bridge-${Date.now()}`)!,
  incidentId: getFlag('--incident-id', 'INC-001')!,
  targetRepo: getFlag('--target-repo', 'D:\\nightmart-demo')!,
  repository: getFlag('--repository', 'Kushalsamantri/nightmart-demo')!,
  attempt: Number(getFlag('--attempt', '1')),
  mode,
  expectedBaseSha: getFlag('--expected-base-sha') ?? null,
  tirionPromptFlag: getFlag('--tirion-flag', process.env.TIRION_PROMPT_FLAG || '--prompt')!,
};
const directory = getFlag('--directory', 'runs/nightmart-bridge')!;

try {
  validateBridgePlan(plan);
  const wf = await openNightMartBridgeWorkflow(directory, {
    onStage: (stage, detail) => console.log(`[nightmart-bridge] ${new Date().toISOString()} ${stage}: ${detail}`),
  });
  try {
    const outcome = await wf.run(plan);
    console.log(JSON.stringify(outcome, null, 2));
    if (outcome.stage === 'reconciliation_unresolved' || outcome.stage === 'repair_blocked_or_failed') {
      process.exitCode = 1;
    }
  } finally {
    wf.close();
  }
} catch (error) {
  const msg = error instanceof Error ? error.message : 'NightMart bridge failed';
  console.error(msg.startsWith('NIGHTSHIFT_') ? msg : `NightMart bridge error: ${msg}`);
  process.exitCode = 1;
}