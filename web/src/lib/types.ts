/**
 * Shapes of the Firestore view documents the backend publishes (hand-mirrored from
 * functions/src/domain/views.ts, forecast.ts and valley.ts). Keep in sync when the backend changes.
 */
export type Verdict = 'go' | 'maybe' | 'wait';
export type ResortId = 'vail' | 'beaver-creek';

export interface StarRating {
  stars: number;
  score: number;
  factors: string[];
}

export interface Range {
  median: number;
  low: number;
  high: number;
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
  snow24: Range;
  snow48In: number;
  conditions: {
    overnightLowF: number | null;
    topTempF: number | null;
    topFeelsF: number | null;
    topWindMph: number | null;
    topGustMph: number | null;
    baseTempF: number | null;
  };
  modelsUsed: number;
  flags: string[];
  /** Snow-to-liquid ratio used for the inches shown. */
  ratio?: number;
  /** Forecast movement since about a day ago, display inches. */
  trend?: { deltaIn: number; sinceHours: number; dir: 'up' | 'down' | 'steady' } | null;
  /** Set when snow already measured this storm changed the rest of the forecast. */
  nudge?: { soFarIn: number; modelSoFarIn: number; factor: number } | null;
}

export interface HourPoint {
  hour: number;
  tempTopF: number | null;
  tempMidF: number | null;
  tempBaseF: number | null;
  feelsTopF: number | null;
  windTopMph: number | null;
  gustTopMph: number | null;
  snowIn: number;
}

export interface WeatherAlert {
  event: string;
  severity: string;
  headline: string;
  onset: string | null;
  ends: string | null;
}

export interface NowObs {
  stationId: string;
  name: string;
  elevFt: number;
  asOf: number | null;
  tempF: number | null;
  depthIn: number | null;
  sweIn: number | null;
  depthChange24In: number | null;
}

export interface CommuteRisk {
  window: string;
  level: 1 | 2 | 3 | 4;
  label: 'Easy' | 'Slow' | 'Rough' | 'Avoid';
  note: string;
  snowIn: number;
  tempF: number | null;
  ice: boolean;
}

export interface ValleyDay {
  date: string;
  label: string;
  overnight: Range;
  day: Range;
  snowText: string;
  lowF: number | null;
  highF: number | null;
  gustMph: number | null;
  rain: boolean;
  morning: CommuteRisk;
  evening: CommuteRisk;
  plow: { level: 'unlikely' | 'possible' | 'likely'; label: string; note: string };
  summary: string;
  modelsUsed: number;
}

export interface ViewMeta {
  generatedAt: number;
  kind: string;
  degraded: string[];
}

export interface ObservedDetail {
  sweNetIn: number | null;
  precGrossIn: number | null;
  depthGrossIn: number | null;
  coverage: number;
  flags: string[];
}

export interface ResortMorning {
  resort: ResortId;
  name: string;
  today: DayForecast | null;
  overnight: {
    observedInches: number | null;
    observedRange: [number, number] | null;
    observedRatio: number | null;
    modelInches: number | null;
    partial: boolean;
    usable: boolean;
    detail?: ObservedDetail | null;
  };
  timeline: HourPoint[];
  tomorrow: DayForecast | null;
}

export interface Afd {
  issued: string;
  text: string;
}

export interface MorningView extends ViewMeta {
  date: string;
  resorts: ResortMorning[];
  now: NowObs[];
  alerts: WeatherAlert[];
  afd: Afd | null;
  valley?: ValleyDay | null;
}

export interface ResortEvening {
  resort: ResortId;
  name: string;
  tomorrow: DayForecast | null;
  timeline: HourPoint[];
  next: DayForecast[];
  change: { powderStars: number; groomerStars: number; snowIn: number } | null;
  betterLater: { date: string; label: string; stars: number; kind: 'powder' | 'groomer' } | null;
}

export interface EveningView extends ViewMeta {
  date: string;
  tomorrow: string;
  resorts: ResortEvening[];
  todayRecap: { resort: ResortId; observedInches: number | null; forecastInches: number | null }[];
  alerts: WeatherAlert[];
  afd: Afd | null;
  valley?: ValleyDay | null;
}

export interface ResortOutlook {
  resort: ResortId;
  name: string;
  days: DayForecast[];
  bestDate: string | null;
}

export interface OutlookView extends ViewMeta {
  today: string;
  resorts: ResortOutlook[];
  alerts: WeatherAlert[];
  dates: string[];
  valley?: (ValleyDay | null)[];
}

export interface TrendsView extends ViewMeta {
  daily: { date: string; resort: string; liquidIn: number; inches: number; resortIn?: number | null }[];
  /** First day station data covers; station totals only count from here. */
  trackingSince?: string | null;
  /** The resorts' own latest morning reports. */
  resortReports?: { resort: string; date: string; newIn: number | null; last7In: number | null; seasonIn: number | null; baseDepthIn: number | null }[];
  totals: { resort: string; last7In: number; last30In: number; seasonIn: number }[];
  snowpack: { stationId: string; name: string; elevFt: number; depthIn: number | null; sweIn: number | null }[];
  depthHistory: Record<string, { date: string; depthIn: number | null; sweIn: number | null }[]>;
  scorecard: { season: string; daysScored: number } | null;
}

export interface Views {
  morning: MorningView | null;
  evening: EveningView | null;
  outlook: OutlookView | null;
  trends: TrendsView | null;
}

/** config/calibration: what the journal has taught the forecast so far (public read). */
export interface Calibration {
  updatedAt: number;
  powder: number;
  groomer: number;
  n: { powder: number; groomer: number };
  byTag: Record<string, { n: number; meanPowderDiff: number | null; meanGroomerDiff: number | null }>;
  entries?: { total: number; scored: number; minForOffsets: number };
  verdicts?: Record<'go' | 'maybe' | 'wait', { n: number; yes: number; meh: number; no: number }>;
  resortGap?: Record<string, { n: number; meanMeasuredIn: number; meanReportedIn: number; factor: number | null }>;
}

/** config/modelBias: per-model corrections learned from forecast-vs-station checks. */
export interface ModelBias {
  updatedAt: number;
  factors: Record<string, number>;
  models: Record<string, { n: number; rawRatio: number | null; factor: number }>;
  minRows: number;
}

/** config/referenceGap: station-measured snow checked against what the resorts reported (public read). */
export interface ReferenceGap {
  updatedAt: number;
  lastFetch: { at: number; ok: boolean; reportDate: string | null; error: string | null };
  byResort: Partial<Record<ResortId, { n: number; meanMeasuredIn: number; meanResortIn: number; meanAbsErrIn: number; within2: number; factor: number | null }>>;
  recent: {
    date: string;
    resort: ResortId;
    resortIn: number | null;
    measuredIn: number | null;
    overnightIn?: number | null;
    h48In?: number | null;
    baseDepthIn?: number | null;
    reportedAt?: number;
    firstSeenAt?: number | null;
  }[];
  arrival?: { medianMin: number; n: number } | null;
}
