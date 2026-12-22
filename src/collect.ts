import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { assessObservations } from './monitoring/classify.js';
import { collectObservations } from './monitoring/collect.js';
import { detectPartialOutages, uniqueObservations } from './monitoring/detect.js';
import { parseSourceConfig } from './monitoring/source-config.js';
import { LocalStore } from './store/local.js';

const [configFile, runId] = process.argv.slice(2);
if (!configFile || !runId) {
  console.error('Usage: npm run collect -- <source-config.json> <new-run-id>');
  process.exitCode = 1;
} else {
  try {
    const config = parseSourceConfig(JSON.parse(readFileSync(configFile, 'utf8')));
    const store = new LocalStore('runs/application-monitoring/observations.sqlite');
    try {
      if (store.readRun(runId)) throw new Error('Run ID already exists');
      const started_at = new Date().toISOString();
      const collected = await collectObservations(config, runId, dirname(configFile));
      const observations = uniqueObservations(collected.observations);
      const assessments = assessObservations(observations, config.correlation_window_ms, config.critical_comparison_keys);
      const incidents = detectPartialOutages(observations);
      store.startRun({ run_id: runId, started_at });
      store.saveBatch(runId, { observations, incidents });
      console.log(JSON.stringify({ run_id: runId, observation_count: observations.length,
        assessments, issues: collected.issues, partial_incident_ids: incidents.map(item => item.incident_id) }, null, 2));
    } finally {
      store.close();
    }
  } catch {
    // Endpoint URLs, import text, paths, and credentials never reach this error message.
    console.error('Collection failed. Check the monitoring configuration, local imports and use a new run ID.');
    process.exitCode = 1;
  }
}
