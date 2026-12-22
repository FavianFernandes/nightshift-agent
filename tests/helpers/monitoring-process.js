import { setTimeout as sleep } from 'node:timers/promises';
import { openMonitoringWorkflow } from '../../dist/workflows/monitoring.js';

const [mode, directory] = process.argv.slice(2);
const plan = { workflowId: 'restart', scenario: 'repeated', rounds: 1, intervalMs: 10 };
const send = message => new Promise((resolve, reject) => {
  process.send(message, error => error ? reject(error) : resolve());
});
const workflow = await openMonitoringWorkflow(directory, async role => {
  await send({ role });
  if (mode === 'interrupt' && role === 'triage') await sleep(120_000);
});
try {
  await send({ before: await workflow.state(plan.workflowId) });
  const result = await workflow.run(plan);
  await send({ result, after: await workflow.state(plan.workflowId) });
} finally {
  workflow.close();
  process.disconnect();
}
