import { describe, expect, it } from 'vitest';
import { bucketsFor, currentPeriod, daysBetween, isoWeek, parseDay } from '../src/periods';

const d = (s: string) => new Date(`${s}T12:00:00Z`);

describe('isoWeek (ISO-8601: weeks start Monday, week 1 holds the first Thursday)', () => {
  it.each([
    ['2026-11-09', '2026-W46'], // Monday
    ['2026-11-15', '2026-W46'], // Sunday: still the same week
    ['2026-11-16', '2026-W47'],
    ['2026-01-01', '2026-W01'], // Thursday
    ['2024-12-30', '2025-W01'], // belongs to NEXT year's week 1
    ['2021-01-03', '2020-W53'], // belongs to PREVIOUS year's week 53
    ['2026-12-31', '2026-W53'],
  ])('%s -> %s', (date, week) => expect(isoWeek(d(date))).toBe(week));
});

describe('currentPeriod', () => {
  const now = d('2026-11-10'); // a Tuesday
  it('day / week / month ranges', () => {
    expect(currentPeriod('day', now)).toEqual({
      bucket: 'd:2026-11-10',
      from: '2026-11-10',
      to: '2026-11-10',
    });
    expect(currentPeriod('week', now)).toEqual({
      bucket: 'w:2026-W46',
      from: '2026-11-09',
      to: '2026-11-15',
    });
    expect(currentPeriod('month', now)).toEqual({
      bucket: 'm:2026-11',
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(currentPeriod('all', now)).toEqual({ bucket: 'all', from: null, to: null });
  });
  it('February in a leap year', () => {
    expect(currentPeriod('month', d('2028-02-10')).to).toBe('2028-02-29');
  });
});

describe('bucketsFor uses UTC, not the server timezone', () => {
  it('23:59 UTC and 00:00 UTC are different days', () => {
    expect(bucketsFor(new Date('2026-11-10T23:59:59Z')).day).toBe('2026-11-10');
    expect(bucketsFor(new Date('2026-11-11T00:00:00Z')).day).toBe('2026-11-11');
  });
});

describe('parseDay / daysBetween', () => {
  it('rejects impossible dates that Date() would silently roll over', () => {
    expect(parseDay('2026-02-31')).toBeNull();
    expect(parseDay('2026-2-1')).toBeNull();
    expect(parseDay('2026-02-28')).not.toBeNull();
  });
  it('lists every day inclusive and enforces the limits', () => {
    expect(daysBetween('2026-11-08', '2026-11-10')).toEqual(['2026-11-08', '2026-11-09', '2026-11-10']);
    expect(daysBetween('2026-11-10', '2026-11-10')).toEqual(['2026-11-10']);
    expect(daysBetween('2026-11-10', '2026-11-09')).toBeNull(); // reversed
    expect(daysBetween('2026-01-01', '2026-12-31')).toBeNull(); // too long
    expect(daysBetween('nope', '2026-11-10')).toBeNull();
  });
});
