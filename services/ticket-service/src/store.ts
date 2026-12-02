import { randomUUID } from 'node:crypto';
import type { TicketDto } from '@cuesync/contracts';

/**
 * Ticket persistence. MVP: in memory (lost on restart). Production: PostgreSQL `tickets` table, where
 * `CHECK (consumed <= purchased)` is the last line of defence (see infra/db/migrations/001_init.sql).
 * Every method takes the tenant first: a ticket is only ever visible inside its own tenant.
 */
export interface TicketStore {
  create(
    tenantId: string,
    t: Pick<TicketDto, 'venueId' | 'ownerId' | 'kind' | 'purchased'>,
  ): Promise<TicketDto>;
  get(tenantId: string, id: string): Promise<TicketDto | null>;
  listByOwner(tenantId: string, ownerId: string): Promise<TicketDto[]>;
  /** Idempotent: the same `key` for the same ticket is applied once. Clamped so consumed never exceeds purchased. */
  consume(
    tenantId: string,
    id: string,
    key: string,
    amount: number,
  ): Promise<{ ticket: TicketDto; replay: boolean } | null>;
}

export class InMemoryTicketStore implements TicketStore {
  private readonly tickets = new Map<string, TicketDto>(); // key: tenant|id
  private readonly applied = new Set<string>(); // key: tenant|id|key

  async create(tenantId: string, t: Pick<TicketDto, 'venueId' | 'ownerId' | 'kind' | 'purchased'>) {
    const ticket: TicketDto = {
      id: randomUUID(),
      ...t,
      consumed: 0,
      createdAt: Date.now(),
      payment: { provider: 'simulated' },
    };
    this.tickets.set(`${tenantId}|${ticket.id}`, ticket);
    return { ...ticket };
  }

  async get(tenantId: string, id: string) {
    const t = this.tickets.get(`${tenantId}|${id}`);
    return t ? { ...t } : null;
  }

  async listByOwner(tenantId: string, ownerId: string) {
    return [...this.tickets.entries()]
      .filter(([k, t]) => k.startsWith(`${tenantId}|`) && t.ownerId === ownerId)
      .map(([, t]) => ({ ...t }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async consume(tenantId: string, id: string, key: string, amount: number) {
    const t = this.tickets.get(`${tenantId}|${id}`);
    if (!t) return null;
    const applied = `${tenantId}|${id}|${key}`;
    if (this.applied.has(applied)) return { ticket: { ...t }, replay: true };
    this.applied.add(applied);
    t.consumed = Math.min(t.purchased, t.consumed + amount);
    return { ticket: { ...t }, replay: false };
  }
}
