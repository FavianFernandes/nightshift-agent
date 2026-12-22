import { readFileSync } from 'node:fs';
import type { Cohort, Observation } from '../contracts/v1.js';

const geographicScenarios = ['india-failure', 'mobile-only', 'india-android', 'geo-insufficient', 'geo-healthy'] as const;
type GeographicScenario = typeof geographicScenarios[number];
export const SCENARIOS = ['healthy', 'localized', 'repeated', ...geographicScenarios] as const;
export type Scenario = typeof SCENARIOS[number];

const fixtureFiles: Record<Exclude<Scenario, GeographicScenario>, readonly string[]> = {
  healthy: ['healthy-baseline.json'],
  localized: ['mobile-checkout-failure.json'],
  repeated: ['mobile-checkout-failure.json', 'repeated-alerts.json'],
};

export function syntheticObservations(scenario: Scenario, runId: string): Observation[] {
  if (!(scenario in fixtureFiles)) return geographicObservations(scenario as GeographicScenario, runId);
  return fixtureFiles[scenario as keyof typeof fixtureFiles].flatMap(name => {
    const file = new URL(`../../fixtures/synthetic/${name}`, import.meta.url);
    const fixtures = JSON.parse(readFileSync(file, 'utf8')) as Observation[];
    return fixtures.map(item => ({ ...item, run_id: runId, cohort: { ...item.cohort, simulated: true } }));
  });
}

function geographicObservations(scenario: GeographicScenario, runId: string): Observation[] {
  const fixture = new URL('../../fixtures/synthetic/geographic-matrix.json', import.meta.url);
  const { regions, devices, revision, timestamp } = JSON.parse(readFileSync(fixture, 'utf8')) as {
    regions: string[]; devices: Pick<Cohort, 'device' | 'browser' | 'os'>[]; revision: string; timestamp: string;
  };
  return regions.flatMap(region => devices.map((device, index): Observation => {
    const fails = scenario === 'india-failure' && region === 'India' ||
      scenario === 'mobile-only' && device.device === 'mobile' ||
      scenario === 'india-android' && region === 'India' && device.os === 'android' || scenario === 'geo-insufficient';
    return {
      schema_version: 1, observation_id: `synthetic-geo-${region.toLowerCase()}-${index + 1}`, run_id: runId, timestamp,
      source_type: 'browser_journey', source_ref: 'fixture:synthetic-geographic-matrix', comparison_key: 'checkout-submit',
      application_revision: revision, cohort: { schema_version: 1, journey: 'checkout', region, simulated: true, ...device },
      result: fails ? 'fail' : 'pass', error_code: fails ? 'SYNTHETIC_CHECKOUT_ERROR' : null, raw_evidence_ref: null,
    };
  })).filter(item => scenario !== 'geo-insufficient' || item.cohort.region === 'India' && item.cohort.os === 'android');
}
