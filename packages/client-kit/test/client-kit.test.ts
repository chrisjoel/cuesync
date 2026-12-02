import { describe, expect, it } from 'vitest';
import { backoffMs, clockOffset, distanceLabel, formatDuration, parseSse } from '../src';

describe('parseSse', () => {
  it('splits events, ignores heartbeats, keeps an unfinished tail', () => {
    const { events, rest } = parseSse('retry: 3000\n\n: ping\n\nevent: update\ndata: {"a":1}\n\nevent: upd');
    expect(events).toEqual([{ event: 'update', data: '{"a":1}' }]);
    expect(rest).toBe('event: upd');
  });
  it('joins multi-line data and handles CRLF', () => {
    expect(parseSse('data: a\r\ndata: b\r\n\r\n').events).toEqual([{ event: 'message', data: 'a\nb' }]);
  });
});

describe('backoff', () => {
  it('grows, stays within [base/2, base] and is capped at 30s', () => {
    expect(backoffMs(0, () => 0)).toBe(500);
    expect(backoffMs(0, () => 1)).toBe(1000);
    expect(backoffMs(3, () => 1)).toBe(8000);
    expect(backoffMs(20, () => 1)).toBe(30000);
  });
});

describe('formatting', () => {
  it('durations and distances', () => {
    expect(formatDuration(65_000)).toBe('1:05');
    expect(formatDuration(-5)).toBe('0:00');
    expect(distanceLabel(0.42)).toBe('420 m');
    expect(distanceLabel(2.345)).toBe('2.3 km');
  });
  it('clock offset is server minus local', () => {
    expect(clockOffset(10_000, 4_000)).toBe(6_000);
  });
});
