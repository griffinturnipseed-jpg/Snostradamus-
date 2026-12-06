import { LEDGER_MIN_LEAD_HOURS, RESORTS, SNOW } from '../config';
import { HOUR_MS } from '../time';
import { Store } from '../store/store';
import { ActualSnow } from '../types';
import { ForecastContext, forecastDay } from './forecast';
import { skiWindows } from './windows';

/**
 * Forecast-vs-actual verification, done in LIQUID inches (no snow ratio), using the same precipitation
 * type rule for forecasts and observations. Ratio only enters when we display inches.
 *
 *  - ledger/{date}      every forecast of that ski morning's 24 h liquid, per pull / resort / model
 *  - actuals/{date}     SNOTEL-derived observed snow for that morning's window
 *  - verification/{date}  ledger × actuals, one best entry per lead-time bucket
 *  - scorecard/{season} rolling aggregate used by the site
 */

export interface LedgerEntry {
  pullId: string;
  pulledAt: number;
  leadHours: number;
  /** liquid inches by resort → model (incl. `ensemble` = median) */
  byResort: Record<string, Record<string, number>>;
}
export interface LedgerDoc {
  date: string;
  entries: Record<string, LedgerEntry>;
}

export const LEAD_BUCKETS = ['d0', 'd1', 'd2-3', 'd4-7', 'd8-10'] as const;
export type LeadBucket = (typeof LEAD_BUCKETS)[number];

export function leadBucket(leadHours: number): LeadBucket {
  if (leadHours < 24) return 'd0';
  if (leadHours < 48) return 'd1';
  if (leadHours < 96) return 'd2-3';
  if (leadHours < 192) return 'd4-7';
  return 'd8-10';
}

/** Record this pull's forecasts of each upcoming ski morning. */
export async function recordLedger(
  store: Store,
  ctx: ForecastContext,
  pullId: string,
  pulledAt: number,
  dates: string[],
): Promise<Record<string, LedgerDoc>> {
  const docs: Record<string, LedgerDoc> = {};
  for (const date of dates) {
    const w = skiWindows(date);
    // Only genuine forecasts count: issued well before the window closes (later runs include analysis hours
    // that have already seen the snow fall).
    if (pulledAt > w.new24.end - LEDGER_MIN_LEAD_HOURS * HOUR_MS) continue;
    const byResort: LedgerEntry['byResort'] = {};
    for (const r of RESORTS) {
      const d = forecastDay(ctx, r.id, date);
      if (!d) continue;
      const row: Record<string, number> = { ensemble: d.liquid24In };
      for (const m of d.models) row[m.model] = m.snow24LiquidIn;
      byResort[r.id] = row;
    }
    if (Object.keys(byResort).length === 0) continue;
    const doc = (await store.get<LedgerDoc>('ledger', date)) ?? { date, entries: {} };
    doc.entries[pullId] = { pullId, pulledAt, leadHours: Math.round((w.new24.end - pulledAt) / HOUR_MS), byResort };
    await store.set('ledger', date, doc);
    docs[date] = doc;
  }
  return docs;
}

// ---------------------------------------------------------------------------

/** Why the measurement says what it says (shown in the app so odd readings can be explained). */
export interface ObservedDetail {
  sweNetIn: number | null;
  precGrossIn: number | null;
  depthGrossIn: number | null;
  coverage: number;
  flags: string[];
}

export interface DayActuals {
  date: string;
  computedAt: number;
  /** keyed by station id (see STATIONS) */
  stations: Record<string, ActualSnow>;
  /** keyed by resort id → the station at the rating location */
  byResort: Record<string, { stationId: string; liquidIn: number; inches: number; range: [number, number]; observedRatio: number | null; usable: boolean; liquid48In: number; detail?: ObservedDetail }>;
  /** False until the window has fully closed + a grace period (SNOTEL is provisional / lagged). */
  final: boolean;
}

export interface VerificationRow {
  fc: number;
  obs: number;
  err: number;
  leadHours: number;
}
export interface VerificationDoc {
  date: string;
  observed: Record<string, number>;
  /** resort → bucket → model → row */
  scored: Record<string, Record<string, Record<string, VerificationRow>>>;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

export async function verifyDate(store: Store, date: string): Promise<VerificationDoc | null> {
  const ledger = await store.get<LedgerDoc>('ledger', date);
  const actuals = await store.get<DayActuals>('actuals', date);
  if (!ledger || !actuals) return null;

  const doc: VerificationDoc = { date, observed: {}, scored: {} };
  for (const r of RESORTS) {
    const obs = actuals.byResort[r.id];
    if (!obs || !obs.usable) continue;
    doc.observed[r.id] = obs.liquidIn;
    // Latest entry per bucket (closest to the event) wins.
    const best = new Map<LeadBucket, LedgerEntry>();
    for (const e of Object.values(ledger.entries)) {
      if (!e.byResort[r.id]) continue;
      const b = leadBucket(e.leadHours);
      const cur = best.get(b);
      if (!cur || e.leadHours < cur.leadHours) best.set(b, e);
    }
    doc.scored[r.id] = {};
    for (const [b, e] of best) {
      const rows: Record<string, VerificationRow> = {};
      for (const [model, fc] of Object.entries(e.byResort[r.id]!)) {
        rows[model] = { fc: r3(fc), obs: r3(obs.liquidIn), err: r3(fc - obs.liquidIn), leadHours: e.leadHours };
      }
      doc.scored[r.id]![b] = rows;
    }
  }
  if (Object.keys(doc.scored).length === 0) return null;
  await store.set('verification', date, doc);
  return doc;
}

// ---------------------------------------------------------------------------

export interface ScoreRow {
  resort: string;
  bucket: LeadBucket;
  model: string;
  n: number;
  /** mean(fc − obs), liquid in */
  bias: number;
  /** mean |fc − obs| */
  mae: number;
  /** sum(fc)/sum(obs); >1 means the model runs wet. null if no observed liquid. */
  wetRatio: number | null;
  /** Powder-day (≥ threshold liquid) contingency */
  hits: number;
  misses: number;
  falseAlarms: number;
  correctNegatives: number;
}

export interface Scorecard {
  season: string;
  updatedAt: number;
  daysScored: number;
  rows: ScoreRow[];
  /** Recent days for the actual-vs-forecast chart: ensemble forecast at d0 and d1 vs observed. */
  recent: {
    date: string;
    resort: string;
    observedLiquidIn: number;
    observedInches: number;
    ensembleD0In: number | null;
    ensembleD1In: number | null;
    ensembleD2_3In: number | null;
  }[];
}

export function buildScorecard(season: string, docs: VerificationDoc[], actualsByDate: Record<string, DayActuals>, now: number): Scorecard {
  type Acc = ScoreRow & { sumFc: number; sumObs: number; sumErr: number; sumAbs: number };
  const acc = new Map<string, Acc>();
  const th = SNOW.powderDayLiquidIn;
  for (const d of docs) {
    for (const [resort, buckets] of Object.entries(d.scored)) {
      for (const [bucket, models] of Object.entries(buckets)) {
        for (const [model, row] of Object.entries(models)) {
          const key = `${resort}|${bucket}|${model}`;
          let a = acc.get(key);
          if (!a) {
            a = { resort, bucket: bucket as LeadBucket, model, n: 0, bias: 0, mae: 0, wetRatio: null, hits: 0, misses: 0, falseAlarms: 0, correctNegatives: 0, sumFc: 0, sumObs: 0, sumErr: 0, sumAbs: 0 };
            acc.set(key, a);
          }
          a.n++;
          a.sumFc += row.fc;
          a.sumObs += row.obs;
          a.sumErr += row.err;
          a.sumAbs += Math.abs(row.err);
          const fcYes = row.fc >= th;
          const obsYes = row.obs >= th;
          if (fcYes && obsYes) a.hits++;
          else if (!fcYes && obsYes) a.misses++;
          else if (fcYes && !obsYes) a.falseAlarms++;
          else a.correctNegatives++;
        }
      }
    }
  }
  const rows: ScoreRow[] = [...acc.values()]
    .map((a) => ({
      resort: a.resort,
      bucket: a.bucket,
      model: a.model,
      n: a.n,
      bias: r3(a.sumErr / a.n),
      mae: r3(a.sumAbs / a.n),
      wetRatio: a.sumObs > 0.05 ? Math.round((a.sumFc / a.sumObs) * 100) / 100 : null,
      hits: a.hits,
      misses: a.misses,
      falseAlarms: a.falseAlarms,
      correctNegatives: a.correctNegatives,
    }))
    .sort((x, y) => x.resort.localeCompare(y.resort) || LEAD_BUCKETS.indexOf(x.bucket) - LEAD_BUCKETS.indexOf(y.bucket) || x.mae - y.mae);

  const recent: Scorecard['recent'] = [];
  for (const d of [...docs].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 21)) {
    for (const [resort, buckets] of Object.entries(d.scored)) {
      const act = actualsByDate[d.date]?.byResort[resort];
      recent.push({
        date: d.date,
        resort,
        observedLiquidIn: d.observed[resort] ?? 0,
        observedInches: act?.inches ?? Math.round((d.observed[resort] ?? 0) * SNOW.defaultRatio * 10) / 10,
        ensembleD0In: buckets['d0']?.['ensemble']?.fc ?? null,
        ensembleD1In: buckets['d1']?.['ensemble']?.fc ?? null,
        ensembleD2_3In: buckets['d2-3']?.['ensemble']?.fc ?? null,
      });
    }
  }
  return { season, updatedAt: now, daysScored: docs.length, rows, recent };
}

