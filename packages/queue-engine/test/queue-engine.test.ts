import { describe, expect, it } from 'vitest';
import {
  projectQueue,
  sweepTimeouts,
  ticketRemainingMs,
  type QueueConfig,
  type QueueEntry,
} from '../src/index';

const MIN = 60_000;
const NOW = 1_000_000_000;

const cfg: QueueConfig = {
  tableIds: ['t1'],
  avgFrameMs: 10 * MIN,
  changeoverMs: 1 * MIN,
  noShowGraceMs: 3 * MIN,
};

let seq = 0;
function entry(over: Partial<QueueEntry> & Pick<QueueEntry, 'status'>): QueueEntry {
  seq += 1;
  return {
    id: `e${seq}`,
    playerId: `p${seq}`,
    ticket: { kind: 'time', purchased: 30, consumed: 0 },
    joinedAt: NOW - 100 * MIN + seq,
    priority: 0,
    ...over,
  };
}

describe('ticketRemainingMs', () => {
  it('converts minutes and frames to ms', () => {
    expect(ticketRemainingMs({ kind: 'time', purchased: 30, consumed: 10 }, cfg)).toBe(20 * MIN);
    expect(ticketRemainingMs({ kind: 'frames', purchased: 3, consumed: 1 }, cfg)).toBe(20 * MIN);
  });
  it('never goes negative and respects the safety cap', () => {
    expect(ticketRemainingMs({ kind: 'time', purchased: 10, consumed: 99 }, cfg)).toBe(0);
    expect(
      ticketRemainingMs({ kind: 'time', purchased: 600, consumed: 0 }, { ...cfg, maxRemainingMs: 60 * MIN }),
    ).toBe(60 * MIN);
  });
});

describe('projectQueue', () => {
  it('chains waiting players behind the one who is playing (worked example from the docs)', () => {
    const a = entry({ status: 'playing', tableId: 't1', startedAt: NOW - 10 * MIN }); // 30 min ticket, 10 used
    const b = entry({ status: 'waiting', ticket: { kind: 'time', purchased: 20, consumed: 0 } });
    const c = entry({ status: 'waiting', ticket: { kind: 'time', purchased: 10, consumed: 0 } });

    const [pa, pb, pc] = projectQueue([a, b, c], cfg, NOW);

    expect(pa!.remainingMs).toBe(20 * MIN);
    expect(pa!.etaEndMs).toBe(NOW + 20 * MIN);
    // B starts when A ends + 1 min changeover
    expect(pb!.position).toBe(1);
    expect(pb!.etaStartMs).toBe(NOW + 21 * MIN);
    expect(pb!.etaEndMs).toBe(NOW + 41 * MIN);
    // C starts when B ends + 1 min changeover
    expect(pc!.position).toBe(2);
    expect(pc!.etaStartMs).toBe(NOW + 42 * MIN);
  });

  it('serves higher priority first, then first come first served', () => {
    const early = entry({ status: 'waiting' });
    const late = entry({ status: 'waiting' });
    const vip = entry({ status: 'waiting', priority: 5, joinedAt: NOW });
    const res = projectQueue([early, late, vip], cfg, NOW);
    expect(res[2]!.position).toBe(1);
    expect(res[0]!.position).toBe(2);
    expect(res[1]!.position).toBe(3);
  });

  it('spreads players over several tables', () => {
    const two = { ...cfg, tableIds: ['t1', 't2'] };
    const p1 = entry({ status: 'waiting' });
    const p2 = entry({ status: 'waiting' });
    const p3 = entry({ status: 'waiting' });
    const res = projectQueue([p1, p2, p3], two, NOW);
    expect(res[0]!.etaStartMs).toBe(NOW);
    expect(res[1]!.etaStartMs).toBe(NOW);
    expect(res[2]!.etaStartMs).toBe(NOW + 31 * MIN);
  });

  it('never double-books a table (randomised invariant check)', () => {
    let s = 42;
    const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
    for (let round = 0; round < 50; round++) {
      const tables = 1 + Math.floor(rnd() * 3);
      const c: QueueConfig = { ...cfg, tableIds: Array.from({ length: tables }, (_, i) => `t${i}`) };
      const n = 1 + Math.floor(rnd() * 8);
      const list = Array.from({ length: n }, () =>
        entry({
          status: 'waiting',
          priority: Math.floor(rnd() * 2),
          ticket: { kind: 'time', purchased: 5 + Math.floor(rnd() * 40), consumed: 0 },
        }),
      );
      const res = projectQueue(list, c, NOW);
      const positions = res.map((r) => r.position).sort((a, b) => a! - b!);
      expect(positions).toEqual(Array.from({ length: n }, (_, i) => i + 1)); // unique + contiguous
      for (const r of res) expect(r.etaEndMs! - r.etaStartMs!).toBe(r.remainingMs);
    }
  });
});

describe('sweepTimeouts', () => {
  it('expires a no-show and notifies the next player for the freed table', () => {
    const noShow = entry({ status: 'notified', tableId: 't1', notifiedAt: NOW - 4 * MIN });
    const next = entry({ status: 'waiting' });
    const res = sweepTimeouts([noShow, next], cfg, NOW);
    expect(res.expired).toEqual([noShow.id]);
    expect(res.toNotify).toEqual([next.id]);
  });

  it('does not expire someone still inside the grace period, and notifies nobody', () => {
    const ok = entry({ status: 'notified', tableId: 't1', notifiedAt: NOW - 1 * MIN });
    const next = entry({ status: 'waiting' });
    const res = sweepTimeouts([ok, next], cfg, NOW);
    expect(res.expired).toEqual([]);
    expect(res.toNotify).toEqual([]);
  });

  it('finishes a time session when the ticket runs out and frees the table', () => {
    const playing = entry({ status: 'playing', tableId: 't1', startedAt: NOW - 30 * MIN });
    const next = entry({ status: 'waiting' });
    const res = sweepTimeouts([playing, next], cfg, NOW);
    expect(res.finished).toEqual([playing.id]);
    expect(res.toNotify).toEqual([next.id]);
  });

  it('finishes a frames session once all frames are consumed', () => {
    const playing = entry({
      status: 'playing',
      tableId: 't1',
      startedAt: NOW - 5 * MIN,
      ticket: { kind: 'frames', purchased: 3, consumed: 3 },
    });
    expect(sweepTimeouts([playing], cfg, NOW).finished).toEqual([playing.id]);
  });
});
