import { agent, runAgent, tool } from '@future-agi/omega-sdk';
import type { JsonValue } from '@future-agi/omega-core';
import { scriptedModel } from '@future-agi/omega-core/testing';
import type { Incident, Observation } from '../contracts/v1.js';

const responsibilities = {
  monitor: 'Collect normalized observations from the selected monitoring source.',
  triage: 'Compare tested cohorts and identify potential partial outages.',
  investigate: 'Review the linked observations and report tested scope without inferring root cause.',
};

export type Role = keyof typeof responsibilities;

/** An SDK agent invokes one deterministic tool. The scripted turns never fabricate tool output. */
export async function runRole<Output>(role: Role, execute: () => Output | Promise<Output>): Promise<Output> {
  const toolName = `${role}_observations`;
  const action = tool({
    name: toolName,
    description: responsibilities[role],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => JSON.parse(JSON.stringify(await execute())) as JsonValue,
  });
  const provider = scriptedModel({ turns: [
    { toolCalls: [{ id: role, name: toolName, arguments: {} }] },
    'Tool call finished.',
  ] });
  const result = await runAgent(agent({
    id: role,
    name: role,
    instructions: `${responsibilities[role]} Call ${toolName} once.`,
    model: provider.id,
    tools: [action],
  }), responsibilities[role], { providers: [provider], maxTurns: 2, run: { maxToolCalls: 1 } });
  const [receipt] = result.toolResults;
  if (result.toolResults.length !== 1 || !receipt.ok || receipt.name !== toolName) {
    throw new Error(`Omega ${role} tool did not complete successfully`);
  }
  return receipt.content as Output;
}

export function investigateEvidence(incidents: readonly Incident[], observations: readonly Observation[]) {
  const byId = new Map(observations.map(item => [item.observation_id, item]));
  return incidents.map(incident => {
    const linked = incident.evidence_observation_ids.map(id => {
      const item = byId.get(id);
      if (!item || item.run_id !== incident.run_id) throw new Error('Missing investigation evidence');
      return item;
    });
    const failing = linked.filter(item => item.result === 'fail').map(item => item.observation_id);
    const passing = linked.filter(item => item.result === 'pass').map(item => item.observation_id);
    if (!failing.length || !passing.length) throw new Error('Incomplete cohort comparison evidence');
    return {
      incident_id: incident.incident_id,
      failing_observation_ids: failing,
      healthy_observation_ids: passing,
      untested_scope: 'unknown' as const,
      root_cause: null,
    };
  });
}
