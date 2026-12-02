import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Pay } from './ledger';
import { ComptoirStore, type AccountRec } from './store';

export interface ComptoirOptions {
  store: ComptoirStore;
  originSecret?: string;
  webOrigin?: string;
  logger?: boolean;
}

const PhoneBody = z.object({
  phone: z.string().min(1).max(24),
  password: z.string().min(1).max(128),
});

const PAYS = ['CASH', 'ORANGE', 'MTN', 'LOYALTY'] as const;

function phoneOf(raw: string): string | null {
  const phone = raw.replace(/[\s.-]/g, '');
  return /^6\d{8}$/.test(phone) ? phone : null;
}

function credentials(body: {
  phone: string;
  password: string;
}): { phone: string; password: string } | string {
  const phone = phoneOf(body.phone);
  if (!phone) return 'Numéro camerounais à 9 chiffres, commençant par 6.';
  if (body.password.length < 8) return 'Mot de passe trop court (8 caractères minimum).';
  return { phone, password: body.password };
}

const Count = z.number().int().min(0).max(40);
const Price = z.number().int().min(0).max(1_000_000);
const Plan = z.object({
  normalCount: Count,
  twelveCount: Count,
  normalPrice: Price.optional(),
  twelvePrice: Price.optional(),
  normalGames: z.number().int().min(1).max(99).optional(),
  twelveMinutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60)
    .optional(),
});

function planOf(input: z.infer<typeof Plan>) {
  return {
    normalCount: input.normalCount,
    twelveCount: input.twelveCount,
    normalPrice: input.normalPrice ?? 1000,
    twelvePrice: input.twelvePrice ?? 2000,
    normalGames: input.normalGames ?? 3,
    twelveMinutes: input.twelveMinutes ?? 30,
  };
}

const HallFields = z.object({
  name: z.string().trim().min(1).max(80),
  city: z.string().trim().min(1).max(40),
  region: z.string().trim().max(40).optional(),
  neighborhood: z.string().trim().max(80).optional(),
  hours: z.string().trim().max(80).optional(),
  address: z.string().trim().max(160).optional(),
  phone: z.string().trim().max(20).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  plan: Plan,
});

const MAX_FAILS = 5;
const WINDOW_MS = 5 * 60_000;

export function buildApp(opts: ComptoirOptions): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? true, bodyLimit: 64 * 1024 });
  const fails = new Map<string, { n: number; first: number }>();
  const activeTransactions = new Set<string>();
  const httpRequests = new Map<string, number>();
  const healthPaths = new Set(['/healthz', '/readyz', '/sante']);
  const transactionFreePaths = new Set([...healthPaths, '/metrics']);

  app.addHook('onResponse', async (req, reply) => {
    const method = /^[A-Z]+$/.test(req.method) ? req.method : 'OTHER';
    const key = `${method} ${reply.statusCode}`;
    httpRequests.set(key, (httpRequests.get(key) ?? 0) + 1);
  });

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0]!;
    const requestOrigin = req.headers.origin;
    if (requestOrigin && opts.webOrigin && requestOrigin !== opts.webOrigin) {
      return reply.code(403).send({ message: 'Origine non autorisée.' });
    }
    if (opts.originSecret && !healthPaths.has(path)) {
      const provided = req.headers['x-origin-secret'];
      const suppliedSecret = typeof provided === 'string' ? Buffer.from(provided) : Buffer.alloc(0);
      const expectedSecret = Buffer.from(opts.originSecret);
      if (
        suppliedSecret.length !== expectedSecret.length ||
        !timingSafeEqual(suppliedSecret, expectedSecret)
      ) {
        return reply.code(401).send({ message: 'Requête non autorisée.' });
      }
    }
    if (req.method === 'OPTIONS') return reply.code(204).send();
    if (transactionFreePaths.has(path)) return;
    await opts.store.beginRequest(req.id);
    activeTransactions.add(req.id);
  });
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.headers.origin && opts.webOrigin && req.headers.origin === opts.webOrigin) {
      reply
        .header('access-control-allow-origin', opts.webOrigin)
        .header('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
        .header('access-control-allow-headers', 'authorization, content-type')
        .header('access-control-max-age', '600')
        .header('vary', 'Origin');
    }
    if (!activeTransactions.has(req.id)) return payload;
    activeTransactions.delete(req.id);
    if (reply.statusCode >= 500) await opts.store.rollbackRequest(req.id);
    else await opts.store.commitRequest(req.id);
    return payload;
  });
  app.addHook('onError', async (req) => {
    if (!activeTransactions.delete(req.id)) return;
    await opts.store.rollbackRequest(req.id);
  });
  app.addHook('onClose', async () => {
    if ('close' in opts.store && typeof opts.store.close === 'function') await opts.store.close();
  });

  function send<T>(
    reply: FastifyReply,
    result: { ok: true; value: T } | { ok: false; status: number; message: string },
  ) {
    if (!result.ok) return reply.code(result.status).send({ message: result.message });
    return result.value;
  }

  async function accountOf(req: FastifyRequest, reply: FastifyReply): Promise<AccountRec | undefined> {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
    const account = token ? opts.store.accountForToken(token) : undefined;
    if (!account) {
      await reply.code(401).send({ message: 'Session expirée ou révoquée. Reconnectez-vous.' });
      return undefined;
    }
    return account;
  }

  function bearer(req: FastifyRequest): string {
    const header = req.headers.authorization;
    return header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  }

  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/sante', async () => ({ status: 'ok' }));
  app.get('/readyz', async (_req, reply) => {
    await opts.store.ready();
    return reply.send({ status: 'ready' });
  });
  app.get('/metrics', async (_req, reply) => {
    reply.type('text/plain; version=0.0.4; charset=utf-8');
    const lines = [
      '# HELP cuesync_up 1 while comptoir is serving.',
      '# TYPE cuesync_up gauge',
      'cuesync_up{service="comptoir"} 1',
      '# HELP cuesync_http_requests_total HTTP responses by method and status code.',
      '# TYPE cuesync_http_requests_total counter',
    ];
    for (const [key, count] of httpRequests) {
      const space = key.indexOf(' ');
      const method = key.slice(0, space);
      const status = key.slice(space + 1);
      lines.push(
        `cuesync_http_requests_total{service="comptoir",method="${method}",status="${status}"} ${count}`,
      );
    }
    return `${lines.join('\n')}\n`;
  });

  app.post('/comptes', async (req, reply) => {
    const body = PhoneBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ message: 'Indiquez le téléphone et le mot de passe.' });
    const creds = credentials(body.data);
    if (typeof creds === 'string') return reply.code(400).send({ message: creds });
    const created = await opts.store.register(creds.phone, creds.password);
    if (!created.ok) return reply.code(created.status).send({ message: created.message });
    return reply.code(201).send(created.value);
  });

  app.post('/sessions', async (req, reply) => {
    const body = PhoneBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ message: 'Indiquez le téléphone et le mot de passe.' });
    const creds = credentials(body.data);
    if (typeof creds === 'string') return reply.code(400).send({ message: creds });
    const key = `${creds.phone}|${req.ip}`;
    const seen = fails.get(key);
    if (seen && Date.now() - seen.first < WINDOW_MS && seen.n >= MAX_FAILS) {
      return reply.code(429).send({ message: 'Trop d’essais. Réessayez dans quelques minutes.' });
    }
    const logged = await opts.store.login(creds.phone, creds.password);
    if (!logged.ok) {
      const fresh = !seen || Date.now() - seen.first >= WINDOW_MS;
      fails.set(key, { n: fresh ? 1 : seen.n + 1, first: fresh ? Date.now() : seen.first });
      return reply.code(logged.status).send({ message: logged.message });
    }
    fails.delete(key);
    return logged.value;
  });

  app.delete('/sessions', async (req, reply) => {
    await opts.store.revoke(bearer(req));
    return reply.code(204).send();
  });

  app.get('/moi', async (req, reply) => {
    const account = await accountOf(req, reply);
    if (!account) return;
    return opts.store.me(account);
  });

  app.patch('/moi', async (req, reply) => {
    const account = await accountOf(req, reply);
    if (!account) return;
    const body = z
      .object({
        nickname: z.string().trim().min(1).max(40).optional(),
        fullName: z.string().trim().max(80).optional(),
        city: z.string().trim().max(40).optional(),
        region: z.string().trim().max(40).optional(),
        fecabiLicense: z.string().trim().max(24).optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ message: 'Fiche joueur illisible.' });
    return send(reply, await opts.store.updatePlayer(account, body.data));
  });

  app.get('/public/salles', async () => ({ halls: opts.store.listPublic() }));

  app.get('/public/tableaux/:code', async (req, reply) => {
    const code = (req.params as { code: string }).code;
    const board = opts.store.board(code);
    if (!board) return reply.code(404).send({ message: 'Tableau introuvable.' });
    return { board };
  });

  app.post('/salles', async (req, reply) => {
    const account = await accountOf(req, reply);
    if (!account) return;
    const body = HallFields.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ message: 'Fiche de salle incomplète.' });
    const hallPhone = body.data.phone ? phoneOf(body.data.phone) : undefined;
    if (body.data.phone && !hallPhone) {
      return reply
        .code(400)
        .send({ message: 'Téléphone de salle : 9 chiffres, commençant par 6, ou laissez vide.' });
    }
    const created = await opts.store.createHall(account, {
      name: body.data.name,
      city: body.data.city,
      region: body.data.region ?? '',
      neighborhood: body.data.neighborhood ?? '',
      hours: body.data.hours ?? '',
      ...(body.data.address ? { address: body.data.address } : {}),
      ...(hallPhone ? { phone: hallPhone } : {}),
      ...(body.data.lat != null && body.data.lng != null ? { lat: body.data.lat, lng: body.data.lng } : {}),
      plan: planOf(body.data.plan),
    });
    if (!created.ok) return reply.code(created.status).send({ message: created.message });
    return reply.code(201).send(created.value);
  });

  app.patch('/salles/:id', async (req, reply) => {
    const account = await accountOf(req, reply);
    if (!account) return;
    const body = z
      .object({
        name: z.string().trim().min(1).max(80).optional(),
        city: z.string().trim().min(1).max(40).optional(),
        region: z.string().trim().max(40).optional(),
        neighborhood: z.string().trim().max(80).optional(),
        hours: z.string().trim().max(80).optional(),
        liveUrl: z.string().trim().max(300).optional(),
        liveOn: z.boolean().optional(),
        address: z.string().trim().max(160).optional(),
        phone: z.string().trim().max(20).optional(),
        plan: Plan.optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ message: 'Fiche de salle illisible.' });
    let hallPhone: string | undefined;
    if (body.data.phone) {
      const parsed = phoneOf(body.data.phone);
      if (!parsed) {
        return reply
          .code(400)
          .send({ message: 'Téléphone de salle : 9 chiffres, commençant par 6, ou laissez vide.' });
      }
      hallPhone = parsed;
    }
    const id = (req.params as { id: string }).id;
    const { plan, phone, ...rest } = body.data;
    return send(
      reply,
      await opts.store.patchHall(account, id, {
        ...rest,
        ...(phone !== undefined ? { phone: hallPhone ?? '' } : {}),
        ...(plan ? { plan: planOf(plan) } : {}),
      }),
    );
  });

  app.get('/salles/:id/cahier', async (req, reply) => {
    const account = await accountOf(req, reply);
    if (!account) return;
    const id = (req.params as { id: string }).id;
    if (account.venueId !== id) return reply.code(404).send({ message: 'Salle introuvable.' });
    const me = opts.store.me(account);
    if (!me.cahier) return reply.code(404).send({ message: 'Salle introuvable.' });
    return me.cahier;
  });

  app.post('/salles/:id/tickets', async (req, reply) => {
    const account = await accountOf(req, reply);
    if (!account) return;
    const body = z
      .object({
        tableId: z.string().min(1).max(40),
        payment: z.enum(PAYS),
        playerPhone: z.string().max(24).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ message: 'Encaissement illisible.' });
    const raw = body.data.playerPhone?.trim() ?? '';
    const playerPhone = raw ? phoneOf(raw) : '';
    if (raw && !playerPhone) {
      return reply
        .code(400)
        .send({ message: 'Numéro camerounais à 9 chiffres, commençant par 6, ou laissez vide.' });
    }
    const id = (req.params as { id: string }).id;
    return send(
      reply,
      await opts.store.sellTicket(account, id, {
        tableId: body.data.tableId,
        payment: body.data.payment as Pay,
        playerPhone: playerPhone || '',
      }),
    );
  });

  app.post('/salles/:id/tables/:tableId/partie', async (req, reply) => {
    const account = await accountOf(req, reply);
    if (!account) return;
    const params = req.params as { id: string; tableId: string };
    return send(reply, await opts.store.markFrame(account, params.id, params.tableId));
  });

  app.post('/salles/:id/tables/:tableId/prolonger', async (req, reply) => {
    const account = await accountOf(req, reply);
    if (!account) return;
    const body = z.object({ payment: z.enum(PAYS) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ message: 'Prolongation illisible.' });
    const params = req.params as { id: string; tableId: string };
    return send(reply, await opts.store.prolong(account, params.id, params.tableId, body.data.payment));
  });

  app.post('/salles/:id/service', async (req, reply) => {
    const account = await accountOf(req, reply);
    if (!account) return;
    const id = (req.params as { id: string }).id;
    return send(reply, await opts.store.openService(account, id));
  });

  app.post('/salles/:id/service/cloture', async (req, reply) => {
    const account = await accountOf(req, reply);
    if (!account) return;
    const body = z
      .object({
        declared: z.number().int().min(0).max(100_000_000),
        notes: z.string().trim().max(160).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ message: 'Indiquez le montant compté en caisse.' });
    const id = (req.params as { id: string }).id;
    return send(reply, await opts.store.closeService(account, id, body.data.declared, body.data.notes ?? ''));
  });

  app.put('/salles/:id/tableau', async (req, reply) => {
    const account = await accountOf(req, reply);
    if (!account) return;
    const body = z.object({ names: z.array(z.string().max(40)).max(64) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ message: 'Noms illisibles.' });
    const id = (req.params as { id: string }).id;
    return send(reply, await opts.store.draw(account, id, body.data.names));
  });

  app.post('/salles/:id/tableau/:matchId', async (req, reply) => {
    const account = await accountOf(req, reply);
    if (!account) return;
    const body = z.object({ winnerId: z.string().min(1).max(40) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ message: 'Vainqueur illisible.' });
    const params = req.params as { id: string; matchId: string };
    return send(reply, await opts.store.winner(account, params.id, params.matchId, body.data.winnerId));
  });

  return app;
}
