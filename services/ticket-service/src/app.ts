import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BuyTicketRequest, DEMO_VENUES } from '@cuesync/contracts';
import { need, registerIdentity } from '@cuesync/service-kit';
import type { TicketStore } from './store';

export interface TicketAppOptions {
  store: TicketStore;
  originSecret?: string;
  logger?: boolean;
}

const Consume = z.object({
  key: z.string().min(1).max(128),
  amount: z.number().int().positive().max(1000),
});

export function buildApp(opts: TicketAppOptions): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? true, bodyLimit: 16 * 1024 });
  registerIdentity(app, { originSecret: opts.originSecret });

  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async () => ({ status: 'ready' }));

  // --- player-facing (through the edge) ---
  app.post('/v1/tickets', async (req, reply) => {
    const id = need(req, reply);
    if (!id) return;
    const body = BuyTicketRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_ticket_request' });
    if (!DEMO_VENUES.some((v) => v.id === body.data.venueId))
      return reply.code(404).send({ error: 'venue_not_found' });
    // PAYMENT: simulated in the MVP (no money moves). A real provider (e.g. mobile money / card) is charged here,
    // and the ticket is only created after the payment is confirmed (webhook). See docs/08-run-the-mvp.md.
    const ticket = await opts.store.create(id.tenantId, {
      venueId: body.data.venueId,
      ownerId: id.userId,
      kind: body.data.kind,
      purchased: body.data.amount,
    });
    return reply.code(201).send(ticket);
  });

  app.get('/v1/tickets', async (req, reply) => {
    const id = need(req, reply);
    if (!id) return;
    return { tickets: await opts.store.listByOwner(id.tenantId, id.userId) };
  });

  // --- service-to-service (secret required; never reachable from the internet) ---
  app.get<{ Params: { id: string } }>('/internal/tickets/:id', async (req, reply) => {
    const t = await opts.store.get(req.identity!.tenantId, req.params.id);
    return t ?? reply.code(404).send({ error: 'ticket_not_found' });
  });

  app.post<{ Params: { id: string } }>('/internal/tickets/:id/consume', async (req, reply) => {
    const body = Consume.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_consume' });
    const res = await opts.store.consume(
      req.identity!.tenantId,
      req.params.id,
      body.data.key,
      body.data.amount,
    );
    if (!res) return reply.code(404).send({ error: 'ticket_not_found' });
    return { ticket: res.ticket, replay: res.replay };
  });

  return app;
}
