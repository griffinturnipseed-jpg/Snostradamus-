import { BASE_CAPS } from '../config';
import { StarRating, Verdict } from '../types';

/**
 * Star ratings. Transparent on purpose: every rating returns the factors that moved it, so the site can
 * say *why* (and so Griffin's journal can tell us which factor we're getting wrong).
 *
 * Inputs describe one ski morning at one resort (mid-mountain for snow/temp, top for wind).
 */
export interface DayInputs {
  /** Snow (liquid → inches at ratio) in the 24 h to 7 am. */
  snow24In: number;
  /** Snow in the 48 h to 7 am. */
  snow48In: number;
  /** Snow expected during ski hours (8 am–3 pm). */
  duringIn: number;
  /** Overnight min temp at mid (°F). */
  overnightMinF: number | null;
  /** Max temp during the new-snow window at mid (°F). */
  stormMaxF: number | null;
  /** Rain (precip above freezing threshold) in the 24 h window, liquid inches. */
  rainIn: number;
  /** Morning (8–12) temp at the top, °F. */
  topTempF: number | null;
  /** Max gust at the top 8–12, mph. */
  topGustMph: number | null;
  /** Mean cloud cover 8–12, %. */
  cloudPct: number | null;
  /** Latest observed base depth (SNOTEL), inches; null if unknown. */
  baseDepthIn: number | null;
}

/** Piecewise-linear interpolation through (x, y) points sorted by x; clamps at the ends. */
export function interp(x: number, pts: [number, number][]): number {
  if (x <= pts[0]![0]) return pts[0]![1];
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i]!;
    const [x0, y0] = pts[i - 1]!;
    if (x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  }
  return pts[pts.length - 1]![1];
}

const toStars = (score: number) => Math.round((Math.max(0, Math.min(100, score)) / 20) * 2) / 2;
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** Early-season cap: thin base ⇒ limited terrain ⇒ can't be a 5-star day. */
export function baseCap(depthIn: number | null): { cap: number; note?: string } {
  if (depthIn === null) return { cap: 100 };
  for (const c of BASE_CAPS) {
    if (depthIn < c.belowIn) return { cap: c.maxScore, note: `thin base (${Math.round(depthIn)}" at mid-mountain)` };
  }
  return { cap: 100 };
}

export function powderRating(d: DayInputs, calibrationOffset = 0): StarRating {
  const factors: string[] = [];
  // Effective new snow: fresh 24 h, a share of the previous day (still soft if cold), half of what falls while skiing.
  const prevDay = Math.max(0, d.snow48In - d.snow24In);
  const eff = d.snow24In + 0.35 * prevDay + 0.5 * d.duringIn;
  let score = interp(eff, [
    [0, 0],
    [1, 14],
    [2, 35],
    [4, 60],
    [6, 80],
    [8, 92],
    [12, 100],
  ]);
  if (d.snow24In >= 1) factors.push(`${fmt(d.snow24In)}" new in 24 h`);
  else if (eff < 1) factors.push('little to no new snow');
  if (prevDay >= 3) factors.push(`${fmt(prevDay)}" the day before`);
  if (d.duringIn >= 1) factors.push(`${fmt(d.duringIn)}" more falling on snow hours`);

  // Snow quality from temperature during the storm window (cold = light density).
  const tq = d.stormMaxF ?? d.overnightMinF;
  if (tq !== null && eff >= 1) {
    const mult = interp(tq, [
      [5, 1],
      [15, 1],
      [25, 0.93],
      [30, 0.82],
      [34, 0.62],
      [38, 0.3],
    ]);
    score *= mult;
    if (mult >= 0.97) factors.push('cold, light density');
    else if (mult < 0.8) factors.push(`heavy snow (storm temps near ${Math.round(tq)}°F)`);
  }

  // Rain on the new snow wrecks it.
  if (d.rainIn > 0.04) {
    score *= d.rainIn > 0.15 ? 0.4 : 0.7;
    factors.push('rain mixed in at mid-mountain');
  }

  // Wind: upper-mountain gusts hold lifts and scour/loads snow.
  if (d.topGustMph !== null && eff >= 1) {
    const wm = interp(d.topGustMph, [
      [15, 1],
      [25, 0.94],
      [35, 0.82],
      [45, 0.62],
      [60, 0.4],
    ]);
    score *= wm;
    if (wm < 0.85) factors.push(`windy up top (gusts ${Math.round(d.topGustMph)} mph)`);
  }

  const { cap, note } = baseCap(d.baseDepthIn);
  if (score > cap) {
    score = cap;
    if (note) factors.push(`capped: ${note}`);
  }
  score = clamp(score + calibrationOffset * 20, 0, 100);
  return { stars: toStars(score), score: Math.round(score), factors };
}

export function groomerRating(d: DayInputs, calibrationOffset = 0): StarRating {
  const factors: string[] = [];
  const t = d.overnightMinF;
  // Firm, cold overnight temps set corduroy and keep it.
  let score = 55;
  if (t !== null) {
    score = interp(t, [
      [-10, 40],
      [0, 55],
      [10, 78],
      [18, 92],
      [26, 96],
      [30, 80],
      [33, 58],
      [36, 38],
      [42, 20],
    ]);
    if (t >= 10 && t <= 30) factors.push(`good overnight freeze (${Math.round(t)}°F)`);
    else if (t < 0) factors.push(`very cold (${Math.round(t)}°F) — slow, squeaky snow`);
    else if (t > 33) factors.push('no real overnight freeze — soft/sticky');
  }

  // A little fresh snow on a groomed base is the dream; a lot means grooming can't keep up / flat light.
  const fresh = d.snow24In + 0.5 * d.duringIn;
  if (fresh >= 1 && fresh <= 6) {
    score += interp(fresh, [
      [1, 3],
      [3, 8],
      [6, 10],
    ]);
    factors.push(`${fmt(d.snow24In)}" fresh on top of grooming`);
  } else if (fresh > 6) {
    score -= interp(fresh, [
      [6, 0],
      [12, 14],
    ]);
    factors.push('heavy snowfall — grooming may lag, soft chop on cut-up runs');
  }
  if (d.duringIn >= 2) {
    score -= 6;
    factors.push('snowing hard during the day (flat light)');
  }

  // Thaw / rain-crust risk.
  if (d.rainIn > 0.04 || (d.stormMaxF !== null && d.stormMaxF > 38)) {
    score -= 25;
    factors.push('thaw or rain risk — refreeze crust possible');
  }

  // Sun and wind.
  if (d.cloudPct !== null && d.cloudPct <= 30 && d.duringIn < 0.5) {
    score += 4;
    factors.push('mostly sunny');
  }
  if (d.topGustMph !== null && d.topGustMph > 35) {
    score *= interp(d.topGustMph, [
      [35, 0.92],
      [55, 0.75],
    ]);
    factors.push(`gusty up top (${Math.round(d.topGustMph)} mph)`);
  }

  const { cap, note } = baseCap(d.baseDepthIn);
  if (score > cap) {
    score = cap;
    if (note) factors.push(`capped: ${note}`);
  }
  score = clamp(score + calibrationOffset * 20, 0, 100);
  return { stars: toStars(score), score: Math.round(score), factors };
}

const fmt = (x: number) => (x >= 10 ? String(Math.round(x)) : String(Math.round(x * 10) / 10));

// ---------------------------------------------------------------------------
// Confidence and verdict
// ---------------------------------------------------------------------------

/** Base confidence by lead time (days from today to ski morning). */
export function leadConfidence(leadDays: number): number {
  return interp(leadDays, [
    [0, 0.92],
    [1, 0.88],
    [2, 0.78],
    [3, 0.68],
    [4, 0.58],
    [5, 0.5],
    [7, 0.38],
    [10, 0.28],
  ]);
}

/**
 * Agreement among models on 24 h liquid (inches). Everyone agreeing it's dry is high agreement; a wide
 * min–max spread relative to the mean is low agreement.
 */
export function modelAgreement(liquidByModel: number[]): number {
  if (liquidByModel.length < 2) return 0.6; // can't measure spread with one model
  const hi = Math.max(...liquidByModel);
  const lo = Math.min(...liquidByModel);
  if (hi < 0.05) return 1;
  const spread = hi - lo;
  return clamp(1 - spread / (hi + 0.15), 0.15, 1);
}

export function confidence(leadDays: number, agreement: number, modelCount: number): number {
  const c = leadConfidence(leadDays) * (0.55 + 0.45 * agreement);
  // Fewer models than we'd like → pull toward uncertainty.
  const penalty = modelCount >= 3 ? 1 : modelCount === 2 ? 0.92 : 0.8;
  return Math.round(clamp(c * penalty, 0.05, 0.98) * 100) / 100;
}

export const confidenceLabel = (c: number): 'high' | 'medium' | 'low' => (c >= 0.7 ? 'high' : c >= 0.45 ? 'medium' : 'low');

/** go / maybe / wait for skipping work. Driven by the better of the two ratings and our confidence. */
export function verdict(best: number, conf: number): Verdict {
  if (best >= 4 && conf >= 0.55) return 'go';
  if (best >= 4 || (best >= 3 && conf >= 0.4)) return 'maybe';
  return 'wait';
}

