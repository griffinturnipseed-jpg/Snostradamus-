import { DateTime } from 'luxon';
import { REPORT_WATCH, RESORTS, ResortId, TZ } from '../config';
import { HttpOptions } from '../http';
import { fetchResortReadings, ResortReading } from '../sources/resortreport';
import { Store } from '../store/store';
import { addDays } from '../time';
import { DayActuals } from './verify';

/**
 * Resort-reported snow as a reference series.
 *
 *   reference/{date}      the resort's own morning report for each mountain, one doc per ski morning
 *   config/referenceGap   how our station-based numbers compare, plus recent readings (public read)
 *
 * Reference only: nothing here changes a forecast or a rating. It checks our measurement, backs the "resort
 * reports" lines on Trends, and pre-fills the journal's "resort reported" field.
 */

export interface ReferenceDoc {
  date: string;
  fetchedAt: number;
  backfilled?: boolean;
  byResort: Partial<Record<ResortId, ResortReading>>;
}

class SkipBackfill extends Error {}

const BACKFILL_DAYS = 21;
const BACKFILL_CHUNK = 4;

export interface ReferenceStats {
  n: number;
  meanMeasuredIn: number;
  meanResortIn: number;
  meanAbsErrIn: number;
  /** Days where the station and the resort agree to within 2″. */
  within2: number;
  /** Resort ÷ station over snowy days, once there are enough of them. Insight only; never applied. */
  factor: number | null;
}

export interface ReferenceGap {
  updatedAt: number;
  lastFetch: { at: number; ok: boolean; reportDate: string | null; error: string | null };
  byResort: Partial<Record<ResortId, ReferenceStats>>;
  /** Newest first, up to BACKFILL_DAYS days. `measuredIn` is null when the station had no usable reading. */
  recent: {
    date: string;
    resort: ResortId;
    resortIn: number | null;
    measuredIn: number | null;
    overnightIn: number | null;
    h48In: number | null;
    baseDepthIn: number | null;
    /** When the resort says it updated (epoch ms) and when we first saw it. */
    reportedAt: number;
    firstSeenAt: number | null;
  }[];
  /** How long after the resort posts a report we first see it, over recent mornings (minutes). Null until we've seen a few. */
  arrival: { medianMin: number; n: number } | null;
}

const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;

/** The resort's headline "new snow" for a morning: its 24-hour figure, falling back to overnight. */
export const resortNewIn = (r: ResortReading): number | null => r.h24In ?? r.overnightIn;

/** Pure: compare station-measured inches to the resort's figure over the days both exist. */
export function buildReferenceGap(refs: ReferenceDoc[], actuals: DayActuals[], lastFetch: ReferenceGap['lastFetch'], now: number): ReferenceGap {
  const actualByDate = new Map(actuals.map((a) => [a.date, a]));
  const rows: ReferenceGap['recent'] = [];
  const acc: Partial<Record<ResortId, { n: number; meas: number; resort: number; abs: number; within2: number; snowyMeas: number; snowyResort: number; snowyN: number }>> = {};
  for (const ref of [...refs].sort((a, b) => b.date.localeCompare(a.date))) {
    const act = actualByDate.get(ref.date);
    for (const r of RESORTS) {
      const reading = ref.byResort[r.id];
      if (!reading) continue;
      const resortIn = resortNewIn(reading);
      const a = act?.final ? act.byResort[r.id] : undefined;
      const measuredIn = a?.usable ? r1(a.inches) : null;
      if (rows.length < BACKFILL_DAYS * RESORTS.length)
        rows.push({ date: ref.date, resort: r.id, resortIn, measuredIn, overnightIn: reading.overnightIn, h48In: reading.h48In, baseDepthIn: reading.baseDepthIn, reportedAt: reading.reportedAt, firstSeenAt: reading.firstSeenAt ?? null });
      if (resortIn === null || measuredIn === null) continue;
      const s = (acc[r.id] ??= { n: 0, meas: 0, resort: 0, abs: 0, within2: 0, snowyMeas: 0, snowyResort: 0, snowyN: 0 });
      s.n++;
      s.meas += measuredIn;
      s.resort += resortIn;
      s.abs += Math.abs(measuredIn - resortIn);
      if (Math.abs(measuredIn - resortIn) <= 2) s.within2++;
      if (Math.max(measuredIn, resortIn) >= 1) {
        s.snowyN++;
        s.snowyMeas += measuredIn;
        s.snowyResort += resortIn;
      }
    }
  }
  const byResort: ReferenceGap['byResort'] = {};
  for (const [id, s] of Object.entries(acc) as [ResortId, NonNullable<(typeof acc)[ResortId]>][]) {
    const factor = s.snowyN >= 3 && s.snowyMeas >= 1 ? Math.max(0.5, Math.min(3, s.snowyResort / s.snowyMeas)) : null;
    byResort[id] = {
      n: s.n,
      meanMeasuredIn: r1(s.meas / s.n),
      meanResortIn: r1(s.resort / s.n),
      meanAbsErrIn: r1(s.abs / s.n),
      within2: s.within2,
      factor: factor === null ? null : r2(factor),
    };
  }
  const lags = rows.filter((x) => x.firstSeenAt !== null).map((x) => Math.max(0, (x.firstSeenAt! - x.reportedAt) / 60_000)).sort((a, b) => a - b);
  const arrival = lags.length >= 3 ? { medianMin: Math.round(lags[Math.floor(lags.length / 2)]!), n: lags.length } : null;
  return { updatedAt: now, lastFetch, byResort, recent: rows, arrival };
}

/**
 * Pull the resort reports, file them by morning, fill in recent history once, and publish the comparison.
 * Never throws: this source is optional and must not hurt a forecast run.
 */
export async function refreshReference(store: Store, http: HttpOptions, now: number, today: string, actuals: DayActuals[], opts: { backfill?: boolean } = {}): Promise<ReferenceGap | null> {
  let lastFetch: ReferenceGap['lastFetch'] = { at: now, ok: false, reportDate: null, error: null };
  try {
    const put = async (date: string, readings: Awaited<ReturnType<typeof fetchResortReadings>>, backfilled: boolean) => {
      const existing = await store.get<ReferenceDoc>('reference', date);
      const byResort: ReferenceDoc['byResort'] = { ...(existing?.byResort ?? {}) };
      let changed = false;
      for (const f of readings) {
        if (!f.reading) continue;
        const prev = byResort[f.resort];
        // Keep the latest morning report the resort has issued for that day; remember when we first saw it.
        if (!prev || f.reading.reportedAt >= prev.reportedAt) {
          const seen = backfilled ? undefined : prev && prev.reportedAt === f.reading.reportedAt ? prev.firstSeenAt ?? now : now;
          byResort[f.resort] = seen === undefined ? f.reading : { ...f.reading, firstSeenAt: seen };
          changed = changed || !prev || prev.reportedAt !== f.reading.reportedAt || prev.firstSeenAt === undefined;
        }
      }
      if (changed || !existing) await store.set('reference', date, { date, fetchedAt: now, backfilled: backfilled || existing?.backfilled || undefined, byResort } satisfies ReferenceDoc);
    };

    const latest = await fetchResortReadings('latest', http);
    const got = latest.filter((f) => f.reading);
    for (const f of got) await put(f.reading!.date, [f], false);
    lastFetch = {
      at: now,
      ok: got.length > 0,
      reportDate: got.map((f) => f.reading!.date).sort().at(-1) ?? null,
      error: got.length ? null : (latest.map((f) => `${f.resort}: ${f.error}`).join('; ') || 'no data').slice(0, 300),
    };

    // One-time history: any recent morning we have no document for yet.
    if (opts.backfill === false) throw new SkipBackfill();
    const have = new Set((await store.list<ReferenceDoc>('reference', { limit: 400 })).map((d) => d.id));
    const missing: string[] = [];
    for (let back = 1; back <= BACKFILL_DAYS; back++) {
      const d = addDays(today, -back);
      if (!have.has(d)) missing.push(d);
    }
    for (let i = 0; i < missing.length; i += BACKFILL_CHUNK) {
      const chunk = missing.slice(i, i + BACKFILL_CHUNK);
      const fetched = await Promise.all(chunk.map(async (d) => [d, await fetchResortReadings(d, http)] as const));
      // A day with no file or a rejected report is recorded empty so we don't ask again; network trouble is retried next run.
      for (const [d, readings] of fetched) if (!readings.some((f) => f.transient)) await put(d, readings, true);
    }
  } catch (e) {
    if (!(e instanceof SkipBackfill)) lastFetch = { ...lastFetch, ok: false, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) };
  }
  try {
    const refs = (await store.list<ReferenceDoc>('reference', { limit: 400 })).map((d) => d.data);
    const gap = buildReferenceGap(refs, actuals, lastFetch, now);
    await store.set('config', 'referenceGap', gap);
    return gap;
  } catch {
    return null;
  }
}

/**
 * Early-morning check, run every 15 minutes while we wait for the resorts' reports (around 5:30-5:40 am).
 * Cheap: once both mountains' reports for today are on file it does nothing, and while the feed still shows
 * yesterday's report it writes nothing. Never throws.
 */
export async function checkForTodaysReport(store: Store, http: HttpOptions, now: number, today: string): Promise<'have' | 'waiting' | 'stored' | 'error'> {
  try {
    const doc = await store.get<ReferenceDoc>('reference', today);
    if (RESORTS.every((r) => doc?.byResort[r.id])) return 'have';
    const fresh = (await fetchResortReadings('latest', http)).filter((f) => f.reading?.date === today);
    if (fresh.length === 0) return 'waiting';
    const actuals = (await store.list<DayActuals>('actuals', { limit: 400 })).map((d) => d.data);
    await refreshReference(store, http, now, today, actuals, { backfill: false });
    return 'stored';
  } catch {
    return 'error';
  }
}

/** True from 5:45 am until 9 am Denver time: the window in which we watch for the resorts' morning reports. */
export function inReportWatch(now: number): boolean {
  const d = DateTime.fromMillis(now, { zone: TZ });
  const mins = d.hour * 60 + d.minute;
  return mins >= REPORT_WATCH.startHour * 60 + REPORT_WATCH.startMinute && mins < (REPORT_WATCH.endHour + 1) * 60;
}
