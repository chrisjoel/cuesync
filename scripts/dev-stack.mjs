// One command to run the whole MVP locally:  pnpm dev:stack
// Starts dev-auth, the 4 backend services, the origin router, and the edge gateway (wrangler dev).
// Set REDIS_URL (e.g. redis://127.0.0.1:6379) to make the leaderboard use real Redis; otherwise it is in-memory.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startOrigin } from './dev-origin.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const logDir = join(root, 'observability', 'logs');
const isWin = process.platform === 'win32';

// 1. A shared secret, generated once and kept in the (git-ignored) .dev.vars of the gateway.
const varsFile = join(root, 'apps/edge-gateway/.dev.vars');
let secret = existsSync(varsFile)
  ? /ORIGIN_SHARED_SECRET=(\S+)/.exec(readFileSync(varsFile, 'utf8'))?.[1]
  : undefined;
if (!secret) {
  secret = randomBytes(24).toString('hex');
  writeFileSync(varsFile, `ORIGIN_SHARED_SECRET=${secret}\n`);
}

const children = [];
const run = (name, filter, extraEnv = {}) => {
  const child = spawn('pnpm', ['--filter', filter, 'dev'], {
    cwd: root,
    shell: isWin, // pnpm is a .cmd shim on Windows
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ORIGIN_SHARED_SECRET: secret, ...extraEnv },
  });
  mkdirSync(logDir, { recursive: true });
  const logFile = join(logDir, `${name}.log`);
  const tag = `[${name}]`.padEnd(14);
  for (const s of [child.stdout, child.stderr])
    s.on('data', (d) => {
      appendFileSync(logFile, d);
      String(d)
        .split(/\r?\n/)
        .filter(Boolean)
        .forEach((l) => console.log(tag, l));
    });
  child.on('exit', (code) => console.log(tag, `exited (${code})`));
  children.push(child);
};

run('dev-auth', '@cuesync/dev-auth', { PORT: '8788' });
run('comptoir', '@cuesync/comptoir', { PORT: '8790' });
run('sync', '@cuesync/sync-service', { PORT: '8081' });
run('ticket', '@cuesync/ticket-service', { PORT: '8082' });
run('venue', '@cuesync/venue-service', { PORT: '8083' });
run('leaderboard', '@cuesync/leaderboard-service', { PORT: '8084' });
const origin = startOrigin(8080);
run('gateway', '@cuesync/edge-gateway');

console.log(`
CueSync dev stack starting. Wait for "Ready on http://127.0.0.1:8787", then in two other terminals:
  pnpm --filter @cuesync/web dev            -> http://localhost:5173  (French app: accounts, till, catalog via /produit)
  pnpm --filter @cuesync/venue-screen dev   -> http://localhost:5174  (staff / TV screen)
Comptoir (phone accounts and the hall book) listens on http://127.0.0.1:8790. Vite proxies /produit to it.
Staff login for the TV screen: staff / staff-pass-123.  Leaderboard storage: ${process.env.REDIS_URL ? 'Redis' : 'in-memory (set REDIS_URL for Redis)'}
Ctrl+C stops everything.
`);

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  origin.close();
  for (const c of children) {
    if (isWin)
      spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F']); // kill the whole process tree
    else c.kill('SIGTERM');
  }
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
