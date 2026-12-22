import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { openMonitoringWorkflow } from '../../dist/workflows/monitoring.js';
import { openSyntheticWorkers } from '../../dist/workflows/synthetic-workers.js';

const [mode, dir] = process.argv.slice(2);
const plan = { workflowId: 'repair-restart', scenario: 'repeated', rounds: 1, intervalMs: 10 };
const send = data => new Promise((resolve, reject) => process.send(data, error => error ? reject(error) : resolve()));
const workers = openSyntheticWorkers(join(dir, 'workers.sqlite'), 'success', async (event, stage, key) => {
  await send({ event, stage, key });
  if (mode === 'interrupt' && event === 'accepted' && stage === 'repair') await sleep(120_000);
});
try {
  const workflow = await openMonitoringWorkflow(dir, undefined, undefined, workers.integration);
  try {
    await send({ before: await workflow.state(plan.workflowId) });
    await send({ result: await workflow.run(plan) });
  } finally {
    workflow.close();
  }
} finally {
  workers.close();
  process.disconnect();
}
