import { RATING_LOCATION, RESORTS, ResortId, SNOW, STATIONS, locationById, stationByTriplet } from '../config';
import { HOUR_MS, addDays, denverDate } from '../time';
import { ActualSnow, Point, StationSeries } from '../types';
import { estimateActual, latest, valueAt } from './actuals';
import { DayActuals } from './verify';
import { skiWindows } from './windows';
import { Store } from '../store/store';
import { mergeStation } from '../sources/snotel';

export type StationMap = Map<string, StationSeries>; // keyed by station id (e.g. 'vail-mtn')

const KEEP_DAYS = 21;

/**
 * Compact on-disk form. Firestore forbids nested arrays, so each element is a map of two parallel arrays.
 */
interface PackedSeries {
  t: number[];
  v: (number | null)[];
}
interface StoredStation {
  id: string;
  triplet: string;
  updatedAt: number;
  swe: PackedSeries;
  depth: PackedSeries;
  prec: PackedSeries;
  temp: PackedSeries;
}

const pack = (ps: Point[]): PackedSeries => ({ t: ps.map((p) => p.t), v: ps.map((p) => p.v) });
const unpack = (ps: PackedSeries): Point[] => ps.t.map((t, i) => ({ t, v: ps.v[i] ?? null }));

export async function loadStations(store: Store): Promise<StationMap> {
  const out: StationMap = new Map();
  for (const s of STATIONS) {
    const d = await store.get<StoredStation>('obs', s.id);
    if (d) out.set(s.id, { triplet: d.triplet, swe: unpack(d.swe), depth: unpack(d.depth), prec: unpack(d.prec), temp: unpack(d.temp) });
  }
  return out;
}

/** Merge fresh SNOTEL pulls into the rolling store, trim, persist, and archive recent local days. */
export async function saveStations(store: Store, fresh: Map<string, StationSeries>, existing: StationMap, now: number): Promise<StationMap> {
  const merged: StationMap = new Map(existing);
  const cutoff = now - KEEP_DAYS * 24 * HOUR_MS;
  for (const s of STATIONS) {
    const f = fresh.get(s.triplet);
    if (!f) continue;
    const m = mergeStation(existing.get(s.id), f);
    const trim = (ps: Point[]) => ps.filter((p) => p.t >= cutoff);
    const trimmed: StationSeries = { triplet: s.triplet, swe: trim(m.swe), depth: trim(m.depth), prec: trim(m.prec), temp: trim(m.temp) };
    merged.set(s.id, trimmed);
    const doc: StoredStation = { id: s.id, triplet: s.triplet, updatedAt: now, swe: pack(trimmed.swe), depth: pack(trimmed.depth), prec: pack(trimmed.prec), temp: pack(trimmed.temp) };
    await store.set('obs', s.id, doc);
    // Raw archive: one doc per station per local day, last 3 days (idempotent overwrite).
    for (let back = 0; back < 3; back++) {
      const date = addDays(denverDate(now), -back);
      const inDay = (ps: Point[]) => pack(ps.filter((p) => denverDate(p.t) === date));
      await store.set('obsArchive', `${s.id}__${date}`, { id: s.id, date, swe: inDay(trimmed.swe), depth: inDay(trimmed.depth), prec: inDay(trimmed.prec), temp: inDay(trimmed.temp) });
    }
  }
  return merged;
}

export interface NowObs {
  stationId: string;
  name: string;
  elevFt: number;
  asOf: number | null;
  tempF: number | null;
  depthIn: number | null;
  sweIn: number | null;
  /** Change in snow depth over the last 24 h (net, includes settling), inches. */
  depthChange24In: number | null;
  /** Last-24h temperature range. */
  tempMin24F: number | null;
  tempMax24F: number | null;
}

export function nowObservations(stations: StationMap, now: number): NowObs[] {
  return STATIONS.map((s) => {
    const st = stations.get(s.id);
    const t = st ? latest(st.temp) : null;
    const d = st ? latest(st.depth) : null;
    const w = st ? latest(st.swe) : null;
    let depthChange: number | null = null;
    let tmin: number | null = null;
    let tmax: number | null = null;
    if (st) {
      const prev = valueAt(st.depth, now - 24 * HOUR_MS, 4);
      if (d && prev !== null) depthChange = Math.round((d.v - prev) * 10) / 10;
      const temps = st.temp.filter((p) => p.v !== null && p.t >= now - 24 * HOUR_MS).map((p) => p.v as number);
      if (temps.length) {
        tmin = Math.min(...temps);
        tmax = Math.max(...temps);
      }
    }
    return {
      stationId: s.id,
      name: s.name,
      elevFt: s.elevFt,
      asOf: [t?.t, d?.t, w?.t].filter((x): x is number => x !== undefined).sort((a, b) => b - a)[0] ?? null,
      tempF: t?.v ?? null,
      depthIn: d?.v ?? null,
      sweIn: w?.v ?? null,
      depthChange24In: depthChange,
      tempMin24F: tmin,
      tempMax24F: tmax,
    };
  });
}

/** Latest SNOTEL base depth at the rating (mid) station for each resort. */
export function baseDepthByResort(stations: StationMap): Partial<Record<ResortId, number | null>> {
  const out: Partial<Record<ResortId, number | null>> = {};
  for (const r of RESORTS) {
    const triplet = locationById(RATING_LOCATION[r.id].mid).station;
    const sid = triplet ? stationByTriplet(triplet)?.id : undefined;
    const st = sid ? stations.get(sid) : undefined;
    out[r.id] = st ? (latest(st.depth)?.v ?? null) : null;
  }
  return out;
}

/** Actuals for ski morning `date`, clipped to `now` if the window is still open. */
export function computeDayActuals(stations: StationMap, date: string, now: number, ratio: number = SNOW.defaultRatio): DayActuals {
  const w = skiWindows(date);
  const end24 = Math.min(w.new24.end, now);
  const start48 = w.new48.start;
  const out: DayActuals = { date, computedAt: now, stations: {}, byResort: {}, final: now >= w.new24.end + 6 * HOUR_MS };
  const est24: Record<string, ActualSnow> = {};
  const liquid48: Record<string, number> = {};
  for (const s of STATIONS) {
    const st = stations.get(s.id);
    if (!st) continue;
    const a = estimateActual(st, { start: w.new24.start, end: end24 }, { ratio, tempRatio: true });
    est24[s.id] = a;
    out.stations[s.id] = a;
    liquid48[s.id] = estimateActual(st, { start: start48, end: end24 }, { ratio, tempRatio: true }).liquidIn;
  }
  for (const r of RESORTS) {
    const triplet = locationById(RATING_LOCATION[r.id].mid).station;
    const sid = triplet ? stationByTriplet(triplet)?.id : undefined;
    const a = sid ? est24[sid] : undefined;
    if (!sid || !a) continue;
    out.byResort[r.id] = {
      stationId: sid,
      liquidIn: a.liquidIn,
      inches: a.inchesAtRatio,
      range: a.range,
      observedRatio: a.observedRatio,
      usable: a.coverage >= 0.75 && !a.flags.includes('no-data'),
      liquid48In: liquid48[sid] ?? a.liquidIn,
      detail: { sweNetIn: a.sweNetIn, precGrossIn: a.precGrossIn, depthGrossIn: a.depthGrossIn, coverage: a.coverage, flags: a.flags },
    };
  }
  return out;
}
