// Dev "origin router": plays the role Kubernetes Ingress plays in production.
// The edge gateway forwards every authenticated request here; we pick a service by path prefix and stream the answer back
// (streaming matters: /v1/leaderboard/stream is Server-Sent Events and must not be buffered).
import http from 'node:http';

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

export function startOrigin(port = 8080) {
  const server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const hit = ROUTES.find(([p]) => path === p || path.startsWith(p + '/'));
    if (!hit) {
      res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"no_route"}');
      return;
    }
    const up = http.request(
      { host: '127.0.0.1', port: hit[1], path: req.url, method: req.method, headers: req.headers },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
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
