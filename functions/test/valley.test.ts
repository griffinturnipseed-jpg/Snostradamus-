import { describe, expect, it } from 'vitest';
import { ForecastContext } from '../src/domain/forecast';
import { commuteRisk, fmtSnow, valleyDay } from '../src/domain/valley';
import { addDays, denverInstant } from '../src/time';
import { Hourly, emptyHourly } from '../src/types';

const DATE = '2026-11-29';
const HOUR = 3_600_000;

/** Build an Eagle hourly series covering DATE-3 00:00 → DATE+2 00:00 local, from a per-hour function. */
function series(f: (t: number) => { temp?: number; mm?: number; gust?: number }): Hourly {
  const start = denverInstant(addDays(DATE, -3), 0);
  const n = 24 * 5;
  const h = emptyHourly(start, n);
  for (let i = 0; i < n; i++) {
    const t = start + i * HOUR;
    const v = f(t);
    h.temp[i] = v.temp ?? 25;
    h.feels[i] = (v.temp ?? 25) - 5;
    h.precip[i] = v.mm ?? 0;
    h.snowfall[i] = 0;
    h.wind[i] = 5;
    h.gust[i] = v.gust ?? 10;
    h.cloud[i] = 50;
    h.fzl[i] = 8000;
  }
  return h;
}

const ctxWith = (models: Record<string, Hourly>): ForecastContext => ({
  set: { eagle: models },
  today: addDays(DATE, -1),
  baseDepthByResort: {},
  ratio: 10,
});

const at = (d: string, h: number) => denverInstant(d, h);
const inRange = (t: number, d: string, h0: number, h1: number) => t >= at(d, h0) && t < at(d, h1);
const prev = addDays(DATE, -1);

describe('valley block', () => {
  it('an overnight storm that tapers: slow morning, easy evening, plows likely', () => {
    // 0.5 mm/h of cold precip from 9 pm to 7 am ≈ 5 mm ≈ 2" of snow at 10:1.
    const f = (t: number) => ({ temp: 15, mm: t >= at(prev, 21) && t < at(DATE, 7) ? 0.5 : 0 });
    const models = { a: series(f), b: series(f), c: series(f) };
    const v = valleyDay(ctxWith(models), DATE)!;
    expect(v).not.toBeNull();
    expect(v.modelsUsed).toBe(3);
    expect(v.day.median).toBeGreaterThan(1.8);
    expect(v.snowText).toBe('~2″');
    expect(v.plow.level).toBe('likely');
    expect(v.morning.label).toBe('Slow');
    expect(v.evening.label).toBe('Easy');
    expect(v.summary).toBe('~2″ · Plows likely');
  });

  it('a dry cold day is clear with no plowing', () => {
    const f = () => ({ temp: 18 });
    const v = valleyDay(ctxWith({ a: series(f), b: series(f) }), DATE)!;
    expect(v.snowText).toBe('Dry');
    expect(v.morning.level).toBe(1);
    expect(v.evening.level).toBe(1);
    expect(v.plow.level).toBe('unlikely');
    expect(v.summary).toBe('Dry · Clear');
  });

  it('warm rain is "Rain", not snow, and does not call for plows', () => {
    const f = (t: number) => ({ temp: 40, mm: inRange(t, DATE, 8, 14) ? 1 : 0 });
    const v = valleyDay(ctxWith({ a: series(f), b: series(f) }), DATE)!;
    expect(v.rain).toBe(true);
    expect(v.snowText).toBe('Rain');
    expect(v.day.median).toBe(0);
    expect(v.plow.level).toBe('unlikely');
  });

  it('a heavy, windy snowfall during the morning drive is rough or worse', () => {
    const f = (t: number) => ({ temp: 20, mm: inRange(t, DATE, 4, 9) ? 2 : 0, gust: 40 });
    const v = valleyDay(ctxWith({ a: series(f), b: series(f), c: series(f) }), DATE)!;
    expect(v.morning.level).toBeGreaterThanOrEqual(3);
    expect(v.morning.note).toContain('Gusts');
    expect(v.plow.level).toBe('likely');
  });

  it('a thaw followed by a hard freeze flags ice without calling it slow on its own', () => {
    // Warm afternoon (36°F), then 20°F by the evening commute, no precipitation.
    const f = (t: number) => ({ temp: inRange(t, DATE, 9, 14) ? 36 : inRange(t, DATE, 15, 18) ? 20 : 25 });
    const v = valleyDay(ctxWith({ a: series(f), b: series(f) }), DATE)!;
    expect(v.evening.ice).toBe(true);
    expect(v.evening.level).toBe(1);
    expect(v.evening.note).toContain('Ice');
    expect(v.summary).toBe('Dry · Icy PM');
  });

  it('returns null when no model covers the day', () => {
    expect(valleyDay(ctxWith({}), DATE)).toBeNull();
    const short = emptyHourly(denverInstant(prev, 0), 6); // 6 hours of nothing
    expect(valleyDay(ctxWith({ short }), DATE)).toBeNull();
  });

  it('formats snow ranges', () => {
    expect(fmtSnow({ median: 0.1, low: 0, high: 0.2 }, false)).toBe('Dry');
    expect(fmtSnow({ median: 0.6, low: 0.3, high: 0.9 }, false)).toBe('Up to 1″');
    expect(fmtSnow({ median: 1.5, low: 0.8, high: 2.4 }, false)).toBe('1–2″');
    expect(fmtSnow({ median: 5, low: 4.6, high: 5.2 }, false)).toBe('~5″');
  });

  it('commute levels scale with snow and accumulation', () => {
    const base = { tempMinF: 20, priorMaxF: 25, gustMph: 10, rainLiquidIn: 0 };
    expect(commuteRisk('x', { ...base, snowIn: 0, accumIn: 0 }).level).toBe(1);
    expect(commuteRisk('x', { ...base, snowIn: 0.5, accumIn: 0.5 }).level).toBe(2);
    expect(commuteRisk('x', { ...base, snowIn: 3, accumIn: 4 }).level).toBe(4);
  });
});
