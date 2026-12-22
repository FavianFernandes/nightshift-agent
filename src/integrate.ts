import { join } from 'node:path';
import { openMonitoringWorkflow } from './workflows/monitoring.js';
import { planFromEnv } from './workflows/plan.js';
import { openSyntheticWorkers, WORKER_PROFILES, type WorkerProfile } from './workflows/synthetic-workers.js';

const directory = 'runs/synthetic-integration';
try {
  const plan = planFromEnv(process.env);
  const profile = (process.env.NIGHTSHIFT_WORKER_PROFILE ?? 'success') as WorkerProfile;
  if (!WORKER_PROFILES.includes(profile)) throw new Error('Unknown synthetic worker profile');
  const workers = openSyntheticWorkers(join(directory, 'workers.sqlite'), profile, (event, stage, key) => {
    console.log(`[synthetic workers] ${event} ${stage} ${key}`);
  });
  try {
    const workflow = await openMonitoringWorkflow(directory, undefined, undefined, workers.integration);
    try {
      console.log(JSON.stringify(await workflow.run(plan), null, 2));
    } finally {
      workflow.close();
    }
  } finally {
    workers.close();
  }
} catch (error) {
  const message = error instanceof Error ? error.message : '';
  console.error(/^(NIGHTSHIFT_|Unknown synthetic worker profile|Resume requires)/.test(message)
    ? message : 'Synthetic workflow failed. Resume with the same workflow ID, plan and worker profile.');
  process.exitCode = 1;
}
