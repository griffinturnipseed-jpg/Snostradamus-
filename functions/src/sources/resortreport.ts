import { DateTime } from 'luxon';
import { ResortId, TZ } from '../config';
import { getJson, HttpError, HttpOptions } from '../http';

/**
 * Resort-reported snow, read from the community "ski-run-scraper" project's published JSON
 * (https://github.com/jacobschulman/ski-run-scraper). It republishes each Vail Resorts mountain's own morning
 * report. We never touch the resort's site; we only read that static file.
 *
 * This is a *reference*, not a measurement: it is used to check our station-based numbers and to give Trends a
 * second opinion. Everything here is optional, and a failure never degrades a pull.
 */
export const REPORT_FEED_BASE = 'https://jacobschulman.github.io/ski-run-scraper/data';

/** Our resort ids → the feed's resort keys. */
export const FEED_KEY: Record<ResortId, string> = { vail: 'vail', 'beaver-creek': 'beavercreek' };

/** One resort's morning report. Inches, as the resort publishes them (whole numbers). */
export interface ResortReading {
  /** Local date the feed filed it under (the morning it describes). */
  date: string;
  /** When the resort says it updated the report (epoch ms), parsed from its own text. */
  reportedAt: number;
  overnightIn: number | null;
  h24In: number | null;
  h48In: number | null;
  d7In: number | null;
  seasonIn: number | null;
  baseDepthIn: number | null;
  conditions: string | null;
  /** When we first saw this report (epoch ms). Absent for history backfilled from dated files. */
  firstSeenAt?: number;
}

const num = (x: unknown, max = 400): number | null => (typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= max ? x : null);

/** "Updated December 05, 2026 at 5:32 AM MST" → epoch ms (Denver). Null if the text isn't in that shape. */
export function parseUpdatedText(s: unknown): number | null {
  if (typeof s !== 'string') return null;
  const cleaned = s.replace(/^\s*updated\s+/i, '').replace(/\s+(MST|MDT|MT)\s*$/i, '').trim();
  const dt = DateTime.fromFormat(cleaned, "LLLL d, yyyy 'at' h:mm a", { zone: TZ, locale: 'en-US' });
  return dt.isValid ? dt.toMillis() : null;
}

const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

/**
 * Validate one feed file. Returns null (with a reason) unless it is a genuine *morning* report for the day it is
 * filed under: the resort's own "updated" time must fall on that day, before noon. A report the resort hasn't
 * refreshed yet (yesterday's text filed under today) is rejected rather than trusted.
 */
export function parseReading(json: unknown): { reading: ResortReading } | { reason: string } {
  if (!json || typeof json !== 'object') return { reason: 'not an object' };
  const j = json as Record<string, unknown>;
  if (!isDate(j.date)) return { reason: 'no date' };
  const reportedAt = parseUpdatedText(j.lastUpdated);
  if (reportedAt === null) return { reason: 'unreadable updated time' };
  const local = DateTime.fromMillis(reportedAt, { zone: TZ });
  if (local.toFormat('yyyy-MM-dd') !== j.date) return { reason: 'stale: resort has not updated for this date' };
  if (local.hour >= 12) return { reason: 'afternoon update' };
  const s = (j.snowfall ?? {}) as Record<string, unknown>;
  const base = (j.baseDepth ?? {}) as Record<string, unknown>;
  const reading: ResortReading = {
    date: j.date,
    reportedAt,
    overnightIn: num(s.overnight_inches, 100),
    h24In: num(s['24hour_inches'], 100),
    h48In: num(s['48hour_inches'], 150),
    d7In: num(s['7day_inches'], 250),
    seasonIn: num(s.season_total_inches, 800),
    baseDepthIn: num(base.inches, 400),
    conditions: typeof j.conditions === 'string' ? j.conditions.slice(0, 40) : null,
  };
  if (reading.h24In === null && reading.overnightIn === null) return { reason: 'no snowfall figures' };
  return { reading };
}

export interface FetchedReading {
  resort: ResortId;
  /** Present when the file was a usable morning report. */
  reading?: ResortReading;
  /** Why not (HTTP failure or a rejected report). */
  error?: string;
  /** True for network/server trouble worth retrying later; false for "that file doesn't exist" or a rejected report. */
  transient?: boolean;
}

/** Fetch `latest` or a dated file for each resort. One resort failing never affects the other. */
export async function fetchResortReadings(which: 'latest' | string, http: HttpOptions = {}): Promise<FetchedReading[]> {
  const file = which === 'latest' ? 'latest' : which;
  const resorts = Object.keys(FEED_KEY) as ResortId[];
  const results = await Promise.allSettled(
    resorts.map((r) => getJson<unknown>(`${REPORT_FEED_BASE}/${FEED_KEY[r]}/snow/${file}.json`, { ...http, attempts: Math.min(http.attempts ?? 2, 2), timeoutMs: 15_000 })),
  );
  return results.map((res, i): FetchedReading => {
    const resort = resorts[i]!;
    if (res.status === 'rejected') {
      const e = res.reason;
      return { resort, error: e instanceof Error ? e.message : String(e), transient: !(e instanceof HttpError && e.status === 404) };
    }
    const parsed = parseReading(res.value);
    if ('reason' in parsed) return { resort, error: parsed.reason };
    if (which !== 'latest' && parsed.reading.date !== which) return { resort, error: `filed under ${parsed.reading.date}, not ${which}` };
    return { resort, reading: parsed.reading };
  });
}
