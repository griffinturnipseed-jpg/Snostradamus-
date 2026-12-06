import { describe, expect, it } from 'vitest';
import { ReferenceDoc, buildReferenceGap, checkForTodaysReport, inReportWatch, refreshReference } from '../src/domain/reference';
import { DayActuals, Scorecard } from '../src/domain/verify';
import { TrendsView, buildTrendsView } from '../src/domain/views';
import { runPull } from '../src/pipeline';
import { REPORT_FEED_BASE, fetchResortReadings, parseReading, parseUpdatedText } from '../src/sources/resortreport';
import { MemoryStore } from '../src/store/memory';
import { denverInstant } from '../src/time';
import { NOW_EVENING, NOW_MORNING, Route, Storm, makeEnv, mockFetch, utc } from './helpers';

/** What the feed publishes for one resort (shape confirmed against the live file). */
const feedFile = (over: { date?: string; updated?: string; h24?: number; overnight?: number; h7?: number; season?: number; base?: number } = {}) => {
  const date = over.date ?? '2026-12-05';
  return {
    resort: 'vail',
    resortName: 'Vail',
    provider: 'vail',
    date,
    timestamp: `${date}T20:54:39.114Z`,
    lastUpdated: over.updated ?? `Updated December 05, 2026 at 5:32 AM MST`,
    conditions: 'Powder',
    snowfall: {
      overnight_inches: over.overnight ?? 4,
      overnight_cm: 10,
      '24hour_inches': over.h24 ?? 4,
      '24hour_cm': 10,
      '48hour_inches': 5,
      '48hour_cm': 12,
      '7day_inches': over.h7 ?? 16,
      '7day_cm': 40,
      season_total_inches: over.season ?? 44,
      season_total_cm: 111,
    },
    baseDepth: { inches: over.base ?? 20, cm: 50 },
    forecast: [],
  };
};

describe('resort report feed', () => {
  it('reads the resort\'s own "updated" text in Denver time', () => {
    expect(parseUpdatedText('Updated December 05, 2026 at 5:32 AM MST')).toBe(denverInstant('2026-12-05', 5, 32));
    expect(parseUpdatedText('Updated July 4, 2026 at 11:05 PM MDT')).toBe(denverInstant('2026-07-04', 23, 5));
    expect(parseUpdatedText('sometime yesterday')).toBeNull();
    expect(parseUpdatedText(undefined)).toBeNull();
  });

  it('accepts a morning report for its own day and rejects stale, afternoon and empty ones', () => {
    const ok = parseReading(feedFile());
    expect('reading' in ok && ok.reading).toMatchObject({ date: '2026-12-05', h24In: 4, overnightIn: 4, h48In: 5, d7In: 16, seasonIn: 44, baseDepthIn: 20, conditions: 'Powder' });
    expect(parseReading(feedFile({ updated: 'Updated December 04, 2026 at 5:32 AM MST' }))).toEqual({ reason: 'stale: resort has not updated for this date' });
    expect(parseReading(feedFile({ updated: 'Updated December 05, 2026 at 2:10 PM MST' }))).toEqual({ reason: 'afternoon update' });
    expect(parseReading(feedFile({ updated: 'whenever' }))).toEqual({ reason: 'unreadable updated time' });
    expect(parseReading({ ...feedFile(), snowfall: {} })).toEqual({ reason: 'no snowfall figures' });
    expect(parseReading(null)).toEqual({ reason: 'not an object' });
    // Absurd values are dropped rather than trusted.
    const wild = parseReading(feedFile({ h24: 900, overnight: 3 }));
    expect('reading' in wild && wild.reading.h24In).toBeNull();
    expect('reading' in wild && wild.reading.overnightIn).toBe(3);
  });

  it('keeps one resort failing from affecting the other, and tells a missing file from a network problem', async () => {
    const f = mockFetch([
      { match: (u) => u.includes('/vail/snow/latest.json'), reply: () => feedFile() },
      { match: (u) => u.includes('/beavercreek/snow/latest.json'), reply: () => ({ status: 503 }) },
    ]);
    const out = await fetchResortReadings('latest', { fetchImpl: f, attempts: 1, backoffMs: 0 });
    expect(out.find((x) => x.resort === 'vail')!.reading!.h24In).toBe(4);
    const bc = out.find((x) => x.resort === 'beaver-creek')!;
    expect(bc.reading).toBeUndefined();
    expect(bc.transient).toBe(true);
    const missing = await fetchResortReadings('2026-11-01', { fetchImpl: f, attempts: 1, backoffMs: 0 });
    expect(missing.every((x) => x.transient === false)).toBe(true);
    expect(f.calls[0]).toContain(`${REPORT_FEED_BASE}/vail/snow/latest.json`);
    expect(f.calls.some((u) => u.includes('/beavercreek/snow/'))).toBe(true);
  });
});

const actual = (date: string, vailIn: number, bcIn: number, usable = true): DayActuals => ({
  date,
  computedAt: 0,
  final: true,
  stations: {},
  byResort: {
    vail: { stationId: 'vail-mtn', liquidIn: vailIn / 10, inches: vailIn, range: [vailIn, vailIn], observedRatio: null, usable, liquid48In: vailIn / 10 },
    'beaver-creek': { stationId: 'mccoy-park', liquidIn: bcIn / 10, inches: bcIn, range: [bcIn, bcIn], observedRatio: null, usable: true, liquid48In: bcIn / 10 },
  },
});
const ref = (date: string, vail: number | null, bc: number | null): ReferenceDoc => ({
  date,
  fetchedAt: 0,
  byResort: {
    ...(vail === null ? {} : { vail: { date, reportedAt: 0, overnightIn: vail, h24In: vail, h48In: null, d7In: null, seasonIn: null, baseDepthIn: null, conditions: null } }),
    ...(bc === null ? {} : { 'beaver-creek': { date, reportedAt: 0, overnightIn: bc, h24In: bc, h48In: null, d7In: null, seasonIn: null, baseDepthIn: null, conditions: null } }),
  },
});
const fetched = { at: 1, ok: true, reportDate: '2026-12-05', error: null };

describe('station vs resort check', () => {
  it('summarizes how far apart they are, and only suggests a factor once there are enough snowy days', () => {
    const actuals = [actual('2026-12-01', 6, 3), actual('2026-12-02', 0, 0), actual('2026-12-03', 2, 2), actual('2026-12-04', 4, 3)];
    const refs = [ref('2026-12-01', 8, 4), ref('2026-12-02', 0, 0), ref('2026-12-03', 4, 2), ref('2026-12-04', 4, 3)];
    const gap = buildReferenceGap(refs, actuals, fetched, 5);
    const v = gap.byResort.vail!;
    expect(v.n).toBe(4);
    expect(v.meanMeasuredIn).toBe(3);
    expect(v.meanResortIn).toBe(4);
    expect(v.meanAbsErrIn).toBe(1); // (2+0+2+0)/4
    expect(v.within2).toBe(4);
    expect(v.factor).toBeCloseTo(16 / 12, 2); // snowy days only: resort 16 vs station 12
    expect(gap.byResort['beaver-creek']!.factor).toBeCloseTo(9 / 8, 2);
    expect(gap.recent[0]).toMatchObject({ date: '2026-12-04', resort: 'vail', resortIn: 4, measuredIn: 4 });
    // Too few snowy days → no factor.
    const few = buildReferenceGap([ref('2026-12-01', 8, 4)], [actual('2026-12-01', 6, 3)], fetched, 5);
    expect(few.byResort.vail!.factor).toBeNull();
  });

  it('lists resort days even when the station had no usable reading, but does not compare them', () => {
    const gap = buildReferenceGap([ref('2026-12-01', 5, null)], [actual('2026-12-01', 0, 0, false)], fetched, 5);
    expect(gap.recent).toHaveLength(1);
    expect(gap.recent[0]).toMatchObject({ date: '2026-12-01', resort: 'vail', resortIn: 5, measuredIn: null });
    expect(gap.byResort.vail).toBeUndefined();
  });
});

describe('reference refresh', () => {
  const route = (dates: Record<string, ReturnType<typeof feedFile>>): Route => ({
    match: (u) => u.startsWith(REPORT_FEED_BASE),
    reply: (u) => {
      const m = u.match(/\/snow\/(.+)\.json$/)![1]!;
      if (m === 'latest') return feedFile();
      return dates[m] ?? { status: 404 };
    },
  });

  it('files today\'s report, backfills recent mornings once, and does not ask again for days that have no file', async () => {
    const store = new MemoryStore();
    const dated = { '2026-12-04': feedFile({ date: '2026-12-04', updated: 'Updated December 04, 2026 at 5:30 AM MST', h24: 2 }), '2026-12-02': feedFile({ date: '2026-12-02', updated: 'Updated December 02, 2026 at 5:31 AM MST', h24: 9 }) };
    const f = mockFetch([route(dated)]);
    const gap = await refreshReference(store, { fetchImpl: f, attempts: 1, backoffMs: 0 }, utc(2026, 12, 5, 20), '2026-12-05', [actual('2026-12-04', 3, 3)]);
    expect(gap!.lastFetch).toMatchObject({ ok: true, reportDate: '2026-12-05', error: null });
    expect((await store.get<ReferenceDoc>('reference', '2026-12-05'))!.byResort.vail!.h24In).toBe(4);
    expect((await store.get<ReferenceDoc>('reference', '2026-12-02'))!.byResort.vail!.h24In).toBe(9);
    expect((await store.get<ReferenceDoc>('reference', '2026-12-04'))!.backfilled).toBe(true);
    expect(await store.get('reference', '2026-11-20')).toMatchObject({ byResort: {} }); // no file → recorded empty
    expect(gap!.byResort.vail!.n).toBe(1);
    const firstCalls = f.calls.length;
    expect(firstCalls).toBeGreaterThan(30); // 2 latest + 21 days × 2 resorts
    // Second run: only the two `latest` files.
    await refreshReference(store, { fetchImpl: f, attempts: 1, backoffMs: 0 }, utc(2026, 12, 5, 21), '2026-12-05', []);
    expect(f.calls.length - firstCalls).toBe(2);
    expect(await store.get('config', 'referenceGap')).not.toBeNull();
  });

  it('survives the feed being down, leaves history untried so it can retry, and never throws', async () => {
    const store = new MemoryStore();
    const f = mockFetch([{ match: (u) => u.startsWith(REPORT_FEED_BASE), reply: () => ({ status: 503 }) }]);
    const gap = await refreshReference(store, { fetchImpl: f, attempts: 1, backoffMs: 0 }, utc(2026, 12, 5, 20), '2026-12-05', []);
    expect(gap!.lastFetch.ok).toBe(false);
    expect(gap!.lastFetch.error).toMatch(/503/);
    expect(store.ids('reference')).toEqual([]);
  });

  it('ignores a report the resort has not refreshed yet (yesterday\'s text under today\'s date)', async () => {
    const store = new MemoryStore();
    const f = mockFetch([{ match: (u) => u.startsWith(REPORT_FEED_BASE), reply: () => feedFile({ updated: 'Updated December 04, 2026 at 5:32 AM MST' }) }]);
    const gap = await refreshReference(store, { fetchImpl: f, attempts: 1, backoffMs: 0 }, utc(2026, 12, 5, 12), '2026-12-05', []);
    expect(gap!.lastFetch.ok).toBe(false);
    expect(await store.get('reference', '2026-12-05')).toBeNull();
  });
});

describe('Trends with resort reports', () => {
  const meta = { generatedAt: 1, kind: 'morning', degraded: [] };
  const sc: Scorecard | null = null;

  it('adds what the resort reported next to each measured day, plus its own 7-day and season totals', () => {
    const actuals = [actual('2026-12-03', 5, 3), actual('2026-12-04', 3, 2)];
    const refs = [
      { ...ref('2026-12-04', 4, 3), byResort: { vail: { ...ref('x', 4, null).byResort.vail!, date: '2026-12-04', d7In: 16, seasonIn: 44, baseDepthIn: 20 } } },
      ref('2026-12-03', 6, null),
    ];
    const t: TrendsView = buildTrendsView(actuals, [], {}, sc, meta, '2026-12-05', refs);
    expect(t.trackingSince).toBe('2026-12-03');
    expect(t.daily.find((d) => d.date === '2026-12-03' && d.resort === 'vail')!.resortIn).toBe(6);
    expect(t.daily.find((d) => d.date === '2026-12-03' && d.resort === 'beaver-creek')!.resortIn).toBeNull();
    expect(t.resortReports).toEqual([{ resort: 'vail', date: '2026-12-04', newIn: 4, last7In: 16, seasonIn: 44, baseDepthIn: 20 }]);
    // Station totals are unchanged by the reference data.
    expect(t.totals.find((x) => x.resort === 'vail')!.seasonIn).toBe(8);
  });

  it('works with no reference data at all', () => {
    const t = buildTrendsView([actual('2026-12-03', 5, 3)], [], {}, sc, meta, '2026-12-05');
    expect(t.resortReports).toEqual([]);
    expect(t.daily.every((d) => d.resortIn === null)).toBe(true);
  });
});

describe('pipeline with the feed', () => {
  const NIGHT: Storm = { start: utc(2026, 11, 26, 1), end: utc(2026, 11, 26, 13), fcMmHr: 1.5, obsMmHr: 1.5, tempMid: 16 };

  it('records the resort report each run, compares it after the morning closes, and still publishes if the feed dies', async () => {
    let now = NOW_MORNING;
    const dated = feedFile({ date: '2026-11-26', updated: 'Updated November 26, 2026 at 5:32 AM MST', h24: 8, h7: 14, season: 31 });
    const extra: Route = { match: (u) => u.startsWith(REPORT_FEED_BASE), reply: () => dated };
    const store = new MemoryStore();
    const deps = (feed: boolean) => ({ store, now: () => now, http: { fetchImpl: makeEnv({ storms: [NIGHT], getNow: () => now, nwsOk: true, extraRoutes: feed ? [extra] : [] }), attempts: 1, backoffMs: 0 }, nwsContact: 't@example.com' });

    const m = await runPull('morning', deps(true));
    expect(m.degraded).toEqual([]); // the optional feed never shows up as "partial data"
    expect((await store.get<ReferenceDoc>('reference', '2026-11-26'))!.byResort.vail!.h24In).toBe(8);

    now = NOW_EVENING;
    await runPull('evening', deps(true));
    const gap = (await store.get<{ byResort: Record<string, { n: number }>; lastFetch: { ok: boolean } }>('config', 'referenceGap'))!;
    expect(gap.lastFetch.ok).toBe(true);
    expect(gap.byResort.vail!.n).toBe(1);
    const trends = (await store.get<TrendsView>('views', 'trends'))!;
    expect(trends.daily.find((d) => d.date === '2026-11-26' && d.resort === 'vail')!.resortIn).toBe(8);
    expect(trends.resortReports[0]).toMatchObject({ resort: 'vail', seasonIn: 31, last7In: 14 });
    expect(trends.trackingSince).toBe('2026-11-23'); // the first run scores the 3 days before it

    now = NOW_EVENING + 3_600_000;
    const dead = await runPull('evening', deps(false));
    expect(dead.degraded).toEqual([]);
    expect(dead.viewsWritten).toContain('trends');
    expect((await store.get<{ lastFetch: { ok: boolean } }>('config', 'referenceGap'))!.lastFetch.ok).toBe(false);
    expect((await store.get<ReferenceDoc>('reference', '2026-11-26'))!.byResort.vail!.h24In).toBe(8); // history kept
  });
});

describe('early-morning report watch', () => {
  const http = (f: ReturnType<typeof mockFetch>) => ({ fetchImpl: f, attempts: 1, backoffMs: 0 });
  const feedAt = (updated: string) => mockFetch([{ match: (u) => u.startsWith(REPORT_FEED_BASE), reply: () => feedFile({ updated }) }]);

  it('watches from 5:45 to 9 am Denver time only', () => {
    expect(inReportWatch(denverInstant('2026-12-05', 5, 30))).toBe(false);
    expect(inReportWatch(denverInstant('2026-12-05', 5, 45))).toBe(true);
    expect(inReportWatch(denverInstant('2026-12-05', 8, 45))).toBe(true);
    expect(inReportWatch(denverInstant('2026-12-05', 9, 0))).toBe(false);
  });

  it('waits while the feed still shows yesterday, stores the report when it lands, then goes quiet', async () => {
    const store = new MemoryStore();
    const early = denverInstant('2026-12-05', 5, 45);
    // Feed still carries yesterday's report under today's date.
    const stale = feedAt('Updated December 04, 2026 at 5:35 AM MST');
    expect(await checkForTodaysReport(store, http(stale), early, '2026-12-05')).toBe('waiting');
    expect(store.ids('reference')).toEqual([]);
    expect(await store.get('config', 'referenceGap')).toBeNull();

    // The resort posts at 5:32; the feed has it by 6:30.
    const fresh = feedAt('Updated December 05, 2026 at 5:32 AM MST');
    const seen = denverInstant('2026-12-05', 6, 30);
    expect(await checkForTodaysReport(store, http(fresh), seen, '2026-12-05')).toBe('stored');
    const doc = (await store.get<ReferenceDoc>('reference', '2026-12-05'))!;
    expect(doc.byResort.vail).toMatchObject({ h24In: 4, firstSeenAt: seen });
    expect(doc.byResort['beaver-creek']!.firstSeenAt).toBe(seen);
    // No history backfill from the light check.
    expect(store.ids('reference')).toEqual(['2026-12-05']);

    // Both reports on file → no more requests.
    const callsBefore = fresh.calls.length;
    expect(await checkForTodaysReport(store, http(fresh), seen + 900_000, '2026-12-05')).toBe('have');
    expect(fresh.calls.length).toBe(callsBefore);
  });

  it('records when each report first appeared, and how long after the resort posted it', async () => {
    const store = new MemoryStore();
    const f = feedAt('Updated December 05, 2026 at 5:32 AM MST');
    await refreshReference(store, http(f), denverInstant('2026-12-05', 6, 2), '2026-12-05', [], { backfill: false });
    // A later run sees the same report: firstSeenAt must not move.
    await refreshReference(store, http(f), denverInstant('2026-12-05', 18, 45), '2026-12-05', [], { backfill: false });
    const doc = (await store.get<ReferenceDoc>('reference', '2026-12-05'))!;
    expect(doc.byResort.vail!.firstSeenAt).toBe(denverInstant('2026-12-05', 6, 2));
    const gap = (await store.get<{ arrival: unknown; recent: { firstSeenAt: number | null }[] }>('config', 'referenceGap'))!;
    expect(gap.recent[0]!.firstSeenAt).toBe(denverInstant('2026-12-05', 6, 2));
    expect(gap.arrival).toBeNull(); // needs a few mornings
    const docs = ['2026-12-01', '2026-12-02', '2026-12-03'].map((d, i): ReferenceDoc => ({ date: d, fetchedAt: 0, byResort: { vail: { date: d, reportedAt: denverInstant(d, 5, 32), firstSeenAt: denverInstant(d, 5, 32) + (30 + i * 10) * 60_000, overnightIn: 2, h24In: 2, h48In: null, d7In: null, seasonIn: null, baseDepthIn: null, conditions: null } } }));
    expect(buildReferenceGap(docs, [], { at: 1, ok: true, reportDate: null, error: null }, 1).arrival).toEqual({ medianMin: 40, n: 3 });
  });
});
