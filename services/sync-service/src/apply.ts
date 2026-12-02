import { DEMO_VENUES, type SyncItem } from '@cuesync/contracts';
import { identityHeaders, type Identity } from '@cuesync/service-kit';
import type { StoredResult } from './store';

/** A dependency is down or answered with a server error. NOT a verdict on the mutation: the client must retry later. */
export class UpstreamError extends Error {}

export interface ApplyDeps {
  secret: string;
  /** ticket-service base URL (internal) */
  ticketUrl: string;
  /** the edge gateway's public base URL: services reach the live queue through its /internal route */
  gatewayUrl: string;
  leaderboardUrl: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

type Ctx = Pick<Identity, 'tenantId' | 'userId' | 'userName' | 'roles'>;
const rejected = (reason: string): StoredResult => ({ status: 'rejected', reason });

/**
 * The business rules for each offline mutation. Return value meanings:
 *   { status: 'applied' }            done (the client deletes it from its outbox)
 *   { status: 'rejected', reason }   refused FOR GOOD (retrying cannot help): shown to the player, not retried
 *   throw UpstreamError              something we depend on is unavailable: the whole request fails, the client retries
 */
export function makeApplyMutation(deps: ApplyDeps) {
  const doFetch = deps.fetch ?? fetch;
  const timeout = deps.timeoutMs ?? 5000;

  async function call(url: string, init: RequestInit): Promise<Response> {
    try {
      const res = await doFetch(url, { ...init, signal: AbortSignal.timeout(timeout) });
      if (res.status >= 500 || res.status === 429)
        throw new UpstreamError(`${new URL(url).pathname} -> ${res.status}`);
      return res;
    } catch (err) {
      if (err instanceof UpstreamError) throw err;
      throw new UpstreamError(`${new URL(url).pathname}: ${(err as Error).message}`);
    }
  }

  const internalHeaders = (ctx: Ctx) => ({
    'content-type': 'application/json',
    'x-origin-secret': deps.secret,
    'x-tenant-id': ctx.tenantId,
  });

  /** Fetch a ticket and check it belongs to the caller and to this venue. Returns the ticket or a rejection reason. */
  async function ownedTicket(ctx: Ctx, ticketId: string, venueId?: string) {
    const res = await call(`${deps.ticketUrl}/internal/tickets/${encodeURIComponent(ticketId)}`, {
      headers: internalHeaders(ctx),
    });
    if (res.status === 404) return { reason: 'ticket_not_found' as const };
    if (!res.ok) throw new UpstreamError(`ticket-service -> ${res.status}`);
    const t = (await res.json()) as {
      id: string;
      ownerId: string;
      venueId: string;
      kind: 'time' | 'frames';
      purchased: number;
      consumed: number;
    };
    if (t.ownerId !== ctx.userId) return { reason: 'not_your_ticket' as const };
    if (venueId && t.venueId !== venueId) return { reason: 'wrong_venue' as const };
    if (t.purchased - t.consumed <= 0) return { reason: 'ticket_used_up' as const };
    return { ticket: t };
  }

  return async function apply(ctx: Ctx, item: SyncItem): Promise<StoredResult> {
    // `item.payload` was already validated against PAYLOAD_SCHEMAS by the caller.
    switch (item.type) {
      case 'queue.checkin': {
        const p = item.payload as { venueId: string; ticketId: string };
        const venue = DEMO_VENUES.find((v) => v.id === p.venueId);
        if (!venue) return rejected('venue_not_found');
        const owned = await ownedTicket(ctx, p.ticketId, p.venueId);
        if ('reason' in owned) return rejected(owned.reason!);
        const { ticket } = owned;

        // The mutation id doubles as the queue entry id: replaying it can never create a second entry.
        const res = await call(
          `${deps.gatewayUrl}/internal/venues/${encodeURIComponent(p.venueId)}/command`,
          {
            method: 'POST',
            headers: internalHeaders(ctx),
            body: JSON.stringify({
              cmd: 'checkin',
              tables: venue.tableCount,
              entry: {
                id: item.id,
                playerId: ctx.userId,
                playerName: ctx.userName,
                ticketId: ticket!.id,
                ticket: { kind: ticket!.kind, purchased: ticket!.purchased, consumed: ticket!.consumed },
                priority: 0,
              },
            }),
          },
        );
        if (res.ok) return { status: 'applied' };
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        return rejected(body.error ?? 'queue_refused');
      }

      case 'ticket.redeem': {
        const p = item.payload as { ticketId: string; frames: number };
        const owned = await ownedTicket(ctx, p.ticketId);
        if ('reason' in owned) return rejected(owned.reason!);
        const res = await call(
          `${deps.ticketUrl}/internal/tickets/${encodeURIComponent(p.ticketId)}/consume`,
          {
            method: 'POST',
            headers: internalHeaders(ctx),
            body: JSON.stringify({ key: item.id, amount: p.frames }),
          },
        );
        return res.ok ? { status: 'applied' } : rejected('redeem_refused');
      }

      case 'score.submit': {
        const p = item.payload as { game: string; score: number };
        // Act as the player: same identity headers the edge would send. item.id keeps the submission idempotent.
        const res = await call(`${deps.leaderboardUrl}/v1/scores`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...identityHeaders(deps.secret, ctx) },
          body: JSON.stringify({ id: item.id, game: p.game, score: p.score }),
        });
        return res.ok ? { status: 'applied' } : rejected('score_refused');
      }

      case 'match.log':
        // Honest answer instead of pretending: match results will feed Elo ratings in a later iteration.
        return rejected('not_available_yet');
    }
  };
}
