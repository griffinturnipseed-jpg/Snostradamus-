import { RATING_LOCATION, RESORTS, ResortId, SNOW } from '../config';
import { daysBetween, dayLabel, denverInstant } from '../time';
import { Hourly, StarRating, Verdict } from '../types';
import { confidence, confidenceLabel, groomerRating, modelAgreement, powderRating, verdict, DayInputs } from './ratings';
import { skiWindows, windowStats, WindowStats } from './windows';
import { stormRatio } from './snowratio';
import { PartialByDate, stormFactor } from './stormnudge';
import { TrendsByDate } from './trend';

/** All forecast series available for one pull: `series[locationId][modelId]`. */
export type ForecastSet = Record<string, Record<string, Hourly>>;

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;

/**
 * Does this model cover the whole window? A model with a short horizon (HRRR, 48 h) contributes nothing
 * to a day-7 window and must not be counted as "forecasting zero".
 */
export function coversWindow(h: Hourly, start: number, end: number): boolean {
  const n = h.temp.length;
  const lastT = h.start + (n - 1) * 3_600_000;
  if (h.start > start || lastT < end - 3_600_000) return false;
  // Require real precip values at both ends: a short-horizon model has nulls past its horizon, and a
  // forecast-only source (NWS) has no values for hours already past.
  const iStart = Math.round((start - h.start) / 3_600_000);
  const iEnd = Math.floor((end - 3_600_000 - h.start) / 3_600_000);
  return h.precip[iStart] != null && h.precip[iEnd] != null;
}

export interface ModelDay {
  model: string;
  snow24LiquidIn: number;
  snow24In: number;
}

export interface DayForecast {
  date: string;
  label: string;
  leadDays: number;
  resort: ResortId;
  powder: StarRating;
  groomer: StarRating;
  best: 'powder' | 'groomer';
  verdict: Verdict;
  confidence: number;
  confidenceLabel: 'high' | 'medium' | 'low';
  /** Ensemble-median new snow in 24 h to 7 am (inches at the display ratio) with min–max across models. */
  snow24: { median: number; low: number; high: number };
  snow48In: number;
  duringIn: number;
  liquid24In: number;
  /** Mid-mountain overnight low, top-of-mountain morning temp / wind / feels-like. */
  conditions: {
    overnightLowF: number | null;
    topTempF: number | null;
    topFeelsF: number | null;
    topWindMph: number | null;
    topGustMph: number | null;
    cloudPct: number | null;
    baseTempF: number | null;
    fzlFt: number | null;
  };
  models: ModelDay[];
  modelsUsed: number;
  flags: string[];
  /** Snow-to-liquid ratio used for this morning's inches (from storm temperature). */
  ratio: number;
  /** How the forecast moved since about a day ago (display inches); null when there's no earlier run to compare. */
  trend: { deltaIn: number; sinceHours: number; dir: 'up' | 'down' | 'steady' } | null;
  /** Set when snow already measured this storm changed the remaining forecast. Display inches. */
  nudge: { soFarIn: number; modelSoFarIn: number; factor: number } | null;
}

export interface ForecastContext {
  set: ForecastSet;
  /** Today's date in Denver, used for lead time. */
  today: string;
  baseDepthByResort: Partial<Record<ResortId, number | null>>;
  ratio: number;
  calibration?: { powder: number; groomer: number };
  /** Learned per-model multipliers on liquid snow (see modelbias.ts). Applied to ski-morning snow totals only. */
  modelBias?: Record<string, number>;
  /** Observed (SNOTEL) liquid for ski mornings already underway/past; replaces the model value in ratings. */
  observed?: Record<string, Partial<Record<ResortId, { liquid24In: number; liquid48In: number; /** inches per liquid inch the station implies */ ratio?: number }>>>;
  /** Station-measured snow so far for ski mornings whose window is open now (see stormnudge.ts). */
  partial?: PartialByDate;
  /** Forecast movement since ~24 h ago, from the ledger (see trend.ts). */
  trends?: TrendsByDate;
}

/** Per-model stats for one window at one location. */
function perModel(set: ForecastSet, locId: string, start: number, end: number): { model: string; ws: WindowStats; h: Hourly }[] {
  const out: { model: string; ws: WindowStats; h: Hourly }[] = [];
  for (const [model, h] of Object.entries(set[locId] ?? {})) {
    if (!coversWindow(h, start, end)) continue;
    out.push({ model, ws: windowStats(h, { start, end }), h });
  }
  return out;
}

/** Forecast for one resort on one ski morning. */
export function forecastDay(ctx: ForecastContext, resort: ResortId, date: string): DayForecast | null {
  const loc = RATING_LOCATION[resort];
  const w = skiWindows(date);
  const midModels = perModel(ctx.set, loc.mid, w.new24.start, w.new24.end);
  if (midModels.length === 0) return null;

  const m48 = new Map(perModel(ctx.set, loc.mid, w.new48.start, w.new48.end).map((x) => [x.model, x.ws]));
  const mDuring = new Map(perModel(ctx.set, loc.mid, w.during.start, w.during.end).map((x) => [x.model, x.ws]));
  const mOver = new Map(perModel(ctx.set, loc.mid, w.overnight.start, w.overnight.end).map((x) => [x.model, x.ws]));
  const top = new Map(perModel(ctx.set, loc.top, w.morning.start, w.morning.end).map((x) => [x.model, x.ws]));
  const base = new Map(perModel(ctx.set, loc.base, w.morning.start, w.morning.end).map((x) => [x.model, x.ws]));

  const bias = (model: string) => ctx.modelBias?.[model] ?? 1;
  let liquids = midModels.map((m) => m.ws.snowLiquidIn * bias(m.model));
  let snow24Liquid = median(liquids) ?? 0;
  let snow48Liquid = median([...m48.entries()].map(([model, s]) => s.snowLiquidIn * bias(model))) ?? snow24Liquid;
  const duringLiquid = median([...mDuring.entries()].map(([model, s]) => s.snowLiquidIn * bias(model))) ?? 0;
  const rain = median(midModels.map((m) => m.ws.rainLiquidIn)) ?? 0;
  const overnightMin = median([...mOver.values()].map((s) => s.tempMinF).filter((x): x is number => x !== null));
  const stormMax = median(midModels.map((m) => m.ws.tempMaxF).filter((x): x is number => x !== null));
  const topTemp = median([...top.values()].map((s) => (s.tempMinF !== null && s.tempMaxF !== null ? (s.tempMinF + s.tempMaxF) / 2 : null)).filter((x): x is number => x !== null));
  const topFeels = median([...top.values()].map((s) => s.feelsMinF).filter((x): x is number => x !== null));
  const topWind = median([...top.values()].map((s) => s.windMeanMph).filter((x): x is number => x !== null));
  // Gust: the more cautious of median and the highest-but-not-outlier → use the 75th percentile-ish via median of max.
  const topGust = median([...top.values()].map((s) => s.gustMaxMph).filter((x): x is number => x !== null));
  const cloud = median([...top.values()].map((s) => s.cloudMeanPct).filter((x): x is number => x !== null));
  const baseTemp = median([...base.values()].map((s) => (s.tempMinF !== null && s.tempMaxF !== null ? (s.tempMinF + s.tempMaxF) / 2 : null)).filter((x): x is number => x !== null));

  // Freezing level (ft) in the morning window at the mid location.
  const fzls: number[] = [];
  for (const m of midModels) {
    const idx = Math.floor((w.morning.start - m.h.start) / 3_600_000);
    const v = m.h.fzl[idx];
    if (typeof v === 'number') fzls.push(v);
  }

  const baseRatio = ctx.ratio;
  const ratio24 = stormRatio(midModels.map((m) => m.ws.snowTempF), baseRatio);
  const ratio48 = stormRatio([...m48.values()].map((s) => s.snowTempF), baseRatio);
  const ratioDuring = stormRatio([...mDuring.values()].map((s) => s.snowTempF), baseRatio);

  const obs = ctx.observed?.[date]?.[resort];

  // Storm in progress: the station already measured part of this window. Scale only the snow still to come.
  let nudge: DayForecast['nudge'] = null;
  const part = obs ? undefined : ctx.partial?.[date]?.[resort];
  if (part) {
    const soFar = midModels.map((m) => windowStats(m.h, { start: w.new24.start, end: part.until }).snowLiquidIn * bias(m.model));
    const modeled = median(soFar) ?? 0;
    const f = stormFactor(part.liquidIn, modeled);
    if (f !== null) {
      const before = snow24Liquid;
      liquids = liquids.map((l, i) => part.liquidIn + Math.max(0, l - soFar[i]!) * f);
      snow24Liquid = median(liquids) ?? 0;
      snow48Liquid = Math.max(snow24Liquid, snow48Liquid + (snow24Liquid - before));
      if (Math.abs(f - 1) >= 0.1) nudge = { soFarIn: r1(part.liquidIn * ratio24), modelSoFarIn: r1(modeled * ratio24), factor: f };
    }
  }

  const obsRatio = obs?.ratio !== undefined && Number.isFinite(obs.ratio) && obs.ratio > 0 ? obs.ratio : null;
  const r24 = obsRatio ?? ratio24;
  const useLiquid24 = obs ? obs.liquid24In : snow24Liquid;
  const useLiquid48 = obs ? Math.max(obs.liquid48In, obs.liquid24In) : snow48Liquid;
  const snow24In = useLiquid24 * r24;
  const perModelIn = midModels.map((m, i) => liquids[i]! * stormRatio([m.ws.snowTempF], baseRatio));
  const di: DayInputs = {
    snow24In,
    snow48In: useLiquid48 * (obsRatio ?? ratio48),
    duringIn: duringLiquid * ratioDuring,
    overnightMinF: overnightMin,
    stormMaxF: stormMax,
    rainIn: rain,
    topTempF: topTemp,
    topGustMph: topGust,
    cloudPct: cloud,
    baseDepthIn: ctx.baseDepthByResort[resort] ?? null,
  };
  const cal = ctx.calibration ?? { powder: 0, groomer: 0 };
  const powder = powderRating(di, cal.powder);
  const groomer = groomerRating(di, cal.groomer);

  const leadDays = Math.max(0, daysBetween(ctx.today, date));
  const agreement = modelAgreement(liquids);
  const conf = confidence(leadDays, agreement, midModels.length);
  const bestKind: 'powder' | 'groomer' = powder.stars >= groomer.stars ? 'powder' : 'groomer';
  const best = Math.max(powder.stars, groomer.stars);

  const flags: string[] = [];
  if (midModels.length < 3) flags.push('few-models');
  if (agreement < 0.5 && snow24Liquid >= 0.1) flags.push('models-disagree');
  if (rain > 0.04) flags.push('rain-risk');
  if (obs) flags.push('observed-snow');
  if (nudge) flags.push('storm-adjusted');

  return {
    date,
    label: dayLabel(date),
    leadDays,
    resort,
    powder,
    groomer,
    best: bestKind,
    verdict: verdict(best, conf),
    confidence: conf,
    confidenceLabel: confidenceLabel(conf),
    snow24: {
      median: r1(snow24In),
      low: obs ? r1(snow24In) : r1(Math.min(snow24In, ...perModelIn)),
      high: obs ? r1(snow24In) : r1(Math.max(snow24In, ...perModelIn)),
    },
    snow48In: r1(useLiquid48 * (obsRatio ?? ratio48)),
    duringIn: r1(duringLiquid * ratioDuring),
    liquid24In: r2(useLiquid24),
    conditions: {
      overnightLowF: overnightMin === null ? null : Math.round(overnightMin),
      topTempF: topTemp === null ? null : Math.round(topTemp),
      topFeelsF: topFeels === null ? null : Math.round(topFeels),
      topWindMph: topWind === null ? null : Math.round(topWind),
      topGustMph: topGust === null ? null : Math.round(topGust),
      cloudPct: cloud === null ? null : Math.round(cloud),
      baseTempF: baseTemp === null ? null : Math.round(baseTemp),
      fzlFt: median(fzls) === null ? null : Math.round((median(fzls) as number) / 100) * 100,
    },
    models: midModels.map((m) => ({
      model: m.model,
      snow24LiquidIn: r2(m.ws.snowLiquidIn),
      snow24In: r1(m.ws.snowLiquidIn * stormRatio([m.ws.snowTempF], baseRatio)),
    })),
    modelsUsed: midModels.length,
    flags,
    ratio: r1(r24),
    trend: trendFor(ctx, date, resort, r24),
    nudge,
  };
}

/** Forecast movement since ~24 h ago, in display inches. Under an inch is "steady". */
function trendFor(ctx: ForecastContext, date: string, resort: ResortId, ratio: number): DayForecast['trend'] {
  const t = ctx.trends?.[date]?.[resort];
  if (!t) return null;
  const deltaIn = r1(t.deltaLiquidIn * ratio);
  return { deltaIn, sinceHours: t.sinceHours, dir: deltaIn >= 1 ? 'up' : deltaIn <= -1 ? 'down' : 'steady' };
}

export interface ResortOutlook {
  resort: ResortId;
  name: string;
  days: DayForecast[];
  /** Best upcoming ski morning by max(powder, groomer) weighted by confidence. */
  bestDate: string | null;
}

export function buildOutlook(ctx: ForecastContext, dates: string[]): ResortOutlook[] {
  return RESORTS.map((r) => {
    const days = dates.map((d) => forecastDay(ctx, r.id, d)).filter((x): x is DayForecast => x !== null);
    let bestDate: string | null = null;
    let bestScore = -1;
    for (const d of days) {
      const s = Math.max(d.powder.score, d.groomer.score) * (0.5 + 0.5 * d.confidence);
      if (s > bestScore) {
        bestScore = s;
        bestDate = d.date;
      }
    }
    return { resort: r.id, name: r.name, days, bestDate };
  });
}

/** Hourly top/mid/base timeline for a ski day — used by the morning/evening detail panels. */
export interface HourPoint {
  hour: number; // local hour 0-23
  tempTopF: number | null;
  tempMidF: number | null;
  tempBaseF: number | null;
  feelsTopF: number | null;
  windTopMph: number | null;
  gustTopMph: number | null;
  snowIn: number; // display inches in that hour at mid (ensemble median)
}

export function dayTimeline(ctx: ForecastContext, resort: ResortId, date: string): HourPoint[] {
  const loc = RATING_LOCATION[resort];
  const out: HourPoint[] = [];
  const hoursLocal = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
  for (const hr of hoursLocal) {
    const t = hourInstant(date, hr);
    const pick = (locId: string, f: (h: Hourly, i: number) => number | null) => {
      const vals: number[] = [];
      for (const h of Object.values(ctx.set[locId] ?? {})) {
        const i = Math.round((t - h.start) / 3_600_000);
        if (i < 0 || i >= h.temp.length) continue;
        const v = f(h, i);
        if (v !== null) vals.push(v);
      }
      return median(vals);
    };
    const snowMm = pick(loc.mid, (h, i) => {
      const p = h.precip[i];
      const tt = h.temp[i];
      if (p === null || p === undefined) return null;
      return tt === null || tt === undefined || tt <= SNOW.ptypeMaxF ? p : 0;
    });
    const rd = (x: number | null) => (x === null ? null : Math.round(x));
    const hourRatio = stormRatio([pick(loc.mid, (h, i) => h.temp[i] ?? null)], ctx.ratio);
    out.push({
      hour: hr,
      tempTopF: rd(pick(loc.top, (h, i) => h.temp[i] ?? null)),
      tempMidF: rd(pick(loc.mid, (h, i) => h.temp[i] ?? null)),
      tempBaseF: rd(pick(loc.base, (h, i) => h.temp[i] ?? null)),
      feelsTopF: rd(pick(loc.top, (h, i) => h.feels[i] ?? null)),
      windTopMph: rd(pick(loc.top, (h, i) => h.wind[i] ?? null)),
      gustTopMph: rd(pick(loc.top, (h, i) => h.gust[i] ?? null)),
      snowIn: r1(((snowMm ?? 0) / 25.4) * hourRatio),
    });
  }
  return out;
}

const hourInstant = (date: string, hour: number) => denverInstant(date, hour);
