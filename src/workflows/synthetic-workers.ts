import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { EvidenceRef, RepairTask, Reproduction, Verification, VerificationCheck } from '../contracts/worker-v1.js';
import type { RepairInput, ReproduceInput, VerifyInput, WorkerIntegration, WorkerPort } from './worker-ports.js';

export const WORKER_PROFILES = ['success', 'not-reproduced', 'unhealthy-control', 'verification-failed',
  'gate-pending', 'gate-unavailable', 'missing-check'] as const;
export type WorkerProfile = typeof WORKER_PROFILES[number];
export type WorkerStage = 'reproduction' | 'repair' | 'verification';

export function openSyntheticWorkers(path: string, profile: WorkerProfile,
  onEvent?: (event: 'accepted' | 'lookup', stage: WorkerStage, key: string) => void | Promise<void>) {
  if (!WORKER_PROFILES.includes(profile)) throw new Error('Unknown synthetic worker profile');
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS synthetic_acceptances (
        stage TEXT NOT NULL, key TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(stage, key)
      ) STRICT;`);
  } catch (error) {
    db.close();
    throw error;
  }
  const artifact = (tag: string): EvidenceRef => ({ kind: 'artifact', ref: `fixture:synthetic-worker/${tag}` });

  function port<Input extends { readonly idempotency_key: string }, Output>(stage: WorkerStage,
    reply: (input: Input) => Output): WorkerPort<Input, Output> {
    return {
      id: `synthetic-${stage}-v1`,
      async submit(input, signal) {
        signal.throwIfAborted();
        const receipt = reply(input);
        // Isolate mock worker acceptance from the caller's checkpoint to exercise ambiguous dispatch recovery.
        db.prepare('INSERT INTO synthetic_acceptances (stage, key, receipt) VALUES (?, ?, ?)')
          .run(stage, input.idempotency_key, JSON.stringify(receipt));
        await onEvent?.('accepted', stage, input.idempotency_key);
        return receipt;
      },
      async lookup(key, signal) {
        signal.throwIfAborted();
        await onEvent?.('lookup', stage, key);
        const row = db.prepare('SELECT receipt FROM synthetic_acceptances WHERE stage = ? AND key = ?').get(stage, key);
        return row ? JSON.parse(row.receipt as string) as Output : undefined;
      },
    };
  }
  const checks = { targeted: ['checkout-mobile'], healthyControl: ['checkout-desktop-control'], regression: ['checkout-regression'] };
  const integration: WorkerIntegration = {
    mode: 'synthetic', profile, baseRevision: { repository: 'synthetic/nightmart', commit_sha: '1'.repeat(40) },
    branch: 'synthetic/checkout-fix', testId: 'checkout-submit', expected: 'Synthetic checkout completes', checks,
    reproduce: port<ReproduceInput, Reproduction>('reproduction', input => {
      const base = { ...input, actual: 'Synthetic checkout failed', failure_code: null,
        evidence_refs: [...input.evidence_refs, artifact('target-result'), artifact('control-result')] };
      if (profile === 'not-reproduced') return { ...base, actual: input.expected, status: 'not_reproduced', control_result: 'pass' };
      if (profile === 'unhealthy-control') return { ...base, status: 'inconclusive', control_result: 'fail' };
      return { ...base, status: 'reproduced', control_result: 'pass' };
    }),
    repair: port<RepairInput, RepairTask>('repair', input => ({
      ...input, status: 'candidate_ready', candidate_revision: { repository: input.base_revision.repository, commit_sha: '2'.repeat(40) },
      evidence_refs: [...input.evidence_refs, artifact('candidate-placeholder')],
    })),
    verify: port<VerifyInput, Verification>('verification', ({ required, ...input }) => {
      const check = (check_id: string, result: VerificationCheck['result'] = 'pass'): VerificationCheck =>
        ({ check_id, result, evidence_refs: [artifact(check_id)] });
      const base = { ...input, timestamp: new Date().toISOString(), failure_code: null,
        targeted_checks: required.targeted.map(id => check(id, profile === 'verification-failed' ? 'fail' : 'pass')),
        healthy_control_checks: required.healthyControl.map(id => check(id)),
        regression_checks: profile === 'missing-check' ? [] : required.regression.map(id => check(id)),
        evidence_refs: [...input.evidence_refs, artifact('verification-fixture')],
      };
      if (profile === 'verification-failed') return { ...base, verdict: 'failed', sonar_gate: 'fail' };
      if (profile === 'gate-pending') return { ...base, verdict: 'pending', sonar_gate: 'pending' };
      if (profile === 'gate-unavailable') return { ...base, verdict: 'blocked', sonar_gate: 'unavailable', failure_code: 'tool_unavailable' };
      // This value is fixture data to test the gate predicate, never a SonarQube response.
      return { ...base, verdict: 'verified_awaiting_review', sonar_gate: 'pass' };
    }),
  };
  return { integration, close: () => db.close() };
}
