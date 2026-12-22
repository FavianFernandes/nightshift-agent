import { checkRuntime } from './agents/runtime.js';
import { liveConfig } from './config.js';

async function main() {
  let config: ReturnType<typeof liveConfig> | undefined;
  if (process.argv.includes('--live')) {
    try {
      config = liveConfig(process.env);
    } catch (error) {
      // Config validation messages are fixed strings, never environment values.
      console.error(error instanceof Error ? error.message : 'Invalid live configuration.');
      process.exitCode = 1;
      return;
    }
  }

  try {
    const result = await checkRuntime(config?.model);
    const mode = config ? `live:${config.provider}` : 'scripted';
    console.log(`[${mode}] Omega node_version OK: ${result.toolResults[0].content}`);
  } catch {
    // Provider errors can contain request or response details. Never dump them here.
    console.error(config
      ? `Omega ${config.provider} live check failed. Check API access, model tool support and connectivity.`
      : 'Omega scripted check failed. Run npm test to diagnose the tool round trip.');
    process.exitCode = 1;
  }
}

await main();
