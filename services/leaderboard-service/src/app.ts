import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  GAMES,
  MAX_SCORE_PER_SUBMISSION,
  PERIODS,
  type LeaderboardEntry,
  type LeaderboardResponse,
  type MyRankResponse,
  type TopPlayersReport,
} from '@cuesync/contracts';
import { hasAnyRole, need, registerIdentity, STAFF_ROLES } from '@cuesync/service-kit';
import { currentPeriod, daysBetween, MAX_REPORT_DAYS } from './periods';
import type { BoardSpec, LeaderboardStore } from './store';

export interface LeaderboardAppOptions {
  store: LeaderboardStore;
  originSecret?: string;
  /** injectable clock, for tests */
  now?: () => number;
  /** max score submissions per user per minute */
  submitsPerMinute?: number;
  logger?: boolean;
}

const GameOrAll = z.enum(['all', ...GAMES]);
const Page = {
  limit: z.coerce.number().int().min(1).max(100).default(10),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
};
const BoardQuery = z.object({
  game: GameOrAll.default('all'),
  period: z.enum(PERIODS).default('all'),
  ...Page,
});
const MeQuery = z.object({ game: GameOrAll.default('all'), period: z.enum(PERIODS).default('all') });
const SubmitBody = z.object({
  id: z.string().uuid().optional(),
  game: z.enum(GAMES),
  score: z.number().int().positive().max(MAX_SCORE_PER_SUBMISSION),
});
const ReportQuery = z.object({
  from: z.string(),
  to: z.string(),
  game: GameOrAll.default('all'),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  format: z.enum(['json', 'csv']).default('json'),
});
const HistoryQuery = z.object({ game: GameOrAll.default('all'), ...Page });

/** CSV injection: a cell starting with = + - @ is executed as a formula by spreadsheet apps. Neutralise it. */
const csvCell = (v: string | number) => {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function buildApp(opts: LeaderboardAppOptions): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? true, bodyLimit: 8 * 1024 });
  const { store } = opts;
  const now = opts.now ?? Date.now;
  registerIdentity(app, { originSecret: opts.originSecret });

  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async (_req, reply) => {
    try {
      await store.ping();
      return { status: 'ready' };
    } catch {
      return reply.code(503).send({ status: 'redis_unreachable' }); // readiness: stop sending me traffic
    }
  });

  async function entries(
    tenant: string,
    rows: { userId: string; score: number }[],
    firstRank: number,
  ): Promise<LeaderboardEntry[]> {
    const names = await store.names(
      tenant,
      rows.map((r) => r.userId),
    );
    return rows.map((r, i) => ({
      rank: firstRank + i,
      userId: r.userId,
      username: names.get(r.userId) ?? `player-${r.userId.slice(0, 6)}`,
      score: r.score,
    }));
  }

  // ---- 2. Score submission ---------------------------------------------------
  app.post('/v1/scores', async (req, reply) => {
    const id = need(req, reply);
    if (!id) return;
    const body = SubmitBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_score', max: MAX_SCORE_PER_SUBMISSION });
    if (!(await store.allow(id.tenantId, id.userId, opts.submitsPerMinute ?? 30, 60))) {
      return reply.code(429).send({ error: 'rate_limited' });
    }

    const submissionId = body.data.id ?? randomUUID(); // no id from the client = no replay protection
    const res = await store.submit(id.tenantId, {
      id: submissionId,
      userId: id.userId,
      userName: id.userName || id.userId.slice(0, 8),
      game: body.data.game,
      score: body.data.score,
      at: now(),
    });
    if (res.duplicate) return reply.code(200).send({ id: submissionId, duplicate: true });

    const [all, game] = await Promise.all([
      store.rankOf(id.tenantId, { game: 'all', bucket: 'all' }, id.userId),
      store.rankOf(id.tenantId, { game: body.data.game, bucket: 'all' }, id.userId),
    ]);
    return reply.code(201).send({
      id: submissionId,
      duplicate: false,
      game: body.data.game,
      score: body.data.score,
      totals: { all: res.totalAll, game: res.totalGame },
      ranks: { all: all.rank, game: game.rank },
    });
  });

  // ---- 3. Global / per-game leaderboard ---------------------------------------
  app.get('/v1/leaderboard', async (req, reply) => {
    const id = need(req, reply);
    if (!id) return;
    const q = BoardQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid_query' });
    const p = currentPeriod(q.data.period, new Date(now()));
    const { total, rows } = await store.top(
      id.tenantId,
      { game: q.data.game, bucket: p.bucket },
      q.data.offset,
      q.data.limit,
    );
    const body: LeaderboardResponse = {
      game: q.data.game,
      period: q.data.period,
      from: p.from,
      to: p.to,
      total,
      entries: await entries(id.tenantId, rows, q.data.offset + 1),
    };
    return body;
  });

  // ---- 4. My ranking ----------------------------------------------------------
  app.get('/v1/leaderboard/me', async (req, reply) => {
    const id = need(req, reply);
    if (!id) return;
    const q = MeQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid_query' });
    const p = currentPeriod(q.data.period, new Date(now()));
    const spec: BoardSpec = { game: q.data.game, bucket: p.bucket };
    const me = await store.rankOf(id.tenantId, spec, id.userId);

    let neighbors: LeaderboardEntry[] = [];
    if (me.rank !== null) {
      const start = Math.max(0, me.rank - 1 - 2); // two above me, two below me
      const { rows } = await store.top(id.tenantId, spec, start, 5);
      neighbors = await entries(id.tenantId, rows, start + 1);
    }
    const body: MyRankResponse = {
      game: q.data.game,
      period: q.data.period,
      rank: me.rank,
      score: me.score,
      total: me.total,
      percentile:
        me.rank === null || me.total === 0 ? null : Math.round(((me.total - me.rank) / me.total) * 100),
      neighbors,
    };
    return body;
  });

  // ---- 5. Score history ---------------------------------------------------------
  app.get('/v1/scores/history', async (req, reply) => {
    const id = need(req, reply);
    if (!id) return;
    const q = HistoryQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid_query' });
    const all = (await store.history(id.tenantId, id.userId)).filter(
      (h) => q.data.game === 'all' || h.game === q.data.game,
    );
    return { total: all.length, items: all.slice(q.data.offset, q.data.offset + q.data.limit) };
  });

  // ---- 6. Top players report for a period (staff / organizers) ------------------
  app.get('/v1/reports/top-players', async (req, reply) => {
    const id = need(req, reply);
    if (!id) return;
    if (!hasAnyRole(id, STAFF_ROLES)) return reply.code(403).send({ error: 'forbidden' });
    const q = ReportQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid_query' });
    const days = daysBetween(q.data.from, q.data.to);
    if (!days)
      return reply
        .code(400)
        .send({ error: 'invalid_range', hint: `YYYY-MM-DD, from <= to, at most ${MAX_REPORT_DAYS} days` });

    const { total, rows } = await store.top(id.tenantId, { game: q.data.game, days }, 0, q.data.limit);
    const players = await entries(id.tenantId, rows, 1);
    const report: TopPlayersReport = {
      game: q.data.game,
      from: q.data.from,
      to: q.data.to,
      generatedAt: new Date(now()).toISOString(),
      totalPlayers: total,
      players,
    };
    if (q.data.format === 'csv') {
      const csv = [
        'rank,player,score',
        ...players.map((p) => [p.rank, csvCell(p.username), p.score].join(',')),
      ].join('\n');
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="top-players-${q.data.from}_${q.data.to}.csv"`)
        .send(csv);
    }
    return report;
  });

  // ---- Real-time: Server-Sent Events -----------------------------------------------
  // One long-lived HTTP response per client. The server writes an `update` event whenever a score is accepted
  // (it hears about it through Redis Pub/Sub, so it works across several service instances). The client then
  // re-fetches the board it is looking at. SSE is plain HTTP: it passes proxies, needs no library, and is light
  // enough for low-end phones.
  const streams = new Set<() => void>();
  app.get('/v1/leaderboard/stream', async (req, reply) => {
    const id = need(req, reply);
    if (!id) return;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 3000\n\n');

    const unsubscribe = await store.subscribe(id.tenantId, (e) => {
      res.write(`event: update\ndata: ${JSON.stringify(e)}\n\n`);
    });
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15_000); // keeps proxies from closing an idle connection
    heartbeat.unref();

    const close = () => {
      clearInterval(heartbeat);
      void unsubscribe();
      streams.delete(close);
      if (!res.writableEnded) res.end();
    };
    streams.add(close);
    req.raw.on('close', close);
  });

  // Long-lived streams would otherwise block a graceful shutdown forever.
  app.addHook('onClose', async () => {
    for (const close of [...streams]) close();
  });

  return app;
}
