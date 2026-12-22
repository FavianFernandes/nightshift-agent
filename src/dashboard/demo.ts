import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { openMonitoringWorkflow } from '../workflows/monitoring.js';
import { openSyntheticWorkers } from '../workflows/synthetic-workers.js';

type Demo = { run_id: string; state: 'running' | 'completed' | 'failed'; started_at: string; finished_at: string | null };

export function createDemoAction(root: string) {
  let latest: Demo | null = null;
  async function run(workflowId: string, demo: Demo) {
    try {
      const directory = join(root, 'synthetic-integration');
      const workers = openSyntheticWorkers(join(directory, 'workers.sqlite'), 'success');
      try {
        const workflow = await openMonitoringWorkflow(directory, undefined, undefined, workers.integration);
        try {
          await workflow.run({ workflowId, scenario: 'repeated', rounds: 1, intervalMs: 60_000 });
        } finally { workflow.close(); }
      } finally { workers.close(); }
      demo.state = 'completed';
    } catch {
      demo.state = 'failed';
    } finally {
      demo.finished_at = new Date().toISOString();
    }
  }
  return {
    current: () => latest,
    start() {
      if (latest?.state === 'running') return null;
      const workflowId = `dashboard-demo-${randomUUID()}`;
      latest = { run_id: `${workflowId}:1`, state: 'running', started_at: new Date().toISOString(), finished_at: null };
      // Reply before starting the workflow; its progress is read from the existing stores.
      const demo = latest;
      setImmediate(() => { void run(workflowId, demo); });
      return latest;
    },
  };
}
