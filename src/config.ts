export function liveConfig(env: NodeJS.ProcessEnv) {
  const provider = env.OMEGA_LIVE_PROVIDER?.trim() || 'openai';

  if (provider === 'groq') {
    if (!env.GROQ_API_KEY?.trim()) {
      throw new Error('Groq live mode requires GROQ_API_KEY. See .env.example.');
    }
    return { provider, model: 'groq:openai/gpt-oss-120b' };
  }

  if (provider === 'openai') {
    const model = env.OPENAI_MODEL?.trim();
    if (!model || !env.OPENAI_API_KEY?.trim()) {
      throw new Error('OpenAI live mode requires OPENAI_MODEL and OPENAI_API_KEY. See .env.example.');
    }
    if (!/^[a-zA-Z0-9_.:-]+$/.test(model) || model.startsWith('openai:')) {
      throw new Error('OPENAI_MODEL must be an OpenAI model ID without the openai: prefix.');
    }
    return { provider, model: `openai:${model}` };
  }

  throw new Error('OMEGA_LIVE_PROVIDER must be groq or openai. See .env.example.');
}
