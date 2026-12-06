import { describe, expect, it } from 'vitest';
import { runPull } from '../src/pipeline';
import { MemoryStore } from '../src/store/memory';
import { DayActuals, Scorecard, VerificationDoc, LedgerDoc } from '../src/domain/verify';
import { EveningView, MorningView, OutlookView, TrendsView } from '../src/domain/views';
import { HOUR_MS } from '../src/time';
import { NOW_EVENING, NOW_MORNING, Storm, makeEnv, utc } from './helpers';

// Overnight storm: Nov 25 18:00 MST → Nov 26 06:00 MST at 16°F (mid). Observed ≈ forecast.
const NIGHT_STORM: Storm = { start: utc(2026, 11, 26, 1), end: utc(2026, 11, 26, 13), fcMmHr: 1.5, obsMmHr: 1.5, tempMid: 16 };

function setup(storms: Storm[], opts: { failModels?: string[]; nwsOk?: boolean; snotelFail?: boolean } = {}) {
  let now = NOW_MORNING;
  const fetchImpl = makeEnv({ storms, getNow: () => now, ...opts });
  const store = new MemoryStore();
  const deps = () => ({ store, now: () => now, http: { fetchImpl, attempts: 1, backoffMs: 0 }, nwsContact: 't@example.com' });
  return { store, fetchImpl, setNow: (n: number) => (now = n), deps };
}

describe('morning pull', () => {
  it('publishes morning, outlook and trends views, with observed snow driving the rating', async () => {
    const env = setup([NIGHT_STORM], { nwsOk: true });
    const res = await runPull('morning', env.deps());
    expect(res.viewsWritten.sort()).toEqual(['morning', 'outlook', 'trends']);
    expect(res.degraded).toEqual([]);
    expect(res.modelsOk).toHaveLength(6);
    // Model bias is evaluated every morning; with no history yet it corrects nothing.
    expect(await env.store.get('config', 'modelBias')).toMatchObject({ factors: {} });

    const mv = (await env.store.get<MorningView>('views', 'morning'))!;
    expect(mv.date).toBe('2026-11-26');
    const vail = mv.resorts.find((r) => r.resort === 'vail')!;
    // SNOTEL's last hourly reading is 5:00 am; the storm began at 6 pm → 11 h × 1.5 mm = 16.5 mm = 0.65".
    // It fell in the teens, so the ratio is the cold-smoke ~16:1, not the flat 10:1 → ~10".
    expect(vail.overnight.usable).toBe(true);
    expect(vail.overnight.observedLiquidIn).toBeCloseTo(0.65, 1);
    expect(vail.overnight.observedInches).toBeGreaterThan(9);
    expect(vail.overnight.observedInches).toBeLessThan(12);
    expect(vail.overnight.partial).toBe(true); // 5:30 am — the 7 am window is still open
    expect(vail.today!.powder.stars).toBeGreaterThanOrEqual(4);
    expect(vail.today!.flags).toContain('observed-snow');
    expect(vail.timeline.length).toBeGreaterThan(5);
    // Tomorrow has no new snow — only the day-after leftovers — so clearly below today.
    expect(vail.tomorrow!.snow24.median).toBe(0);
    expect(vail.tomorrow!.powder.stars).toBeLessThan(vail.today!.powder.stars - 1); // yesterday's cold-smoke snow still skis well
    expect(mv.alerts.map((a) => a.event)).toContain('Winter Weather Advisory');
    expect(mv.afd?.text).toMatch(/AREA FORECAST/);
    // Eagle Valley life block rides along with the morning report and the outlook (no stars, no verdict).
    expect(mv.valley).not.toBeNull();
    expect(mv.valley!.date).toBe('2026-11-26');
    expect(mv.valley!.morning.label).toMatch(/Easy|Slow|Rough|Avoid/);
    expect(mv.valley).not.toHaveProperty('powder');
    const ovAll = (await env.store.get<OutlookView>('views', 'outlook'))!;
    expect(ovAll.valley).toHaveLength(ovAll.dates.length);
    expect(ovAll.valley[0]).not.toBeNull();
    // Archive for the journal / evening comparison.
    expect(await env.store.get('viewsArchive', 'morning_2026-11-26')).not.toBeNull();
  });

  it('on-mountain temperatures reflect elevation (top colder than base)', async () => {
    const env = setup([NIGHT_STORM]);
    await runPull('morning', env.deps());
    const mv = (await env.store.get<MorningView>('views', 'morning'))!;
    const tl = mv.resorts[0]!.timeline[2]!;
    expect(tl.tempTopF!).toBeLessThan(tl.tempMidF!);
    expect(tl.tempMidF!).toBeLessThan(tl.tempBaseF!);
  });

  it('outlook starts tomorrow, covers 10 days, and short-horizon models (HRRR) do not vote on later days', async () => {
    const storms = [NIGHT_STORM, { start: utc(2026, 12, 2, 1), end: utc(2026, 12, 2, 13), fcMmHr: 1.5, obsMmHr: 1.5, tempMid: 12 }];
    const env = setup(storms);
    await runPull('morning', env.deps());
    const ov = (await env.store.get<OutlookView>('views', 'outlook'))!;
    expect(ov.dates[0]).toBe('2026-11-27');
    expect(ov.dates).toHaveLength(10);
    const vail = ov.resorts.find((r) => r.resort === 'vail')!;
    const d1 = vail.days.find((d) => d.date === '2026-11-27')!;
    const d5 = vail.days.find((d) => d.date === '2026-12-02')!; // storm 6 pm Dec 1 → 6 am Dec 2 falls in this ski morning's window
    expect(d1.models.map((m) => m.model)).toContain('gfs_hrrr');
    expect(d5.models.map((m) => m.model)).not.toContain('gfs_hrrr');
    expect(d5.snow24.median).toBeGreaterThan(5);
    expect(vail.bestDate).not.toBeNull();
    // Confidence falls with lead time.
    expect(d1.confidence).toBeGreaterThan(d5.confidence);
  });

  it('degrades gracefully when one model and NWS fail, and reports it', async () => {
    const env = setup([NIGHT_STORM], { failModels: ['gfs_seamless'], nwsOk: false });
    const res = await runPull('morning', env.deps());
    expect(res.degraded).toContain('openmeteo:gfs_seamless');
    expect(res.degraded).toContain('nws');
    expect(res.modelsOk).not.toContain('gfs_seamless');
    const mv = (await env.store.get<MorningView>('views', 'morning'))!;
    expect(mv.degraded).toContain('openmeteo:gfs_seamless');
    expect(mv.resorts[0]!.today).not.toBeNull();
  });

  it('uses the previous run for a failing model (< 18 h old) but not an older one', async () => {
    const env = setup([NIGHT_STORM]);
    await runPull('morning', env.deps());
    env.setNow(NOW_MORNING + 7 * HOUR_MS); // midday pull, GFS down
    const failing = makeEnv({ storms: [NIGHT_STORM], getNow: () => NOW_MORNING + 7 * HOUR_MS, failModels: ['gfs_seamless'] });
    const deps = { store: env.store, now: () => NOW_MORNING + 7 * HOUR_MS, http: { fetchImpl: failing, attempts: 1, backoffMs: 0 }, nwsContact: 'x' };
    await runPull('midday', deps);
    const ov = (await env.store.get<OutlookView>('views', 'outlook'))!;
    expect(ov.resorts[0]!.days[0]!.models.map((m) => m.model)).toContain('gfs_seamless'); // stale-but-recent fallback

    const later = NOW_MORNING + 30 * HOUR_MS;
    const failing2 = makeEnv({ storms: [NIGHT_STORM], getNow: () => later, failModels: ['gfs_seamless'] });
    await runPull('midday', { store: env.store, now: () => later, http: { fetchImpl: failing2, attempts: 1, backoffMs: 0 }, nwsContact: 'x' });
    const ov2 = (await env.store.get<OutlookView>('views', 'outlook'))!;
    expect(ov2.resorts[0]!.days[0]!.models.map((m) => m.model)).not.toContain('gfs_seamless');
  });

  it('with SNOTEL down, still publishes forecasts and flags it', async () => {
    const env = setup([NIGHT_STORM], { snotelFail: true });
    const res = await runPull('morning', env.deps());
    expect(res.degraded).toContain('snotel');
    const mv = (await env.store.get<MorningView>('views', 'morning'))!;
    expect(mv.resorts[0]!.overnight.usable).toBe(false);
    expect(mv.resorts[0]!.today).not.toBeNull();
  });

  it('with every forecast model down: publishes what it has, then throws so the scheduler retries', async () => {
    const all = ['ecmwf_ifs025', 'ecmwf_aifs025_single', 'gfs_seamless', 'gfs_hrrr', 'icon_seamless', 'gem_seamless'];
    const env = setup([NIGHT_STORM], { failModels: all });
    await expect(runPull('morning', env.deps())).rejects.toThrow(/no forecast models/);
    const mv = (await env.store.get<MorningView>('views', 'morning'))!;
    expect(mv).not.toBeNull();
    expect(mv.resorts[0]!.today).toBeNull();
    expect(mv.resorts[0]!.headline).toMatch(/unavailable/);
    expect(mv.resorts[0]!.overnight.usable).toBe(true); // SNOTEL still reported
  });

  it('never records today\'s morning in the verification ledger at 5:30 am (models have already seen the snow)', async () => {
    const env = setup([NIGHT_STORM]);
    await runPull('morning', env.deps());
    expect(await env.store.get('ledger', '2026-11-26')).toBeNull();
    const tomorrow = (await env.store.get<LedgerDoc>('ledger', '2026-11-27'))!;
    expect(Object.values(tomorrow.entries)[0]!.leadHours).toBe(26); // 5:30 am → 7 am next day = 25.5 h, rounded
  });

  it('stores forecast runs and archives raw SNOTEL', async () => {
    const env = setup([NIGHT_STORM]);
    await runPull('morning', env.deps());
    expect(env.store.ids('forecastRuns').length).toBe(7 * 6); // 7 locations × 6 models
    expect(env.store.ids('forecastLatest').length).toBe(7 * 6); // latest-run pointers for the stale fallback
    expect(env.store.ids('obs').sort()).toEqual(['beaver-ck-village', 'mccoy-park', 'vail-mtn']);
    expect(env.store.ids('obsArchive').some((i) => i.startsWith('vail-mtn__2026-11-26'))).toBe(true);
  });
});

describe('evening pull and the forecast-vs-actual loop', () => {
  // Storm tomorrow morning: Nov 26 18:00 MST → Nov 27 04:00 MST. Models say 1.0 mm/h; the ground gets 0.5 mm/h (models run wet).
  const TOMORROW_STORM: Storm = { start: utc(2026, 11, 27, 1), end: utc(2026, 11, 27, 11), fcMmHr: 1.0, obsMmHr: 0.5, tempMid: 14 };

  it('evening briefing looks at tomorrow and reports change since this morning', async () => {
    const env = setup([TOMORROW_STORM]);
    await runPull('morning', env.deps()); // before anything fell (storm not yet started)
    env.setNow(NOW_EVENING);
    const res = await runPull('evening', env.deps());
    expect(res.viewsWritten.sort()).toEqual(['evening', 'outlook', 'trends']);
    const ev = (await env.store.get<EveningView>('views', 'evening'))!;
    expect(ev.tomorrow).toBe('2026-11-27');
    const vail = ev.resorts.find((r) => r.resort === 'vail')!;
    expect(vail.tomorrow!.date).toBe('2026-11-27');
    expect(vail.tomorrow!.snow24.median).toBeGreaterThan(3);
    expect(vail.tomorrow!.verdict).not.toBe('wait');
    expect(vail.change).not.toBeNull();
    expect(vail.next).toHaveLength(3);
    expect(await env.store.get('viewsArchive', 'evening_2026-11-26')).not.toBeNull();
  });

  it('tomorrow\'s rating still sees the storm that fell today (48 h window is fully covered)', async () => {
    const env = setup([NIGHT_STORM]); // 7" ended at 6 am today
    env.setNow(NOW_EVENING);
    await runPull('evening', env.deps());
    const ev = (await env.store.get<EveningView>('views', 'evening'))!;
    const t = ev.resorts.find((r) => r.resort === 'vail')!.tomorrow!;
    expect(t.snow24.median).toBe(0);
    expect(t.snow48In).toBeGreaterThan(5);
    expect(t.powder.stars).toBeGreaterThanOrEqual(1.5);
  });

  it('records the ledger, verifies against SNOTEL once the morning is final, and builds a scorecard', async () => {
    const env = setup([TOMORROW_STORM]);
    env.setNow(NOW_EVENING);
    await runPull('evening', env.deps()); // forecast issued ~12 h before the 7 am window closes
    const ledger = (await env.store.get<LedgerDoc>('ledger', '2026-11-27'))!;
    const entry = Object.values(ledger.entries)[0]!;
    expect(entry.leadHours).toBe(12);
    // 10 h × 1.0 mm = 10 mm = 0.39" at the ECMWF model.
    expect(entry.byResort['vail']!['ecmwf_ifs025']).toBeCloseTo(0.39, 2);
    expect(entry.byResort['vail']!['gfs_seamless']).toBeCloseTo(0.51, 2); // runs wet (×1.3)

    // 5:30 am on Nov 28 → the Nov 27 ski morning is final (window closed > 6 h ago) and gets scored.
    env.setNow(utc(2026, 11, 28, 12, 30));
    await runPull('morning', env.deps());
    const act = (await env.store.get<DayActuals>('actuals', '2026-11-27'))!;
    expect(act.final).toBe(true);
    expect(act.byResort['vail']!.liquidIn).toBeCloseTo(0.2, 1); // 10 h × 0.5 mm
    expect(act.byResort['vail']!.usable).toBe(true);

    const ver = (await env.store.get<VerificationDoc>('verification', '2026-11-27'))!;
    const d0 = ver.scored['vail']!['d0']!;
    expect(d0['ecmwf_ifs025']!.err).toBeCloseTo(0.39 - 0.2, 1);
    expect(d0['ensemble']!.fc).toBeGreaterThan(0.3);

    const sc = (await env.store.get<Scorecard>('scorecard', '2026-27'))!;
    const row = sc.rows.find((r) => r.resort === 'vail' && r.bucket === 'd0' && r.model === 'gfs_seamless')!;
    expect(row.n).toBe(1);
    expect(row.bias).toBeGreaterThan(0.25);
    expect(row.wetRatio).toBeGreaterThan(2);
    expect(row.falseAlarms).toBe(1); // forecast 0.51" ≥ 0.25" powder-day threshold, observed 0.2" < threshold
    expect(sc.recent[0]!.observedInches).toBeCloseTo(3.2, 0); // 0.2" liquid at the cold-storm ratio
  });

  it('trends view totals only final days', async () => {
    const env = setup([TOMORROW_STORM]);
    env.setNow(utc(2026, 11, 28, 12, 30));
    await runPull('morning', env.deps());
    const tv = (await env.store.get<TrendsView>('views', 'trends'))!;
    const vail = tv.totals.find((t) => t.resort === 'vail')!;
    expect(vail.seasonIn).toBeGreaterThan(1.5);
    expect(Object.keys(tv.depthHistory)).toHaveLength(3);
    expect(tv.depthHistory['vail-mtn']).toHaveLength(30);
  });
});
