import { createDashboardServer } from './dashboard/server.js';

const port = Number(process.env.NIGHTSHIFT_DASHBOARD_PORT ?? '4317');
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('NIGHTSHIFT_DASHBOARD_PORT must be an integer from 1 to 65535.');
  process.exitCode = 1;
} else {
  let server: ReturnType<typeof createDashboardServer>;
  try { server = createDashboardServer(); }
  catch {
    console.error('Could not configure FRIDAY. Check the server-side Groq settings.');
    process.exit(1);
  }
  server.on('error', () => {
    console.error('Could not listen on loopback. Check whether the dashboard port is in use.');
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => console.log(`Night Shift dashboard: http://127.0.0.1:${port}/`));
}
