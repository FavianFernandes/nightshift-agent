import { SCENARIOS, type Scenario } from './fixtures.js';

export interface MonitoringPlan {
  readonly workflowId: string;
  readonly scenario: Scenario;
  readonly rounds: number;
  readonly intervalMs: number;
}

export function validatePlan(plan: MonitoringPlan): void {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(plan.workflowId)) {
    throw new Error('NIGHTSHIFT_WORKFLOW_ID must use 1–80 letters, digits, underscores or hyphens');
  }
  if (!SCENARIOS.includes(plan.scenario)) throw new Error(`NIGHTSHIFT_SCENARIO must be one of: ${SCENARIOS.join(', ')}`);
  if (!Number.isInteger(plan.rounds) || plan.rounds < 1 || plan.rounds > 1440) {
    throw new Error('NIGHTSHIFT_ROUNDS must be an integer from 1 to 1440');
  }
  if (!Number.isInteger(plan.intervalMs) || plan.intervalMs < 1 || plan.intervalMs > 86_400_000) {
    throw new Error('NIGHTSHIFT_INTERVAL_MS must be an integer from 1 to 86400000');
  }
}

export function planFromEnv(env: NodeJS.ProcessEnv): MonitoringPlan {
  const plan = {
    workflowId: env.NIGHTSHIFT_WORKFLOW_ID ?? '',
    scenario: (env.NIGHTSHIFT_SCENARIO ?? 'localized') as Scenario,
    rounds: Number(env.NIGHTSHIFT_ROUNDS ?? '1'),
    intervalMs: Number(env.NIGHTSHIFT_INTERVAL_MS ?? '60000'),
  };
  validatePlan(plan);
  return plan;
}
