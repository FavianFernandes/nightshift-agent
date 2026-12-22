import type { Observation } from '../contracts/v1.js';
import { activeComparisons } from './detect.js';

/** Geographic contrasts require revision and all non-region dimensions to be known and matched. */
export function regionalEvidence(observations: readonly Observation[]) {
  const rows = [...activeComparisons(observations).values()].flatMap(group => [...group.values()].map(sample => ({
    observation_id: sample.observation.observation_id,
    cohort: sample.observation.cohort,
    comparison_key: sample.observation.comparison_key,
    application_revision: sample.observation.application_revision ?? null,
    source_type: sample.observation.source_type,
    result: sample.conflicting ? 'unknown' as const : sample.observation.result,
    group,
  })));
  return rows.map(({ group, ...row }) => {
    const { region, device, browser, os } = row.cohort;
    const comparables = region && device && browser && os && row.application_revision && row.result !== 'unknown'
      ? [...group.values()].filter(({ observation: other, conflicting }) => !conflicting && other.result !== 'unknown' &&
          other.cohort.region && other.cohort.region !== region && other.cohort.device === device &&
          other.cohort.browser === browser && other.cohort.os === os)
      : [];
    return { ...row, provenance: row.cohort.simulated ? 'simulated_label' as const : 'location_not_verified' as const,
      comparable: comparables.map(({ observation }) => ({ region: observation.cohort.region, result: observation.result,
        observation_id: observation.observation_id })),
    };
  });
}
