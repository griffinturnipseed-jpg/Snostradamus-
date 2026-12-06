import { SNOW } from '../config';
import { HOUR_MS } from '../time';
import { ActualSnow, Point, StationSeries, Window } from '../types';
import { stormRatio } from './snowratio';

/**
 * Observed snowfall from SNOTEL.
 *
 * Philosophy: the *measurement* is liquid water added as snow. Inches are derived from liquid with a
 * ratio (10:1 default). We also report a depth-based estimate and the observed ratio so the display can
 * show an honest range — SNOTEL depth sensors are noisy and settle, so depth alone over/under-reports.
 */

/** Value at the last observation at or before `t` (within `tolHours`). */
export function valueAt(series: Point[], t: number, tolHours = 3): number | null {
  let best: Point | null = null;
  for (const p of series) {
    if (p.t > t) break;
    if (p.v !== null) best = p;
  }
  if (!best || t - best.t > tolHours * HOUR_MS) return null;
  return best.v;
}

/** Points with a non-null value inside [start, end]. */
const inWindow = (series: Point[], w: Window, inclusiveEnd = true) =>
  series.filter((p) => p.v !== null && p.t >= w.start && (inclusiveEnd ? p.t <= w.end : p.t < w.end));

/** Temperature at time t from a station temp series (nearest earlier hour, ≤ 3 h old). */
const tempAt = (temps: Point[], t: number) => valueAt(temps, t, 3);

/**
 * Accumulated increase of a noisy accumulation series (SWE pillow, precip gauge) over a window, counting
 * only hours cold enough to be snow.
 *
 * Summing every positive hourly step would turn sensor jitter into snowfall (±0.1" flip-flops add up to
 * inches over a day). Instead we "ratchet": a rise only counts once it clears `deadband` above the last
 * accepted level, and a drop of more than the deadband lowers the reference without counting. One-hour
 * spikes (> `spikeIn` per hour) that revert are ignored; ones that persist are treated as level shifts.
 * Returns null when there is too little data.
 */
export function grossIncrease(
  series: Point[],
  temps: Point[],
  w: Window,
  deadband = 0,
  spikeIn: number = SNOW.spikeLiquidIn,
): number | null {
  const pts = inWindow(series, { start: w.start - HOUR_MS, end: w.end });
  if (pts.length < 2) return null;
  const EPS = 1e-6;
  let total = 0;
  let ref = pts[0]!.v as number;
  let prevT = pts[0]!.t;
  let pendingSpike = false;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]!;
    const v = p.v as number;
    const gapH = (p.t - prevT) / HOUR_MS;
    prevT = p.t;
    if (gapH > 3) {
      // Don't bridge data gaps: restart from here.
      ref = v;
      pendingSpike = false;
      continue;
    }
    if (Math.abs(v - ref) > spikeIn * Math.max(1, gapH)) {
      if (pendingSpike) {
        ref = v; // persisted: a real level shift (re-zero / sensor swap), not snowfall
        pendingSpike = false;
      } else {
        pendingSpike = true; // wait one more reading to see if it reverts
      }
      continue;
    }
    pendingSpike = false;
    if (v >= ref + Math.max(deadband, EPS) - EPS) {
      if (p.t > w.start) {
        const tf = tempAt(temps, p.t);
        if (tf === null || tf <= SNOW.ptypeMaxF) total += v - ref;
      }
      ref = v;
    } else if (v < ref - deadband - EPS) {
      ref = v;
    }
  }
  return round2(total);
}

const round2 = (x: number) => Math.round(x * 100) / 100;
const round1 = (x: number) => Math.round(x * 10) / 10;

export interface ActualOptions {
  ratio?: number;
  /** Derive the display ratio from the station's own cold-hour temperatures instead of using `ratio` flat. */
  tempRatio?: boolean;
}

/** Estimate observed snowfall for `w` at one station. */
export function estimateActual(st: StationSeries, w: Window, opts: ActualOptions = {}): ActualSnow {
  const baseRatio = opts.ratio ?? SNOW.defaultRatio;
  const flags: string[] = [];

  const sweStart = valueAt(st.swe, w.start);
  const sweEnd = valueAt(st.swe, w.end);
  const depthStart = valueAt(st.depth, w.start);
  const depthEnd = valueAt(st.depth, w.end);
  const sweNet = sweStart !== null && sweEnd !== null ? round2(sweEnd - sweStart) : null;
  const depthDelta = depthStart !== null && depthEnd !== null ? round1(depthEnd - depthStart) : null;
  const temps = inWindow(st.temp, w).map((p) => p.v as number);
  const tMin = temps.length ? Math.min(...temps) : null;
  const tMax = temps.length ? Math.max(...temps) : null;
  const coldTemps = temps.filter((t) => t <= SNOW.ptypeMaxF);
  const ratio = opts.tempRatio && coldTemps.length ? stormRatio([coldTemps.reduce((a, b) => a + b, 0) / coldTemps.length], baseRatio) : baseRatio;
  let sweGross = grossIncrease(st.swe, st.temp, w, SNOW.sweDeadbandIn);
  const precGross = grossIncrease(st.prec, st.temp, w, 0);
  const depthGross = grossIncrease(st.depth, st.temp, w, SNOW.depthDeadbandIn, SNOW.depthSpikeIn);
  // The ratchet can leave up to one deadband of a slow rise uncounted at the end. When every hour was
  // cold (no rain absorbed into the pack), the net SWE change is an unbiased floor — use the larger.
  if (sweGross !== null && sweNet !== null && sweNet > sweGross && tMax !== null && tMax <= SNOW.ptypeMaxF) {
    sweGross = sweNet;
  }

  // Combine SWE and PREC estimates.
  const cands = [sweGross, precGross].filter((x): x is number => x !== null);
  let liquid: number;
  if (cands.length === 2) {
    const [a, b] = [sweGross as number, precGross as number];
    const hi = Math.max(a, b);
    const lo = Math.min(a, b);
    if (hi - lo <= Math.max(0.15, 0.4 * hi)) {
      liquid = (a + b) / 2;
    } else {
      // Disagreement: SWE pillow has no wind undercatch, so trust it; but note it.
      liquid = a;
      flags.push('swe-prec-disagree');
    }
  } else if (cands.length === 1) {
    liquid = cands[0]!;
    flags.push(sweGross === null ? 'swe-missing' : 'prec-missing');
  } else {
    liquid = 0;
    flags.push('no-data');
  }

  if (liquid < SNOW.noiseFloorLiquidIn && (sweNet ?? 0) < 0.1) liquid = 0;
  liquid = round2(liquid);

  // Depth assist. Light, cold snow barely moves the water gauges (they resolve 0.1") but stacks up on the
  // depth sensor. When the gauges confirm *some* water and the depth gain clearly exceeds what the water
  // alone implies, report the depth gain — capped at the driest plausible ratio so a noisy depth sensor
  // can't invent snow the gauges didn't see.
  const waterSignal = Math.max(sweNet ?? 0, sweGross ?? 0, precGross ?? 0);
  let depthInches: number | null = null;
  if (
    depthGross !== null &&
    depthGross >= SNOW.depthMinIn &&
    waterSignal >= SNOW.depthCorroborateLiquidIn &&
    depthGross > liquid * ratio * 1.25
  ) {
    const wet = round2(Math.max(liquid, waterSignal));
    const capped = round1(Math.min(depthGross, wet * SNOW.ratioBounds[1]));
    if (capped > liquid * ratio) {
      liquid = wet;
      depthInches = capped;
      flags.push('depth-assisted');
    }
  }

  // Rain-on-snow / melt flags.
  if (tMax !== null && tMax > SNOW.ptypeMaxF) flags.push('above-freezing-hours');
  if (sweNet !== null && sweNet < -0.2) flags.push('net-melt');

  // Coverage: share of hours in the window with an SWE value.
  const expected = Math.max(1, Math.round((w.end - w.start) / HOUR_MS));
  const coverage = Math.min(1, inWindow(st.swe, w, false).length / expected);
  if (coverage < 0.75) flags.push('low-coverage');

  // Observed ratio only when enough liquid fell for the sensors to resolve it.
  let observedRatio: number | null = null;
  let inchesDepthBased: number | null = null;
  if (liquid >= 0.3 && depthDelta !== null && depthDelta > 0) {
    observedRatio = round1(depthDelta / liquid);
    inchesDepthBased = depthDelta;
  }

  const inches = depthInches ?? round1(liquid * ratio);
  // Range: liquid × [lo, hi] ratio bracket, widened by depth-based estimate if available.
  let lo = liquid * Math.max(SNOW.ratioBounds[0], ratio - 3);
  let hi = liquid * Math.min(SNOW.ratioBounds[1], ratio + 5);
  if (inchesDepthBased !== null) {
    lo = Math.min(lo, inchesDepthBased);
    hi = Math.max(hi, inchesDepthBased);
  }
  if (depthInches !== null) {
    lo = Math.min(lo, depthInches * 0.75);
    hi = Math.max(hi, depthInches * 1.25);
  }

  return {
    window: w,
    liquidIn: liquid,
    sweGrossIn: sweGross,
    sweNetIn: sweNet,
    precGrossIn: precGross,
    depthDeltaIn: depthDelta,
    depthGrossIn: depthGross,
    observedRatio,
    inchesAtRatio: inches,
    ratioUsed: ratio,
    inchesDepthBased,
    range: [round1(lo), round1(hi)],
    endDepthIn: depthEnd,
    endSweIn: sweEnd,
    tempMinF: tMin,
    tempMaxF: tMax,
    coverage: round2(coverage),
    flags,
  };
}

/** Latest non-null value of a series and its timestamp. */
export function latest(series: Point[]): { t: number; v: number } | null {
  for (let i = series.length - 1; i >= 0; i--) {
    const p = series[i]!;
    if (p.v !== null) return { t: p.t, v: p.v };
  }
  return null;
}

/** Median of observed ratios; used to suggest (not auto-apply) a calibrated ratio. */
export function medianRatio(ratios: number[]): number | null {
  const xs = ratios.filter((r) => Number.isFinite(r)).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid]! : (xs[mid - 1]! + xs[mid]!) / 2;
}
