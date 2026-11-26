import { DateTime } from 'luxon';
import { SNOTEL_ZONE, TZ } from './config';

export const HOUR_MS = 3_600_000;

/** Local (Denver) calendar date `YYYY-MM-DD` for an epoch-ms instant. */
export const denverDate = (ms: number): string => DateTime.fromMillis(ms, { zone: TZ }).toFormat('yyyy-MM-dd');

/** Add whole calendar days to a `YYYY-MM-DD` string (DST-safe: pure calendar math). */
export const addDays = (isoDate: string, n: number): string =>
  DateTime.fromISO(isoDate, { zone: 'utc' }).plus({ days: n }).toFormat('yyyy-MM-dd');

/** Epoch ms of `hour:00` local time on a Denver calendar date. Handles DST (23/25-hour days). */
export const denverInstant = (isoDate: string, hour: number, minute = 0): number =>
  DateTime.fromISO(isoDate, { zone: TZ }).set({ hour, minute, second: 0, millisecond: 0 }).toMillis();

/** Parse a SNOTEL station-time string ("2026-11-25 00:00", fixed PST) to epoch ms. */
export const parseSnotelTime = (s: string): number => {
  const dt = DateTime.fromFormat(s, 'yyyy-MM-dd HH:mm', { zone: SNOTEL_ZONE });
  if (!dt.isValid) throw new Error(`bad SNOTEL timestamp: ${s}`);
  return dt.toMillis();
};

/** SNOTEL begin/end dates are in station time (PST). Returns inclusive `YYYY-MM-DD` for a range of instants. */
export const snotelDateRange = (fromMs: number, toMs: number): { begin: string; end: string } => ({
  begin: DateTime.fromMillis(fromMs, { zone: SNOTEL_ZONE }).toFormat('yyyy-MM-dd'),
  end: DateTime.fromMillis(toMs, { zone: SNOTEL_ZONE }).toFormat('yyyy-MM-dd'),
});

/** Open-Meteo with `timezone=UTC` yields `2026-11-26T07:00`; treat as UTC. */
export const parseUtcIso = (s: string): number => {
  const dt = DateTime.fromISO(s, { zone: 'utc' });
  if (!dt.isValid) throw new Error(`bad ISO timestamp: ${s}`);
  return dt.toMillis();
};

/** Human label, e.g. "Thu 11/26" in Denver. */
export const dayLabel = (isoDate: string): string =>
  DateTime.fromISO(isoDate, { zone: TZ }).toFormat('ccc M/d');

/** Whole days from `fromDate` to `toDate` (calendar). */
export const daysBetween = (fromDate: string, toDate: string): number =>
  Math.round(
    DateTime.fromISO(toDate, { zone: 'utc' }).diff(DateTime.fromISO(fromDate, { zone: 'utc' }), 'days').days,
  );
