import { Duration } from 'luxon';
import { LocationDef, PAST_DAYS } from '../config';
import { getJson, HttpOptions } from '../http';
import { HOUR_MS } from '../time';
import { Hourly, emptyHourly } from '../types';

/**
 * NWS api.weather.gov. Requires an identifying User-Agent. We use:
 *  - /points/{lat},{lon} → gridpoint URL
 *  - gridpoint raw layers (QPF, snowfall, temp, wind, sky) → hourly series (blended NBM-based forecast)
 *  - /alerts/active?point= → winter weather alerts
 *  - AFD (forecast discussion) text from GJT for human context
 *
 * Gridpoint temperatures are for the grid cell's terrain height, which can sit well below ski
 * elevation — treat NWS temps as a cross-check, not the primary input for on-mountain temperature.
 */
const BASE = 'https://api.weather.gov';

export const nwsHeaders = (contact: string) => ({
  'User-Agent': `(ski-conditions personal tool, ${contact})`,
  Accept: 'application/geo+json',
});

interface LayerValue {
  validTime: string; // "2026-11-26T12:00:00+00:00/PT6H"
  value: number | null;
}
interface Layer {
  uom?: string;
  values?: LayerValue[];
}

/** Expand an ISO-8601 interval layer onto an hourly grid. `mode: 'sum'` spreads the value evenly. */
export function expandLayer(layer: Layer | undefined, start: number, n: number, mode: 'sum' | 'rate'): (number | null)[] {
  const out: (number | null)[] = new Array(n).fill(null);
  for (const v of layer?.values ?? []) {
    if (v.value === null || v.value === undefined) continue;
    const [startIso, durIso] = v.validTime.split('/');
    if (!startIso || !durIso) continue;
    const t0 = Date.parse(startIso);
    const hours = Math.max(1, Math.round(Duration.fromISO(durIso).as('hours')));
    if (!Number.isFinite(t0)) continue;
    for (let k = 0; k < hours; k++) {
      const idx = Math.round((t0 + k * HOUR_MS - start) / HOUR_MS);
      if (idx >= 0 && idx < n) out[idx] = mode === 'sum' ? v.value / hours : v.value;
    }
  }
  return out;
}

const cToF = (c: number | null) => (c === null ? null : (c * 9) / 5 + 32);
const kmhToMph = (k: number | null) => (k === null ? null : k * 0.621371);

interface GridProps {
  properties?: {
    quantitativePrecipitation?: Layer;
    snowfallAmount?: Layer;
    temperature?: Layer;
    apparentTemperature?: Layer;
    windSpeed?: Layer;
    windGust?: Layer;
    skyCover?: Layer;
  };
}

/** Convert NWS raw gridpoint JSON into our Hourly (start aligned to the hour of "now"). */
export function parseNwsGrid(json: unknown, nowMs: number, hours = 168): Hourly {
  const p = (json as GridProps).properties;
  if (!p) throw new Error('NWS: missing properties');
  const start = Math.floor(nowMs / HOUR_MS) * HOUR_MS - PAST_DAYS * 24 * HOUR_MS;
  const n = hours + PAST_DAYS * 24;
  const h = emptyHourly(start, n);
  h.precip = expandLayer(p.quantitativePrecipitation, start, n, 'sum'); // mm
  h.snowfall = expandLayer(p.snowfallAmount, start, n, 'sum').map((v) => (v === null ? null : v / 10)); // mm → cm
  h.temp = expandLayer(p.temperature, start, n, 'rate').map(cToF);
  h.feels = expandLayer(p.apparentTemperature, start, n, 'rate').map(cToF);
  h.wind = expandLayer(p.windSpeed, start, n, 'rate').map(kmhToMph);
  h.gust = expandLayer(p.windGust, start, n, 'rate').map(kmhToMph);
  h.cloud = expandLayer(p.skyCover, start, n, 'rate');
  if (h.precip.every((v) => v === null)) throw new Error('NWS: no precipitation layer');
  return h;
}

export async function fetchNwsHourly(
  loc: LocationDef,
  nowMs: number,
  contact: string,
  http: HttpOptions = {},
): Promise<Hourly> {
  const headers = nwsHeaders(contact);
  const point = await getJson<{ properties?: { forecastGridData?: string } }>(
    `${BASE}/points/${loc.lat.toFixed(4)},${loc.lon.toFixed(4)}`,
    { ...http, headers },
  );
  const gridUrl = point.properties?.forecastGridData;
  if (!gridUrl) throw new Error(`NWS: no forecastGridData for ${loc.id}`);
  return parseNwsGrid(await getJson(gridUrl, { ...http, headers }), nowMs);
}

export interface WeatherAlert {
  event: string;
  severity: string;
  headline: string;
  onset: string | null;
  ends: string | null;
}

export function parseAlerts(json: unknown): WeatherAlert[] {
  const feats = (json as { features?: { properties?: Record<string, unknown> }[] }).features ?? [];
  return feats
    .map((f) => f.properties ?? {})
    .filter((p) => typeof p.event === 'string')
    .map((p) => ({
      event: String(p.event),
      severity: String(p.severity ?? 'Unknown'),
      headline: String(p.headline ?? p.event),
      onset: (p.onset as string) ?? null,
      ends: (p.ends as string) ?? null,
    }));
}

export async function fetchAlerts(loc: LocationDef, contact: string, http: HttpOptions = {}): Promise<WeatherAlert[]> {
  const json = await getJson(`${BASE}/alerts/active?point=${loc.lat.toFixed(4)},${loc.lon.toFixed(4)}`, {
    ...http,
    headers: nwsHeaders(contact),
  });
  return parseAlerts(json);
}

/** Latest Area Forecast Discussion from Grand Junction (covers the Eagle Valley). Truncated for display. */
export async function fetchAfd(contact: string, http: HttpOptions = {}): Promise<{ issued: string; text: string } | null> {
  const headers = nwsHeaders(contact);
  const list = await getJson<{ '@graph'?: { id: string }[] }>(`${BASE}/products/types/AFD/locations/GJT`, {
    ...http,
    headers,
  });
  const id = list['@graph']?.[0]?.id;
  if (!id) return null;
  const prod = await getJson<{ issuanceTime?: string; productText?: string }>(`${BASE}/products/${id}`, {
    ...http,
    headers,
  });
  if (!prod.productText) return null;
  return { issued: prod.issuanceTime ?? '', text: prod.productText.trim().slice(0, 6000) };
}
