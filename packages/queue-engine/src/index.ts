/**
 * Queue engine - pure, deterministic queue/turn logic.
 *
 * Shared by the Durable Object (live state), the services (durable state) and the tests.
 * Rule: NO I/O and NO Date.now() in here. `now` is always injected, so every function can be
 * tested by simply passing a number.
 */

export type TicketKind = 'time' | 'frames';

export interface Ticket {
  kind: TicketKind;
  /** minutes if kind === 'time', frames if kind === 'frames' */
  purchased: number;
  /** minutes already used / frames already played (persisted when a session ends) */
  consumed: number;
}

export type EntryStatus = 'waiting' | 'notified' | 'playing' | 'done' | 'expired';

export interface QueueEntry {
  id: string;
  playerId: string;
  ticket: Ticket;
  status: EntryStatus;
  /** epoch ms */
  joinedAt: number;
  /** 0 = normal. > 0 = e.g. a tournament match or a reservation. Higher goes first. */
  priority: number;
  /** when "your table is ready" was sent */
  notifiedAt?: number;
  /** when the current session began */
  startedAt?: number;
  tableId?: string;
  /** the ticket this entry plays with (so the end of the session can be charged to it) */
  ticketId?: string;
  /** display name shown on the venue screen */
  playerName?: string;
}

export interface QueueConfig {
  tableIds: string[];
  /** average length of one frame, learned per venue (rolling median) */
  avgFrameMs: number;
  /** rack / reset time between two players */
  changeoverMs: number;
  /** time a notified player has to claim the table */
  noShowGraceMs: number;
  /** safety cap for a single session */
  maxRemainingMs?: number;
}

export interface EntryProjection {
  entryId: string;
  /** 1-based among notified + waiting; null when playing / finished */
  position: number | null;
  etaStartMs: number | null;
  etaEndMs: number | null;
  /** what is left on the ticket, in ms */
  remainingMs: number;
  /** playing: when the ticket runs out. notified: when the no-show grace ends. */
  expiresAtMs: number | null;
}

/** How long a ticket still allows playing, in ms. */
export function ticketRemainingMs(ticket: Ticket, cfg: QueueConfig): number {
  const left = Math.max(ticket.purchased - ticket.consumed, 0);
  const ms = ticket.kind === 'time' ? left * 60_000 : left * cfg.avgFrameMs;
  return Math.min(ms, cfg.maxRemainingMs ?? Number.POSITIVE_INFINITY);
}

/** Priority desc, then first come first served. */
export function byTurn(a: QueueEntry, b: QueueEntry): number {
  return b.priority - a.priority || a.joinedAt - b.joinedAt;
}

/**
 * Simulate table occupancy forward in time to estimate when each person will play.
 * Walk-through: docs/04-queue-engine.md
 */
export function projectQueue(entries: QueueEntry[], cfg: QueueConfig, now: number): EntryProjection[] {
  // When will each table be free again?
  const freeAt = new Map<string, number>(cfg.tableIds.map((id) => [id, now]));
  const out = new Map<string, EntryProjection>();

  // 1) Playing entries pin their table until the ticket runs out.
  for (const e of entries) {
    if (e.status !== 'playing' || !e.tableId) continue;
    const elapsed = e.startedAt ? Math.max(now - e.startedAt, 0) : 0;
    // time tickets: `consumed` is only persisted at the end of a session, so subtract live elapsed time.
    // frames tickets: `consumed` is bumped explicitly after every frame.
    const remaining =
      e.ticket.kind === 'time'
        ? Math.max(ticketRemainingMs(e.ticket, cfg) - elapsed, 0)
        : ticketRemainingMs(e.ticket, cfg);
    const end = now + remaining;
    freeAt.set(e.tableId, end + cfg.changeoverMs);
    out.set(e.id, {
      entryId: e.id,
      position: null,
      etaStartMs: e.startedAt ?? now,
      etaEndMs: end,
      remainingMs: remaining,
      expiresAtMs: end,
    });
  }

  // 2) Notified entries hold a table; assume they show up before the grace period ends.
  const notified = entries.filter((e) => e.status === 'notified' && e.tableId).sort(byTurn);
  notified.forEach((e, i) => {
    const start = Math.max(now, e.notifiedAt ?? now);
    const dur = ticketRemainingMs(e.ticket, cfg);
    const end = start + dur;
    freeAt.set(e.tableId!, Math.max(freeAt.get(e.tableId!) ?? now, end + cfg.changeoverMs));
    out.set(e.id, {
      entryId: e.id,
      position: i + 1,
      etaStartMs: start,
      etaEndMs: end,
      remainingMs: dur,
      expiresAtMs: (e.notifiedAt ?? now) + cfg.noShowGraceMs,
    });
  });

  // 3) Waiting entries: each goes to the table that frees up first.
  const waiting = entries.filter((e) => e.status === 'waiting').sort(byTurn);
  waiting.forEach((e, i) => {
    let best = cfg.tableIds[0];
    for (const t of cfg.tableIds) {
      if ((freeAt.get(t) ?? now) < (freeAt.get(best!) ?? now)) best = t;
    }
    const start = best ? (freeAt.get(best) ?? now) : now;
    const dur = ticketRemainingMs(e.ticket, cfg);
    if (best) freeAt.set(best, start + dur + cfg.changeoverMs);
    out.set(e.id, {
      entryId: e.id,
      position: notified.length + i + 1,
      etaStartMs: start,
      etaEndMs: start + dur,
      remainingMs: dur,
      expiresAtMs: null,
    });
  });

  return entries.map(
    (e) =>
      out.get(e.id) ?? {
        entryId: e.id,
        position: null,
        etaStartMs: null,
        etaEndMs: null,
        remainingMs: 0,
        expiresAtMs: null,
      },
  );
}

export interface SweepResult {
  /** notified players who did not show up: they lose the slot, the ticket is NOT consumed */
  expired: string[];
  /** playing sessions whose ticket ran out */
  finished: string[];
  /** waiting players who should now be told "your table is ready" */
  toNotify: string[];
}

/**
 * Called on a timer (Durable Object alarm / service tick).
 * Returns the state transitions; the caller persists them and broadcasts the new projection.
 */
export function sweepTimeouts(entries: QueueEntry[], cfg: QueueConfig, now: number): SweepResult {
  const expired: string[] = [];
  const finished: string[] = [];

  for (const e of entries) {
    if (e.status === 'notified' && e.notifiedAt !== undefined && now - e.notifiedAt >= cfg.noShowGraceMs) {
      expired.push(e.id);
    }
    if (e.status === 'playing') {
      const timeUp =
        e.ticket.kind === 'time' &&
        e.startedAt !== undefined &&
        now - e.startedAt >= ticketRemainingMs(e.ticket, cfg);
      const framesUp = e.ticket.kind === 'frames' && e.ticket.consumed >= e.ticket.purchased;
      if (timeUp || framesUp) finished.push(e.id);
    }
  }

  const gone = new Set([...expired, ...finished]);
  const held = new Set(
    entries
      .filter((e) => !gone.has(e.id) && (e.status === 'playing' || e.status === 'notified'))
      .map((e) => e.tableId),
  );
  const freeTables = cfg.tableIds.filter((t) => !held.has(t));

  const toNotify = entries
    .filter((e) => e.status === 'waiting')
    .sort(byTurn)
    .slice(0, freeTables.length)
    .map((e) => e.id);

  return { expired, finished, toNotify };
}
