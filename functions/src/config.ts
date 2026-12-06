/**
 * Central configuration. Everything tunable lives here so the pipeline code stays generic.
 *
 * NOTE: coordinates are approximate (good to ~1 km). Open-Meteo grids are 3–25 km, so this is
 * fine for model sampling; refine if we later add point-specific sources.
 */

export const TZ = 'America/Denver';

export type ResortId = 'vail' | 'beaver-creek';
export type LocationKind = 'top' | 'mid' | 'base' | 'valley';

export interface LocationDef {
  id: string;
  name: string;
  /** Resort grouping; `valley` locations have no resort. */
  resort: ResortId | 'valley';
  kind: LocationKind;
  lat: number;
  lon: number;
  elevFt: number;
  /** Nearest SNOTEL station triplet used as "ground truth" for this location, if any. */
  station?: string;
}

export const FT_PER_M = 3.28084;
export const ftToM = (ft: number) => Math.round(ft / FT_PER_M);

export const LOCATIONS: LocationDef[] = [
  // Vail (8,120 – 11,570 ft). SNOTEL Vail Mountain sits at 10,290 ft ≈ mid-mountain.
  { id: 'vail-top', name: 'Vail – Top', resort: 'vail', kind: 'top', lat: 39.6, lon: -106.372, elevFt: 11570 },
  { id: 'vail-mid', name: 'Vail – Mid', resort: 'vail', kind: 'mid', lat: 39.608, lon: -106.37, elevFt: 10290, station: '842:CO:SNTL' },
  { id: 'vail-base', name: 'Vail – Village', resort: 'vail', kind: 'base', lat: 39.6403, lon: -106.3742, elevFt: 8120 },
  // Beaver Creek (8,100 – 11,440 ft). SNOTEL McCoy Park at 9,500 ft ≈ mid-mountain.
  { id: 'bc-top', name: 'Beaver Creek – Top', resort: 'beaver-creek', kind: 'top', lat: 39.601, lon: -106.52, elevFt: 11440 },
  { id: 'bc-mid', name: 'Beaver Creek – Mid', resort: 'beaver-creek', kind: 'mid', lat: 39.6, lon: -106.5, elevFt: 9500, station: '1040:CO:SNTL' },
  { id: 'bc-base', name: 'Beaver Creek – Village', resort: 'beaver-creek', kind: 'base', lat: 39.6042, lon: -106.5165, elevFt: 8100, station: '1041:CO:SNTL' },
  // Valley floor — useful for "is it raining in Eagle while it snows up top".
  { id: 'eagle', name: 'Eagle', resort: 'valley', kind: 'valley', lat: 39.6553, lon: -106.8287, elevFt: 6600 },
];

export const locationById = (id: string): LocationDef => {
  const l = LOCATIONS.find((x) => x.id === id);
  if (!l) throw new Error(`unknown location ${id}`);
  return l;
};

/** The location whose forecast drives the star rating for each resort. */
export const RATING_LOCATION: Record<ResortId, { mid: string; top: string; base: string }> = {
  vail: { mid: 'vail-mid', top: 'vail-top', base: 'vail-base' },
  'beaver-creek': { mid: 'bc-mid', top: 'bc-top', base: 'bc-base' },
};

export const RESORTS: { id: ResortId; name: string }[] = [
  { id: 'vail', name: 'Vail' },
  { id: 'beaver-creek', name: 'Beaver Creek' },
];

export interface StationDef {
  triplet: string;
  id: string;
  name: string;
  elevFt: number;
}

export const STATIONS: StationDef[] = [
  { triplet: '842:CO:SNTL', id: 'vail-mtn', name: 'Vail Mountain', elevFt: 10290 },
  { triplet: '1040:CO:SNTL', id: 'mccoy-park', name: 'McCoy Park', elevFt: 9500 },
  { triplet: '1041:CO:SNTL', id: 'beaver-ck-village', name: 'Beaver Ck Village', elevFt: 8530 },
];

export const stationByTriplet = (t: string) => STATIONS.find((s) => s.triplet === t);

/** SNOTEL reports in fixed PST (UTC-8) all year, regardless of DST. */
export const SNOTEL_ZONE = 'UTC-8';

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

export interface ModelDef {
  /** Open-Meteo `models=` identifier. Unverified IDs fail in isolation and are logged. */
  id: string;
  label: string;
  /** Max useful horizon in days (requests beyond it just return nulls). */
  horizonDays: number;
}

/** Open-Meteo model identifiers — validate on first live run (see docs/SETUP.md). */
export const MODELS: ModelDef[] = [
  { id: 'ecmwf_ifs025', label: 'ECMWF IFS', horizonDays: 10 },
  { id: 'ecmwf_aifs025_single', label: 'ECMWF AIFS', horizonDays: 10 },
  { id: 'gfs_seamless', label: 'GFS', horizonDays: 10 },
  { id: 'gfs_hrrr', label: 'HRRR', horizonDays: 2 },
  { id: 'icon_seamless', label: 'ICON', horizonDays: 7 },
  { id: 'gem_seamless', label: 'GEM', horizonDays: 10 },
];

/** Pseudo-model id for the National Weather Service gridded forecast. */
export const NWS_MODEL_ID = 'nws';

// ---------------------------------------------------------------------------
// Pull schedule (America/Denver). Rationale in docs/ARCHITECTURE.md.
// ---------------------------------------------------------------------------

export type PullKind = 'morning' | 'midday' | 'evening';

export const SCHEDULES: Record<PullKind, { cron: string; label: string }> = {
  morning: { cron: '30 5 * * *', label: '5:30 am — 00z/06z runs; morning report (ready by ~5:45); finalizes + scores yesterday' },
  midday: { cron: '45 12 * * *', label: '12:45 pm — 12z runs, refresh outlook' },
  evening: { cron: '45 18 * * *', label: '6:45 pm — 18z runs, evening briefing for tomorrow' },
};

/**
 * Early-morning watch for the resorts' own snow reports (they post around 5:30-5:40 am). Every 15 minutes from
 * 5:45 to 8:45; each check is a no-op once today's reports are on file.
 */
export const REPORT_WATCH = { cron: '*/15 5-8 * * *', startHour: 5, startMinute: 45, endHour: 8 };

// ---------------------------------------------------------------------------
// Snow physics / rating knobs
// ---------------------------------------------------------------------------

export const SNOW = {
  /** Default snow-to-liquid ratio used for *displayed* inches. Verification is done in liquid. */
  defaultRatio: 10,
  /** Precipitation only counts as snow at or below this temperature (°F). Same rule for forecast and obs. */
  ptypeMaxF: 34,
  /** Window used for "new snow" — 24 h ending 7 am local on the ski morning. */
  morningHour: 7,
  /** Powder day threshold in liquid inches (~2.5" at 10:1). */
  powderDayLiquidIn: 0.25,
  /** Ignore SNOTEL hourly SWE/PREC jumps larger than this (sensor spikes), inches of water. */
  spikeLiquidIn: 1.5,
  /** SWE pillow jitter is ~±0.1" (sensor resolution); rises must clear this to count. */
  sweDeadbandIn: 0.15,
  /** Total below this is sensor noise. */
  noiseFloorLiquidIn: 0.15,
  ratioBounds: [5, 20] as [number, number],
  /** Snow-depth sensor: rises must clear this to count (SNOTEL ultrasonic depth jitters about ±1"). */
  depthDeadbandIn: 1,
  /** Ignore single-hour depth jumps larger than this, inches. */
  depthSpikeIn: 8,
  /** Depth gain below this is not trusted on its own. */
  depthMinIn: 2,
  /** Depth only counts when the water gauges also saw at least this much (liquid inches). */
  depthCorroborateLiquidIn: 0.1,
};

/** Base depth gates for early season. Below these, terrain is limited and stars are capped. */
export const BASE_CAPS = [
  { belowIn: 12, maxScore: 40 },
  { belowIn: 24, maxScore: 70 },
];

export const OUTLOOK_DAYS = 10;

/** Hours of model "past" data requested so 48 h windows for tomorrow's ski morning are fully covered. */
export const PAST_DAYS = 2;

/** Forecasts issued closer than this to the end of a ski-morning window have mostly seen the snow fall
 *  (model analysis hours), so they are excluded from the verification ledger. */
export const LEDGER_MIN_LEAD_HOURS = 6;

// ---------------------------------------------------------------------------
// Journal
// ---------------------------------------------------------------------------

/** Keep in sync with firestore.rules (a test enforces this). */
export const JOURNAL_TAGS = [
  'blower_pow',
  'heavy_pow',
  'wind_effect',
  'wind_buff',
  'persistent_crust',
  'breakable_crust',
  'ice',
  'corduroy',
  'chalky',
  'slush',
  'tracked_out',
  'flat_light',
  'bluebird',
  'storming',
  'thin_cover',
  'lift_holds',
] as const;
export type JournalTag = (typeof JOURNAL_TAGS)[number];

/** Season id for a date: the ski season runs Oct–Sep, e.g. 2026-27. */
export const seasonId = (isoDate: string): string => {
  const y = Number(isoDate.slice(0, 4));
  const m = Number(isoDate.slice(5, 7));
  const start = m >= 10 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
};
