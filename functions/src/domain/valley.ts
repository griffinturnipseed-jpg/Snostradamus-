import { addDays, dayLabel, denverInstant } from '../time';
import { Hourly } from '../types';
import { ForecastContext, coversWindow } from './forecast';
import { windowStats } from './windows';

/**
 * Eagle Valley "life" block: what the weather does to the drive, the plows and the day on the valley floor.
 * It is context, not a ski rating, so it has no stars and no verdict. Computed from the `eagle` location's
 * hourly forecast, using the same ensemble-median approach and snow-vs-rain rule as the mountain ratings.
 *
 * All thresholds are rough rules of thumb for I-70 / valley roads and meant to be tuned from experience.
 */

export const VALLEY_LOCATION = 'eagle';

export type CommuteLevel = 1 | 2 | 3 | 4;
export const COMMUTE_LABELS: Record<CommuteLevel, 'Easy' | 'Slow' | 'Rough' | 'Avoid'> = { 1: 'Easy', 2: 'Slow', 3: 'Rough', 4: 'Avoid' };

export interface CommuteRisk {
  window: string; // "6–9 AM"
  level: CommuteLevel;
  label: 'Easy' | 'Slow' | 'Rough' | 'Avoid';
  note: string;
  /** Snow falling during the window, inches at the display ratio. */
  snowIn: number;
  tempF: number | null;
  /** Ice is plausible (wet roads refreezing, or a thaw followed by a hard freeze). */
  ice: boolean;
}

export interface Range {
  median: number;
  low: number;
  high: number;
}

export interface ValleyDay {
  date: string;
  label: string;
  /** 6 pm the evening before → 6 am. */
  overnight: Range;
  /** 6 pm the evening before → 6 pm (covers both commutes). */
  day: Range;
  /** Plain text for the day total: "1–2″", "Up to 1″", "Dry", "Rain". */
  snowText: string;
  lowF: number | null;
  highF: number | null;
  gustMph: number | null;
  rain: boolean;
  morning: CommuteRisk;
  evening: CommuteRisk;
  plow: { level: 'unlikely' | 'possible' | 'likely'; label: string; note: string };
  /** Compact one-liner for the outlook list: "1–2″ · Slow AM". */
  summary: string;
  modelsUsed: number;
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const med0 = (xs: number[]) => median(xs) ?? 0;
const r1 = (x: number) => Math.round(x * 10) / 10;
const nn = (xs: (number | null)[]) => xs.filter((x): x is number => x !== null);

export function fmtSnow(r: Range, rain: boolean): string {
  if (rain && r.high < 0.4) return 'Rain';
  if (r.high < 0.4) return 'Dry';
  const hi = Math.round(r.high);
  const lo = Math.round(r.low);
  if (hi <= 1) return 'Up to 1″';
  if (hi - lo >= 1) return `${lo}–${hi}″`;
  return `~${hi}″`;
}

interface Inputs {
  /** Snow in the commute window, inches. */
  snowIn: number;
  /** Snow in the window plus the six hours before it, inches (what is sitting on the road). */
  accumIn: number;
  tempMinF: number | null;
  /** Warmest temperature in the 12 hours before the window, for thaw → refreeze. */
  priorMaxF: number | null;
  gustMph: number | null;
  rainLiquidIn: number;
}

export function commuteRisk(windowLabel: string, x: Inputs): CommuteRisk {
  let score = 0;
  if (x.snowIn >= 3) score += 3;
  else if (x.snowIn >= 1.5) score += 2;
  else if (x.snowIn >= 0.4) score += 1;
  if (x.accumIn >= 3) score += 2;
  else if (x.accumIn >= 1) score += 1;
  const blowing = (x.gustMph ?? 0) >= 35 && (x.snowIn >= 0.3 || x.accumIn >= 1);
  if (blowing) score += 1;
  const wetThenFreeze = x.tempMinF !== null && x.tempMinF <= 30 && x.rainLiquidIn > 0.02;
  if (wetThenFreeze) score += 1;
  const refreeze = x.tempMinF !== null && x.tempMinF <= 28 && (x.priorMaxF ?? -99) >= 34;
  const ice = wetThenFreeze || refreeze;

  const level: CommuteLevel = score <= 0 ? 1 : score <= 2 ? 2 : score <= 4 ? 3 : 4;
  const parts: string[] = [];
  if (x.snowIn >= 0.4) parts.push(`Snow during the drive, about ${fmtIn(x.snowIn)}.`);
  else if (x.accumIn >= 1) parts.push(`About ${fmtIn(x.accumIn)} already down on the roads.`);
  if (blowing) parts.push(`Gusts near ${Math.round(x.gustMph!)} mph.`);
  if (x.rainLiquidIn > 0.02 && !wetThenFreeze) parts.push('Rain or wet roads.');
  if (ice) parts.push('Ice is possible where it is wet or melted.');
  if (!parts.length) parts.push('Dry and clear.');
  return {
    window: windowLabel,
    level,
    label: COMMUTE_LABELS[level],
    note: parts.slice(0, 2).join(' '),
    snowIn: r1(x.snowIn),
    tempF: x.tempMinF === null ? null : Math.round(x.tempMinF),
    ice,
  };
}

const fmtIn = (x: number) => (x < 1 ? 'under 1″' : `${Math.round(x)}″`);

function plowFor(dayMedianIn: number): ValleyDay['plow'] {
  if (dayMedianIn >= 1.5) return { level: 'likely', label: 'Likely', note: 'Enough snow to bring plows out. Side streets may lag.' };
  if (dayMedianIn >= 0.5) return { level: 'possible', label: 'Possible', note: 'Light accumulation. Main roads treated, side streets may be slick.' };
  return { level: 'unlikely', label: 'Unlikely', note: 'No plowing expected.' };
}

export function valleyDay(ctx: ForecastContext, date: string): ValleyDay | null {
  const prev = addDays(date, -1);
  const at = (d: string, h: number) => denverInstant(d, h);
  const full = { start: at(prev, 18), end: at(date, 18) };
  const models: Hourly[] = Object.values(ctx.set[VALLEY_LOCATION] ?? {}).filter((h) => coversWindow(h, full.start, full.end));
  if (models.length === 0) return null;

  const W = {
    over: { start: at(prev, 18), end: at(date, 6) },
    preAm: { start: at(date, 0), end: at(date, 6) },
    am: { start: at(date, 6), end: at(date, 9) },
    priorAm: { start: at(prev, 18), end: at(date, 6) },
    day: { start: at(date, 9), end: at(date, 15) },
    pm: { start: at(date, 15), end: at(date, 18) },
    prePm: { start: at(date, 9), end: at(date, 15) },
    priorPm: { start: at(date, 3), end: at(date, 15) },
  };
  const ratio = ctx.ratio;
  const per = models.map((h) => {
    const s = (w: { start: number; end: number }) => windowStats(h, w);
    const over = s(W.over);
    const full24 = s(full);
    return {
      overIn: over.snowLiquidIn * ratio,
      dayIn: full24.snowLiquidIn * ratio,
      rain: full24.rainLiquidIn,
      lowF: s(full).tempMinF,
      highF: s(full).tempMaxF,
      gust: full24.gustMaxMph,
      preAmIn: s(W.preAm).snowLiquidIn * ratio,
      amIn: s(W.am).snowLiquidIn * ratio,
      amRain: s(W.am).rainLiquidIn,
      amMin: s(W.am).tempMinF,
      amGust: s(W.am).gustMaxMph,
      priorAmMax: s(W.priorAm).tempMaxF,
      prePmIn: s(W.prePm).snowLiquidIn * ratio,
      pmIn: s(W.pm).snowLiquidIn * ratio,
      pmRain: s(W.pm).rainLiquidIn,
      pmMin: s(W.pm).tempMinF,
      pmGust: s(W.pm).gustMaxMph,
      priorPmMax: s(W.priorPm).tempMaxF,
    };
  });
  const rng = (xs: number[]): Range => ({ median: r1(med0(xs)), low: r1(Math.min(...xs)), high: r1(Math.max(...xs)) });
  const overnight = rng(per.map((p) => p.overIn));
  const day = rng(per.map((p) => p.dayIn));
  const rain = med0(per.map((p) => p.rain)) > 0.04;
  const m = (f: (p: (typeof per)[number]) => number | null) => median(nn(per.map(f)));

  const morning = commuteRisk('6–9 AM', {
    snowIn: med0(per.map((p) => p.amIn)),
    accumIn: med0(per.map((p) => p.amIn + p.preAmIn)),
    tempMinF: m((p) => p.amMin),
    priorMaxF: m((p) => p.priorAmMax),
    gustMph: m((p) => p.amGust),
    rainLiquidIn: med0(per.map((p) => p.amRain)),
  });
  const evening = commuteRisk('3–6 PM', {
    snowIn: med0(per.map((p) => p.pmIn)),
    accumIn: med0(per.map((p) => p.pmIn + p.prePmIn)),
    tempMinF: m((p) => p.pmMin),
    priorMaxF: m((p) => p.priorPmMax),
    gustMph: m((p) => p.pmGust),
    rainLiquidIn: med0(per.map((p) => p.pmRain)),
  });
  const plow = plowFor(day.median);
  const snowText = fmtSnow(day, rain);

  const rank = (c: CommuteRisk) => c.level * 2 + (c.ice ? 1 : 0);
  const worst = rank(morning) >= rank(evening) ? { c: morning, tag: 'AM' } : { c: evening, tag: 'PM' };
  let tag: string;
  if (plow.level === 'likely') tag = 'Plows likely';
  else if (worst.c.level >= 3) tag = `Rough ${worst.tag}`;
  else if (worst.c.level === 2) tag = `Slow ${worst.tag}`;
  else if (worst.c.ice) tag = `Icy ${worst.tag}`;
  else tag = 'Clear';
  const lowF = m((p) => p.lowF);
  const highF = m((p) => p.highF);
  const gust = m((p) => p.gust);
  return {
    date,
    label: dayLabel(date),
    overnight,
    day,
    snowText,
    lowF: lowF === null ? null : Math.round(lowF),
    highF: highF === null ? null : Math.round(highF),
    gustMph: gust === null ? null : Math.round(gust),
    rain,
    morning,
    evening,
    plow,
    summary: `${snowText} · ${tag}`,
    modelsUsed: models.length,
  };
}

export const valleyDays = (ctx: ForecastContext, dates: string[]): (ValleyDay | null)[] => dates.map((d) => valleyDay(ctx, d));
