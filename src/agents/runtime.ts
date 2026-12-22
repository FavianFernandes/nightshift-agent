import { agent, runAgent, tool } from '@future-agi/omega-sdk';
import { scriptedModel } from '@future-agi/omega-core/testing';

const nodeVersion = tool({
  name: 'node_version',
  description: 'Read the Node.js version running Night Shift.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  execute: () => process.version,
});

export async function checkRuntime(liveModel?: string) {
  const fixture = liveModel ? undefined : scriptedModel({
    id: 'scripted',
    turns: [
      { toolCalls: [{ id: 'version', name: 'node_version', arguments: {} }] },
      ({ messages }) => {
        const reply = messages.find(m => m.role === 'tool' && m.toolCallId === 'version');
        if (!reply) throw new Error('Missing Omega tool response');
        return `Node.js ${reply.content}`;
      },
    ],
  });

  const runtimeAgent = agent({
    name: 'Night Shift runtime check',
    instructions: 'Call node_version once, then reply with Node.js and the exact version returned.',
    model: liveModel ?? 'scripted',
    tools: [nodeVersion],
  });
  const result = await runAgent(runtimeAgent, 'Which Node.js version is running?', {
    providers: fixture ? [fixture] : undefined,
    maxTurns: 2,
    run: { maxToolCalls: 1, signal: AbortSignal.timeout(30_000) },
  });

  const [call] = result.toolResults;
  if (result.toolResults.length !== 1 || !call?.ok || call.name !== 'node_version' || call.content !== process.version ||
      typeof result.content !== 'string' || !result.content.includes(process.version)) {
    throw new Error('Omega did not confirm the runtime version');
  }
  return result;
}
