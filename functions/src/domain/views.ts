import { OUTLOOK_DAYS, RESORTS, ResortId, STATIONS } from '../config';
import { WeatherAlert } from '../sources/nws';
import { addDays } from '../time';
import { DayForecast, ForecastContext, HourPoint, ResortOutlook, buildOutlook, dayTimeline, forecastDay } from './forecast';
import { NowObs } from './observations';
import { DayActuals, ObservedDetail, Scorecard } from './verify';
import { ValleyDay, valleyDay, valleyDays } from './valley';
import { ReferenceDoc, resortNewIn } from './reference';

/**
 * View documents — the only things the front end reads. Each is a single Firestore doc so the site needs
 * one read per screen and renders instantly, with `generatedAt` / `status` for a freshness footer.
 */

export interface ViewMeta {
  generatedAt: number;
  kind: string;
  /** Sources that failed this run (the page shows a quiet "partial data" note). */
  degraded: string[];
}

/** One-line plain-language summary of a day. */
export function summarizeDay(d: DayForecast, resortName: string): string {
  const best = d.best === 'powder' ? d.powder : d.groomer;
  const verdictWord = d.verdict === 'go' ? 'Go' : d.verdict === 'maybe' ? 'Maybe' : 'Wait';
  const snow = d.snow24.median >= 1 ? `${fmtRange(d.snow24)} new` : 'no meaningful new snow';
  const why = best.factors.slice(0, 2).join('; ');
  const kind = d.best === 'powder' ? 'powder' : 'groomers';
  return `${verdictWord} — ${resortName} ${kind} ${best.stars}★ (${d.confidenceLabel} confidence): ${snow}${why ? `, ${why}` : ''}.`;
}

const fmtRange = (s: { median: number; low: number; high: number }) =>
  Math.round(s.high) - Math.round(s.low) >= 2 ? `${Math.round(s.low)}–${Math.round(s.high)}"` : `~${Math.round(s.median)}"`;

export interface OutlookView extends ViewMeta {
  today: string;
  resorts: ResortOutlook[];
  alerts: WeatherAlert[];
  /** Tomorrow-first dates covered. */
  dates: string[];
  /** Eagle Valley life block per date (aligned with `dates`): drive, plows, valley snow. Not a ski rating. */
  valley: (ValleyDay | null)[];
}

export function buildOutlookView(ctx: ForecastContext, meta: ViewMeta, alerts: WeatherAlert[]): OutlookView {
  // Today's ski morning is already decided by 7 am, so the outlook starts tomorrow (the morning report owns today).
  const dates = Array.from({ length: OUTLOOK_DAYS }, (_, i) => addDays(ctx.today, i + 1));
  return { ...meta, today: ctx.today, resorts: buildOutlook(ctx, dates), alerts, dates, valley: valleyDays(ctx, dates) };
}

export interface ResortMorning {
  resort: ResortId;
  name: string;
  today: DayForecast | null;
  headline: string;
  /** What the ground says fell (SNOTEL) vs what the models said. */
  overnight: {
    observedInches: number | null;
    observedRange: [number, number] | null;
    observedLiquidIn: number | null;
    observedRatio: number | null;
    modelInches: number | null;
    /** True if the observation is still accumulating (before 7 am). */
    partial: boolean;
    usable: boolean;
    /** What the station saw, for explaining a surprising number. */
    detail: ObservedDetail | null;
  };
  timeline: HourPoint[];
  tomorrow: DayForecast | null;
}

export interface MorningView extends ViewMeta {
  date: string;
  resorts: ResortMorning[];
  now: NowObs[];
  alerts: WeatherAlert[];
  afd: { issued: string; text: string } | null;
  /** Eagle Valley life block for today (drive, plows, valley snow). */
  valley: ValleyDay | null;
}

export function buildMorningView(
  ctx: ForecastContext,
  rawCtx: ForecastContext,
  actuals: DayActuals,
  now: NowObs[],
  meta: ViewMeta,
  alerts: WeatherAlert[],
  afd: { issued: string; text: string } | null,
): MorningView {
  const date = ctx.today;
  const tomorrow = addDays(date, 1);
  const resorts: ResortMorning[] = RESORTS.map((r) => {
    const today = forecastDay(ctx, r.id, date);
    const modelOnly = forecastDay(rawCtx, r.id, date);
    const act = actuals.byResort[r.id];
    const obsStation = act ? actuals.stations[act.stationId] : undefined;
    return {
      resort: r.id,
      name: r.name,
      today,
      headline: today ? summarizeDay(today, r.name) : `${r.name}: forecast unavailable`,
      overnight: {
        observedInches: act?.usable ? act.inches : null,
        observedRange: act?.usable ? act.range : null,
        observedLiquidIn: act?.usable ? act.liquidIn : null,
        observedRatio: act?.observedRatio ?? null,
        modelInches: modelOnly ? modelOnly.snow24.median : null,
        partial: !actuals.final,
        usable: !!act?.usable && !!obsStation,
        detail: act?.detail ?? null,
      },
      timeline: dayTimeline(ctx, r.id, date),
      tomorrow: forecastDay(ctx, r.id, tomorrow),
    };
  });
  return { ...meta, date, resorts, now, alerts, afd, valley: valleyDay(ctx, date) };
}

export interface ResortEvening {
  resort: ResortId;
  name: string;
  tomorrow: DayForecast | null;
  headline: string;
  timeline: HourPoint[];
  /** The next three mornings after tomorrow, for "or wait for…" decisions. */
  next: DayForecast[];
  /** How tomorrow's call moved since this morning's report. */
  change: { powderStars: number; groomerStars: number; snowIn: number } | null;
  /** Best of the next 10 mornings, if better than tomorrow. */
  betterLater: { date: string; label: string; stars: number; kind: 'powder' | 'groomer' } | null;
}

export interface EveningView extends ViewMeta {
  date: string; // today
  tomorrow: string;
  resorts: ResortEvening[];
  /** What actually fell today so far vs forecast, for the "how did we do" recap. */
  todayRecap: { resort: ResortId; observedInches: number | null; forecastInches: number | null }[];
  alerts: WeatherAlert[];
  afd: { issued: string; text: string } | null;
  /** Eagle Valley life block for tomorrow. */
  valley: ValleyDay | null;
}

export function buildEveningView(
  ctx: ForecastContext,
  morning: MorningView | null,
  actuals: DayActuals | null,
  meta: ViewMeta,
  alerts: WeatherAlert[],
  afd: { issued: string; text: string } | null,
): EveningView {
  const tomorrow = addDays(ctx.today, 1);
  const resorts: ResortEvening[] = RESORTS.map((r) => {
    const t = forecastDay(ctx, r.id, tomorrow);
    const next = [2, 3, 4].map((n) => forecastDay(ctx, r.id, addDays(ctx.today, n))).filter((x): x is DayForecast => x !== null);
    const prev = morning?.resorts.find((m) => m.resort === r.id)?.tomorrow ?? null;
    let betterLater: ResortEvening['betterLater'] = null;
    if (t) {
      const tBest = Math.max(t.powder.stars, t.groomer.stars);
      for (let n = 2; n <= OUTLOOK_DAYS; n++) {
        const d = forecastDay(ctx, r.id, addDays(ctx.today, n));
        if (!d || d.confidence < 0.4) continue;
        const stars = Math.max(d.powder.stars, d.groomer.stars);
        if (stars >= tBest + 1 && (!betterLater || stars > betterLater.stars)) {
          betterLater = { date: d.date, label: d.label, stars, kind: d.best };
        }
      }
    }
    return {
      resort: r.id,
      name: r.name,
      tomorrow: t,
      headline: t ? summarizeDay(t, r.name) : `${r.name}: forecast unavailable`,
      timeline: dayTimeline(ctx, r.id, tomorrow),
      next,
      change:
        t && prev
          ? { powderStars: t.powder.stars - prev.powder.stars, groomerStars: t.groomer.stars - prev.groomer.stars, snowIn: Math.round((t.snow24.median - prev.snow24.median) * 10) / 10 }
          : null,
      betterLater,
    };
  });
  const todayRecap = RESORTS.map((r) => ({
    resort: r.id,
    observedInches: actuals?.byResort[r.id]?.usable ? actuals.byResort[r.id]!.inches : null,
    forecastInches: morning?.resorts.find((m) => m.resort === r.id)?.today?.snow24.median ?? null,
  }));
  return { ...meta, date: ctx.today, tomorrow, resorts, todayRecap, alerts, afd, valley: valleyDay(ctx, tomorrow) };
}

// ---------------------------------------------------------------------------
// Trends
// ---------------------------------------------------------------------------

export interface TrendsView extends ViewMeta {
  /** Daily snowfall (liquid + inches at ratio) per resort from SNOTEL-based actuals, newest last. */
  daily: { date: string; resort: string; liquidIn: number; inches: number; /** what the resort reported that morning, if known */ resortIn: number | null }[];
  /** First day we have station data for. Station totals only cover days from here on. */
  trackingSince: string | null;
  /** The resorts' own latest morning reports, for comparison with station totals (their totals go back further). */
  resortReports: { resort: string; date: string; newIn: number | null; last7In: number | null; seasonIn: number | null; baseDepthIn: number | null }[];
  totals: { resort: string; last7In: number; last30In: number; seasonIn: number }[];
  /** Latest snowpack readings per station. */
  snowpack: { stationId: string; name: string; elevFt: number; depthIn: number | null; sweIn: number | null }[];
  /** Sparkline-ready depth history per station (daily 6 am local value), up to 30 days. */
  depthHistory: Record<string, { date: string; depthIn: number | null; sweIn: number | null }[]>;
  scorecard: Pick<Scorecard, 'season' | 'daysScored'> | null;
}

export function buildTrendsView(
  actualsDocs: DayActuals[],
  now: NowObs[],
  depthHistory: TrendsView['depthHistory'],
  scorecard: Scorecard | null,
  meta: ViewMeta,
  todayDate: string,
  reference: ReferenceDoc[] = [],
): TrendsView {
  const sorted = [...actualsDocs].sort((a, b) => a.date.localeCompare(b.date));
  const refByDate = new Map(reference.map((r) => [r.date, r]));
  const daily: TrendsView['daily'] = [];
  for (const d of sorted) {
    if (!d.final) continue;
    for (const [resort, a] of Object.entries(d.byResort)) {
      if (!a.usable) continue;
      const rep = refByDate.get(d.date)?.byResort[resort as ResortId];
      daily.push({ date: d.date, resort, liquidIn: a.liquidIn, inches: a.inches, resortIn: rep ? resortNewIn(rep) : null });
    }
  }
  const resortReports: TrendsView['resortReports'] = [];
  for (const r of RESORTS) {
    const latest = [...reference].sort((a, b) => b.date.localeCompare(a.date)).find((d) => d.byResort[r.id]);
    const x = latest?.byResort[r.id];
    if (latest && x) resortReports.push({ resort: r.id, date: latest.date, newIn: resortNewIn(x), last7In: x.d7In, seasonIn: x.seasonIn, baseDepthIn: x.baseDepthIn });
  }
  const within = (date: string, days: number) => date > addDays(todayDate, -days);
  const totals = RESORTS.map((r) => {
    const rows = daily.filter((x) => x.resort === r.id);
    const sum = (f: (x: (typeof rows)[number]) => boolean) => Math.round(rows.filter(f).reduce((s, x) => s + x.inches, 0) * 10) / 10;
    return { resort: r.id, last7In: sum((x) => within(x.date, 7)), last30In: sum((x) => within(x.date, 30)), seasonIn: sum(() => true) };
  });
  return {
    ...meta,
    daily,
    trackingSince: sorted.find((d) => d.final && Object.values(d.byResort).some((a) => a.usable))?.date ?? null,
    resortReports,
    totals,
    snowpack: now.map((n) => ({ stationId: n.stationId, name: n.name, elevFt: n.elevFt, depthIn: n.depthIn, sweIn: n.sweIn })),
    depthHistory,
    scorecard: scorecard ? { season: scorecard.season, daysScored: scorecard.daysScored } : null,
  };
}

/** Daily 6 am local snapshot of depth/SWE from rolling station series, for sparklines. */
export function depthHistoryFromStations(stations: Map<string, { depth: { t: number; v: number | null }[]; swe: { t: number; v: number | null }[] }>, dates: string[], at: (date: string) => number): TrendsView['depthHistory'] {
  const out: TrendsView['depthHistory'] = {};
  for (const s of STATIONS) {
    const st = stations.get(s.id);
    if (!st) continue;
    out[s.id] = dates.map((date) => {
      const t = at(date);
      const near = (ps: { t: number; v: number | null }[]) => {
        let v: number | null = null;
        for (const p of ps) {
          if (p.t > t) break;
          if (p.v !== null && t - p.t <= 3 * 3_600_000) v = p.v;
        }
        return v;
      };
      return { date, depthIn: near(st.depth), sweIn: near(st.swe) };
    });
  }
  return out;
}

