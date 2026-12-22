import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { SCHEMA_VERSION, type ActiveSource, type Incident, type Observation } from '../contracts/v1.js';

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const cohortKey = ({ cohort: { region, device, os, browser } }: Observation) =>
  JSON.stringify([region, device, os, browser]);

export function uniqueObservations(observations: readonly Observation[]): Observation[] {
  const unique = new Map<string, Observation>();
  for (const observation of observations) {
    if (observation.schema_version !== SCHEMA_VERSION || observation.cohort.schema_version !== SCHEMA_VERSION) {
      throw new Error('Unsupported monitoring schema version');
    }
    const timestamp = Date.parse(observation.timestamp);
    if (observation.timestamp.length !== 24 || !Number.isFinite(timestamp) ||
        new Date(timestamp).toISOString() !== observation.timestamp) {
      throw new Error('Observation timestamp must be canonical UTC ISO 8601');
    }

    const key = JSON.stringify([observation.run_id, observation.observation_id]);
    const previous = unique.get(key);
    if (previous && !isDeepStrictEqual(previous, observation)) {
      throw new Error('Conflicting observations share the same ID within a run');
    }
    if (!previous) unique.set(key, observation);
  }
  return [...unique.values()];
}

type ActiveObservation = Observation & { readonly source_type: ActiveSource };
type Sample = { observation: ActiveObservation; conflicting: boolean; latestIds: string[] };

export function activeComparisons(observations: readonly Observation[]): Map<string, Map<string, Sample>> {
  const active = uniqueObservations(observations).filter((item): item is ActiveObservation =>
    item.source_type === 'api_probe' || item.source_type === 'browser_journey');
  const groups = new Map<string, Map<string, Sample>>();
  const ordered = active.sort((a, b) =>
    compare(b.timestamp, a.timestamp) || compare(a.observation_id, b.observation_id));

  for (const observation of ordered) {
    const { run_id, source_type, comparison_key, cohort } = observation;
    const scope = [SCHEMA_VERSION, run_id, cohort.journey, source_type, comparison_key, cohort.simulated];
    // Keep legacy incident IDs stable for previously journaled observations.
    if (observation.application_revision !== undefined) scope.push(observation.application_revision);
    const groupKey = JSON.stringify(scope);
    let cohorts = groups.get(groupKey);
    if (!cohorts) groups.set(groupKey, cohorts = new Map());

    const key = cohortKey(observation);
    const sample = cohorts.get(key);
    if (!sample) {
      cohorts.set(key, { observation, conflicting: false, latestIds: [observation.observation_id] });
    } else if (sample.observation.timestamp === observation.timestamp) {
      sample.latestIds.push(observation.observation_id);
      if (sample.observation.result !== observation.result) sample.conflicting = true;
    }
  }

  return groups;
}

/** Evaluate a batch of normalized observations without I/O or mutable incident state. */
export function detectPartialOutages(observations: readonly Observation[]): Incident[] {
  const incidents: Incident[] = [];
  for (const [groupKey, cohorts] of activeComparisons(observations)) {
    const samples = [...cohorts.values()].filter(sample => !sample.conflicting).map(sample => sample.observation);
    const failing = samples.filter(sample => sample.result === 'fail');
    const passing = samples.filter(sample => sample.result === 'pass');
    const latest = samples.find(sample => sample.result !== 'unknown');
    if (!latest || !failing.length || !passing.length) continue;

    const { run_id, timestamp, source_type, comparison_key, cohort: { journey, simulated } } = latest;
    incidents.push({
      schema_version: SCHEMA_VERSION,
      incident_id: `partial-${createHash('sha256').update(groupKey).digest('hex')}`,
      run_id,
      kind: 'potential_partial_outage',
      status: 'OBSERVED',
      journey,
      source_type,
      comparison_key,
      ...(latest.application_revision === undefined ? {} : { application_revision: latest.application_revision }),
      simulated,
      observed_at: timestamp,
      affected_cohorts: failing.sort((a, b) => compare(cohortKey(a), cohortKey(b))).map(item => item.cohort),
      healthy_controls: passing.sort((a, b) => compare(cohortKey(a), cohortKey(b))).map(item => item.cohort),
      evidence_observation_ids: [...failing, ...passing].map(item => item.observation_id).sort(compare),
    });
  }
  return incidents.sort((a, b) => compare(a.incident_id, b.incident_id));
}
