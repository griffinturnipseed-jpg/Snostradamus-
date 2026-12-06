import { RATING_LOCATION, RESORTS, ResortId, locationById, stationByTriplet } from '../config';
import { HOUR_MS } from '../time';
import { latest, estimateActual } from './actuals';
import { StationMap } from './observations';
import { skiWindows } from './windows';

/**
 * "Storm in progress" correction.
 *
 * When a ski morning's 24 h window is already underway (the 12:45 pm and 6:45 pm runs look at tomorrow's
 * window, which opened at 7 am today), the station has already told us how much fell so far. Model errors
 * within one storm tend to persist, so if they ran 40% low on the snow already measured, the rest of that
 * storm is probably under-forecast too. We scale only the *remaining* snow, shrunk toward 1 when little has
 * fallen yet, and never touch what the station actually measured.
 */

export interface PartialObs {
  /** Liquid inches the station measured from the window start until `until`. */
  liquidIn: number;
  until: number;
}
export type PartialByDate = Record<string, Partial<Record<ResortId, PartialObs>>>;

/** Storms smaller than this (liquid in) are noise-level; leave the forecast alone. */
const MIN_STORM_IN = 0.25;
const MIN_ELAPSED_HOURS = 3;
const FACTOR_RANGE: [number, number] = [0.5, 2];

/** Multiplier for the remaining forecast snow, or null when there's too little storm to learn from. */
export function stormFactor(observedIn: number, modeledIn: number): number | null {
  if (Math.max(observedIn, modeledIn) < MIN_STORM_IN) return null;
  const raw = Math.max(FACTOR_RANGE[0], Math.min(FACTOR_RANGE[1], (observedIn + 0.05) / (modeledIn + 0.05)));
  const weight = modeledIn / (modeledIn + 0.3);
  return Math.round((1 + (raw - 1) * weight) * 100) / 100;
}

/** Station-measured liquid so far in `date`'s 24 h window, for each resort whose window is open now. */
export function partialObservations(stations: StationMap, date: string, now: number): Partial<Record<ResortId, PartialObs>> {
  const w = skiWindows(date).new24;
  const out: Partial<Record<ResortId, PartialObs>> = {};
  if (now <= w.start || now >= w.end) return out;
  for (const r of RESORTS) {
    const triplet = locationById(RATING_LOCATION[r.id].mid).station;
    const sid = triplet ? stationByTriplet(triplet)?.id : undefined;
    const st = sid ? stations.get(sid) : undefined;
    if (!st) continue;
    // Stop where the station's data stops (SNOTEL lags), so models and station cover the same hours.
    const seen = latest(st.swe)?.t;
    if (seen === undefined) continue;
    const until = Math.floor(Math.min(seen, now) / HOUR_MS) * HOUR_MS;
    if (until - w.start < MIN_ELAPSED_HOURS * HOUR_MS) continue;
    const a = estimateActual(st, { start: w.start, end: until });
    if (a.coverage < 0.75 || a.flags.includes('no-data')) continue;
    out[r.id] = { liquidIn: a.liquidIn, until };
  }
  return out;
}
