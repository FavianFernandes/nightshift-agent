import type { Cohort, Observation } from '../contracts/v1.js';
import { activeComparisons, cohortKey, uniqueObservations } from './detect.js';

export interface Assessment {
  readonly classification: 'healthy_tested_cohorts' | 'partial_failure' | 'all_tested_cohorts_failed' |
    'isolated_complaint' | 'insufficient_evidence';
  readonly run_id: string;
  readonly journey: string;
  readonly comparison_key: string;
  readonly application_revision?: string;
  readonly source_type: Observation['source_type'];
  readonly simulated: boolean;
  readonly severity: 'P2' | 'P3' | 'P4' | null;
  readonly confidence: 'low' | 'moderate' | 'high';
  readonly untested_impact: 'unknown';
  readonly failing_cohorts: readonly Cohort[];
  readonly healthy_controls: readonly Cohort[];
  readonly inconclusive_cohorts: readonly Cohort[];
  readonly check_observation_ids: readonly string[];
  readonly log_observation_ids: readonly string[];
  readonly complaint_observation_ids: readonly string[];
}

function context(item: Observation) {
  return { run_id: item.run_id, journey: item.cohort.journey, comparison_key: item.comparison_key,
    ...(item.application_revision === undefined ? {} : { application_revision: item.application_revision }),
    simulated: item.cohort.simulated, source_type: item.source_type, untested_impact: 'unknown' as const };
}

export function assessObservations(input: readonly Observation[], windowMs = 60_000,
  criticalComparisons: readonly string[] = []): Assessment[] {
  if (!Number.isInteger(windowMs) || windowMs < 1 || windowMs > 300_000) throw new Error('Invalid correlation window');
  const observations = uniqueObservations(input);
  const passive = observations.filter(item => item.source_type === 'external_complaint' ||
    (item.source_type === 'structured_log' && item.result === 'fail'));
  const passiveKey = (item: Observation) => JSON.stringify([item.run_id, item.source_type, item.comparison_key,
    item.cohort.journey, item.cohort.simulated, item.application_revision, cohortKey(item)]);
  const related = new Set<Observation>();
  const assessments: Assessment[] = [];
  const groups = activeComparisons(observations);
  for (const key of [...groups.keys()].sort()) {
    const samples = [...groups.get(key)!.values()];
    const failed = samples.filter(sample => !sample.conflicting && sample.observation.result === 'fail');
    const passed = samples.filter(sample => !sample.conflicting && sample.observation.result === 'pass');
    const inconclusive = samples.filter(sample => sample.conflicting || sample.observation.result === 'unknown');
    const classification = failed.length && passed.length ? 'partial_failure' :
      failed.length >= 2 && failed.length === samples.length ? 'all_tested_cohorts_failed' :
      passed.length === samples.length ? 'healthy_tested_cohorts' : 'insufficient_evidence';
    const observed = classification === 'partial_failure' || classification === 'all_tested_cohorts_failed';
    const { observation: anchor } = samples[0];
    const logs = new Set<string>();
    const complaints = new Set<string>();
    let corroborated = 0;
    for (const { observation: failure } of failed) {
      const matching = passive.filter(item => item.run_id === failure.run_id && item.comparison_key === failure.comparison_key &&
        item.cohort.journey === failure.cohort.journey && item.cohort.simulated === failure.cohort.simulated &&
        item.application_revision === failure.application_revision &&
        cohortKey(item) === cohortKey(failure) && Math.abs(Date.parse(item.timestamp) - Date.parse(failure.timestamp)) <= windowMs);
      if (matching.some(item => item.source_type === 'structured_log')) corroborated++;
      for (const signal of matching) {
        related.add(signal);
        (signal.source_type === 'structured_log' ? logs : complaints).add(signal.observation_id);
      }
    }
    assessments.push({ ...context(anchor), classification,
      severity: classification === 'healthy_tested_cohorts' ? null : observed ?
        (classification === 'all_tested_cohorts_failed' && criticalComparisons.includes(anchor.comparison_key) ? 'P2' : 'P3') : 'P4',
      confidence: observed ? (corroborated === failed.length ? 'high' : 'moderate') :
        classification === 'healthy_tested_cohorts' ? 'moderate' : 'low',
      failing_cohorts: failed.map(({ observation }) => observation.cohort),
      healthy_controls: passed.map(({ observation }) => observation.cohort),
      inconclusive_cohorts: inconclusive.map(({ observation }) => observation.cohort),
      check_observation_ids: samples.flatMap(sample => sample.conflicting ? sample.latestIds : [sample.observation.observation_id]).sort(),
      log_observation_ids: [...logs].sort(), complaint_observation_ids: [...complaints].sort(),
    });
  }
  const unmatched = new Map<string, Observation[]>();
  for (const item of passive.filter(item => !related.has(item))) {
    const key = passiveKey(item);
    const group = unmatched.get(key);
    if (group) group.push(item);
    else unmatched.set(key, [item]);
  }
  for (const key of [...unmatched.keys()].sort()) {
    const items = unmatched.get(key)!;
    const complaint = items[0].source_type === 'external_complaint';
    const ids = items.map(item => item.observation_id).sort();
    assessments.push({ ...context(items[0]), classification: complaint ? 'isolated_complaint' : 'insufficient_evidence',
      severity: 'P4', confidence: 'low', failing_cohorts: [], healthy_controls: [], inconclusive_cohorts: [],
      check_observation_ids: [], log_observation_ids: complaint ? [] : ids, complaint_observation_ids: complaint ? ids : [],
    });
  }
  return assessments;
}
