import { SNOW } from '../config';

/**
 * Snow-to-liquid ratio from storm temperature. Cold air makes light, dry snow (high ratio); near-freezing
 * air makes heavy, wet snow (low ratio). The flat 10:1 we used before understated cold-smoke Colorado storms.
 * Anchored so ~28°F gives the configured default (10:1); the curve is deliberately gentle and bounded.
 */
const KNOTS: [tempF: number, ratio: number][] = [
  [34, 7],
  [31, 8.5],
  [28, 10],
  [24, 12.5],
  [20, 15],
  [15, 17],
  [5, 19],
];

export function ratioForTemp(tF: number): number {
  const first = KNOTS[0]!;
  if (tF >= first[0]) return first[1];
  for (let i = 1; i < KNOTS.length; i++) {
    const [t1, r1] = KNOTS[i - 1]!;
    const [t2, r2] = KNOTS[i]!;
    if (tF >= t2) return r2 + ((tF - t2) / (t1 - t2)) * (r1 - r2);
  }
  return KNOTS[KNOTS.length - 1]![1];
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Ratio for a storm from the temperatures it fell at (one per model / hour). `base` is the configured
 * ratio: if you've tuned it away from the default, the whole curve scales with it. Falls back to `base`
 * when there is no temperature to go on.
 */
export function stormRatio(temps: (number | null | undefined)[], base: number = SNOW.defaultRatio): number {
  const xs = temps.filter((t): t is number => typeof t === 'number' && Number.isFinite(t));
  if (xs.length === 0) return base;
  const [lo, hi] = SNOW.ratioBounds;
  return Math.max(lo, Math.min(hi, ratioForTemp(median(xs)) * (base / SNOW.defaultRatio)));
}
