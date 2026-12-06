import { z } from 'zod';
import { JOURNAL_TAGS, SNOW } from './config';
import { medianRatio } from './domain/actuals';
import { addDays, denverDate } from './time';
import { DayActuals } from './domain/verify';
import { Store } from './store/store';
import { MorningView } from './domain/views';

/**
 * Ski journal. Griffin writes entries from the site (Firestore rules restrict writes to him and validate
 * the same shape). A trigger then attaches a *server-written* context doc: what we predicted and what
 * SNOTEL measured that morning. That pairing is the training signal for calibration.
 */

const halfStar = z
  .number()
  .min(0)
  .max(5)
  .refine((x) => Math.abs(x * 2 - Math.round(x * 2)) < 1e-9, 'half-star steps only');

export const JournalEntrySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  resort: z.enum(['vail', 'beaver-creek', 'other']),
  skied: z.boolean().default(true),
  powder: halfStar.nullable().default(null),
  groomer: halfStar.nullable().default(null),
  /** New snow the resort itself reported for that morning, inches (his ground truth for calibrating our measurement). */
  resortReportedIn: z.number().min(0).max(60).nullable().default(null),
  /**
   * Hindsight verdict on the morning. If he skied: was skipping work worth it? If he didn't: was it a Go-worthy
   * morning anyway (he missed out)? Same scale either way, so it trains the Go/Watch/Wait calls directly.
   */
  worth: z.enum(['yes', 'meh', 'no']).nullable().default(null),
  tags: z.array(z.enum(JOURNAL_TAGS)).max(JOURNAL_TAGS.length).default([]),
  notes: z.string().max(1000).default(''),
});
export type JournalEntry = z.infer<typeof JournalEntrySchema>;

export interface JournalContext {
  entryId: string;
  date: string;
  resort: string;
  /** Our call for that morning (from the archived morning report). */
  predicted: { powderStars: number; groomerStars: number; snowIn: number; confidence: number; verdict?: 'go' | 'maybe' | 'wait' } | null;
  /** SNOTEL-measured new snow for that morning's 24 h window. */
  observed: { inches: number; liquidIn: number; ratio: number | null } | null;
  /** What the resort reported (typed in by him), to compare with `observed`. */
  resortReportedIn: number | null;
  worth: 'yes' | 'meh' | 'no' | null;
  /** Conditions snapshot for tag analysis. */
  conditions: { overnightLowF: number | null; topGustMph: number | null; topTempF: number | null } | null;
  createdAt: number;
}

export async function buildJournalContext(store: Store, entryId: string, entry: JournalEntry, now: number): Promise<JournalContext> {
  const morning = await store.get<MorningView>('viewsArchive', `morning_${entry.date}`);
  const actuals = await store.get<DayActuals>('actuals', entry.date);
  const rm = entry.resort === 'other' ? undefined : morning?.resorts.find((r) => r.resort === entry.resort);
  const t = rm?.today ?? null;
  const act = entry.resort === 'other' ? undefined : actuals?.byResort[entry.resort];
  return {
    entryId,
    date: entry.date,
    resort: entry.resort,
    predicted: t ? { powderStars: t.powder.stars, groomerStars: t.groomer.stars, snowIn: t.snow24.median, confidence: t.confidence, verdict: t.verdict } : null,
    observed: act?.usable ? { inches: act.inches, liquidIn: act.liquidIn, ratio: act.observedRatio } : null,
    resortReportedIn: entry.resortReportedIn,
    worth: entry.worth,
    conditions: t ? { overnightLowF: t.conditions.overnightLowF, topGustMph: t.conditions.topGustMph, topTempF: t.conditions.topTempF } : null,
    createdAt: now,
  };
}

export interface Calibration {
  updatedAt: number;
  /** Star offsets applied to ratings (clamped ±1). Zero until enough data. */
  powder: number;
  groomer: number;
  n: { powder: number; groomer: number };
  /** Mean (his − ours) per tag, for insight only. */
  byTag: Record<string, { n: number; meanPowderDiff: number | null; meanGroomerDiff: number | null }>;
  /** Entries seen / usable for star calibration (progress toward MIN_N). */
  entries?: { total: number; scored: number; minForOffsets: number };
  /** Hindsight "worth it" answers grouped by what we called that morning. Insight only, never auto-applied. */
  verdicts?: Record<'go' | 'maybe' | 'wait', { n: number; yes: number; meh: number; no: number }>;
  /** Station-measured vs resort-reported new snow, per resort. `factor` = reported / measured once n ≥ 3. */
  resortGap?: Record<string, { n: number; meanMeasuredIn: number; meanReportedIn: number; factor: number | null }>;
}

const MIN_N = 8;
const WINDOW = 30;

/** Shrunken mean difference between his stars and ours over the last WINDOW entries. */
export function offsetFromDiffs(diffs: number[]): number {
  if (diffs.length < MIN_N) return 0;
  const recent = diffs.slice(-WINDOW);
  const mean = recent.reduce((a, b) => a + b, 0) / recent.length;
  const shrunk = mean * (recent.length / (recent.length + 10));
  return Math.round(Math.max(-1, Math.min(1, shrunk)) * 4) / 4; // quarter-star resolution
}

export async function recalibrate(store: Store, now: number): Promise<Calibration> {
  const entries = await store.list<JournalEntry>('journal', { limit: 500 });
  const ctxs = new Map((await store.list<JournalContext>('journalContext', { limit: 500 })).map((c) => [c.id, c.data]));
  const powderDiffs: number[] = [];
  const groomerDiffs: number[] = [];
  const byTag: Calibration['byTag'] = {};
  const verdicts: NonNullable<Calibration['verdicts']> = { go: { n: 0, yes: 0, meh: 0, no: 0 }, maybe: { n: 0, yes: 0, meh: 0, no: 0 }, wait: { n: 0, yes: 0, meh: 0, no: 0 } };
  const gap: Record<string, { n: number; measured: number; reported: number }> = {};
  let total = 0;
  const acc: Record<string, { n: number; p: number[]; g: number[] }> = {};
  for (const { id, data } of [...entries].sort((a, b) => (a.data.date + a.id).localeCompare(b.data.date + b.id))) {
    const c = ctxs.get(id);
    if (data.resort !== 'other') total++;
    if (c && data.resort !== 'other') {
      if (c.predicted?.verdict && data.worth) {
        const v = verdicts[c.predicted.verdict];
        v.n++;
        v[data.worth]++;
      }
      if (data.resortReportedIn !== null && data.resortReportedIn !== undefined && c.observed) {
        const g = (gap[data.resort] ??= { n: 0, measured: 0, reported: 0 });
        g.n++;
        g.measured += c.observed.inches;
        g.reported += data.resortReportedIn;
      }
    }
    if (!c?.predicted || !data.skied || data.resort === 'other') continue;
    const pd = data.powder === null ? null : data.powder - c.predicted.powderStars;
    const gd = data.groomer === null ? null : data.groomer - c.predicted.groomerStars;
    if (pd !== null) powderDiffs.push(pd);
    if (gd !== null) groomerDiffs.push(gd);
    for (const tag of data.tags) {
      const a = (acc[tag] ??= { n: 0, p: [], g: [] });
      a.n++;
      if (pd !== null) a.p.push(pd);
      if (gd !== null) a.g.push(gd);
    }
  }
  const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);
  for (const [tag, a] of Object.entries(acc)) byTag[tag] = { n: a.n, meanPowderDiff: avg(a.p), meanGroomerDiff: avg(a.g) };
  const cal: Calibration = {
    updatedAt: now,
    powder: offsetFromDiffs(powderDiffs),
    groomer: offsetFromDiffs(groomerDiffs),
    n: { powder: powderDiffs.length, groomer: groomerDiffs.length },
    byTag,
    entries: { total, scored: Math.max(powderDiffs.length, groomerDiffs.length), minForOffsets: MIN_N },
    verdicts,
    resortGap: Object.fromEntries(
      Object.entries(gap).map(([r, g]) => [
        r,
        {
          n: g.n,
          meanMeasuredIn: Math.round((g.measured / g.n) * 10) / 10,
          meanReportedIn: Math.round((g.reported / g.n) * 10) / 10,
          factor: g.n >= 3 && g.measured >= 1 ? Math.round(Math.max(0.5, Math.min(3, g.reported / g.measured)) * 100) / 100 : null,
        },
      ]),
    ),
  };
  await store.set('config', 'calibration', cal);
  return cal;
}

/** Suggest (not auto-apply) a local snow-to-liquid ratio from observed storms. */
export async function updateRatioSuggestion(store: Store, now: number): Promise<{ suggested: number | null; n: number }> {
  // Recent days only: ids are dates, so list the current and two previous months by prefix (ascending).
  const today = denverDate(now);
  const months = [today.slice(0, 7), addDays(today.slice(0, 7) + '-01', -1).slice(0, 7), addDays(addDays(today.slice(0, 7) + '-01', -1).slice(0, 7) + '-01', -1).slice(0, 7)];
  const docs = (await Promise.all(months.map((m) => store.list<DayActuals>('actuals', { prefix: m, limit: 40 })))).flat().sort((a, b) => a.id.localeCompare(b.id));
  const ratios: number[] = [];
  for (const { data } of docs.slice(-60)) {
    if (!data.final) continue;
    for (const a of Object.values(data.byResort)) if (a.usable && a.observedRatio !== null) ratios.push(a.observedRatio);
  }
  const med = medianRatio(ratios);
  const [lo, hi] = SNOW.ratioBounds;
  const suggested = med === null || ratios.length < 5 ? null : Math.round(Math.max(lo, Math.min(hi, med)) * 10) / 10;
  await store.set('config', 'ratioSuggestion', { updatedAt: now, suggested, n: ratios.length, note: 'median of depth/SWE over storms ≥0.3" liquid; depth settles, so this reads low. Not applied automatically.' });
  return { suggested, n: ratios.length };
}
