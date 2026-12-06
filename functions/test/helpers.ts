import { DateTime } from 'luxon';
import { FetchLike } from '../src/http';
import { LocationDef } from '../src/config';
import { HOUR_MS } from '../src/time';

/** 2026-11-26 05:30 MST (= 12:30Z) — the morning pull. */
export const NOW_MORNING = Date.UTC(2026, 10, 26, 12, 30);
/** 2026-11-26 18:45 MST (= 2026-11-27 01:45Z) — the evening pull. */
export const NOW_EVENING = Date.UTC(2026, 10, 27, 1, 45);

export const utc = (y: number, mo: number, d: number, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);

// -------------------------------------------------------------------------------------------------
// SNOTEL fixture in the verified AWDB response shape
// -------------------------------------------------------------------------------------------------

export interface SnotelHour {
  t: number; // epoch ms
  swe?: number | null;
  depth?: number | null;
  prec?: number | null;
  temp?: number | null;
}

const stationTime = (ms: number) => DateTime.fromMillis(ms, { zone: 'UTC-8' }).toFormat('yyyy-MM-dd HH:mm');

export function snotelJson(stations: Record<string, SnotelHour[]>): unknown {
  return Object.entries(stations).map(([triplet, hours]) => ({
    stationTriplet: triplet,
    data: [
      ['WTEQ', 'swe'],
      ['SNWD', 'depth'],
      ['PREC', 'prec'],
      ['TOBS', 'temp'],
    ].map(([code, key]) => ({
      stationElement: { elementCode: code, ordinal: 1, durationName: 'HOURLY', storedUnitCode: code === 'TOBS' ? 'degF' : 'in' },
      values: hours
        .filter((h) => (h as unknown as Record<string, unknown>)[key!] !== undefined)
        .map((h) => ({ date: stationTime(h.t), value: (h as unknown as Record<string, number | null>)[key!] })),
    })),
  }));
}

/** Hourly SNOTEL series from `from` to `to` (inclusive) using a generator. */
export function snotelHours(from: number, to: number, f: (t: number, i: number) => Omit<SnotelHour, 't'>): SnotelHour[] {
  const out: SnotelHour[] = [];
  for (let t = from, i = 0; t <= to; t += HOUR_MS, i++) out.push({ t, ...f(t, i) });
  return out;
}

// -------------------------------------------------------------------------------------------------
// Open-Meteo fixture
// -------------------------------------------------------------------------------------------------

export interface OmHour {
  temp: number;
  precip: number; // mm
  wind?: number;
  gust?: number;
  cloud?: number;
}

export function omJson(
  locations: LocationDef[],
  start: number,
  n: number,
  f: (loc: LocationDef, t: number, i: number) => OmHour,
  opts: { suffixModel?: string } = {},
): unknown {
  const sfx = opts.suffixModel ? `_${opts.suffixModel}` : '';
  const one = (loc: LocationDef) => {
    const rows = Array.from({ length: n }, (_, i) => f(loc, start + i * HOUR_MS, i));
    return {
      latitude: loc.lat,
      longitude: loc.lon,
      utc_offset_seconds: 0,
      hourly: {
        time: Array.from({ length: n }, (_, i) => DateTime.fromMillis(start + i * HOUR_MS, { zone: 'utc' }).toFormat("yyyy-MM-dd'T'HH:mm")),
        [`temperature_2m${sfx}`]: rows.map((r) => r.temp),
        [`apparent_temperature${sfx}`]: rows.map((r) => r.temp - 8),
        [`precipitation${sfx}`]: rows.map((r) => r.precip),
        [`snowfall${sfx}`]: rows.map((r) => (r.temp <= 34 ? r.precip * 0.7 : 0)),
        [`wind_speed_10m${sfx}`]: rows.map((r) => r.wind ?? 8),
        [`wind_gusts_10m${sfx}`]: rows.map((r) => r.gust ?? 15),
        [`cloud_cover${sfx}`]: rows.map((r) => r.cloud ?? 50),
        [`freezing_level_height${sfx}`]: rows.map(() => 9000),
      },
    };
  };
  return locations.length === 1 ? one(locations[0]!) : locations.map(one);
}

// -------------------------------------------------------------------------------------------------
// Fetch mock
// -------------------------------------------------------------------------------------------------

export type Route = { match: (url: string) => boolean; reply: (url: string) => unknown | { status: number } };

export function mockFetch(routes: Route[]): FetchLike & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (url: string) => {
    calls.push(url);
    const r = routes.find((x) => x.match(url));
    if (!r) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    const body = r.reply(url) as { status?: number } | unknown;
    if (body && typeof body === 'object' && 'status' in body && Object.keys(body).length === 1) {
      const status = (body as { status: number }).status;
      return { ok: false, status, json: async () => ({}), text: async () => '' };
    }
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  }) as FetchLike & { calls: string[] };
  fn.calls = calls;
  return fn;
}

// -------------------------------------------------------------------------------------------------
// Scenario environment: synthetic weather + SNOTEL behind a mocked fetch
// -------------------------------------------------------------------------------------------------
import { LOCATIONS, STATIONS } from '../src/config';

export interface Storm {
  start: number;
  end: number;
  /** Model-forecast liquid, mm/h (at every model, scaled by modelFactor) */
  fcMmHr: number;
  /** SNOTEL-observed liquid, mm/h */
  obsMmHr: number;
  /** Mid-mountain temperature during the storm, °F */
  tempMid?: number;
}

const MODEL_FACTOR: Record<string, number> = { ecmwf_ifs025: 1, ecmwf_aifs025_single: 1.1, gfs_seamless: 1.3, gfs_hrrr: 0.9, icon_seamless: 1, gem_seamless: 0.8 };
const TEMP_OFFSET: Record<string, number> = { top: -8, mid: 0, base: 8, valley: 14 };

export interface EnvOptions {
  storms: Storm[];
  getNow: () => number;
  failModels?: string[];
  nwsOk?: boolean;
  snotelFail?: boolean;
  /** Extra mocked endpoints (e.g. the resort report feed). Unmatched URLs 404. */
  extraRoutes?: Route[];
}

export function makeEnv(opts: EnvOptions) {
  const midTemp = (t: number) => opts.storms.find((s) => t >= s.start && t < s.end)?.tempMid ?? 20;
  const omRoute: Route = {
    match: (u) => u.includes('api.open-meteo.com'),
    reply: (u) => {
      const q = new URL(u).searchParams;
      const model = q.get('models')!;
      if (opts.failModels?.includes(model)) return { status: 500 };
      const lats = q.get('latitude')!.split(',').map(Number);
      const locs = lats.map((lat) => LOCATIONS.find((l) => l.lat === lat)!);
      const now = opts.getNow();
      const start = Math.floor(now / HOUR_MS) * HOUR_MS - 48 * HOUR_MS;
      const horizonDays = model === 'gfs_hrrr' ? 2 : 11;
      const n = 48 + 11 * 24;
      const factor = MODEL_FACTOR[model] ?? 1;
      const json = omJson(locs, start, n, (loc, t) => {
        const storm = opts.storms.find((s) => t >= s.start && t < s.end);
        return { temp: midTemp(t) + TEMP_OFFSET[loc.kind]!, precip: storm ? storm.fcMmHr * factor : 0, wind: 8, gust: 14, cloud: storm ? 90 : 15 };
      }) as { hourly: Record<string, (number | null)[]> }[] | { hourly: Record<string, (number | null)[]> };
      // Short-horizon models return nulls past their horizon.
      if (horizonDays < 11) {
        for (const item of Array.isArray(json) ? json : [json]) {
          for (const k of Object.keys(item.hourly)) if (k !== 'time') for (let i = 48 + horizonDays * 24 + 1; i < n; i++) item.hourly[k]![i] = null;
        }
      }
      return json;
    },
  };
  const snotelRoute: Route = {
    match: (u) => u.includes('wcc.sc.egov.usda.gov'),
    reply: () => {
      if (opts.snotelFail) return { status: 503 };
      const now = opts.getNow();
      const from = Math.floor((now - 10 * 24 * HOUR_MS) / HOUR_MS) * HOUR_MS;
      const to = Math.floor(now / HOUR_MS) * HOUR_MS;
      const gain = (t: number) => opts.storms.reduce((acc, s) => acc + (s.obsMmHr / 25.4) * Math.max(0, Math.min(t, s.end) - s.start) / HOUR_MS, 0);
      const hours = snotelHours(from, to, (t) => ({ swe: 20 + gain(t), depth: 30 + 11 * gain(t), prec: 40 + gain(t), temp: midTemp(t) }));
      return snotelJson(Object.fromEntries(STATIONS.map((s) => [s.triplet, hours])));
    },
  };
  const nwsRoutes: Route[] = opts.nwsOk
    ? [
        { match: (u) => u.includes('/points/'), reply: () => ({ properties: { forecastGridData: 'https://api.weather.gov/gridpoints/GJT/1,1' } }) },
        {
          match: (u) => u.includes('/gridpoints/'),
          reply: () => {
            const now = opts.getNow();
            return {
              properties: {
                quantitativePrecipitation: { values: opts.storms.map((s) => ({ validTime: `${new Date(s.start).toISOString().replace('.000Z', '+00:00')}/PT${Math.round((s.end - s.start) / HOUR_MS)}H`, value: ((s.end - s.start) / HOUR_MS) * s.fcMmHr })) },
                temperature: { values: [{ validTime: `${new Date(Math.floor(now / HOUR_MS) * HOUR_MS - 48 * HOUR_MS).toISOString().replace('.000Z', '+00:00')}/P10D`, value: -7 }] },
              },
            };
          },
        },
        { match: (u) => u.includes('/alerts/active'), reply: () => ({ features: [{ properties: { event: 'Winter Weather Advisory', severity: 'Minor', headline: 'adv' } }] }) },
        { match: (u) => u.includes('/products/types/AFD'), reply: () => ({ '@graph': [{ id: 'abc' }] }) },
        { match: (u) => u.includes('/products/abc'), reply: () => ({ issuanceTime: '2026-11-26T09:00:00+00:00', productText: 'AREA FORECAST DISCUSSION ...' }) },
      ]
    : [];
  return mockFetch([omRoute, snotelRoute, ...nwsRoutes, ...(opts.extraRoutes ?? [])]);
}
