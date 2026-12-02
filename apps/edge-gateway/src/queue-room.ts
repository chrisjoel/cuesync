import {
  byTurn,
  projectQueue,
  sweepTimeouts,
  type QueueConfig,
  type QueueEntry,
} from '@cuesync/queue-engine';

/**
 * One QueueRoom Durable Object per (tenant, venue).
 *
 * Why a Durable Object? It is single-threaded and has its own storage: two staff members pressing
 * "start" at the same instant are processed one after the other, so no distributed lock is needed.
 * WebSocket Hibernation lets it sleep (and cost nothing) when nobody is connected and nobody is queueing.
 *
 * Who talks to it:
 *   - players / staff / venue screens: WebSocket  (/v1/venues/:id/live)  -> snapshots out, STAFF commands in
 *   - sync-service: POST /command through the gateway's /internal route    -> check-ins (it validated the ticket)
 * Money stays correct because every finished session is charged to its ticket through ticket-service
 * (see "consumptions" below: queued in this object's storage and retried until acknowledged).
 */

// ---------------------------------------------------------------------------------------------
// Pure state machine (no Cloudflare APIs): everything below this line until the class is unit tested.
// ---------------------------------------------------------------------------------------------

export type CheckinEntry = Omit<QueueEntry, 'status' | 'joinedAt'> &
  Partial<Pick<QueueEntry, 'status' | 'joinedAt'>>;

export type Command =
  | { cmd: 'checkin'; entry: CheckinEntry; tables?: number }
  | { cmd: 'start'; entryId: string; tableId: string }
  | { cmd: 'finish'; entryId: string }
  | { cmd: 'frame'; entryId: string } // frames tickets: one frame was played
  | { cmd: 'no_show'; entryId: string };

export type CommandError =
  'unknown_entry' | 'bad_state' | 'unknown_table' | 'table_busy' | 'already_in_queue';

const isLive = (e: QueueEntry) => e.status === 'waiting' || e.status === 'notified' || e.status === 'playing';

/** Is this command allowed in the current state? null = yes. Pure: never changes anything. */
export function validateCommand(
  entries: QueueEntry[],
  cfg: QueueConfig,
  command: Command,
): CommandError | null {
  if (command.cmd === 'checkin') {
    if (entries.some((e) => e.id === command.entry.id)) return null; // replay: handled as a no-op
    return entries.some((e) => isLive(e) && e.playerId === command.entry.playerId)
      ? 'already_in_queue'
      : null;
  }
  const entry = entries.find((e) => e.id === command.entryId);
  if (!entry) return 'unknown_entry';
  switch (command.cmd) {
    case 'start': {
      if (entry.status !== 'waiting' && entry.status !== 'notified') return 'bad_state';
      if (!cfg.tableIds.includes(command.tableId)) return 'unknown_table';
      const busy = entries.some(
        (e) =>
          e.id !== entry.id &&
          (e.status === 'playing' || e.status === 'notified') &&
          e.tableId === command.tableId,
      );
      return busy ? 'table_busy' : null;
    }
    case 'finish':
      return entry.status === 'playing' ? null : 'bad_state';
    case 'frame':
      return entry.status === 'playing' && entry.ticket.kind === 'frames' ? null : 'bad_state';
    case 'no_show':
      return entry.status === 'waiting' || entry.status === 'notified' ? null : 'bad_state';
  }
}

/** Pure state transition for one command (call validateCommand first). */
export function applyCommand(entries: QueueEntry[], command: Command, now: number): QueueEntry[] {
  switch (command.cmd) {
    case 'checkin':
      // idempotent: a replayed check-in must not create a second queue entry
      return entries.some((e) => e.id === command.entry.id)
        ? entries
        : [...entries, { ...command.entry, status: 'waiting', joinedAt: now }];
    case 'start':
      return entries.map((e) =>
        e.id === command.entryId ? { ...e, status: 'playing', startedAt: now, tableId: command.tableId } : e,
      );
    case 'finish':
      return entries.map((e) => (e.id === command.entryId ? { ...e, status: 'done' } : e));
    case 'frame':
      return entries.map((e) =>
        e.id === command.entryId ? { ...e, ticket: { ...e.ticket, consumed: e.ticket.consumed + 1 } } : e,
      );
    case 'no_show':
      return entries.map((e) => (e.id === command.entryId ? { ...e, status: 'expired' } : e));
  }
}

/** "Charge this much to that ticket". `key` makes the charge idempotent at ticket-service. */
export interface Consumption {
  key: string;
  ticketId: string;
  amount: number;
}

/** What a finished session costs. Time tickets: minutes played (rounded up, at least 1), never more than what was left. */
export function consumptionFor(entry: QueueEntry, endedAt: number): Consumption | null {
  if (!entry.ticketId || entry.ticket.kind !== 'time' || entry.startedAt === undefined) return null;
  const left = Math.max(entry.ticket.purchased - entry.ticket.consumed, 0);
  const played = Math.max(1, Math.ceil((endedAt - entry.startedAt) / 60_000));
  const amount = Math.min(left, played);
  return amount > 0 ? { key: `${entry.id}:end`, ticketId: entry.ticketId, amount } : null;
}

/**
 * Time passes / state changed: expire no-shows, finish sessions whose ticket ran out, then tell the next
 * waiting players "your table is ready" - one distinct free table each.
 */
export function advance(
  entries: QueueEntry[],
  cfg: QueueConfig,
  now: number,
): { entries: QueueEntry[]; consumptions: Consumption[] } {
  const { expired, finished } = sweepTimeouts(entries, cfg, now);
  const consumptions: Consumption[] = [];

  let next = entries.map((e): QueueEntry => {
    if (expired.includes(e.id)) return { ...e, status: 'expired' }; // no charge: they never played
    if (finished.includes(e.id)) {
      const c = consumptionFor(e, now);
      if (c) consumptions.push(c);
      return { ...e, status: 'done' };
    }
    return e;
  });

  const held = new Set(
    next.filter((e) => e.status === 'playing' || e.status === 'notified').map((e) => e.tableId),
  );
  const free = cfg.tableIds.filter((t) => !held.has(t));
  const waiting = next.filter((e) => e.status === 'waiting').sort(byTurn);
  const promoted = new Map<string, string>();
  waiting.slice(0, free.length).forEach((e, i) => promoted.set(e.id, free[i]!));
  if (promoted.size > 0) {
    next = next.map((e) =>
      promoted.has(e.id) ? { ...e, status: 'notified', notifiedAt: now, tableId: promoted.get(e.id) } : e,
    );
  }
  return { entries: next, consumptions };
}

/** One command, end to end: apply it, work out what it costs, then advance the queue. */
export function step(
  entries: QueueEntry[],
  cfg: QueueConfig,
  command: Command,
  now: number,
): { entries: QueueEntry[]; consumptions: Consumption[] } {
  const consumptions: Consumption[] = [];
  const before = 'entryId' in command ? entries.find((e) => e.id === command.entryId) : undefined;

  const applied = applyCommand(entries, command, now);
  if (command.cmd === 'finish' && before?.status === 'playing') {
    const c = consumptionFor(before, now);
    if (c) consumptions.push(c);
  }
  if (command.cmd === 'frame' && before?.status === 'playing' && before.ticketId) {
    consumptions.push({
      key: `${before.id}:f${before.ticket.consumed + 1}`,
      ticketId: before.ticketId,
      amount: 1,
    });
  }
  const adv = advance(applied, cfg, now);
  return { entries: adv.entries, consumptions: [...consumptions, ...adv.consumptions] };
}

export function configForTables(n: number, base: QueueConfig = DEFAULT_CONFIG): QueueConfig {
  return { ...base, tableIds: Array.from({ length: Math.max(1, Math.min(n, 40)) }, (_, i) => `t${i + 1}`) };
}

export const DEFAULT_CONFIG: QueueConfig = {
  tableIds: ['t1', 't2'],
  avgFrameMs: 10 * 60_000,
  changeoverMs: 60_000,
  noShowGraceMs: 3 * 60_000,
};

// ---------------------------------------------------------------------------------------------
// The Durable Object
// ---------------------------------------------------------------------------------------------

export interface QueueRoomEnv {
  /** base URL of the cluster ingress, used to charge tickets */
  ORIGIN_URL: string;
  ORIGIN_SHARED_SECRET: string;
}

/** While anyone is queueing or playing, wake up this often to expire no-shows and end finished sessions. */
const TICK_MS = 5_000;
const RETRY_MS = 5_000;
const STAFF = ['venue_staff', 'venue_admin', 'platform_admin'];

export class QueueRoom implements DurableObject {
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: QueueRoomEnv,
  ) {}

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === 'POST' && url.pathname === '/command') return this.internalCommand(req);

    if (req.headers.get('upgrade') !== 'websocket')
      return new Response('expected websocket', { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    // Remember who is connected so we can check roles on commands. Survives hibernation.
    server.serializeAttachment({ roles: (req.headers.get('x-roles') ?? '').split(',') });
    this.state.acceptWebSocket(server);
    server.send(JSON.stringify(await this.snapshot()));
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Called by sync-service (via the gateway's /internal route). The ticket was already validated there. */
  private async internalCommand(req: Request): Promise<Response> {
    const tenantId = req.headers.get('x-tenant-id');
    let command: Command;
    try {
      command = JSON.parse(await req.text()) as Command;
    } catch {
      return Response.json({ ok: false, error: 'bad_json' }, { status: 400 });
    }
    // Services may only check players in. Starting / finishing is a staff action over the WebSocket.
    if (command.cmd !== 'checkin' || !isCheckin(command.entry) || !tenantId) {
      return Response.json({ ok: false, error: 'invalid_command' }, { status: 400 });
    }
    await this.state.storage.put('tenantId', tenantId);
    if (command.tables && !(await this.state.storage.get('config'))) {
      await this.state.storage.put('config', configForTables(command.tables));
    }
    const error = await this.run(command);
    return error ? Response.json({ ok: false, error }, { status: 409 }) : Response.json({ ok: true });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const roles = (ws.deserializeAttachment() as { roles?: string[] } | null)?.roles ?? [];
    let command: Command;
    try {
      command = JSON.parse(
        typeof message === 'string' ? message : new TextDecoder().decode(message),
      ) as Command;
    } catch {
      ws.send(JSON.stringify({ type: 'error', error: 'bad_json' }));
      return;
    }
    // Players never write to the queue directly: a check-in must go through sync-service, which verifies the ticket.
    if (command.cmd === 'checkin') {
      ws.send(JSON.stringify({ type: 'error', error: 'use_sync', cmd: 'checkin' }));
      return;
    }
    if (!roles.some((r) => STAFF.includes(r))) {
      ws.send(JSON.stringify({ type: 'error', error: 'forbidden', cmd: command.cmd }));
      return;
    }
    const error = await this.run(command);
    if (error) ws.send(JSON.stringify({ type: 'error', error, cmd: command.cmd }));
  }

  /** Validate -> transition -> persist -> broadcast -> make sure the timer is running. */
  private async run(command: Command): Promise<CommandError | null> {
    const entries = await this.entries();
    const cfg = await this.config();
    const error = validateCommand(entries, cfg, command);
    if (error) return error;

    const out = step(entries, cfg, command, Date.now());
    await this.state.storage.put('entries', out.entries);
    await this.addConsumptions(out.consumptions);
    this.broadcast(await this.snapshot());
    await this.arm(out.consumptions.length > 0);
    return null;
  }

  /** Wakes even with zero connected clients: expire no-shows, finish sessions, notify the next player, retry charges. */
  async alarm(): Promise<void> {
    const entries = await this.entries();
    const cfg = await this.config();
    const out = advance(entries, cfg, Date.now());
    if (JSON.stringify(out.entries) !== JSON.stringify(entries) || out.consumptions.length > 0) {
      await this.state.storage.put('entries', out.entries);
      await this.addConsumptions(out.consumptions);
      this.broadcast(await this.snapshot());
    }
    const stillPending = await this.flushConsumptions();
    await this.arm(stillPending);
  }

  /** Keep ticking only while there is something to watch or to retry; otherwise the object can sleep. */
  private async arm(consumptionsPending: boolean): Promise<void> {
    const entries = await this.entries();
    const active = entries.some(isLive);
    if (!active && !consumptionsPending) return;
    const current = await this.state.storage.getAlarm();
    if (current === null)
      await this.state.storage.setAlarm(Date.now() + (consumptionsPending && !active ? RETRY_MS : TICK_MS));
  }

  // ---- charging tickets: an outbox inside the Durable Object ---------------------------------

  private async addConsumptions(list: Consumption[]): Promise<void> {
    if (list.length === 0) return;
    const pending = (await this.state.storage.get<Consumption[]>('pending')) ?? [];
    const known = new Set(pending.map((c) => c.key));
    await this.state.storage.put('pending', [...pending, ...list.filter((c) => !known.has(c.key))]);
  }

  /** Try to deliver every pending charge. Delivered ones are removed; failures stay for the next tick. Returns true if some remain. */
  private async flushConsumptions(): Promise<boolean> {
    const pending = (await this.state.storage.get<Consumption[]>('pending')) ?? [];
    const tenantId = await this.state.storage.get<string>('tenantId');
    if (pending.length === 0 || !tenantId) return pending.length > 0;

    const delivered = new Set<string>();
    for (const c of pending) {
      try {
        const res = await fetch(
          `${this.env.ORIGIN_URL}/internal/tickets/${encodeURIComponent(c.ticketId)}/consume`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-origin-secret': this.env.ORIGIN_SHARED_SECRET,
              'x-tenant-id': tenantId,
            },
            body: JSON.stringify({ key: c.key, amount: c.amount }),
            signal: AbortSignal.timeout(5000),
          },
        );
        // 2xx = done. 4xx = the ticket service will never accept it (e.g. unknown ticket): drop it, do not retry forever.
        if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429)) delivered.add(c.key);
      } catch {
        /* ticket-service unreachable: keep it, retry on the next tick */
      }
    }
    if (delivered.size === 0) return true;
    // The list may have grown while we were calling out: re-read before removing.
    const current = (await this.state.storage.get<Consumption[]>('pending')) ?? [];
    const remaining = current.filter((c) => !delivered.has(c.key));
    await this.state.storage.put('pending', remaining);
    return remaining.length > 0;
  }

  // ---- reading state ------------------------------------------------------------------------

  private async entries(): Promise<QueueEntry[]> {
    return (await this.state.storage.get<QueueEntry[]>('entries')) ?? [];
  }

  private async config(): Promise<QueueConfig> {
    return (await this.state.storage.get<QueueConfig>('config')) ?? DEFAULT_CONFIG;
  }

  private async snapshot() {
    const now = Date.now();
    const cfg = await this.config();
    const live = (await this.entries()).filter(isLive);
    return {
      type: 'queue.snapshot',
      /** server clock: clients use it to correct their own (phones' clocks are often wrong) */
      at: now,
      tableIds: cfg.tableIds,
      entries: live.map((e) => ({
        id: e.id,
        playerId: e.playerId,
        playerName: e.playerName ?? '',
        status: e.status,
        tableId: e.tableId ?? null,
        ticketKind: e.ticket.kind,
        joinedAt: e.joinedAt,
      })),
      projection: projectQueue(live, cfg, now),
    };
  }

  private broadcast(payload: unknown): void {
    const data = JSON.stringify(payload);
    for (const ws of this.state.getWebSockets()) ws.send(data);
  }
}

function isCheckin(e: unknown): e is CheckinEntry {
  const x = e as CheckinEntry | null;
  return (
    !!x &&
    typeof x.id === 'string' &&
    typeof x.playerId === 'string' &&
    typeof x.ticket === 'object' &&
    (x.ticket.kind === 'time' || x.ticket.kind === 'frames') &&
    Number.isFinite(x.ticket.purchased) &&
    Number.isFinite(x.ticket.consumed)
  );
}
