import { describe, expect, it } from 'vitest';
import { estimateActual, medianRatio, valueAt } from '../src/domain/actuals';
import { Point, StationSeries } from '../src/types';
import { HOUR_MS } from '../src/time';
import { utc } from './helpers';

const T0 = utc(2026, 11, 25, 14); // window start 07:00 MST
const W = { start: T0, end: T0 + 24 * HOUR_MS };

/** Build a station series from per-hour generators over [T0-2h, T0+24h]. */
function station(f: (i: number) => { swe?: number | null; depth?: number | null; prec?: number | null; temp?: number | null }): StationSeries {
  const s: StationSeries = { triplet: 'x', swe: [], depth: [], prec: [], temp: [] };
  for (let i = -2; i <= 24; i++) {
    const t = T0 + i * HOUR_MS;
    const r = f(i);
    const add = (arr: Point[], v: number | null | undefined) => v !== undefined && arr.push({ t, v });
    add(s.swe, r.swe);
    add(s.depth, r.depth);
    add(s.prec, r.prec);
    add(s.temp, r.temp);
  }
  return s;
}

describe('estimateActual', () => {
  it('measures a cold storm in liquid, then applies 10:1 for display', () => {
    // 0.6" SWE falls over 12 hours at 15°F; depth rises 7".
    const st = station((i) => {
      const k = Math.min(12, Math.max(0, i - 4));
      return { swe: 20 + 0.05 * k, depth: 30 + (7 * k) / 12, prec: 40 + 0.05 * k, temp: 15 };
    });
    const a = estimateActual(st, W);
    expect(a.liquidIn).toBeCloseTo(0.6, 2);
    expect(a.inchesAtRatio).toBe(6);
    expect(a.depthDeltaIn).toBe(7);
    expect(a.observedRatio).toBeCloseTo(11.7, 1);
    expect(a.range[0]).toBeLessThanOrEqual(6);
    expect(a.range[1]).toBeGreaterThanOrEqual(7);
    expect(a.flags).not.toContain('no-data');
  });

  it('does not count liquid that fell above 34°F as snow', () => {
    const st = station((i) => ({ swe: 20, depth: 30, prec: 40 + 0.05 * Math.min(12, Math.max(0, i - 4)), temp: 41 }));
    const a = estimateActual(st, W);
    expect(a.liquidIn).toBe(0);
    expect(a.flags).toContain('above-freezing-hours');
  });

  it('ignores sensor spikes and noise below the floor', () => {
    // A one-hour +3" SWE spike that reverts, plus 0.05" of jitter.
    const st = station((i) => ({ swe: i === 10 ? 23 : 20 + (i % 2 ? 0.05 : 0), depth: 30, prec: 40, temp: 20 }));
    const a = estimateActual(st, W);
    expect(a.liquidIn).toBe(0);
    expect(a.inchesAtRatio).toBe(0);
  });

  it('flags no-data when nothing is available', () => {
    const a = estimateActual({ triplet: 'x', swe: [], depth: [], prec: [], temp: [] }, W);
    expect(a.flags).toContain('no-data');
    expect(a.liquidIn).toBe(0);
    expect(a.coverage).toBe(0);
  });

  it('does not bridge data gaps step-by-step, but the net SWE change still floors a cold-window total', () => {
    const st = station((i) => ({ swe: i < 10 ? 20 : 20.5, prec: i < 10 ? 40 : 40.5, depth: 30, temp: 15 }));
    // Remove hours 11..14 → jump would only be visible across a 6-hour gap if we bridged.
    st.swe = st.swe.filter((p) => p.t < T0 + 8 * HOUR_MS || p.t > T0 + 14 * HOUR_MS);
    st.prec = st.prec.filter((p) => p.t < T0 + 8 * HOUR_MS || p.t > T0 + 14 * HOUR_MS);
    const a = estimateActual(st, W);
    // The step happened inside the gap so the ratchet can't see it; the all-cold net change (+0.5") recovers it.
    expect(a.sweGrossIn).toBe(0.5);
    expect(a.flags).toContain('low-coverage');
  });

  it('uses the SWE value when SWE and PREC disagree wildly, and says so', () => {
    const st = station((i) => ({ swe: 20 + 0.02 * Math.min(10, Math.max(0, i - 4)), prec: 40 + 0.1 * Math.min(10, Math.max(0, i - 4)), depth: 30, temp: 15 }));
    const a = estimateActual(st, W);
    expect(a.flags).toContain('swe-prec-disagree');
    expect(a.liquidIn).toBeCloseTo(0.2, 2);
  });

  it('respects a custom ratio', () => {
    const st = station((i) => ({ swe: 20 + 0.05 * Math.min(12, Math.max(0, i - 4)), prec: 40 + 0.05 * Math.min(12, Math.max(0, i - 4)), depth: 30, temp: 15 }));
    expect(estimateActual(st, W, { ratio: 12 }).inchesAtRatio).toBe(7.2);
  });
});

describe('helpers', () => {
  it('valueAt returns the last observation within tolerance', () => {
    const pts: Point[] = [
      { t: 0, v: 1 },
      { t: HOUR_MS, v: 2 },
    ];
    expect(valueAt(pts, 90 * 60 * 1000)).toBe(2);
    expect(valueAt(pts, 10 * HOUR_MS)).toBeNull();
  });
  it('medianRatio', () => {
    expect(medianRatio([8, 12, 10])).toBe(10);
    expect(medianRatio([8, 12])).toBe(10);
    expect(medianRatio([])).toBeNull();
  });
});

describe('real-world sensor resolution', () => {
  it('SWE reported only to 0.1" with flip-flop noise still yields a sensible storm total', () => {
    // True accumulation 0.8" over 14 h, quantised to 0.1", with ±0.1 flip-flops on top.
    const st = station((i) => {
      const k = Math.min(14, Math.max(0, i - 3));
      const truth = 20 + (0.8 * k) / 14;
      const noise = i % 3 === 0 ? 0.1 : 0;
      return { swe: Math.round((truth + noise) * 10) / 10, prec: Math.round((40 + (0.8 * k) / 14) * 10) / 10, depth: 30 + (9 * k) / 14, temp: 12 };
    });
    const a = estimateActual(st, W);
    expect(a.liquidIn).toBeGreaterThan(0.6);
    expect(a.liquidIn).toBeLessThan(1.0);
  });

  it('a quiet day with 0.1" flip-flops reports zero', () => {
    const st = station((i) => ({ swe: 20 + (i % 2 ? 0.1 : 0), prec: 40, depth: 30 + (i % 2 ? 0.1 : 0), temp: 22 }));
    expect(estimateActual(st, W).liquidIn).toBe(0);
  });
});

describe('depth assist for light, cold snow', () => {
  it('reports the depth gain when the water gauges saw a little and depth clearly stacked up', () => {
    // 0.2" SWE (in 0.1 steps) but depth climbs 4" — ~20:1 powder. Water alone would say 2".
    const st = station((i) => {
      const k = Math.min(8, Math.max(0, i - 4));
      return { swe: 20 + (k >= 4 ? 0.1 : 0) + (k >= 8 ? 0.1 : 0), depth: 30 + k * 0.5, prec: 40 + (k >= 4 ? 0.1 : 0) + (k >= 8 ? 0.1 : 0), temp: 12 };
    });
    const a = estimateActual(st, W);
    expect(a.flags).toContain('depth-assisted');
    expect(a.inchesAtRatio).toBeGreaterThanOrEqual(3.5);
    expect(a.inchesAtRatio).toBeLessThanOrEqual(4);
    expect(a.depthGrossIn).toBeGreaterThanOrEqual(3);
  });

  it('caps depth-based inches at the driest plausible ratio', () => {
    // Water gauges saw 0.1" but the depth sensor claims +10": cannot exceed 0.1 × 20 = 2".
    const st = station((i) => {
      const k = Math.min(8, Math.max(0, i - 4));
      return { swe: 20 + (k >= 6 ? 0.1 : 0), depth: 30 + k * 1.25, prec: 40 + (k >= 6 ? 0.1 : 0), temp: 12 };
    });
    const a = estimateActual(st, W);
    expect(a.inchesAtRatio).toBeLessThanOrEqual(2);
  });

  it('ignores a depth gain the water gauges never confirmed (wind drift, sensor noise)', () => {
    const st = station((i) => {
      const k = Math.min(8, Math.max(0, i - 4));
      return { swe: 20, depth: 30 + k * 0.6, prec: 40, temp: 12 };
    });
    const a = estimateActual(st, W);
    expect(a.flags).not.toContain('depth-assisted');
    expect(a.inchesAtRatio).toBe(0);
  });

  it('does not count depth gained while it was above freezing', () => {
    const st = station((i) => {
      const k = Math.min(8, Math.max(0, i - 4));
      return { swe: 20 + (k >= 4 ? 0.1 : 0), depth: 30 + k * 0.5, prec: 40 + (k >= 4 ? 0.1 : 0), temp: 40 };
    });
    const a = estimateActual(st, W);
    expect(a.flags).not.toContain('depth-assisted');
  });
});
