import { describe, expect, it } from 'vitest';
import type { QueueConfig, QueueEntry } from '@cuesync/queue-engine';
import {
  advance,
  applyCommand,
  configForTables,
  consumptionFor,
  step,
  validateCommand,
  type CheckinEntry,
} from '../src/queue-room';

const MIN = 60_000;
const cfg: QueueConfig = {
  tableIds: ['t1', 't2'],
  avgFrameMs: 10 * MIN,
  changeoverMs: MIN,
  noShowGraceMs: 3 * MIN,
};
const T0 = 1_000_000_000_000;

const checkin = (id: string, playerId = id, over: Partial<CheckinEntry> = {}): CheckinEntry => ({
  id,
  playerId,
  playerName: id.toUpperCase(),
  ticketId: `tk-${id}`,
  ticket: { kind: 'time', purchased: 30, consumed: 0 },
  priority: 0,
  ...over,
});
const run = (entries: QueueEntry[], command: Parameters<typeof step>[2], now: number) =>
  step(entries, cfg, command, now);
const status = (entries: QueueEntry[], id: string) => entries.find((e) => e.id === id)?.status;

describe('check-in', () => {
  it('a free table means the player is notified immediately ("table ready")', () => {
    const { entries } = run([], { cmd: 'checkin', entry: checkin('a') }, T0);
    expect(entries[0]).toMatchObject({ id: 'a', status: 'notified', tableId: 't1', notifiedAt: T0 });
  });

  it('when all tables are taken, players wait in order', () => {
    let s = run([], { cmd: 'checkin', entry: checkin('a') }, T0).entries;
    s = run(s, { cmd: 'checkin', entry: checkin('b') }, T0 + 1).entries;
    s = run(s, { cmd: 'checkin', entry: checkin('c') }, T0 + 2).entries;
    expect([status(s, 'a'), status(s, 'b'), status(s, 'c')]).toEqual(['notified', 'notified', 'waiting']);
    expect(s.find((e) => e.id === 'b')!.tableId).toBe('t2'); // a distinct table for each
  });

  it('is idempotent: replaying the same entry id changes nothing', () => {
    const once = run([], { cmd: 'checkin', entry: checkin('a') }, T0).entries;
    const twice = run(once, { cmd: 'checkin', entry: checkin('a') }, T0 + 5000).entries;
    expect(twice).toEqual(once);
    expect(validateCommand(once, cfg, { cmd: 'checkin', entry: checkin('a') })).toBeNull();
  });

  it('refuses a second live entry for the same player', () => {
    const s = run([], { cmd: 'checkin', entry: checkin('a', 'alice') }, T0).entries;
    expect(validateCommand(s, cfg, { cmd: 'checkin', entry: checkin('a2', 'alice') })).toBe(
      'already_in_queue',
    );
  });

  it('allows the same player again once the earlier session is over', () => {
    let s = run([], { cmd: 'checkin', entry: checkin('a', 'alice') }, T0).entries;
    s = run(s, { cmd: 'start', entryId: 'a', tableId: 't1' }, T0 + MIN).entries;
    s = run(s, { cmd: 'finish', entryId: 'a' }, T0 + 5 * MIN).entries;
    expect(validateCommand(s, cfg, { cmd: 'checkin', entry: checkin('a2', 'alice') })).toBeNull();
  });
});

describe('staff commands', () => {
  const twoPlaying = () => {
    let s = run([], { cmd: 'checkin', entry: checkin('a') }, T0).entries;
    s = run(s, { cmd: 'start', entryId: 'a', tableId: 't1' }, T0).entries;
    return s;
  };

  it('start: moves to playing on the chosen table', () => {
    expect(twoPlaying().find((e) => e.id === 'a')).toMatchObject({
      status: 'playing',
      tableId: 't1',
      startedAt: T0,
    });
  });

  it('start is validated: unknown entry, unknown table, busy table, wrong state', () => {
    let s = twoPlaying();
    s = run(s, { cmd: 'checkin', entry: checkin('b') }, T0 + 1).entries; // b notified on t2
    s = run(s, { cmd: 'checkin', entry: checkin('c') }, T0 + 2).entries; // c waiting
    expect(validateCommand(s, cfg, { cmd: 'start', entryId: 'zzz', tableId: 't1' })).toBe('unknown_entry');
    expect(validateCommand(s, cfg, { cmd: 'start', entryId: 'b', tableId: 't9' })).toBe('unknown_table');
    expect(validateCommand(s, cfg, { cmd: 'start', entryId: 'c', tableId: 't1' })).toBe('table_busy'); // a plays there
    expect(validateCommand(s, cfg, { cmd: 'start', entryId: 'a', tableId: 't2' })).toBe('bad_state'); // already playing
    expect(validateCommand(s, cfg, { cmd: 'start', entryId: 'b', tableId: 't2' })).toBeNull(); // its own notified table is fine
  });

  it('finish frees the table and promotes the next waiting player to it', () => {
    let s = twoPlaying();
    s = run(s, { cmd: 'checkin', entry: checkin('b') }, T0 + 1).entries; // t2
    s = run(s, { cmd: 'checkin', entry: checkin('c') }, T0 + 2).entries; // waits
    expect(status(s, 'c')).toBe('waiting');
    s = run(s, { cmd: 'finish', entryId: 'a' }, T0 + 10 * MIN).entries;
    expect(status(s, 'a')).toBe('done');
    expect(s.find((e) => e.id === 'c')).toMatchObject({ status: 'notified', tableId: 't1' }); // a's table
  });

  it('finish only works on a playing entry', () => {
    const s = run([], { cmd: 'checkin', entry: checkin('a') }, T0).entries; // only notified
    expect(validateCommand(s, cfg, { cmd: 'finish', entryId: 'a' })).toBe('bad_state');
  });

  it('no_show expires the entry without charging and offers the table to the next player', () => {
    let s = run([], { cmd: 'checkin', entry: checkin('a') }, T0).entries;
    s = run(s, { cmd: 'checkin', entry: checkin('b') }, T0 + 1).entries;
    s = run(s, { cmd: 'checkin', entry: checkin('c') }, T0 + 2).entries; // waiting
    const out = run(s, { cmd: 'no_show', entryId: 'a' }, T0 + MIN);
    expect(status(out.entries, 'a')).toBe('expired');
    expect(out.consumptions).toEqual([]);
    expect(out.entries.find((e) => e.id === 'c')).toMatchObject({ status: 'notified', tableId: 't1' });
  });
});

describe('charging tickets', () => {
  it('time ticket: charged the minutes played, rounded up, at least 1', () => {
    const started = {
      ...(checkin('a') as QueueEntry),
      status: 'playing' as const,
      joinedAt: T0,
      startedAt: T0,
    };
    expect(consumptionFor(started, T0 + 12 * MIN + 1)).toEqual({
      key: 'a:end',
      ticketId: 'tk-a',
      amount: 13,
    });
    expect(consumptionFor(started, T0 + 5_000)).toEqual({ key: 'a:end', ticketId: 'tk-a', amount: 1 });
  });

  it('never charges more than what was left on the ticket', () => {
    const e = {
      ...(checkin('a', 'a', { ticket: { kind: 'time', purchased: 30, consumed: 20 } }) as QueueEntry),
      status: 'playing' as const,
      joinedAt: T0,
      startedAt: T0,
    };
    expect(consumptionFor(e, T0 + 120 * MIN)!.amount).toBe(10);
  });

  it('finish by staff produces exactly one charge, keyed by the entry', () => {
    let s = run([], { cmd: 'checkin', entry: checkin('a') }, T0).entries;
    s = run(s, { cmd: 'start', entryId: 'a', tableId: 't1' }, T0).entries;
    const out = run(s, { cmd: 'finish', entryId: 'a' }, T0 + 7 * MIN);
    expect(out.consumptions).toEqual([{ key: 'a:end', ticketId: 'tk-a', amount: 7 }]);
  });

  it('a session that runs out of ticket time ends by itself and is charged in full', () => {
    let s = run([], { cmd: 'checkin', entry: checkin('a') }, T0).entries; // 30 minutes
    s = run(s, { cmd: 'start', entryId: 'a', tableId: 't1' }, T0).entries;
    expect(advance(s, cfg, T0 + 29 * MIN).entries.find((e) => e.id === 'a')!.status).toBe('playing');
    const out = advance(s, cfg, T0 + 30 * MIN);
    expect(status(out.entries, 'a')).toBe('done');
    expect(out.consumptions).toEqual([{ key: 'a:end', ticketId: 'tk-a', amount: 30 }]);
  });

  it('advancing twice does not charge twice (the entry is already done)', () => {
    let s = run([], { cmd: 'checkin', entry: checkin('a') }, T0).entries;
    s = run(s, { cmd: 'start', entryId: 'a', tableId: 't1' }, T0).entries;
    const first = advance(s, cfg, T0 + 31 * MIN);
    expect(advance(first.entries, cfg, T0 + 32 * MIN).consumptions).toEqual([]);
  });

  it('frames ticket: each frame is charged once; the session ends when the frames run out', () => {
    const framesEntry = checkin('f', 'f', { ticket: { kind: 'frames', purchased: 2, consumed: 0 } });
    let s = run([], { cmd: 'checkin', entry: framesEntry }, T0).entries;
    s = run(s, { cmd: 'start', entryId: 'f', tableId: 't1' }, T0).entries;
    const f1 = run(s, { cmd: 'frame', entryId: 'f' }, T0 + MIN);
    expect(f1.consumptions).toEqual([{ key: 'f:f1', ticketId: 'tk-f', amount: 1 }]);
    expect(status(f1.entries, 'f')).toBe('playing');
    const f2 = run(f1.entries, { cmd: 'frame', entryId: 'f' }, T0 + 2 * MIN);
    expect(f2.consumptions).toEqual([{ key: 'f:f2', ticketId: 'tk-f', amount: 1 }]);
    expect(status(f2.entries, 'f')).toBe('done'); // frames exhausted: finished, no extra end charge
  });

  it('frame is refused on a time ticket', () => {
    let s = run([], { cmd: 'checkin', entry: checkin('a') }, T0).entries;
    s = run(s, { cmd: 'start', entryId: 'a', tableId: 't1' }, T0).entries;
    expect(validateCommand(s, cfg, { cmd: 'frame', entryId: 'a' })).toBe('bad_state');
  });
});

describe('time passing (alarm)', () => {
  it('a notified player who does not show up within the grace period loses the slot, and the next one gets it', () => {
    let s = run([], { cmd: 'checkin', entry: checkin('a') }, T0).entries;
    s = run(s, { cmd: 'checkin', entry: checkin('b') }, T0 + 1).entries;
    s = run(s, { cmd: 'checkin', entry: checkin('c') }, T0 + 2).entries; // waiting
    const out = advance(s, cfg, T0 + 3 * MIN + 10); // grace = 3 min
    expect(status(out.entries, 'a')).toBe('expired');
    expect(out.consumptions).toEqual([]); // never played => never charged
    expect(out.entries.find((e) => e.id === 'c')).toMatchObject({ status: 'notified', tableId: 't1' });
  });

  it('never hands the same table to two players', () => {
    let s = run([], { cmd: 'checkin', entry: checkin('a') }, T0).entries;
    s = run(s, { cmd: 'checkin', entry: checkin('b') }, T0 + 1).entries;
    for (const id of ['c', 'd', 'e']) s = run(s, { cmd: 'checkin', entry: checkin(id) }, T0 + 2).entries;
    const out = advance(s, cfg, T0 + 4 * MIN); // both a and b time out at the same moment
    const tables = out.entries.filter((e) => e.status === 'notified').map((e) => e.tableId);
    expect(new Set(tables).size).toBe(tables.length);
    expect(tables).toHaveLength(2);
  });

  it('priority players are served before earlier arrivals', () => {
    let s = run([], { cmd: 'checkin', entry: checkin('a') }, T0).entries;
    s = run(s, { cmd: 'checkin', entry: checkin('b') }, T0 + 1).entries;
    s = run(s, { cmd: 'checkin', entry: checkin('late') }, T0 + 2).entries;
    s = run(s, { cmd: 'checkin', entry: checkin('vip', 'vip', { priority: 5 }) }, T0 + 3).entries;
    const out = run(s, { cmd: 'no_show', entryId: 'a' }, T0 + 4);
    expect(status(out.entries, 'vip')).toBe('notified');
    expect(status(out.entries, 'late')).toBe('waiting');
  });
});

describe('configForTables / applyCommand compatibility', () => {
  it('creates t1..tN and clamps absurd values', () => {
    expect(configForTables(3).tableIds).toEqual(['t1', 't2', 't3']);
    expect(configForTables(0).tableIds).toEqual(['t1']);
    expect(configForTables(10_000).tableIds).toHaveLength(40);
  });
  it('plain applyCommand still behaves as before', () => {
    const s = applyCommand([], { cmd: 'checkin', entry: checkin('a') }, T0);
    expect(s[0]).toMatchObject({ status: 'waiting', joinedAt: T0 });
  });
});
