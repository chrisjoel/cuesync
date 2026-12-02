import Fastify, { type FastifyInstance } from 'fastify';
import {
  PAYLOAD_SCHEMAS,
  SyncBatchRequest,
  type Role,
  type SyncItem,
  type SyncResult,
} from '@cuesync/contracts';
import { need, registerIdentity } from '@cuesync/service-kit';
import { UpstreamError } from './apply';
import type { MutationStore, StoredResult } from './store';

export interface AppOptions {
  store: MutationStore;
  /**
   * Shared secret that only the edge Worker knows. Defense in depth: even if someone reaches the
   * cluster directly, they cannot forge the identity headers (x-tenant-id ...) without it.
   */
  originSecret?: string;
  /** Business logic for one validated mutation. Default: accept everything (skeleton). */
  applyMutation?: (
    ctx: { tenantId: string; userId: string; userName: string; roles: Role[] },
    item: SyncItem,
  ) => Promise<StoredResult>;
  logger?: boolean;
}

const acceptAll: NonNullable<AppOptions['applyMutation']> = async () => ({ status: 'applied' });

export function buildApp(opts: AppOptions): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? true, bodyLimit: 256 * 1024 });
  const apply = opts.applyMutation ?? acceptAll;
  // Local Prometheus text. Method + status only: a path label would be unbounded, and this must not include secrets.
  const httpRequests = new Map<string, number>();

  app.addHook('onResponse', async (req, reply) => {
    const method = /^[A-Z]+$/.test(req.method) ? req.method : 'OTHER';
    const status = String(reply.statusCode);
    const key = `${method} ${status}`;
    httpRequests.set(key, (httpRequests.get(key) ?? 0) + 1);
  });

  // Kubernetes probes: no auth. /metrics is the same class of endpoint (scraped by the local Prometheus, not public).
  app.get('/healthz', async () => ({ status: 'ok' })); // liveness: "is the process alive?"
  app.get('/readyz', async () => ({ status: 'ready' })); // readiness: "can it take traffic?" (check DB here later)
  app.get('/metrics', async (_req, reply) => {
    reply.type('text/plain; version=0.0.4; charset=utf-8');
    return renderMetrics(httpRequests);
  });

  // Everything under /v1 must come through the edge Worker (shared secret + identity headers).
  registerIdentity(app, { originSecret: opts.originSecret });

  // A dependency being down is not the player's fault: answer 503 so the phone keeps the change and retries.
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof UpstreamError) {
      req.log.warn({ err: err.message }, 'upstream unavailable');
      return reply.code(503).send({ error: 'upstream_unavailable' });
    }
    return reply.send(err);
  });

  app.post('/v1/sync/batch', async (req, reply) => {
    const parsed = SyncBatchRequest.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_batch' });

    const identity = need(req, reply);
    if (!identity) return;
    const { tenantId, userId, userName, roles } = identity;
    const results: SyncResult[] = [];

    // Sequential on purpose: the order the player made the changes in matters.
    for (const item of parsed.data.items) {
      const { result, replay } = await opts.store.runOnce(tenantId, item.id, async () => {
        const payloadCheck = PAYLOAD_SCHEMAS[item.type].safeParse(item.payload);
        if (!payloadCheck.success) return { status: 'rejected', reason: 'invalid_payload' };
        return apply({ tenantId, userId, userName, roles }, item);
      });
      results.push({ id: item.id, ...(replay ? { status: 'duplicate' as const } : result) });
    }
    return { results };
  });

  return app;
}

function renderMetrics(counts: Map<string, number>): string {
  const lines = [
    '# HELP cuesync_up 1 while sync-service is serving.',
    '# TYPE cuesync_up gauge',
    'cuesync_up{service="sync-service"} 1',
    '# HELP cuesync_http_requests_total HTTP responses by method and status code.',
    '# TYPE cuesync_http_requests_total counter',
  ];
  for (const [key, count] of counts) {
    const space = key.indexOf(' ');
    const method = key.slice(0, space);
    const status = key.slice(space + 1);
    lines.push(
      `cuesync_http_requests_total{service="sync-service",method="${method}",status="${status}"} ${count}`,
    );
  }
  return `${lines.join('\n')}\n`;
}
