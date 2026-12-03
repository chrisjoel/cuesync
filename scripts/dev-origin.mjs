// Dev "origin router": plays the role Kubernetes Ingress plays in production.
// The edge gateway forwards every authenticated request here; we pick a service by path prefix and stream the answer back
// (streaming matters: /v1/leaderboard/stream is Server-Sent Events and must not be buffered).
import http from 'node:http';
import process from 'node:process';
import { URL } from 'node:url';

const ROUTES = [
  ['/v1/sync', 8081],
  ['/v1/tickets', 8082],
  ['/internal/tickets', 8082],
  ['/v1/public/venues', 8083],
  ['/v1/venues', 8083],
  ['/v1/leaderboard', 8084],
  ['/v1/scores', 8084],
  ['/v1/reports', 8084],
];

const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

function containsControlCharacters(value) {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code < 32 || code === 127)) return true;
  }
  return false;
}

export function parseRequestTarget(raw) {
  if (
    typeof raw !== 'string' ||
    !raw.startsWith('/') ||
    raw.startsWith('//') ||
    raw.includes('#') ||
    containsControlCharacters(raw) ||
    raw.includes('\\')
  ) {
    return null;
  }

  const rawPath = raw.split('?')[0];
  for (const segment of rawPath.split('/')) {
    try {
      const decoded = decodeURIComponent(segment);
      if (
        decoded === '.' ||
        decoded === '..' ||
        decoded.includes('/') ||
        decoded.includes('\\') ||
        containsControlCharacters(decoded)
      ) {
        return null;
      }
    } catch {
      return null;
    }
  }

  try {
    const target = new URL(raw, 'http://127.0.0.1');
    if (target.origin !== 'http://127.0.0.1') return null;
    return { pathname: target.pathname, path: `${target.pathname}${target.search}` };
  } catch {
    return null;
  }
}

function stripHopByHopHeaders(headers) {
  const filtered = { ...headers };
  const nominated = String(headers.connection ?? '')
    .split(',')
    .map((header) => header.trim().toLowerCase())
    .filter(Boolean);
  for (const header of [...HOP_BY_HOP_HEADERS, ...nominated, 'host']) {
    delete filtered[header];
  }
  return filtered;
}

export function safeRedirectLocation(value) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\\')) return null;
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code <= 32 || code === 127)) return null;
  }
  try {
    const location = new URL(value, 'http://127.0.0.1');
    if (location.origin !== 'http://127.0.0.1' || location.pathname.startsWith('//')) return null;
    return value;
  } catch {
    return null;
  }
}

export function sanitizeUpstreamHeaders(headers) {
  const filtered = stripHopByHopHeaders(headers);
  if ('location' in filtered && safeRedirectLocation(filtered.location) === null) {
    delete filtered.location;
  }
  return filtered;
}

export function startOrigin(port = 8080) {
  const server = http.createServer((req, res) => {
    const target = parseRequestTarget(req.url);
    if (!target) {
      res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"invalid_request_target"}');
      return;
    }
    const hit = ROUTES.find(([p]) => target.pathname === p || target.pathname.startsWith(p + '/'));
    if (!hit) {
      res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"no_route"}');
      return;
    }
    const up = http.request(
      {
        host: '127.0.0.1',
        port: hit[1],
        path: target.path,
        method: req.method,
        headers: stripHopByHopHeaders(req.headers),
      },
      (r) => {
        res.writeHead(r.statusCode ?? 502, sanitizeUpstreamHeaders(r.headers));
        r.pipe(res);
      },
    );
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
      res.end('{"error":"upstream_down"}');
    });
    res.on('close', () => up.destroy()); // client went away (e.g. closed SSE tab): stop the upstream too
    req.pipe(up);
  });
  server.listen(port, '127.0.0.1');
  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) startOrigin(Number(process.env.PORT ?? 8080));
