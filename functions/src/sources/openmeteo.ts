import { LocationDef, PAST_DAYS, ftToM } from '../config';
import { getJson, HttpOptions } from '../http';
import { parseUtcIso } from '../time';
import { Hourly, emptyHourly } from '../types';

/**
 * Open-Meteo forecast client. One request per model, all locations batched (comma-separated coords),
 * so a single model failing (unknown id, outage) never takes the others down.
 *
 * Free tier is non-commercial; attribution (CC BY 4.0) is shown in the site footer.
 */
const BASE = 'https://api.open-meteo.com/v1/forecast';

/** API variable name → our Hourly key */
const VAR_MAP: Record<string, keyof Omit<Hourly, 'start'>> = {
  temperature_2m: 'temp',
  apparent_temperature: 'feels',
  precipitation: 'precip',
  snowfall: 'snowfall',
  wind_speed_10m: 'wind',
  wind_gusts_10m: 'gust',
  cloud_cover: 'cloud',
  freezing_level_height: 'fzl',
};

export function buildOpenMeteoUrl(model: string, locations: LocationDef[], forecastDays: number): string {
  const q = new URLSearchParams({
    latitude: locations.map((l) => l.lat).join(','),
    longitude: locations.map((l) => l.lon).join(','),
    // `elevation` makes Open-Meteo downscale temperature to the true elevation (3-D lapse adjust).
    elevation: locations.map((l) => ftToM(l.elevFt)).join(','),
    hourly: Object.keys(VAR_MAP).join(','),
    models: model,
    forecast_days: String(forecastDays),
    past_days: String(PAST_DAYS),
    timezone: 'UTC',
    temperature_unit: 'fahrenheit',
    wind_speed_unit: 'mph',
    precipitation_unit: 'mm', // keep liquid in mm; snowfall comes back in cm
  });
  return `${BASE}?${q.toString()}`;
}

type RawLocation = { hourly?: Record<string, unknown> };

/** With a single model Open-Meteo returns un-suffixed keys; be tolerant of `<var>_<model>` too. */
function pick(hourly: Record<string, unknown>, variable: string, model: string): (number | null)[] | undefined {
  const arr = hourly[variable] ?? hourly[`${variable}_${model}`];
  if (!Array.isArray(arr)) return undefined;
  return arr.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null));
}

/** Parse an Open-Meteo response (object for one location, array for several) into Hourly per location id. */
export function parseOpenMeteo(json: unknown, model: string, locations: LocationDef[]): Map<string, Hourly> {
  const items: RawLocation[] = Array.isArray(json) ? (json as RawLocation[]) : [json as RawLocation];
  if (items.length !== locations.length) {
    throw new Error(`Open-Meteo returned ${items.length} locations, expected ${locations.length}`);
  }
  const out = new Map<string, Hourly>();
  items.forEach((item, idx) => {
    const loc = locations[idx]!;
    const hourly = item.hourly;
    const times = hourly?.time;
    if (!hourly || !Array.isArray(times) || times.length === 0) {
      throw new Error(`Open-Meteo: no hourly data for ${loc.id} (${model})`);
    }
    const h = emptyHourly(parseUtcIso(String(times[0])), times.length);
    for (const [apiName, key] of Object.entries(VAR_MAP)) {
      const arr = pick(hourly, apiName, model);
      if (arr) h[key] = arr.length === times.length ? arr : arr.slice(0, times.length);
    }
    // Models that don't provide any precipitation at all (e.g. wrong id → silent nulls) are useless.
    if (h.precip.every((v) => v === null)) {
      throw new Error(`Open-Meteo: model ${model} returned no precipitation for ${loc.id}`);
    }
    out.set(loc.id, h);
  });
  return out;
}

export async function fetchOpenMeteoModel(
  model: string,
  locations: LocationDef[],
  forecastDays: number,
  http: HttpOptions = {},
): Promise<Map<string, Hourly>> {
  const json = await getJson(buildOpenMeteoUrl(model, locations, forecastDays), http);
  return parseOpenMeteo(json, model, locations);
}
