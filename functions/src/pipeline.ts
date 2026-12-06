import { DateTime } from 'luxon';
import { LOCATIONS, MODELS, ModelDef, NWS_MODEL_ID, OUTLOOK_DAYS, PullKind, RATING_LOCATION, RESORTS, SNOW, STATIONS, seasonId, locationById } from './config';
import { fetchAfd, fetchAlerts, fetchNwsHourly, WeatherAlert } from './sources/nws';
import { fetchOpenMeteoModel } from './sources/openmeteo';
import { fetchSnotel } from './sources/snotel';
import { HttpOptions } from './http';
import { Store } from './store/store';
import { HOUR_MS, addDays, denverDate, denverInstant } from './time';
import { ForecastRun, Hourly, StationSeries } from './types';
import { ForecastContext, ForecastSet } from './domain/forecast';
import { StationMap, baseDepthByResort, computeDayActuals, loadStations, nowObservations, saveStations } from './domain/observations';
import { DayActuals, Scorecard, VerificationDoc, buildScorecard, recordLedger, verifyDate } from './domain/verify';
import { MorningView, ViewMeta, buildEveningView, buildMorningView, buildOutlookView, buildTrendsView, depthHistoryFromStations } from './domain/views';
import { Calibration, recalibrate, updateRatioSuggestion } from './journal';
import { ModelBias, updateModelBias } from './domain/modelbias';
import { partialObservations } from './domain/stormnudge';
import { ReferenceDoc, refreshReference } from './domain/reference';
import { ledgerTrends } from './domain/trend';

export interface PullDeps {
  store: Store;
  now: () => number;
  /** Passed to every HTTP call (tests inject `fetchImpl` and zero backoff). */
  http?: HttpOptions;
  nwsContact: string;
  models?: ModelDef[];
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

export interface PullResult {
  kind: PullKind;
  pullId: string;
  degraded: string[];
  modelsOk: string[];
  viewsWritten: string[];
}

const MAX_STALE_HOURS = 18;

const round = (x: number | null, d = 1) => (x === null ? null : Math.round(x * 10 ** d) / 10 ** d);
const roundHourly = (h: Hourly): Hourly => ({
  start: h.start,
  temp: h.temp.map((v) => round(v, 1)),
  feels: h.feels.map((v) => round(v, 1)),
  precip: h.precip.map((v) => round(v, 2)),
  snowfall: h.snowfall.map((v) => round(v, 2)),
  wind: h.wind.map((v) => round(v, 1)),
  gust: h.gust.map((v) => round(v, 1)),
  cloud: h.cloud.map((v) => round(v, 0)),
  fzl: h.fzl.map((v) => round(v, 0)),
});

export const makePullId = (now: number, kind: PullKind) =>
  `${DateTime.fromMillis(now, { zone: 'utc' }).toFormat("yyyyLLdd'T'HHmm'Z'")}-${kind}`;

/**
 * One data pull + publish. Every source is isolated (allSettled): a failure degrades the output and is
 * reported in `degraded`, never aborts the run. If *no* forecast model could be obtained at all, views are
 * still published (with observations) and the function throws afterwards so Cloud Scheduler retries.
 */
export async function runPull(kind: PullKind, deps: PullDeps): Promise<PullResult> {
  const { store, http } = deps;
  const log = deps.log ?? (() => {});
  const now = deps.now();
  const today = denverDate(now);
  const pullId = makePullId(now, kind);
  const models = deps.models ?? MODELS;
  const degraded: string[] = [];
  const viewsWritten: string[] = [];

  // ---- 1. Fetch (parallel, isolated) --------------------------------------------------------------
  const omLocs = LOCATIONS;
  const nwsLocs = RESORTS.flatMap((r) => [RATING_LOCATION[r.id].mid, RATING_LOCATION[r.id].top, RATING_LOCATION[r.id].base]).map(locationById);
  const snotelFrom = now - 10 * 24 * HOUR_MS;

  const [omResults, nwsResults, snotelRes, alertsRes, afdRes] = await Promise.all([
    Promise.allSettled(models.map((m) => fetchOpenMeteoModel(m.id, omLocs, Math.min(OUTLOOK_DAYS + 1, 11), http))),
    Promise.allSettled(nwsLocs.map((l) => fetchNwsHourly(l, now, deps.nwsContact, http))),
    Promise.allSettled([fetchSnotel(STATIONS.map((s) => s.triplet), snotelFrom, now, http)]),
    Promise.allSettled(['vail-mid', 'bc-mid'].map((id) => fetchAlerts(locationById(id), deps.nwsContact, http))),
    Promise.allSettled([fetchAfd(deps.nwsContact, http)]),
  ]);

  // ---- 2. Assemble the forecast set; persist runs; fall back to recent stored runs ------------------
  const set: ForecastSet = {};
  const modelsOk: string[] = [];
  const put = (locId: string, model: string, h: Hourly) => ((set[locId] ??= {})[model] = h);
  const persist = async (model: string, locId: string, h: Hourly) => {
    const run: ForecastRun = { runId: pullId, pulledAt: now, kind, model, locationId: locId, hourly: roundHourly(h) };
    await store.set('forecastRuns', `${model}__${locId}__${pullId}`, run);
    // Latest-run pointer: the stale-model fallback reads this (no sorted query / index needed).
    await store.set('forecastLatest', `${model}__${locId}`, run);
  };

  for (let i = 0; i < models.length; i++) {
    const m = models[i]!;
    const res = omResults[i]!;
    if (res.status === 'fulfilled') {
      modelsOk.push(m.id);
      for (const [locId, h] of res.value) {
        put(locId, m.id, h);
        await persist(m.id, locId, h);
      }
    } else {
      degraded.push(`openmeteo:${m.id}`);
      log('model failed', { model: m.id, error: String(res.reason) });
      for (const l of omLocs) {
        const run = await store.get<ForecastRun>('forecastLatest', `${m.id}__${l.id}`);
        if (run && now - run.pulledAt <= MAX_STALE_HOURS * HOUR_MS) put(l.id, m.id, run.hourly);
      }
    }
  }
  let nwsOk = 0;
  nwsResults.forEach((res, i) => {
    const l = nwsLocs[i]!;
    if (res.status === 'fulfilled') {
      nwsOk++;
      put(l.id, NWS_MODEL_ID, res.value);
    } else log('nws failed', { loc: l.id, error: String(res.reason) });
  });
  await Promise.all(
    nwsLocs.map(async (l) => {
      const h = set[l.id]?.[NWS_MODEL_ID];
      if (h && nwsResults[nwsLocs.indexOf(l)]?.status === 'fulfilled') await persist(NWS_MODEL_ID, l.id, h);
    }),
  );
  if (nwsOk === 0) degraded.push('nws');
  else if (nwsOk < nwsLocs.length) degraded.push('nws:partial');

  // ---- 3. Observations ---------------------------------------------------------------------------------
  const existing = await loadStations(store);
  let stations: StationMap = existing;
  const snotel = snotelRes[0]!;
  if (snotel.status === 'fulfilled') {
    stations = await saveStations(store, snotel.value as Map<string, StationSeries>, existing, now);
  } else {
    degraded.push('snotel');
    log('snotel failed', { error: String((snotel as PromiseRejectedResult).reason) });
  }

  const alerts: WeatherAlert[] = [];
  const seen = new Set<string>();
  for (const r of alertsRes) {
    if (r.status !== 'fulfilled') continue;
    for (const a of r.value) {
      const k = `${a.event}|${a.onset}`;
      if (!seen.has(k)) (seen.add(k), alerts.push(a));
    }
  }
  if (alertsRes.every((r) => r.status === 'rejected')) degraded.push('nws-alerts');
  const afd = afdRes[0]!.status === 'fulfilled' ? (afdRes[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof fetchAfd>>>).value : null;
  if (afdRes[0]!.status === 'rejected') degraded.push('afd');

  // ---- 4. Actuals, verification, scorecard -------------------------------------------------------------
  const actualsByDate: Record<string, DayActuals> = {};
  for (let back = 3; back >= 0; back--) {
    const date = addDays(today, -back);
    const a = computeDayActuals(stations, date, now, appRatio(await store.get('config', 'app')));
    actualsByDate[date] = a;
    await store.set('actuals', date, a);
  }
  const touchedVerification: VerificationDoc[] = [];
  for (const [date, a] of Object.entries(actualsByDate)) {
    if (!a.final) continue;
    const v = await verifyDate(store, date);
    if (v) touchedVerification.push(v);
  }

  const season = seasonId(today);
  let scorecard: Scorecard | null = null;
  if (kind === 'morning' || touchedVerification.length) {
    const vdocs = (await store.list<VerificationDoc>('verification', { limit: 400 })).map((d) => d.data).filter((d) => seasonId(d.date) === season);
    const allActuals = Object.fromEntries((await store.list<DayActuals>('actuals', { limit: 400 })).map((d) => [d.id, d.data]));
    scorecard = buildScorecard(season, vdocs, allActuals, now);
    await store.set('scorecard', season, scorecard);
  } else {
    scorecard = await store.get<Scorecard>('scorecard', season);
  }
  if (kind === 'morning') await updateRatioSuggestion(store, now);
  const modelBias = kind === 'morning' || touchedVerification.length ? await updateModelBias(store, now) : await store.get<ModelBias>('config', 'modelBias');

  // Resort-reported snow: an optional reference. Never throws, never affects forecasts or ratings.
  const actualsDocs = (await store.list<DayActuals>('actuals', { limit: 400 })).map((d) => d.data);
  await refreshReference(store, http ?? {}, now, today, actualsDocs);
  const referenceDocs = (await store.list<ReferenceDoc>('reference', { limit: 400 })).map((d) => d.data);

  // ---- 5. Contexts ------------------------------------------------------------------------------------------
  const appCfg = await store.get<{ ratio?: number }>('config', 'app');
  const ratio = appRatio(appCfg);
  const calibration = await store.get<Calibration>('config', 'calibration');
  const base: ForecastContext = {
    set,
    today,
    baseDepthByResort: baseDepthByResort(stations),
    ratio,
    calibration: calibration ? { powder: calibration.powder, groomer: calibration.groomer } : undefined,
  };
  const observed: NonNullable<ForecastContext['observed']> = {};
  for (const [date, a] of Object.entries(actualsByDate)) {
    for (const r of RESORTS) {
      const x = a.byResort[r.id];
      if (x?.usable) (observed[date] ??= {})[r.id] = { liquid24In: x.liquidIn, liquid48In: x.liquid48In, ratio: x.liquidIn > 0 ? x.inches / x.liquidIn : undefined };
    }
  }
  // Ledger (pure forecasts, never contaminated by observations or corrections).
  const dates = Array.from({ length: OUTLOOK_DAYS + 1 }, (_, i) => addDays(today, i));
  const ledgerDocs = await recordLedger(store, base, pullId, now, dates);

  // Corrections apply to what we show; `base` stays pure so learning can't feed on itself.
  const partial: NonNullable<ForecastContext['partial']> = {};
  for (const d of [today, addDays(today, 1)]) {
    const p = partialObservations(stations, d, now);
    if (Object.keys(p).length) partial[d] = p;
  }
  const ctx: ForecastContext = { ...base, observed, modelBias: modelBias?.factors, partial, trends: ledgerTrends(ledgerDocs, pullId) };

  // ---- 6. Views ---------------------------------------------------------------------------------------------
  const meta: ViewMeta = { generatedAt: now, kind, degraded };
  const nowObs = nowObservations(stations, now);
  const write = async (id: string, doc: object, archiveAs?: string) => {
    await store.set('views', id, doc);
    viewsWritten.push(id);
    if (archiveAs) await store.set('viewsArchive', archiveAs, doc);
  };

  if (kind === 'morning') {
    const mv = buildMorningView(ctx, base, actualsByDate[today]!, nowObs, meta, alerts, afd);
    await write('morning', mv, `morning_${today}`);
  }
  if (kind === 'evening') {
    const morning = await store.get<MorningView>('viewsArchive', `morning_${today}`);
    const ev = buildEveningView(ctx, morning, actualsByDate[today] ?? null, meta, alerts, afd);
    await write('evening', ev, `evening_${today}`);
  }
  await write('outlook', buildOutlookView(ctx, meta, alerts));
  {
    const allActuals = (await store.list<DayActuals>('actuals', { limit: 400 })).map((d) => d.data).filter((d) => seasonId(d.date) === season);
    const hist = depthHistoryFromStations(stations, Array.from({ length: 30 }, (_, i) => addDays(today, i - 29)), (d) => denverInstant(d, 6));
    await write('trends', buildTrendsView(allActuals, nowObs, hist, scorecard, meta, today, referenceDocs));
  }

  await store.set('meta', 'status', { updatedAt: now, [kind]: { at: now, pullId, degraded, modelsOk }, last: { kind, at: now, degraded } }, { merge: true });

  if (modelsOk.length === 0) {
    // Views are published (observations still useful) — fail loudly so the scheduler retries for fresh models.
    throw new Error(`pull ${pullId}: no forecast models available (${degraded.join(', ')})`);
  }
  return { kind, pullId, degraded, modelsOk, viewsWritten };
}

function appRatio(cfg: { ratio?: number } | null | undefined): number {
  const r = cfg?.ratio;
  if (typeof r === 'number' && r >= SNOW.ratioBounds[0] && r <= SNOW.ratioBounds[1]) return r;
  return SNOW.defaultRatio;
}

export { recalibrate };
