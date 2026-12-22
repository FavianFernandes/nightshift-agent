import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { assessObservations, type Assessment } from '../monitoring/classify.js';
import { collectObservations } from '../monitoring/collect.js';
import type { SourceConfig } from '../monitoring/source-config.js';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { entrypoint, isFunctionalSuspended, SqliteOmegaDurableTaskJournalStore, task } from '@future-agi/omega-core';
import type { Incident, Observation } from '../contracts/v1.js';
import { detectPartialOutages } from '../monitoring/detect.js';
import { LocalStore } from '../store/local.js';
import { processInstance, type RecoveryEvent } from '../store/history.js';
import { syntheticObservations, type Scenario } from './fixtures.js';
import { validatePlan, type MonitoringPlan } from './plan.js';
import { investigateEvidence, runRole, type Role } from './roles.js';
import type { Investigator } from './live-investigation.js';
import { createWorkerPipeline } from './worker-pipeline.js';
import type { WorkerIntegration } from './worker-ports.js';

export async function openMonitoringWorkflow(
  directory = 'runs/monitoring',
  onRoleStart?: (role: Role, runId: string) => void | Promise<void>,
  investigator?: Investigator,
  integration?: WorkerIntegration,
  collection?: { config: SourceConfig; baseDirectory: string },
) {
  if (collection && (integration || investigator)) throw new Error('Collection mode supports deterministic investigation only; worker dispatch is disabled');
  const collectionKey = collection ? createHash('sha256').update(JSON.stringify([
    resolve(collection.baseDirectory), collection.config,
  ])).digest('hex') : null;
  const store = new LocalStore(join(directory, 'incidents.sqlite'));
  let invocation: { thread: string; id: string } | undefined;
  const audit = (kind: RecoveryEvent['kind'], step?: string, detail?: string) => {
    if (invocation) store.audit(invocation.thread, {
      kind, at: new Date().toISOString(), invocation: invocation.id, process_instance: processInstance, pid: process.pid, step, detail,
    });
  };
  const { pipeline, journal } = await (async () => {
    try {
      const pipeline = integration ? createWorkerPipeline(store, integration, audit) : undefined;
      const journal = await SqliteOmegaDurableTaskJournalStore.open(join(directory, 'omega.sqlite'));
      return { pipeline, journal };
    } catch (error) {
      store.close();
      throw error;
    }
  })();

  const savePlan = task('schedule-plan', (plan: MonitoringPlan) => ({
    plan, firstDueAt: Date.now(), investigationModel: investigator?.model ?? null, workerPlan: pipeline?.plan ?? null, collectionKey,
  }));
  const waitUntil = task('wait-until', async (dueAt: number) => {
    const remaining = dueAt - Date.now();
    if (remaining > 0) await sleep(remaining);
    return true;
  });

  const monitor = task('monitor', async (runId: string, scenario: Scenario, dueAt: number) => {
    const started_at = new Date(dueAt).toISOString();
    store.startRun({ run_id: runId, started_at, ...(collection ? { collection_mode: 'authorized_collection' as const } : {}) });
    const identity = { run_id: runId, incident_id: null, step_id: 'monitor' };
    const step = store.beginStep(identity, { started_at, input_ref: collection ? `collection:${collectionKey}` : `fixture:${scenario}` });
    if (step.disposition !== 'completed') {
      // An uncommitted collection may repeat authorized, read-only GETs and imports.
      await onRoleStart?.('monitor', runId);
      const { observations, issues } = await runRole('monitor', () => {
        if (collection) return collectObservations(collection.config, runId, collection.baseDirectory);
        return { observations: syntheticObservations(scenario, runId), issues: [] };
      });
      store.completeStep(identity, {
        completed_at: new Date().toISOString(), output_ref: `${runId}/observations`, next_step: 'triage',
      }, {
        observations,
        collectionIssues: issues,
        evidence: observations.map(item => ({
          run_id: runId,
          evidence_id: item.observation_id,
          observation_id: item.observation_id,
          ref: item.raw_evidence_ref ?? item.source_ref,
        })),
      });
    }
    else audit('completed_task_skipped', 'monitor', `${runId}: local receipt reused`);
    // Use the same deduplicated receipt whether this task ran or the local commit preceded a crash.
    const saved = store.readRun(runId);
    if (!saved) throw new Error('Missing monitoring run after commit');
    return { runId, observations: saved.observations, ...(collection ? { sourceIssues: store.readCollectionIssues(runId) } : {}) };
  });

  const triage = task('triage', async (input: { runId: string; observations: readonly Observation[] }) => {
    const { runId, observations } = input;
    const identity = { run_id: runId, incident_id: null, step_id: 'triage' };
    const step = store.beginStep(identity, { started_at: new Date().toISOString(), input_ref: `${runId}/observations` });
    if (step.disposition !== 'completed') {
      // A pending detection may also be retried because it is deterministic and local.
      await onRoleStart?.('triage', runId);
      const incidents = await runRole('triage', () => detectPartialOutages(observations));
      store.completeStep(identity, {
        completed_at: new Date().toISOString(), output_ref: `${runId}/incidents`, next_step: 'investigate',
      }, { incidents });
    }
    const saved = store.readRun(runId);
    if (!saved) throw new Error('Missing triage run after commit');
    if (step.disposition === 'completed') audit('completed_task_skipped', 'triage', `${runId}: saved detection reused`);
    const assessments = collection ? await runRole('triage', () => assessObservations(observations,
      collection.config.correlation_window_ms, collection.config.critical_comparison_keys)) : undefined;
    return { runId, incidents: saved.incidents, ...(assessments ? { assessments } : {}) };
  });

  const analyzeIncident = task('analyze-incident', async (incident: Incident, observations: readonly Observation[]) => {
    if (!investigator) throw new Error('Live investigator is not configured');
    return investigator.analyze(incident, observations.filter(item => incident.evidence_observation_ids.includes(item.observation_id)));
  });

  const investigate = task('investigate', async (runId: string, incidents: readonly Incident[],
    observations: readonly Observation[], assessments?: readonly Assessment[]) => {
    for (const incident of incidents) store.transition(incident, 'investigating', incident.evidence_observation_ids);
    await onRoleStart?.('investigate', runId);
    const base = () => investigateEvidence(incidents, observations);
    const findings: (ReturnType<typeof base>[number] & { analysis?: Awaited<ReturnType<Investigator['analyze']>> })[] =
      investigator ? base() : await runRole('investigate', base);
    if (investigator) {
      // Each paid analysis is journaled independently before proceeding to another incident.
      for (const [index, incident] of incidents.entries()) {
        findings[index] = { ...findings[index], analysis: await analyzeIncident(incident, observations) };
      }
    }
    const reviews = assessments ? await runRole('investigate', () => assessments.map(assessment => ({
      assessment,
      evidence: observations.filter(item => [...assessment.check_observation_ids, ...assessment.log_observation_ids,
        ...assessment.complaint_observation_ids].includes(item.observation_id)),
      root_cause: null,
      decision: assessment.classification === 'healthy_tested_cohorts' ? 'no_failure_observed' :
        assessment.classification === 'partial_failure' || assessment.classification === 'all_tested_cohorts_failed'
          ? 'independent_reproduction_required' : 'more_evidence_required',
    }))) : undefined;
    return { runId, synthetic: observations.length ? observations.every(item => item.cohort.simulated) : !collection,
      observationCount: observations.length, findings, finishedAt: Date.now(), ...(reviews ? { reviews } : {}) };
  });

  const integrate = task('integrate-round', async (incidents: readonly Incident[],
    findings: Awaited<ReturnType<typeof investigate>>['findings']) => {
    if (!pipeline) throw new Error('Worker pipeline is not configured');
    const outcomes: Awaited<ReturnType<typeof pipeline.process>>[] = [];
    for (const incident of incidents) {
      outcomes.push(await pipeline.process(incident, findings.find(item => item.incident_id === incident.incident_id)));
    }
    return { outcomes, finishedAt: Date.now() };
  });

  const name = collection ? 'nightshift-authorized-collection-v1' : pipeline ? 'nightshift-synthetic-integration-v1' :
    investigator ? 'nightshift-live-investigation-v1' : 'nightshift-monitoring-v1';
  const auditedJournal = {
    get: journal.get.bind(journal),
    async list(filter: Parameters<typeof journal.list>[0]) {
      const records = await journal.list(filter);
      // Omega's exact activity lookup returns a completed result instead of running its body.
      if (filter?.stepId && filter.stepKind === 'activity' && records.some(item => item.status === 'succeeded')) {
        audit('completed_task_skipped', filter.stepId, 'Omega journal result reused');
      }
      return records;
    },
    async save(record: Parameters<typeof journal.save>[0]) {
      const prior = record.status === 'started' && record.stepKind === 'activity' ? await journal.list({
        taskId: record.taskId, epochId: record.epochId, stepId: record.stepId,
      }) : [];
      const result = await journal.save(record);
      if (prior.some(item => item.idempotencyKey !== record.idempotencyKey)) {
        audit('retry_started', record.stepId, 'Omega started a new attempt; worker dispatch still obeys reconciliation rules');
      }
      return result;
    },
  };
  const workflow = entrypoint({ name, journal: auditedJournal }, async (requested: MonitoringPlan) => {
    const schedule = await savePlan(requested);
    if (!isDeepStrictEqual(schedule.plan, requested) ||
        (schedule.investigationModel ?? null) !== (investigator?.model ?? null) ||
        (schedule.collectionKey ?? null) !== collectionKey ||
        !isDeepStrictEqual(schedule.workerPlan ?? null, pipeline?.plan ?? null)) {
      throw new Error('Resume requires the original monitoring plan, investigation model and worker profile');
    }
    type Outcomes = Awaited<ReturnType<typeof integrate>>['outcomes'];
    const rounds: (Awaited<ReturnType<typeof investigate>> & { worker_outcomes?: Outcomes; collection_mode?: 'authorized_collection'; sourceIssues?: ReturnType<LocalStore['readCollectionIssues']> })[] = [];
    let dueAt = schedule.firstDueAt;
    for (let index = 1; index <= requested.rounds; index++) {
      const runId = `${requested.workflowId}:${index}`;
      await waitUntil(dueAt);
      const monitored = await monitor(runId, requested.scenario, dueAt);
      const triaged = await triage(monitored);
      const correlationScope = JSON.stringify([name, collectionKey, collection ? null : requested.scenario]);
      for (const incident of triaged.incidents) store.recordOccurrence(incident, monitored.observations, correlationScope);
      // Preserve original task arguments for replay of pre-collection journals.
      const investigated = collection
        ? await investigate(triaged.runId, triaged.incidents, monitored.observations, triaged.assessments)
        : await investigate(triaged.runId, triaged.incidents, monitored.observations);
      for (const incident of triaged.incidents) {
        if (investigated.findings.some(item => item.incident_id === incident.incident_id)) {
          store.transition(incident, 'investigated', incident.evidence_observation_ids,
            pipeline ? undefined : 'Independent reproduction has not been performed; no repair dispatched');
        }
      }
      if (collection) {
        rounds.push({ ...investigated, collection_mode: 'authorized_collection', sourceIssues: monitored.sourceIssues });
        dueAt = investigated.finishedAt + requested.intervalMs;
        continue;
      }
      if (pipeline) {
        const worked = await integrate(triaged.incidents, investigated.findings);
        rounds.push({ ...investigated, worker_outcomes: worked.outcomes, finishedAt: worked.finishedAt });
        dueAt = worked.finishedAt + requested.intervalMs;
      } else {
        rounds.push(investigated);
        dueAt = investigated.finishedAt + requested.intervalMs;
      }
    }
    return rounds;
  });

  return {
    async run(plan: MonitoringPlan) {
      validatePlan(plan);
      if (invocation) throw new Error('A monitoring workflow is already running on this handle');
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
      } finally { invocation = undefined; }
    },
    state(workflowId: string) { return workflow.getState({ threadId: workflowId }); },
    close() {
      try { journal.close(); } finally { store.close(); }
    },
  };
}
