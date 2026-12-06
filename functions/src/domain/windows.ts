import { SNOW } from '../config';
import { addDays, denverInstant } from '../time';
import { Hourly, Window } from '../types';
import { HOUR_MS } from '../time';

/**
 * Ski-morning windows for local date D (America/Denver). Built from calendar dates so DST days
 * (23 or 25 hours) come out right.
 */
export interface SkiWindows {
  date: string;
  /** 24 h of new snow ending 7 am on D — what the morning report quotes. */
  new24: Window;
  /** 48 h ending 7 am on D. */
  new48: Window;
  /** Overnight temperature window: 6 pm D-1 → 7 am D. */
  overnight: Window;
  /** On-snow hours: 8 am → 3 pm on D (snow falling while skiing). */
  during: Window;
  /** First chairs → lunch: 8 am → noon, used for wind/temp on the mountain. */
  morning: Window;
}

export function skiWindows(date: string): SkiWindows {
  const h = SNOW.morningHour;
  const prev = addDays(date, -1);
  const prev2 = addDays(date, -2);
  return {
    date,
    new24: { start: denverInstant(prev, h), end: denverInstant(date, h) },
    new48: { start: denverInstant(prev2, h), end: denverInstant(date, h) },
    overnight: { start: denverInstant(prev, 18), end: denverInstant(date, h) },
    during: { start: denverInstant(date, 8), end: denverInstant(date, 15) },
    morning: { start: denverInstant(date, 8), end: denverInstant(date, 12) },
  };
}

/** Hours (indices) of `h` falling in [start, end). Index i covers the hour *starting* at start+i*1h. */
export function indicesIn(h: Hourly, w: Window): number[] {
  const n = h.temp.length;
  const out: number[] = [];
  const first = Math.max(0, Math.ceil((w.start - h.start) / HOUR_MS));
  for (let i = first; i < n; i++) {
    const t = h.start + i * HOUR_MS;
    if (t >= w.end) break;
    if (t >= w.start) out.push(i);
  }
  return out;
}

export interface WindowStats {
  /** Hours in the window with data for precip. */
  hours: number;
  /** Liquid precipitation that fell as snow (temp ≤ ptype threshold), in inches of water. */
  snowLiquidIn: number;
  /** Liquid precipitation at temps above the threshold (rain / mixed), in inches of water. */
  rainLiquidIn: number;
  tempMinF: number | null;
  tempMaxF: number | null;
  feelsMinF: number | null;
  windMeanMph: number | null;
  gustMaxMph: number | null;
  cloudMeanPct: number | null;
  /** Model-native snowfall total, inches (reference only). */
  modelSnowIn: number;
  /** Mean air temperature of the snow hours, weighted by precipitation (null if no snow). Drives the snow ratio. */
  snowTempF: number | null;
}

const MM_PER_IN = 25.4;
const CM_PER_IN = 2.54;

const nums = (xs: (number | null)[]) => xs.filter((x): x is number => x !== null);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/**
 * Summarise one window of an hourly series. The precipitation-type rule (counted as snow only when the
 * hourly temperature is ≤ threshold) is the same one applied to SNOTEL observations, so forecast and
 * observed liquid are comparable.
 */
export function windowStats(h: Hourly, w: Window, ptypeMaxF: number = SNOW.ptypeMaxF): WindowStats {
  const idx = indicesIn(h, w);
  let snowMm = 0;
  let rainMm = 0;
  let modelCm = 0;
  let hours = 0;
  let wTemp = 0;
  let wPrecip = 0;
  for (const i of idx) {
    const p = h.precip[i];
    if (p === null || p === undefined) continue;
    hours++;
    const t = h.temp[i];
    // Unknown temperature: assume snow only if precip is light and nothing else says otherwise → treat as snow.
    if (t === null || t === undefined || t <= ptypeMaxF) {
      snowMm += p;
      if (typeof t === 'number' && p > 0) {
        wTemp += t * p;
        wPrecip += p;
      }
    } else rainMm += p;
    modelCm += h.snowfall[i] ?? 0;
  }
  const temps = nums(idx.map((i) => h.temp[i] ?? null));
  const feels = nums(idx.map((i) => h.feels[i] ?? null));
  const winds = nums(idx.map((i) => h.wind[i] ?? null));
  const gusts = nums(idx.map((i) => h.gust[i] ?? null));
  const clouds = nums(idx.map((i) => h.cloud[i] ?? null));
  return {
    hours,
    snowLiquidIn: snowMm / MM_PER_IN,
    rainLiquidIn: rainMm / MM_PER_IN,
    tempMinF: temps.length ? Math.min(...temps) : null,
    tempMaxF: temps.length ? Math.max(...temps) : null,
    feelsMinF: feels.length ? Math.min(...feels) : null,
    windMeanMph: mean(winds),
    gustMaxMph: gusts.length ? Math.max(...gusts) : null,
    cloudMeanPct: mean(clouds),
    modelSnowIn: modelCm / CM_PER_IN,
    snowTempF: wPrecip > 0 ? wTemp / wPrecip : null,
  };
}
