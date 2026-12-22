import { once } from 'node:events';
import { join } from 'node:path';
import { createDashboardServer } from '../../dist/dashboard/server.js';
import { openMonitoringWorkflow } from '../../dist/workflows/monitoring.js';
import { openSyntheticWorkers } from '../../dist/workflows/synthetic-workers.js';

const root = process.argv[2];
const directory = join(root, 'synthetic-integration');
const workers = openSyntheticWorkers(join(directory, 'workers.sqlite'), 'success');
try {
  const workflow = await openMonitoringWorkflow(directory, undefined, undefined, workers.integration);
  try { await workflow.run({ workflowId: 'voice-test', scenario: 'india-android', rounds: 1, intervalMs: 1 }); }
  finally { workflow.close(); }
} finally { workers.close(); }
const server = createDashboardServer(root);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
console.log(server.address().port);
process.stdin.resume();
await once(process.stdin, 'end');
server.close();
