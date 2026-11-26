import { getJson, HttpOptions } from '../http';
import { parseSnotelTime, snotelDateRange } from '../time';
import { Point, StationSeries } from '../types';

/**
 * NRCS AWDB REST API (public, no key). Hourly SNOTEL: SWE, snow depth, accumulated precip, air temp.
 * Data is provisional and in fixed PST. Response shape verified live (see test fixture).
 */
const BASE = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data';
const ELEMENTS = ['WTEQ', 'SNWD', 'PREC', 'TOBS'] as const;

export function buildSnotelUrl(triplets: string[], fromMs: number, toMs: number): string {
  const { begin, end } = snotelDateRange(fromMs, toMs);
  const q = new URLSearchParams({
    stationTriplets: triplets.join(','),
    elements: ELEMENTS.join(','),
    duration: 'HOURLY',
    beginDate: begin,
    endDate: end,
  });
  return `${BASE}?${q.toString()}`;
}

interface RawStation {
  stationTriplet: string;
  data?: {
    stationElement?: { elementCode?: string; ordinal?: number };
    values?: { date: string; value?: number | null }[];
  }[];
}

const KEY: Record<string, keyof Omit<StationSeries, 'triplet'>> = {
  WTEQ: 'swe',
  SNWD: 'depth',
  PREC: 'prec',
  TOBS: 'temp',
};

export function parseSnotel(json: unknown): Map<string, StationSeries> {
  if (!Array.isArray(json)) throw new Error('SNOTEL: expected array response');
  const out = new Map<string, StationSeries>();
  for (const st of json as RawStation[]) {
    if (!st.stationTriplet) continue;
    const series: StationSeries = { triplet: st.stationTriplet, swe: [], depth: [], prec: [], temp: [] };
    for (const el of st.data ?? []) {
      const code = el.stationElement?.elementCode;
      const key = code ? KEY[code] : undefined;
      if (!key) continue;
      if ((el.stationElement?.ordinal ?? 1) !== 1) continue; // ignore secondary sensors
      const pts: Point[] = (el.values ?? []).map((v) => ({
        t: parseSnotelTime(v.date),
        v: typeof v.value === 'number' && Number.isFinite(v.value) ? v.value : null,
      }));
      series[key] = pts.sort((a, b) => a.t - b.t);
    }
    out.set(st.stationTriplet, series);
  }
  return out;
}

export async function fetchSnotel(
  triplets: string[],
  fromMs: number,
  toMs: number,
  http: HttpOptions = {},
): Promise<Map<string, StationSeries>> {
  return parseSnotel(await getJson(buildSnotelUrl(triplets, fromMs, toMs), http));
}

/** Merge new points into an existing series (new wins on identical timestamps). */
export function mergePoints(existing: Point[], incoming: Point[]): Point[] {
  const m = new Map<number, Point>();
  for (const p of existing) m.set(p.t, p);
  for (const p of incoming) if (p.v !== null || !m.has(p.t)) m.set(p.t, p);
  return [...m.values()].sort((a, b) => a.t - b.t);
}

export function mergeStation(a: StationSeries | undefined, b: StationSeries): StationSeries {
  if (!a) return b;
  return {
    triplet: b.triplet,
    swe: mergePoints(a.swe, b.swe),
    depth: mergePoints(a.depth, b.depth),
    prec: mergePoints(a.prec, b.prec),
    temp: mergePoints(a.temp, b.temp),
  };
}
