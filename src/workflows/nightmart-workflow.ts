import { createHash, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import {
  entrypoint,
  isFunctionalSuspended,
  SqliteOmegaDurableTaskJournalStore,
  task,
} from '@future-agi/omega-core';
import type { Incident, Observation } from '../contracts/v1.js';
import { assessObservations } from '../monitoring/classify.js';
import { detectPartialOutages } from '../monitoring/detect.js';
import type { NightMartMonitorConfig } from '../monitoring/nightmart-config.js';
import {
  collectNightMartObservations,
  type NightMartCollectionOptions,
} from '../monitoring/nightmart-monitor.js';
import { processInstance, type RecoveryEvent } from '../store/history.js';
import { LocalStore } from '../store/local.js';
import { investigateEvidence, runRole, type Role } from './roles.js';

export interface NightMartMonitoringPlan {
  readonly workflowId: string;
  readonly rounds: number;
  readonly intervalMs: number;
  readonly skipPlaywright: boolean;
}

export function validateNightMartPlan(plan: NightMartMonitoringPlan): void {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(plan.workflowId)) {
    throw new Error('NIGHTSHIFT_WORKFLOW_ID must use 1-80 letters, digits, underscores or hyphens');
  }
  if (!Number.isInteger(plan.rounds) || plan.rounds < 1 || plan.rounds > 1440) {
    throw new Error('NIGHTSHIFT_ROUNDS must be an integer from 1 to 1440');
  }
  if (!Number.isInteger(plan.intervalMs) || plan.intervalMs < 1 || plan.intervalMs > 86_400_000) {
    throw new Error('NIGHTSHIFT_INTERVAL_MS must be an integer from 1 to 86400000');
  }
}

export async function openNightMartMonitoringWorkflow(
  config: NightMartMonitorConfig,
  directory = 'runs/nightmart-monitoring',
  options?: {
    readonly onRoleStart?: (role: Role, runId: string) => void | Promise<void>;
    readonly collectionOptions?: NightMartCollectionOptions;
  },
) {
  const configKey = createHash('sha256')
    .update(JSON.stringify([resolve(config.target_repo), config]))
    .digest('hex');

  const store = new LocalStore(join(directory, 'incidents.sqlite'));
  let invocation: { thread: string; id: string } | undefined;
  const audit = (kind: RecoveryEvent['kind'], step?: string, detail?: string) => {
    if (invocation) {
      store.audit(invocation.thread, {
        kind,
        at: new Date().toISOString(),
        invocation: invocation.id,
        process_instance: processInstance,
        pid: process.pid,
        step,
        detail,
      });
    }
  };

  const journal = await SqliteOmegaDurableTaskJournalStore.open(join(directory, 'omega.sqlite')).catch((err) => {
    store.close();
    throw err;
  });

  const savePlan = task('schedule-plan', (plan: NightMartMonitoringPlan) => ({
    plan,
    firstDueAt: Date.now(),
    configKey,
  }));

  const waitUntil = task('wait-until', async (dueAt: number) => {
    const remaining = dueAt - Date.now();
    if (remaining > 0) await sleep(remaining);
    return true;
  });

  const monitor = task('monitor', async (runId: string, skipPlaywright: boolean, dueAt: number) => {
    const started_at = new Date(dueAt).toISOString();
    store.startRun({ run_id: runId, started_at, collection_mode: 'authorized_collection' });
    const identity = { run_id: runId, incident_id: null, step_id: 'monitor' };
    const step = store.beginStep(identity, { started_at, input_ref: `nightmart:${configKey}` });
    if (step.disposition !== 'completed') {
      await options?.onRoleStart?.('monitor', runId);
      const { observations, issues } = await runRole('monitor', () =>
        collectNightMartObservations(config, runId, {
          ...options?.collectionOptions,
          evidenceDirectory: options?.collectionOptions?.evidenceDirectory ?? join(directory, 'evidence'),
          skipPlaywright,
        }),
      );
      store.completeStep(
        identity,
        { completed_at: new Date().toISOString(), output_ref: `${runId}/observations`, next_step: 'triage' },
        {
          observations,
          collectionIssues: issues,
          evidence: observations.map((item) => ({
            run_id: runId,
            evidence_id: item.observation_id,
            observation_id: item.observation_id,
            ref: item.raw_evidence_ref ?? item.source_ref,
          })),
        },
      );
    } else {
      audit('completed_task_skipped', 'monitor', `${runId}: NightMart receipt reused`);
    }
    const saved = store.readRun(runId);
    if (!saved) throw new Error('Missing NightMart monitoring run after commit');
    return { runId, observations: saved.observations, sourceIssues: store.readCollectionIssues(runId) };
  });

  const triage = task('triage', async (input: { runId: string; observations: readonly Observation[] }) => {
    const { runId, observations } = input;
    const identity = { run_id: runId, incident_id: null, step_id: 'triage' };
    const step = store.beginStep(identity, {
      started_at: new Date().toISOString(),
      input_ref: `${runId}/observations`,
    });
    if (step.disposition !== 'completed') {
      await options?.onRoleStart?.('triage', runId);
      const incidents = await runRole('triage', () => detectPartialOutages(observations));
      store.completeStep(
        identity,
        { completed_at: new Date().toISOString(), output_ref: `${runId}/incidents`, next_step: 'investigate' },
        { incidents },
      );
    } else {
      audit('completed_task_skipped', 'triage', `${runId}: saved detection reused`);
    }
    const saved = store.readRun(runId);
    if (!saved) throw new Error('Missing NightMart triage run after commit');
    const assessments = await runRole('triage', () =>
      assessObservations(observations, config.correlation_window_ms, config.critical_comparison_keys),
    );
    return { runId, incidents: saved.incidents, assessments };
  });

  const investigate = task(
    'investigate',
    async (
      runId: string,
      incidents: readonly Incident[],
      observations: readonly Observation[],
      assessments: ReturnType<typeof assessObservations>,
    ) => {
      for (const incident of incidents) {
        store.transition(incident, 'investigating', incident.evidence_observation_ids);
      }
      await options?.onRoleStart?.('investigate', runId);
      const findings = await runRole('investigate', () => investigateEvidence(incidents, observations));
      const reviews = await runRole('investigate', () =>
        assessments.map((assessment) => ({
          assessment,
          evidence: observations.filter((item) =>
            [
              ...assessment.check_observation_ids,
              ...assessment.log_observation_ids,
              ...assessment.complaint_observation_ids,
            ].includes(item.observation_id),
          ),
          root_cause: null,
          decision:
            assessment.classification === 'healthy_tested_cohorts'
              ? 'no_failure_observed'
              : assessment.classification === 'partial_failure' ||
                  assessment.classification === 'all_tested_cohorts_failed'
                ? 'independent_reproduction_required'
                : 'more_evidence_required',
        })),
      );
      return {
        runId,
        synthetic: observations.length > 0 && observations.every((o) => o.cohort.simulated),
        observationCount: observations.length,
        findings,
        reviews,
        finishedAt: Date.now(),
      };
    },
  );

  const name = 'nightshift-nightmart-monitoring-v1';
  const workflow = entrypoint({ name, journal }, async (requested: NightMartMonitoringPlan) => {
    const schedule = await savePlan(requested);
    if (!isDeepStrictEqual(schedule.plan, requested) || schedule.configKey !== configKey) {
      throw new Error('Resume requires the original NightMart monitoring plan and configuration');
    }
    type RoundResult = Awaited<ReturnType<typeof investigate>> & {
      collection_mode: 'authorized_collection';
      sourceIssues: ReturnType<LocalStore['readCollectionIssues']>;
    };
    const rounds: RoundResult[] = [];
    let dueAt = schedule.firstDueAt;
    for (let index = 1; index <= requested.rounds; index++) {
      const runId = `${requested.workflowId}:${index}`;
      await waitUntil(dueAt);
      const monitored = await monitor(runId, requested.skipPlaywright, dueAt);
      const triaged = await triage(monitored);
      const correlationScope = JSON.stringify([name, configKey]);
      for (const incident of triaged.incidents) {
        store.recordOccurrence(incident, monitored.observations, correlationScope);
      }
      const investigated = await investigate(
        triaged.runId,
        triaged.incidents,
        monitored.observations,
        triaged.assessments,
      );
      for (const incident of triaged.incidents) {
        if (investigated.findings.some((f) => f.incident_id === incident.incident_id)) {
          store.transition(
            incident,
            'investigated',
            incident.evidence_observation_ids,
            'Phase 15B monitoring only; repair dispatch disabled',
          );
        }
      }
      rounds.push({
        ...investigated,
        collection_mode: 'authorized_collection',
        sourceIssues: monitored.sourceIssues,
      });
      dueAt = investigated.finishedAt + requested.intervalMs;
    }
    return rounds;
  });

  return {
    async run(plan: NightMartMonitoringPlan) {
      validateNightMartPlan(plan);
      if (invocation) throw new Error('NightMart monitoring workflow is already running on this handle');
      const previous = store.lastInvocation(plan.workflowId);
      invocation = { thread: plan.workflowId, id: randomUUID() };
      try {
        audit('invocation_started');
        if (previous && previous.process_instance !== processInstance) {
          audit('process_restart', undefined, `Previous workflow invocation ran in process ${previous.pid}`);
        }
        if (previous) audit('resume_started');
        const result = await workflow.invoke(plan, { threadId: plan.workflowId });
        if (isFunctionalSuspended(result)) throw new Error('Unexpected Omega workflow suspension');
        return result;
      } finally {
        invocation = undefined;
      }
    },
    state(workflowId: string) {
      return workflow.getState({ threadId: workflowId });
    },
    close() {
      try {
        journal.close();
      } finally {
        store.close();
      }
    },
  };
}