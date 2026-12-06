import { describe, expect, it } from 'vitest';
import { ForecastContext, forecastDay } from '../src/domain/forecast';
import { ratioForTemp, stormRatio } from '../src/domain/snowratio';
import { partialObservations, stormFactor } from '../src/domain/stormnudge';
import { ledgerTrends } from '../src/domain/trend';
import { LedgerDoc } from '../src/domain/verify';
import { addDays, denverInstant } from '../src/time';
import { Hourly, Point, StationSeries, emptyHourly } from '../src/types';

const HOUR = 3_600_000;
const DATE = '2026-11-29';
const PREV = addDays(DATE, -1);
const at = (d: string, h: number) => denverInstant(d, h);

/** Hourly series DATE-3 → DATE+2 from a per-hour function. */
function series(f: (t: number) => { temp: number; mm: number }): Hourly {
  const start = at(addDays(DATE, -3), 0);
  const n = 24 * 5;
  const h = emptyHourly(start, n);
  for (let i = 0; i < n; i++) {
    const v = f(start + i * HOUR);
    h.temp[i] = v.temp;
    h.feels[i] = v.temp - 5;
    h.precip[i] = v.mm;
    h.snowfall[i] = 0;
    h.wind[i] = 6;
    h.gust[i] = 12;
    h.cloud[i] = 80;
    h.fzl[i] = 7000;
  }
  return h;
}

/** 1 mm/h from noon on PREV until 6 am on DATE (18 h = 0.71" liquid) at `temp`. */
const storm = (temp: number) => (t: number) => ({ temp, mm: t >= at(PREV, 12) && t < at(DATE, 6) ? 1 : 0 });

const ctx = (temp: number, extra: Partial<ForecastContext> = {}): ForecastContext => {
  const models = { a: series(storm(temp)), b: series(storm(temp)), c: series(storm(temp)) };
  return { set: { 'vail-mid': models, 'vail-top': models, 'vail-base': models }, today: PREV, baseDepthByResort: {}, ratio: 10, ...extra };
};

describe('temperature-based snow ratio', () => {
  it('is 10:1 near 28°F, drier when colder, wetter near freezing, and bounded', () => {
    expect(ratioForTemp(28)).toBe(10);
    expect(ratioForTemp(15)).toBeGreaterThan(15);
    expect(ratioForTemp(33)).toBeLessThan(8);
    expect(ratioForTemp(-20)).toBeLessThanOrEqual(20);
    expect(ratioForTemp(40)).toBeGreaterThanOrEqual(5);
  });

  it('scales with a tuned base ratio and falls back to it with no temperature', () => {
    expect(stormRatio([null, undefined])).toBe(10);
    expect(stormRatio([], 12)).toBe(12);
    expect(stormRatio([28], 12)).toBeCloseTo(12, 5);
    expect(stormRatio([-30], 20)).toBe(20);
  });

  it('turns the same liquid into more snow when it is colder', () => {
    const cold = forecastDay(ctx(15), 'vail', DATE)!;
    const warm = forecastDay(ctx(31), 'vail', DATE)!;
    expect(cold.liquid24In).toBeCloseTo(warm.liquid24In, 2);
    expect(cold.snow24.median).toBeGreaterThan(warm.snow24.median * 1.8);
    expect(cold.ratio).toBeGreaterThan(15);
    expect(warm.ratio).toBeLessThan(9);
    expect(cold.snow24.low).toBeLessThanOrEqual(cold.snow24.median);
    expect(cold.snow24.high).toBeGreaterThanOrEqual(cold.snow24.median);
  });
});

describe('storm in progress', () => {
  it('only scales when there is a real storm and shrinks toward 1 early on', () => {
    expect(stormFactor(0.05, 0.05)).toBeNull();
    const late = stormFactor(1.0, 0.5)!;
    const early = stormFactor(0.3, 0.15)!; // same 2× miss, but less storm behind it
    expect(late).toBeGreaterThan(1.2);
    expect(early).toBeGreaterThan(1);
    expect(early).toBeLessThan(late);
    expect(stormFactor(0.0, 1.0)!).toBeLessThan(1);
    expect(stormFactor(0.5, 0.5)!).toBeCloseTo(1, 2);
    expect(stormFactor(10, 0.3)!).toBeLessThanOrEqual(2);
  });

  it('raises the rest of the storm when the station is running ahead of the models, and leaves what fell alone', () => {
    const until = at(PREV, 19); // 7 h into the storm: models said 0.28", station measured 0.50"
    const plain = forecastDay(ctx(20), 'vail', DATE)!;
    const nudged = forecastDay(ctx(20, { partial: { [DATE]: { vail: { liquidIn: 0.5, until } } } }), 'vail', DATE)!;
    expect(plain.liquid24In).toBeCloseTo(0.71, 1);
    expect(nudged.liquid24In).toBeGreaterThan(plain.liquid24In + 0.25);
    expect(nudged.liquid24In).toBeLessThan(plain.liquid24In * 1.8);
    expect(nudged.flags).toContain('storm-adjusted');
    expect(nudged.nudge!.factor).toBeGreaterThan(1.2);
    expect(nudged.nudge!.soFarIn).toBeGreaterThan(nudged.nudge!.modelSoFarIn);
    expect(plain.nudge).toBeNull();
    // Snow already measured is kept whole: total ≥ measured + nothing negative.
    expect(nudged.liquid24In).toBeGreaterThanOrEqual(0.5);
  });

  it('lowers it when the models are running wet, and ignores partial data once the morning is observed', () => {
    const until = at(PREV, 19);
    const wet = forecastDay(ctx(20, { partial: { [DATE]: { vail: { liquidIn: 0.12, until } } } }), 'vail', DATE)!;
    expect(wet.liquid24In).toBeLessThan(0.71);
    const observed = forecastDay(
      ctx(20, { partial: { [DATE]: { vail: { liquidIn: 0.5, until } } }, observed: { [DATE]: { vail: { liquid24In: 0.4, liquid48In: 0.4 } } } }),
      'vail',
      DATE,
    )!;
    expect(observed.liquid24In).toBe(0.4);
    expect(observed.nudge).toBeNull();
  });

  it('reads the snow measured so far from the station, up to where its data stops', () => {
    const pts = (f: (h: number) => number): Point[] => Array.from({ length: 13 }, (_, i) => ({ t: at(PREV, 6 + i), v: f(6 + i) }));
    const rise = (h: number) => 20 + Math.max(0, h - 11) * 0.1;
    const st: StationSeries = { triplet: '842:CO:SNTL', swe: pts(rise), prec: pts((h) => 40 + Math.max(0, h - 11) * 0.1), depth: pts((h) => 30 + Math.max(0, h - 11)), temp: pts(() => 20) };
    const out = partialObservations(new Map([['vail-mtn', st]]), DATE, at(PREV, 20));
    expect(out.vail!.until).toBe(at(PREV, 18));
    expect(out.vail!.liquidIn).toBeGreaterThan(0.4);
    expect(out.vail!.liquidIn).toBeLessThan(0.8);
    // Window not open yet / already closed → nothing.
    expect(partialObservations(new Map([['vail-mtn', st]]), DATE, at(PREV, 5))).toEqual({});
    expect(partialObservations(new Map([['vail-mtn', st]]), DATE, at(DATE, 9))).toEqual({});
  });
});

describe('forecast trend', () => {
  it('reports how far the forecast moved, in display inches', () => {
    const up = forecastDay(ctx(15, { trends: { [DATE]: { vail: { deltaLiquidIn: 0.2, sinceHours: 24 } } } }), 'vail', DATE)!;
    expect(up.trend!.dir).toBe('up');
    expect(up.trend!.deltaIn).toBeGreaterThan(3);
    const down = forecastDay(ctx(15, { trends: { [DATE]: { vail: { deltaLiquidIn: -0.15, sinceHours: 24 } } } }), 'vail', DATE)!;
    expect(down.trend!.dir).toBe('down');
    const steady = forecastDay(ctx(15, { trends: { [DATE]: { vail: { deltaLiquidIn: 0.02, sinceHours: 24 } } } }), 'vail', DATE)!;
    expect(steady.trend!.dir).toBe('steady');
    expect(forecastDay(ctx(15), 'vail', DATE)!.trend).toBeNull();
  });

  it('compares this pull with the one closest to a day earlier, and ignores far-off ones', () => {
    const t0 = Date.UTC(2026, 10, 28, 12, 0);
    const entry = (pullId: string, hoursAgo: number, ens: number) => ({ pullId, pulledAt: t0 - hoursAgo * HOUR, leadHours: 40, byResort: { vail: { ensemble: ens }, 'beaver-creek': { ensemble: ens / 2 } } });
    const doc: LedgerDoc = {
      date: DATE,
      entries: { now: entry('now', 0, 0.8), h12: entry('h12', 12, 0.6), h23: entry('h23', 23, 0.5), h60: entry('h60', 60, 0.1) },
    };
    const trends = ledgerTrends({ [DATE]: doc }, 'now');
    expect(trends[DATE]!.vail).toEqual({ deltaLiquidIn: 0.3, sinceHours: 23 });
    expect(trends[DATE]!['beaver-creek']!.deltaLiquidIn).toBeCloseTo(0.15, 3);
    // Nothing near 24 h earlier → no trend; this pull absent → no trend.
    const sparse: LedgerDoc = { date: DATE, entries: { now: entry('now', 0, 0.8), h60: entry('h60', 60, 0.1) } };
    expect(ledgerTrends({ [DATE]: sparse }, 'now')).toEqual({});
    expect(ledgerTrends({ [DATE]: doc }, 'missing')).toEqual({});
  });
});
