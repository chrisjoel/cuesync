/**
 * Time buckets for leaderboards. Everything is UTC so every server and every phone agrees on "today".
 *
 * Each score is added to FOUR sorted sets per game scope: all-time, the day, the ISO week and the month.
 * Reading "this week's top 10" is then a single O(log n + 10) ZREVRANGE instead of summing seven days.
 * Arbitrary ranges (reports) are built on demand by ZUNIONSTORE over the day buckets.
 */
import type { Period } from '@cuesync/contracts';

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const DAY_MS = 86_400_000;

export type Bucket = 'all' | `d:${string}` | `w:${string}` | `m:${string}`;

export function isoDate(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** 0 = Monday ... 6 = Sunday */
const mondayIndex = (d: Date) => (d.getUTCDay() + 6) % 7;

/** ISO-8601 week label, e.g. 2026-W46. Weeks start on Monday; week 1 contains the year's first Thursday. */
export function isoWeek(d: Date): string {
  const day = startOfUtcDay(d);
  const thursday = new Date(day.getTime() + (3 - mondayIndex(day)) * DAY_MS);
  const isoYear = thursday.getUTCFullYear();
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const week = 1 + Math.round(((thursday.getTime() - jan4.getTime()) / DAY_MS - 3 + mondayIndex(jan4)) / 7);
  return `${isoYear}-W${pad(week)}`;
}

export function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

/** The three time buckets a score made at `at` belongs to (besides all-time). */
export function bucketsFor(at: Date): { day: string; week: string; month: string } {
  return { day: isoDate(at), week: isoWeek(at), month: monthKey(at) };
}

export interface PeriodInfo {
  bucket: Bucket;
  from: string | null;
  to: string | null;
}

export function currentPeriod(period: Period, now: Date): PeriodInfo {
  const day = startOfUtcDay(now);
  switch (period) {
    case 'day':
      return { bucket: `d:${isoDate(day)}`, from: isoDate(day), to: isoDate(day) };
    case 'week': {
      const monday = new Date(day.getTime() - mondayIndex(day) * DAY_MS);
      return {
        bucket: `w:${isoWeek(day)}`,
        from: isoDate(monday),
        to: isoDate(new Date(monday.getTime() + 6 * DAY_MS)),
      };
    }
    case 'month': {
      const first = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1));
      const last = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0));
      return { bucket: `m:${monthKey(day)}`, from: isoDate(first), to: isoDate(last) };
    }
    case 'all':
      return { bucket: 'all', from: null, to: null };
  }
}

/** Strict YYYY-MM-DD parser: rejects 2026-02-31 (which `new Date` would silently roll into March). */
export function parseDay(s: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) || isoDate(d) !== s ? null : d;
}

export const MAX_REPORT_DAYS = 92;

/** Every day from `from` to `to` inclusive, or null if the range is malformed, reversed or longer than MAX_REPORT_DAYS. */
export function daysBetween(from: string, to: string, max = MAX_REPORT_DAYS): string[] | null {
  const a = parseDay(from);
  const b = parseDay(to);
  if (!a || !b || a > b) return null;
  const count = Math.round((b.getTime() - a.getTime()) / DAY_MS) + 1;
  if (count > max) return null;
  return Array.from({ length: count }, (_, i) => isoDate(new Date(a.getTime() + i * DAY_MS)));
}
