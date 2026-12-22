export const SCHEMA_VERSION = 1;

export interface Cohort {
  readonly schema_version: typeof SCHEMA_VERSION;
  readonly journey: string;
  readonly region: string | null;
  readonly device: string | null;
  readonly os: string | null;
  readonly browser: string | null;
  readonly simulated: boolean;
}

export type ActiveSource = 'api_probe' | 'browser_journey';

export interface Observation {
  readonly schema_version: typeof SCHEMA_VERSION;
  readonly observation_id: string;
  readonly run_id: string;
  readonly timestamp: string;
  readonly source_type: ActiveSource | 'structured_log' | 'external_complaint';
  readonly source_ref: string;
  readonly comparison_key: string;
  /** Immutable application revision from the source, when known. */
  readonly application_revision?: string;
  readonly cohort: Cohort;
  readonly result: 'pass' | 'fail' | 'unknown';
  readonly error_code: string | null;
  readonly raw_evidence_ref: string | null;
}

export interface Incident {
  readonly schema_version: typeof SCHEMA_VERSION;
  readonly incident_id: string;
  readonly run_id: string;
  readonly kind: 'potential_partial_outage';
  readonly status: 'OBSERVED';
  readonly journey: string;
  readonly source_type: ActiveSource;
  readonly comparison_key: string;
  /** Immutable application revision from the source, when known. */
  readonly application_revision?: string;
  readonly simulated: boolean;
  readonly observed_at: string;
  readonly affected_cohorts: readonly Cohort[];
  readonly healthy_controls: readonly Cohort[];
  readonly evidence_observation_ids: readonly string[];
}
