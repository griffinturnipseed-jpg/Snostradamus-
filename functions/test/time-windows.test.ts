import { describe, expect, it } from 'vitest';
import { skiWindows, indicesIn, windowStats } from '../src/domain/windows';
import { addDays, denverDate, denverInstant, parseSnotelTime, snotelDateRange } from '../src/time';
import { emptyHourly } from '../src/types';
import { HOUR_MS } from '../src/time';
import { utc } from './helpers';

describe('time helpers', () => {
  it('parses SNOTEL station time as fixed PST (UTC-8), ignoring DST', () => {
    expect(parseSnotelTime('2026-11-25 00:00')).toBe(utc(2026, 11, 25, 8));
    // July is MDT locally, but SNOTEL is still PST: midnight station time = 08:00Z.
    expect(parseSnotelTime('2026-07-04 00:00')).toBe(utc(2026, 7, 4, 8));
  });

  it('computes Denver dates across the UTC day boundary', () => {
    expect(denverDate(utc(2026, 11, 26, 6, 59))).toBe('2026-11-25'); // 23:59 MST
    expect(denverDate(utc(2026, 11, 26, 7, 0))).toBe('2026-11-26'); // 00:00 MST
  });

  it('adds calendar days across DST', () => {
    expect(addDays('2026-03-07', 1)).toBe('2026-03-08');
    expect(addDays('2026-11-01', -1)).toBe('2026-10-31');
  });

  it('builds SNOTEL date ranges in station time', () => {
    // 2026-11-26 00:30Z is still 2026-11-25 16:30 PST.
    const r = snotelDateRange(utc(2026, 11, 26, 0, 30), utc(2026, 11, 26, 12, 30));
    expect(r).toEqual({ begin: '2026-11-25', end: '2026-11-26' });
  });
});

describe('ski windows', () => {
  it('new24 ends 7 am local on the ski morning', () => {
    const w = skiWindows('2026-11-26');
    expect(w.new24.end).toBe(utc(2026, 11, 26, 14)); // 07:00 MST = 14:00Z
    expect(w.new24.end - w.new24.start).toBe(24 * HOUR_MS);
    expect(w.new48.end - w.new48.start).toBe(48 * HOUR_MS);
  });

  it('is 23 hours on spring-forward morning (2026-03-08) and 25 on fall-back (2026-11-01)', () => {
    const spring = skiWindows('2026-03-08');
    expect((spring.new24.end - spring.new24.start) / HOUR_MS).toBe(23);
    const fall = skiWindows('2026-11-01');
    expect((fall.new24.end - fall.new24.start) / HOUR_MS).toBe(25);
    // Both still end at 7 am local.
    expect(denverInstant('2026-03-08', 7)).toBe(spring.new24.end);
    expect(spring.new24.end).toBe(utc(2026, 3, 8, 13)); // MDT = UTC-6
  });

  it('indicesIn is half-open [start, end)', () => {
    const h = emptyHourly(utc(2026, 11, 26, 0), 48);
    const idx = indicesIn(h, { start: utc(2026, 11, 26, 3), end: utc(2026, 11, 26, 6) });
    expect(idx).toEqual([3, 4, 5]);
  });
});

describe('windowStats', () => {
  const mk = (temp: number, precipMm: number) => {
    const h = emptyHourly(utc(2026, 11, 26, 0), 24);
    h.temp = h.temp.map(() => temp);
    h.precip = h.precip.map(() => precipMm);
    h.snowfall = h.snowfall.map(() => 0);
    return h;
  };

  it('counts precip as snow only at or below 34°F, same rule as observations', () => {
    const cold = windowStats(mk(20, 1), { start: utc(2026, 11, 26, 0), end: utc(2026, 11, 26, 10) });
    expect(cold.snowLiquidIn).toBeCloseTo(10 / 25.4, 5);
    expect(cold.rainLiquidIn).toBe(0);
    const warm = windowStats(mk(40, 1), { start: utc(2026, 11, 26, 0), end: utc(2026, 11, 26, 10) });
    expect(warm.snowLiquidIn).toBe(0);
    expect(warm.rainLiquidIn).toBeCloseTo(10 / 25.4, 5);
    const edge = windowStats(mk(34, 1), { start: utc(2026, 11, 26, 0), end: utc(2026, 11, 26, 1) });
    expect(edge.snowLiquidIn).toBeGreaterThan(0);
  });
});
