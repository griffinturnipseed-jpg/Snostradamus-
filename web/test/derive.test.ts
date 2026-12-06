import { describe, expect, it } from 'vitest';
import { addDays, denverNow, dowShort, factorTone, fmtDateLong, fmtInches, fmtRange, awaitingResortReport, forecastNotes, gapSentence, resortReportsFor, heroLine, leader, nextShot, pickPrimary, resortCalls, resortReportFor, trendTag, updatedLabel, verdictName } from '../src/lib/derive';
import { decodeFields } from '../src/lib/firestore';
import type { DayForecast, EveningView, MorningView, OutlookView, ReferenceGap, Views } from '../src/lib/types';

const day = (over: Partial<DayForecast> = {}): DayForecast => ({
  date: '2026-11-29', label: 'Sun 11/29', leadDays: 0, resort: 'vail',
  powder: { stars: 4.5, score: 90, factors: [] }, groomer: { stars: 3, score: 60, factors: [] },
  best: 'powder', verdict: 'go', confidence: 0.72, confidenceLabel: 'high',
  snow24: { median: 9, low: 8, high: 10 }, snow48In: 9,
  conditions: { overnightLowF: 10, topTempF: 12, topFeelsF: -2, topWindMph: 14, topGustMph: 26, baseTempF: 21 },
  modelsUsed: 6, flags: [], ...over,
});

const morning = (date: string, generatedAt: number): MorningView => ({
  generatedAt, kind: 'morning', degraded: [], date,
  resorts: [
    { resort: 'vail', name: 'Vail', today: day({ date }), overnight: { observedInches: 6.5, observedRange: [5.5, 7.5], observedRatio: 12, modelInches: 8, partial: true, usable: true }, timeline: [], tomorrow: null },
    { resort: 'beaver-creek', name: 'Beaver Creek', today: day({ resort: 'beaver-creek', powder: { stars: 4, score: 80, factors: [] }, groomer: { stars: 3.5, score: 70, factors: [] } }), overnight: { observedInches: null, observedRange: null, observedRatio: null, modelInches: null, partial: true, usable: false }, timeline: [], tomorrow: null },
  ],
  now: [], alerts: [], afd: null,
});

const evening = (date: string, generatedAt: number): EveningView => ({
  generatedAt, kind: 'evening', degraded: [], date, tomorrow: addDays(date, 1),
  resorts: [{ resort: 'vail', name: 'Vail', tomorrow: day({ date: addDays(date, 1) }), timeline: [], next: [], change: null, betterLater: null }],
  todayRecap: [], alerts: [], afd: null,
});

// 2026-11-29 12:00 MST = 19:00Z; 2026-11-29 19:30 MST = 02:30Z next day.
const SUN_NOON = Date.UTC(2026, 10, 29, 19, 0);
const SUN_730PM = Date.UTC(2026, 10, 30, 2, 30);
const MON_1230AM = Date.UTC(2026, 10, 30, 7, 30);
const views = (m: MorningView | null, e: EveningView | null): Views => ({ morning: m, evening: e, outlook: null, trends: null });

describe('dates', () => {
  it('reads Denver wall-clock date and hour', () => {
    expect(denverNow(SUN_NOON)).toEqual({ date: '2026-11-29', hour: 12 });
    expect(denverNow(SUN_730PM)).toEqual({ date: '2026-11-29', hour: 19 });
    expect(denverNow(MON_1230AM)).toEqual({ date: '2026-11-30', hour: 0 });
  });
  it('adds days across month ends and formats', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(fmtDateLong('2026-11-29')).toBe('Sunday, November 29');
    expect(dowShort('2026-11-29')).toBe('Sun');
  });
  it('labels updates', () => {
    expect(updatedLabel(Date.UTC(2026, 10, 29, 12, 31), SUN_NOON).bottom).toBe('5:31 AM');
    expect(updatedLabel(Date.UTC(2026, 10, 28, 12, 31), SUN_NOON).bottom).toBe('Sat 5:31 AM');
  });
});

describe('numbers and words', () => {
  it('names verdicts with Watch in the middle', () => {
    expect([verdictName('go'), verdictName('maybe'), verdictName('wait')]).toEqual(['Go', 'Watch', 'Wait']);
  });
  it('formats snow', () => {
    expect(fmtRange({ median: 9, low: 8, high: 10 })).toBe('8–10″');
    expect(fmtRange({ median: 9, low: 8.6, high: 9.4 })).toBe('~9″');
    expect(fmtRange({ median: 5, low: 3, high: 8 })).toBe('3–8″');
    expect(fmtRange({ median: 0.1, low: 0, high: 0.2 })).toBe('Trace');
    expect(fmtInches(6.5)).toBe('6.5″');
    expect(fmtInches(6)).toBe('6″');
  });
  it('tints rating factors', () => {
    expect(factorTone('cold, light density')).toBe('plus');
    expect(factorTone('windy up top (gusts 35 mph)')).toBe('minus');
    expect(factorTone('capped: thin base')).toBe('minus');
  });
});

describe('which report to show', () => {
  const m = morning('2026-11-29', Date.UTC(2026, 10, 29, 12, 31));
  const e = evening('2026-11-28', Date.UTC(2026, 10, 29, 1, 50)); // last night's briefing, about Sunday
  const eTonight = evening('2026-11-29', Date.UTC(2026, 10, 30, 1, 50)); // tonight's, about Monday

  it('midday shows this morning’s report', () => {
    const p = pickPrimary(views(m, e), SUN_NOON)!;
    expect(p.kind).toBe('morning');
    expect(p.when).toBe('today');
  });
  it('after the evening briefing, shows tomorrow', () => {
    const p = pickPrimary(views(m, eTonight), SUN_730PM)!;
    expect(p.kind).toBe('evening');
    expect(p.when).toBe('tomorrow');
    expect(p.target).toBe('2026-11-30');
  });
  it('early evening before the briefing falls back to today’s morning report', () => {
    const p = pickPrimary(views(m, e), Date.UTC(2026, 10, 30, 0, 30))!; // 5:30 pm Sunday
    expect(p.kind).toBe('morning');
    expect(p.when).toBe('today');
  });
  it('just after midnight, last night’s briefing is today', () => {
    const p = pickPrimary(views(m, eTonight), MON_1230AM)!;
    expect(p.kind).toBe('evening');
    expect(p.when).toBe('today');
  });
  it('flags a stale report and handles nothing', () => {
    const old = morning('2026-11-20', Date.UTC(2026, 10, 20, 12, 31));
    expect(pickPrimary(views(old, null), SUN_NOON)!.when).toBe('stale');
    expect(pickPrimary(views(null, null), SUN_NOON)).toBeNull();
  });
});

describe('the featured resort and the hero line', () => {
  const m = morning('2026-11-29', Date.UTC(2026, 10, 29, 12, 31));
  const p = pickPrimary(views(m, null), SUN_NOON)!;
  it('picks the best rating', () => {
    const lead = leader(resortCalls(p))!;
    expect(lead.resort).toBe('vail');
  });
  it('writes a Go line using measured snow', () => {
    const lead = leader(resortCalls(p))!;
    expect(heroLine(lead, p, null)).toBe('Vail powder, 6.5″ of new snow. Call in late.');
  });
  it('a Wait names the next shot', () => {
    const lead = leader(resortCalls(p))!;
    lead.day = day({ verdict: 'wait' });
    const outlook = {
      generatedAt: 0, kind: 'midday', degraded: [], today: '2026-11-29', alerts: [], dates: ['2026-11-30', '2026-12-01'],
      resorts: [{ resort: 'vail', name: 'Vail', bestDate: null, days: [day({ date: '2026-11-30', verdict: 'wait' }), day({ date: '2026-12-01', label: 'Tue 12/1', verdict: 'go' })] }],
    } as OutlookView;
    const next = nextShot(outlook, '2026-11-29');
    expect(next?.label).toBe('Tue 12/1');
    expect(heroLine(lead, p, next)).toBe('Not worth skipping for. Next shot: Tue 12/1.');
  });
});

describe('Firestore REST decoding', () => {
  it('decodes typed values, nested maps and arrays', () => {
    const out = decodeFields({
      date: { stringValue: '2026-11-29' },
      generatedAt: { integerValue: '1795000000000' },
      conf: { doubleValue: 0.72 },
      ok: { booleanValue: true },
      none: { nullValue: null },
      list: { arrayValue: { values: [{ integerValue: '1' }, { stringValue: 'x' }] } },
      empty: { arrayValue: {} },
      nested: { mapValue: { fields: { a: { doubleValue: 4.5 } } } },
    });
    expect(out).toEqual({ date: '2026-11-29', generatedAt: 1795000000000, conf: 0.72, ok: true, none: null, list: [1, 'x'], empty: [], nested: { a: 4.5 } });
  });
});

describe('forecast notes', () => {
  it('tags only forecasts that moved by an inch or more', () => {
    expect(trendTag(day({ trend: { deltaIn: 3.4, sinceHours: 24, dir: 'up' } }))).toBe('▲ 3.4″');
    expect(trendTag(day({ trend: { deltaIn: -2, sinceHours: 24, dir: 'down' } }))).toBe('▼ 2″');
    expect(trendTag(day({ trend: { deltaIn: 0.4, sinceHours: 24, dir: 'steady' } }))).toBeNull();
    expect(trendTag(day())).toBeNull();
  });

  it('explains movement, storm adjustments and unusual snow density in plain words', () => {
    const notes = forecastNotes(
      day({
        ratio: 16,
        trend: { deltaIn: 3, sinceHours: 23, dir: 'up' },
        nudge: { soFarIn: 4, modelSoFarIn: 2.5, factor: 1.3 },
      }),
    );
    expect(notes.map((n) => n.text)).toEqual([
      'Forecast up 3″ since yesterday',
      '4″ has already fallen versus 2.5″ forecast, so the rest of the storm is raised 30%',
      'Light, dry snow (about 16:1), so inches pile up fast',
    ]);
    expect(notes.every((n) => n.tone === 'plus')).toBe(true);
    expect(forecastNotes(day({ ratio: 7, trend: { deltaIn: -2, sinceHours: 12, dir: 'down' } })).map((n) => n.text)).toEqual(['Forecast down 2″ in the last 12 hours', 'Heavy, wet snow (about 7:1), so inches come slowly']);
    expect(forecastNotes(day({ ratio: 11 }))).toEqual([]);
  });
});

describe('resort report comparison', () => {
  const gap: ReferenceGap = {
    updatedAt: 1,
    lastFetch: { at: 1, ok: true, reportDate: '2026-12-05', error: null },
    byResort: {},
    recent: [
      { date: '2026-12-05', resort: 'vail', resortIn: 4, measuredIn: 0 },
      { date: '2026-12-05', resort: 'beaver-creek', resortIn: null, measuredIn: 2 },
    ],
  };

  it('finds what the resort reported for a morning, or nothing', () => {
    expect(resortReportFor(gap, '2026-12-05', 'vail')).toBe(4);
    expect(resortReportFor(gap, '2026-12-05', 'beaver-creek')).toBeNull();
    expect(resortReportFor(gap, '2026-12-04', 'vail')).toBeNull();
    expect(resortReportFor(null, '2026-12-05', 'vail')).toBeNull();
  });

  it('says which way the two disagree, only once there is a factor', () => {
    const base = { n: 6, meanMeasuredIn: 2.5, meanResortIn: 4, meanAbsErrIn: 1.5, within2: 4 };
    expect(gapSentence('Vail', { ...base, factor: 1.6 })).toBe('Vail: over 6 mornings the station averaged 2.5″ and the resort 4″, within 2″ on 4 of 6. On snowy days Vail reports about 1.6× what the station sees.');
    expect(gapSentence('Vail', { ...base, factor: 0.6 })).toContain('the station reads about 1.7× what Vail reports');
    expect(gapSentence('Vail', { ...base, factor: 1.02 })).toContain('the two track closely');
    expect(gapSentence('Vail', { ...base, n: 1, within2: 1, factor: null })).toBe('Vail: over 1 morning the station averaged 2.5″ and the resort 4″, within 2″ on 1 of 1.');
  });
});

describe('resort reports on Today', () => {
  const row = (resort: 'vail' | 'beaver-creek', resortIn: number | null, extra = {}) => ({ date: '2026-12-05', resort, resortIn, measuredIn: null, overnightIn: resortIn, h48In: 5, baseDepthIn: 20, reportedAt: 1, firstSeenAt: 2, ...extra });
  const gap = (recent: ReturnType<typeof row>[]): ReferenceGap => ({ updatedAt: 1, lastFetch: { at: 1, ok: true, reportDate: '2026-12-05', error: null }, byResort: {}, recent });

  it('lists the mornings\'s reports in resort order and skips empty ones', () => {
    const g = gap([row('beaver-creek', 3), row('vail', 4), { ...row('vail', 9), date: '2026-12-04' }]);
    expect(resortReportsFor(g, '2026-12-05')).toEqual([
      { resort: 'vail', newIn: 4, h48In: 5, baseIn: 20, reportedAt: 1 },
      { resort: 'beaver-creek', newIn: 3, h48In: 5, baseIn: 20, reportedAt: 1 },
    ]);
    expect(resortReportsFor(gap([row('vail', null, { overnightIn: null })]), '2026-12-05')).toEqual([]);
    expect(resortReportsFor(null, '2026-12-05')).toEqual([]);
  });

  it('only says "waiting" in the early-morning window', () => {
    const at = (h: number) => Date.UTC(2026, 11, 5, h + 7, 0); // Denver is UTC-7 in December
    expect(awaitingResortReport(at(5), false)).toBe(true);
    expect(awaitingResortReport(at(8), false)).toBe(true);
    expect(awaitingResortReport(at(9), false)).toBe(false);
    expect(awaitingResortReport(at(4), false)).toBe(false);
    expect(awaitingResortReport(at(6), true)).toBe(false);
  });
});
