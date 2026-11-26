import { describe, expect, it } from 'vitest';
import { LOCATIONS } from '../src/config';
import { HttpError, getJson } from '../src/http';
import { buildOpenMeteoUrl, parseOpenMeteo } from '../src/sources/openmeteo';
import { expandLayer, parseAlerts, parseNwsGrid } from '../src/sources/nws';
import { buildSnotelUrl, mergePoints, parseSnotel } from '../src/sources/snotel';
import { HOUR_MS } from '../src/time';
import { mockFetch, omJson, snotelHours, snotelJson, utc } from './helpers';

describe('SNOTEL', () => {
  it('builds the AWDB URL in station (PST) dates', () => {
    const url = buildSnotelUrl(['842:CO:SNTL', '1040:CO:SNTL'], utc(2026, 11, 26, 0, 30), utc(2026, 11, 26, 12, 30));
    expect(url).toContain('stationTriplets=842%3ACO%3ASNTL%2C1040%3ACO%3ASNTL');
    expect(url).toContain('elements=WTEQ%2CSNWD%2CPREC%2CTOBS');
    expect(url).toContain('duration=HOURLY');
    expect(url).toContain('beginDate=2026-11-25');
    expect(url).toContain('endDate=2026-11-26');
  });

  it('parses the verified AWDB shape and ignores secondary sensors', () => {
    const json = snotelJson({ '842:CO:SNTL': snotelHours(utc(2026, 11, 25, 8), utc(2026, 11, 25, 11), (_t, i) => ({ swe: 10 + i * 0.1, depth: 30, prec: 20, temp: 18 + i })) }) as {
      data: { stationElement: { ordinal: number } }[];
    }[];
    // Inject a secondary-sensor series that must be ignored.
    json[0]!.data.push({ stationElement: { elementCode: 'SNWD', ordinal: 2 }, values: [{ date: '2026-11-25 00:00', value: 999 }] } as never);
    const m = parseSnotel(json);
    const s = m.get('842:CO:SNTL')!;
    expect(s.swe).toHaveLength(4);
    expect(s.swe[0]).toEqual({ t: utc(2026, 11, 25, 8), v: 10 });
    expect(s.depth.every((p) => p.v === 30)).toBe(true);
    expect(s.temp.map((p) => p.v)).toEqual([18, 19, 20, 21]);
  });

  it('treats missing values as null and merges new over old', () => {
    const m = mergePoints(
      [
        { t: 1, v: 1 },
        { t: 2, v: null },
      ],
      [
        { t: 2, v: 5 },
        { t: 3, v: 6 },
      ],
    );
    expect(m).toEqual([
      { t: 1, v: 1 },
      { t: 2, v: 5 },
      { t: 3, v: 6 },
    ]);
    // A null in the new pull must not erase a good old value.
    expect(mergePoints([{ t: 1, v: 9 }], [{ t: 1, v: null }])).toEqual([{ t: 1, v: 9 }]);
  });

  it('rejects non-array responses', () => {
    expect(() => parseSnotel({ error: 'x' })).toThrow();
  });
});

describe('Open-Meteo', () => {
  const locs = LOCATIONS.slice(0, 2);

  it('batches locations and requests mm / °F / mph with elevation downscaling', () => {
    const url = buildOpenMeteoUrl('ecmwf_ifs025', locs, 10);
    const q = new URL(url).searchParams;
    expect(q.get('models')).toBe('ecmwf_ifs025');
    expect(q.get('latitude')!.split(',')).toHaveLength(2);
    expect(q.get('elevation')!.split(',').map(Number)).toEqual([3527, 3136]); // 11,570 ft and 10,290 ft in m
    expect(q.get('temperature_unit')).toBe('fahrenheit');
    expect(q.get('wind_speed_unit')).toBe('mph');
    expect(q.get('precipitation_unit')).toBe('mm');
    expect(q.get('timezone')).toBe('UTC');
  });

  it('parses multi-location arrays, single objects, and model-suffixed keys', () => {
    const start = utc(2026, 11, 26, 0);
    const f = () => ({ temp: 20, precip: 0.5 });
    const multi = parseOpenMeteo(omJson(locs, start, 48, f), 'm', locs);
    expect([...multi.keys()]).toEqual(locs.map((l) => l.id));
    expect(multi.get(locs[0]!.id)!.start).toBe(start);
    expect(multi.get(locs[0]!.id)!.precip).toHaveLength(48);

    const single = parseOpenMeteo(omJson([locs[0]!], start, 24, f), 'm', [locs[0]!]);
    expect(single.size).toBe(1);

    const suffixed = parseOpenMeteo(omJson([locs[0]!], start, 24, f, { suffixModel: 'ecmwf_ifs025' }), 'ecmwf_ifs025', [locs[0]!]);
    expect(suffixed.get(locs[0]!.id)!.temp[0]).toBe(20);
  });

  it('maps nulls (beyond a short model horizon) to null, not 0', () => {
    const start = utc(2026, 11, 26, 0);
    const json = omJson([locs[0]!], start, 6, () => ({ temp: 20, precip: 1 })) as { hourly: Record<string, (number | null)[]> };
    json.hourly.precipitation![4] = null;
    json.hourly.precipitation![5] = null;
    const h = parseOpenMeteo(json, 'm', [locs[0]!]).get(locs[0]!.id)!;
    expect(h.precip.slice(3)).toEqual([1, null, null]);
  });

  it('throws on a model that returns no precipitation (silent bad id) and on count mismatch', () => {
    const start = utc(2026, 11, 26, 0);
    const bad = omJson(locs, start, 6, () => ({ temp: 20, precip: 0 })) as { hourly: Record<string, unknown> }[];
    for (const l of bad) l.hourly.precipitation = new Array(6).fill(null);
    expect(() => parseOpenMeteo(bad, 'm', locs)).toThrow(/no precipitation/);
    expect(() => parseOpenMeteo(omJson([locs[0]!], start, 6, () => ({ temp: 1, precip: 1 })), 'm', locs)).toThrow(/expected 2/);
  });
});

describe('NWS', () => {
  it('expands ISO-8601 interval layers hourly (sum spreads evenly, rate repeats)', () => {
    const start = utc(2026, 11, 26, 0);
    const layer = { values: [{ validTime: '2026-11-26T02:00:00+00:00/PT6H', value: 6 }] };
    const sum = expandLayer(layer, start, 12, 'sum');
    expect(sum.slice(0, 2)).toEqual([null, null]);
    expect(sum.slice(2, 8)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(sum[8]).toBeNull();
    const rate = expandLayer(layer, start, 12, 'rate');
    expect(rate.slice(2, 8)).toEqual([6, 6, 6, 6, 6, 6]);
  });

  it('handles day-long durations and out-of-range intervals', () => {
    const start = utc(2026, 11, 26, 0);
    const out = expandLayer({ values: [{ validTime: '2026-11-25T00:00:00+00:00/P1DT6H', value: 30 }, { validTime: '2026-12-30T00:00:00+00:00/PT1H', value: 1 }] }, start, 12, 'sum');
    // 2026-11-25T00Z + 30h = 2026-11-26T06Z → hours 0..5 inside the grid, 1 mm each.
    expect(out.slice(0, 6)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(out[6]).toBeNull();
  });

  it('converts units and aligns the grid', () => {
    const now = utc(2026, 11, 26, 12, 30);
    const h = parseNwsGrid(
      {
        properties: {
          quantitativePrecipitation: { values: [{ validTime: '2026-11-26T13:00:00+00:00/PT2H', value: 2 }] },
          snowfallAmount: { values: [{ validTime: '2026-11-26T13:00:00+00:00/PT2H', value: 20 }] },
          temperature: { values: [{ validTime: '2026-11-26T13:00:00+00:00/PT2H', value: -10 }] },
          windSpeed: { values: [{ validTime: '2026-11-26T13:00:00+00:00/PT2H', value: 16.0934 }] },
        },
      },
      now,
    );
    const i = Math.round((utc(2026, 11, 26, 13) - h.start) / HOUR_MS);
    expect(h.precip[i]).toBe(1);
    expect(h.snowfall[i]).toBe(1); // 10 mm/h → 1 cm/h
    expect(h.temp[i]).toBeCloseTo(14, 5); // −10 °C
    expect(h.wind[i]).toBeCloseTo(10, 2); // km/h → mph
    expect(() => parseNwsGrid({ properties: {} }, now)).toThrow();
  });

  it('parses alerts', () => {
    const a = parseAlerts({ features: [{ properties: { event: 'Winter Storm Warning', severity: 'Severe', headline: 'WSW', onset: 'a', ends: 'b' } }, { properties: {} }] });
    expect(a).toHaveLength(1);
    expect(a[0]!.event).toBe('Winter Storm Warning');
  });
});

describe('http', () => {
  it('retries 5xx then succeeds; fails fast on 404', async () => {
    let n = 0;
    const f = (async () => {
      n++;
      return n < 3 ? { ok: false, status: 503, json: async () => ({}), text: async () => '' } : { ok: true, status: 200, json: async () => ({ ok: 1 }), text: async () => '' };
    }) as never;
    await expect(getJson('http://x', { fetchImpl: f, backoffMs: 0 })).resolves.toEqual({ ok: 1 });
    expect(n).toBe(3);

    const nf = mockFetch([]);
    await expect(getJson('http://x', { fetchImpl: nf, backoffMs: 0, attempts: 3 })).rejects.toBeInstanceOf(HttpError);
    expect(nf.calls).toHaveLength(1);
  });
});
