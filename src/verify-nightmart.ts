import {
  openNightMartVerifyWorkflow,
  validateVerifyPlan,
  type NightMartVerifyPlan,
} from './workflows/nightmart-verify.js';

const args = process.argv.slice(2);
function getFlag(name: string, fallback?: string): string | undefined {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const plan: NightMartVerifyPlan = {
  workflowId: getFlag('--workflow-id', process.env.NIGHTSHIFT_WORKFLOW_ID || `nm-verify-${Date.now()}`)!,
  incidentId: getFlag('--incident-id', 'INC-001')!,
  targetRepo: getFlag('--target-repo', 'D:\\nightmart-demo')!,
  repository: getFlag('--repository', 'Kushalsamantri/nightmart-demo')!,
  attempt: Number(getFlag('--attempt', '1')),
  baseRef: getFlag('--base', 'incident/INC-001-webkit-checkout')!,
  expectedCandidateSha: getFlag('--expected-candidate-sha') ?? null,
  prNumber: getFlag('--pr-number', process.env.SONAR_PR_NUMBER || undefined) ?? null,
  sonarProjectKey: getFlag('--sonar-project-key', process.env.SONAR_PROJECT_KEY || undefined) ?? null,
  envFile: getFlag('--env-file') ?? null,
};
const directory = getFlag('--directory', 'runs/nightmart-verify')!;

try {
  validateVerifyPlan(plan);
  const wf = await openNightMartVerifyWorkflow(directory, {
    onStage: (stage, detail) => console.log(`[nightmart-verify] ${new Date().toISOString()} ${stage}: ${detail}`),
  });
  try {
    const outcome = await wf.run(plan);
    console.log(JSON.stringify(outcome, null, 2));
    if (outcome.stage !== 'verified_awaiting_review') {
      process.exitCode = 1;
    }
  } finally {
    wf.close();
  }
} catch (error) {
  const msg = error instanceof Error ? error.message : 'NightMart verification failed';
  console.error(msg.startsWith('NIGHTSHIFT_') ? msg : `NightMart verification error: ${msg}`);
  process.exitCode = 1;
}