/** Hourly series for one location from one source. All arrays share the same length; step is 1 hour. */
export interface Hourly {
  /** Epoch ms (UTC) of index 0. */
  start: number;
  /** °F */
  temp: (number | null)[];
  /** °F apparent temperature */
  feels: (number | null)[];
  /** Liquid precipitation, mm per hour */
  precip: (number | null)[];
  /** Model-native snowfall, cm per hour (reference only — we do our own ratio) */
  snowfall: (number | null)[];
  /** mph, 10 m */
  wind: (number | null)[];
  /** mph gusts */
  gust: (number | null)[];
  /** % */
  cloud: (number | null)[];
  /** ft */
  fzl: (number | null)[];
}

export const HOURLY_VARS = ['temp', 'feels', 'precip', 'snowfall', 'wind', 'gust', 'cloud', 'fzl'] as const;
export type HourlyVar = (typeof HOURLY_VARS)[number];

export const emptyHourly = (start: number, n: number): Hourly => {
  const blank = () => new Array<number | null>(n).fill(null);
  return {
    start,
    temp: blank(),
    feels: blank(),
    precip: blank(),
    snowfall: blank(),
    wind: blank(),
    gust: blank(),
    cloud: blank(),
    fzl: blank(),
  };
};

export const hourlyLength = (h: Hourly) => h.temp.length;

/** One stored forecast run for one (model, location). */
export interface ForecastRun {
  runId: string; // pull id, e.g. 2026-11-26T12:45Z-midday
  pulledAt: number; // epoch ms
  kind: string;
  model: string;
  locationId: string;
  hourly: Hourly;
}

/** SNOTEL hourly observations for a station, keyed by element. Values in inches / °F. */
export interface StationSeries {
  triplet: string;
  /** Snow water equivalent, in */
  swe: Point[];
  /** Snow depth, in */
  depth: Point[];
  /** Water-year accumulated precipitation, in */
  prec: Point[];
  /** Observed air temperature, °F */
  temp: Point[];
}
export interface Point {
  t: number; // epoch ms UTC
  v: number | null;
}

export interface Window {
  start: number;
  end: number;
}

/** Observed (actual) snowfall estimate for a window at a station. */
export interface ActualSnow {
  window: Window;
  /** Liquid water added as snow, inches. Primary measurement — no ratio involved. */
  liquidIn: number;
  /** Individual estimates that fed `liquidIn`. */
  sweGrossIn: number | null;
  sweNetIn: number | null;
  precGrossIn: number | null;
  /** Observed depth change over the window, inches (net, includes settling). */
  depthDeltaIn: number | null;
  /** Gross new-snow depth gain over the window (cold hours only, noise-ratcheted), inches. */
  depthGrossIn: number | null;
  /** depth/liquid, only when meaningful. */
  observedRatio: number | null;
  /** Displayed inches using the configured ratio. */
  inchesAtRatio: number;
  ratioUsed: number;
  /** Depth-based new-snow estimate (only when SWE confirms snow fell). */
  inchesDepthBased: number | null;
  /** Range shown to the user: [low, high] */
  range: [number, number];
  /** Latest values at window end. */
  endDepthIn: number | null;
  endSweIn: number | null;
  /** Min/max observed temperature in window, °F */
  tempMinF: number | null;
  tempMaxF: number | null;
  /** Data coverage 0–1 (share of expected hourly points present). */
  coverage: number;
  flags: string[];
}

export type Verdict = 'go' | 'maybe' | 'wait';

export interface StarRating {
  /** 0–5 in half-star steps */
  stars: number;
  /** 0–100 */
  score: number;
  /** Plain-language reasons, most important first. */
  factors: string[];
}
