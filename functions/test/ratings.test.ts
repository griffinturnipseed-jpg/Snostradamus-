import { describe, expect, it } from 'vitest';
import { DayInputs, confidence, groomerRating, leadConfidence, modelAgreement, powderRating, verdict, interp } from '../src/domain/ratings';

const base: DayInputs = {
  snow24In: 0,
  snow48In: 0,
  duringIn: 0,
  overnightMinF: 22,
  stormMaxF: 24,
  rainIn: 0,
  topTempF: 15,
  topGustMph: 12,
  cloudPct: 20,
  baseDepthIn: 60,
};

describe('powder rating', () => {
  it('cold 8" storm with light wind is a 4.5–5 star day', () => {
    const r = powderRating({ ...base, snow24In: 8, snow48In: 8, stormMaxF: 14, overnightMinF: 8, topGustMph: 14 });
    expect(r.stars).toBeGreaterThanOrEqual(4.5);
    expect(r.factors.join(' ')).toMatch(/new in 24 h/);
    expect(r.factors.join(' ')).toMatch(/light density/);
  });

  it('no new snow is ≤ 0.5 stars', () => {
    expect(powderRating(base).stars).toBeLessThanOrEqual(0.5);
  });

  it('wind and warm temps both pull the same snowfall down', () => {
    const calm = powderRating({ ...base, snow24In: 6, snow48In: 6, stormMaxF: 14 });
    const windy = powderRating({ ...base, snow24In: 6, snow48In: 6, stormMaxF: 14, topGustMph: 50 });
    const heavy = powderRating({ ...base, snow24In: 6, snow48In: 6, stormMaxF: 33 });
    expect(windy.score).toBeLessThan(calm.score - 15);
    expect(heavy.score).toBeLessThan(calm.score - 15);
    expect(windy.factors.join(' ')).toMatch(/windy/);
    expect(heavy.factors.join(' ')).toMatch(/heavy/);
  });

  it('"3 inches at 20°F" beats "3 inches at -10°F and windy"', () => {
    const mild = powderRating({ ...base, snow24In: 3, snow48In: 3, stormMaxF: 20, topGustMph: 10 });
    const brutal = powderRating({ ...base, snow24In: 3, snow48In: 3, stormMaxF: -10, overnightMinF: -14, topGustMph: 45 });
    expect(mild.score).toBeGreaterThan(brutal.score);
  });

  it('rain on the snow wrecks it', () => {
    const r = powderRating({ ...base, snow24In: 6, snow48In: 6, rainIn: 0.3, stormMaxF: 36 });
    expect(r.stars).toBeLessThanOrEqual(1.5);
  });

  it('thin early-season base caps the rating', () => {
    const thin = powderRating({ ...base, snow24In: 12, snow48In: 12, stormMaxF: 12, baseDepthIn: 9 });
    const mid = powderRating({ ...base, snow24In: 12, snow48In: 12, stormMaxF: 12, baseDepthIn: 20 });
    expect(thin.stars).toBeLessThanOrEqual(2);
    expect(mid.stars).toBeLessThanOrEqual(3.5);
    expect(thin.factors.join(' ')).toMatch(/capped: thin base/);
  });

  it('day-two snow on a cold base still counts, less than fresh', () => {
    const fresh = powderRating({ ...base, snow24In: 6, snow48In: 6, stormMaxF: 15 });
    const dayTwo = powderRating({ ...base, snow24In: 0, snow48In: 6, stormMaxF: 15 });
    expect(dayTwo.score).toBeLessThan(fresh.score);
    expect(dayTwo.score).toBeGreaterThan(0);
  });

  it('is bounded and stars are half-steps', () => {
    for (const s of [0, 1, 2.5, 5, 9, 20, 40]) {
      const r = powderRating({ ...base, snow24In: s, snow48In: s });
      expect(r.score).toBeGreaterThanOrEqual(0);
      expect(r.score).toBeLessThanOrEqual(100);
      expect(r.stars * 2).toBe(Math.round(r.stars * 2));
    }
  });

  it('applies calibration offsets in star units', () => {
    const a = powderRating({ ...base, snow24In: 4, snow48In: 4 });
    const b = powderRating({ ...base, snow24In: 4, snow48In: 4 }, 0.5);
    expect(b.score - a.score).toBe(10);
  });
});

describe('groomer rating', () => {
  it('sunny, firm, light dusting on top is a 4.5+ day', () => {
    const r = groomerRating({ ...base, snow24In: 3, snow48In: 3, overnightMinF: 20, cloudPct: 10 });
    expect(r.stars).toBeGreaterThanOrEqual(4.5);
  });

  it('a big storm day is better for powder than groomers', () => {
    const d = { ...base, snow24In: 14, snow48In: 14, stormMaxF: 12, overnightMinF: 8, duringIn: 3 };
    expect(powderRating(d).stars).toBeGreaterThan(groomerRating(d).stars);
  });

  it('no overnight freeze or rain tanks groomers', () => {
    expect(groomerRating({ ...base, overnightMinF: 38, stormMaxF: 42, rainIn: 0.1 }).stars).toBeLessThanOrEqual(1);
  });

  it('deep cold is only OK, not great', () => {
    const cold = groomerRating({ ...base, overnightMinF: -12 });
    const nice = groomerRating({ ...base, overnightMinF: 20 });
    expect(cold.score).toBeLessThan(nice.score);
  });

  it('thin base caps groomers too', () => {
    expect(groomerRating({ ...base, baseDepthIn: 8 }).stars).toBeLessThanOrEqual(2);
  });
});

describe('confidence and verdict', () => {
  it('confidence declines with lead time', () => {
    expect(leadConfidence(1)).toBeGreaterThan(leadConfidence(4));
    expect(leadConfidence(4)).toBeGreaterThan(leadConfidence(9));
  });

  it('agreement: all-dry is perfect, wide spread is poor, single model is moderate', () => {
    expect(modelAgreement([0, 0.01, 0])).toBe(1);
    expect(modelAgreement([0.1, 0.9])).toBeLessThan(0.4);
    expect(modelAgreement([0.5, 0.52, 0.48])).toBeGreaterThan(0.85);
    expect(modelAgreement([0.5])).toBe(0.6);
  });

  it('too few models lowers confidence', () => {
    expect(confidence(1, 1, 1)).toBeLessThan(confidence(1, 1, 4));
  });

  it('verdict thresholds', () => {
    expect(verdict(4.5, 0.8)).toBe('go');
    expect(verdict(4.5, 0.3)).toBe('maybe');
    expect(verdict(3, 0.6)).toBe('maybe');
    expect(verdict(3, 0.2)).toBe('wait');
    expect(verdict(2, 0.9)).toBe('wait');
  });

  it('interp clamps and interpolates', () => {
    const pts: [number, number][] = [
      [0, 0],
      [10, 100],
    ];
    expect(interp(-5, pts)).toBe(0);
    expect(interp(5, pts)).toBe(50);
    expect(interp(99, pts)).toBe(100);
  });
});
