import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dashboardData } from './data.js';
import { createDemoAction } from './demo.js';
import { answer, briefing, configuredFriday, isFridayTopic, voiceEvidence, type TopicRouter } from './friday.js';

const assets = {
  '/': ['index.html', 'text/html'],
  '/dashboard.css': ['dashboard.css', 'text/css'],
  '/dashboard.js': ['dashboard.js', 'text/javascript'],
  '/friday.js': ['friday.js', 'text/javascript'],
} as const;

export function createDashboardServer(root = 'runs', route: TopicRouter | undefined = configuredFriday()) {
  let answering = false;
  const selectedRun = (key: string) => dashboardData(root).runs.find(run => run.key === key);
  const demos = createDemoAction(root);
  return createServer((req, res) => {
    const port = req.socket.localPort;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    const send = (status: number, type: string, body: string | Buffer) => {
      res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8` });
      res.end(body);
    };
    if (!hosts.includes(req.headers.host ?? '') || req.headers['sec-fetch-site'] === 'cross-site' ||
        (req.headers.origin && !hosts.some(host => req.headers.origin === `http://${host}`))) {
      return send(403, 'text/plain', 'Local dashboard only');
    }
    if (req.method === 'POST' && req.url === '/api/demo') {
      if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.origin !== `http://${req.headers.host}` ||
          req.headers['x-nightshift-action'] !== 'synthetic-demo') {
        return send(403, 'text/plain', 'Same-origin loopback action only');
      }
      if (req.headers['transfer-encoding'] !== undefined ||
          (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0')) {
        res.setHeader('Connection', 'close');
        return send(400, 'text/plain', 'The demo does not accept parameters or a body');
      }
      const demo = demos.start();
      return demo ? send(202, 'application/json', JSON.stringify(demo)) :
        send(409, 'text/plain', 'A synthetic demo is already running');
    }
    if (req.method === 'POST' && req.url === '/api/friday/ask') {
      if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.origin !== `http://${req.headers.host}` ||
          req.headers['x-nightshift-action'] !== 'friday-question') {
        return send(403, 'text/plain', 'Same-origin loopback action only');
      }
      const bytes = Number(req.headers['content-length']);
      if (req.headers['content-type'] !== 'application/json' || req.headers['transfer-encoding'] ||
          !Number.isInteger(bytes) || bytes < 1 || bytes > 4096) {
        res.setHeader('Connection', 'close');
        return send(400, 'text/plain', 'Expected a bounded JSON question');
      }
      if (answering) {
        res.setHeader('Connection', 'close');
        return send(429, 'text/plain', 'FRIDAY is already answering');
      }
      answering = true;
      const deadline = setTimeout(() => req.destroy(), 5000);
      void (async () => {
        try {
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > bytes) throw new Error('Request size mismatch');
            chunks.push(chunk);
          }
          clearTimeout(deadline);
          const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!input || Object.keys(input).length !== 2 || typeof input.run !== 'string' || input.run.length > 256 ||
              typeof input.question !== 'string' || !input.question.trim() || input.question.length > 500) {
            return send(400, 'text/plain', 'Provide a run and a question of 1–500 characters');
          }
          const run = selectedRun(input.run);
          if (!run) return send(404, 'text/plain', 'Recorded run not available');
          send(200, 'application/json', JSON.stringify(await answer(run, input.question.trim(), route)));
        } catch {
          if (!res.destroyed) send(400, 'text/plain', 'Question could not be processed');
        } finally { clearTimeout(deadline); answering = false; }
      })();
      return;
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(405, 'text/plain', 'Read-only dashboard');
    }
    try {
      if (req.url === '/api/dashboard') return send(200, 'application/json', JSON.stringify(dashboardData(root)));
      if (req.url === '/api/demo') return send(200, 'application/json', JSON.stringify(demos.current()));
      if (req.url?.startsWith('/api/friday/voice?')) {
        if (req.socket.remoteAddress !== '127.0.0.1') return send(403, 'text/plain', 'Local voice evidence only');
        const params = new URLSearchParams(req.url.slice('/api/friday/voice?'.length));
        const key = params.get('run');
        const topic = params.get('topic');
        if ([...params].length !== 2 || !key || key.length > 256 || !topic || (topic !== 'briefing' && !isFridayTopic(topic))) {
          return send(400, 'text/plain', 'Expected a recorded run and a supported evidence topic');
        }
        const run = selectedRun(key);
        return run ? send(200, 'application/json', JSON.stringify(voiceEvidence(run, topic))) :
          send(404, 'text/plain', 'Recorded run not available');
      }
      if (req.url?.startsWith('/api/friday/briefing?')) {
        const key = new URLSearchParams(req.url.split('?')[1]).get('run');
        const run = key && key.length <= 256 ? selectedRun(key) : undefined;
        return run ? send(200, 'application/json', JSON.stringify({ facts: briefing(run), groq: Boolean(route) })) :
          send(404, 'text/plain', 'Recorded run not available');
      }
      if (!req.url || !Object.hasOwn(assets, req.url)) return send(404, 'text/plain', 'Not found');
      const [file, type] = assets[req.url as keyof typeof assets];
      send(200, type, readFileSync(new URL(`../../dashboard/${file}`, import.meta.url)));
    } catch {
      send(500, 'text/plain', 'Dashboard data unavailable');
    }
  });
}
