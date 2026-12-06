import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { JOURNAL_TAGS } from '../src/config';
import { JournalEntry, JournalEntrySchema, buildJournalContext, offsetFromDiffs, recalibrate, updateRatioSuggestion } from '../src/journal';
import { MemoryStore } from '../src/store/memory';
import { MorningView } from '../src/domain/views';
import { DayActuals } from '../src/domain/verify';

describe('journal schema', () => {
  const ok = { date: '2026-11-26', resort: 'vail', powder: 4.5, groomer: 3, tags: ['blower_pow', 'bluebird'], notes: 'untracked till 11' };
  it('accepts a valid entry and fills defaults', () => {
    const e = JournalEntrySchema.parse({ date: '2026-11-26', resort: 'vail' });
    expect(e).toMatchObject({ skied: true, powder: null, groomer: null, tags: [], notes: '' });
    expect(JournalEntrySchema.safeParse(ok).success).toBe(true);
  });
  it('rejects bad scores, tags, dates, resorts', () => {
    expect(JournalEntrySchema.safeParse({ ...ok, powder: 4.3 }).success).toBe(false);
    expect(JournalEntrySchema.safeParse({ ...ok, powder: 6 }).success).toBe(false);
    expect(JournalEntrySchema.safeParse({ ...ok, tags: ['nope'] }).success).toBe(false);
    expect(JournalEntrySchema.safeParse({ ...ok, date: '11/26/2026' }).success).toBe(false);
    expect(JournalEntrySchema.safeParse({ ...ok, resort: 'aspen' }).success).toBe(false);
    expect(JournalEntrySchema.safeParse({ ...ok, notes: 'x'.repeat(1001) }).success).toBe(false);
  });
});

describe('firestore.rules stays in sync with the code', () => {
  const rules = readFileSync(join(__dirname, '../../firestore.rules'), 'utf8');
  it('allows exactly the journal tags the code defines', () => {
    const block = rules.slice(rules.indexOf('tags.hasOnly('), rules.indexOf('request.resource.data.notes is string'));
    const inRules = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(inRules).toEqual([...JOURNAL_TAGS].sort());
  });
  it('keeps server-written collections closed to clients', () => {
    expect(rules).toMatch(/match \/\{document=\*\*\} \{ allow read, write: if false; \}/);
    for (const c of ['journalContext', 'actuals', 'ledger', 'forecastRuns']) expect(rules).not.toMatch(new RegExp(`match /${c}/`));
  });
  it('restricts journal access to the owner and the schema fields', () => {
    expect(rules).toMatch(/match \/journal\/\{id\}/);
    expect(rules).toContain("hasOnly(['date', 'resort', 'skied', 'powder', 'groomer', 'resortReportedIn', 'worth', 'tags', 'notes', 'updatedAt'])");
  });
});

describe('calibration', () => {
  it('stays at zero until there is enough data, then shrinks toward the mean difference', () => {
    expect(offsetFromDiffs([1, 1, 1])).toBe(0);
    const o = offsetFromDiffs(Array(12).fill(1)); // he consistently rates 1 star above us
    expect(o).toBeGreaterThan(0.25);
    expect(o).toBeLessThan(1); // shrinkage keeps it below the raw mean
    expect(offsetFromDiffs(Array(40).fill(-3))).toBe(-1); // clamped
  });

  async function seed(store: MemoryStore, n: number, his: number, ours: number) {
    for (let i = 0; i < n; i++) {
      const id = `e${String(i).padStart(2, '0')}`;
      const date = `2026-12-${String(i + 1).padStart(2, '0')}`;
      const entry: JournalEntry = { date, resort: 'vail', skied: true, powder: his, groomer: null, resortReportedIn: null, worth: null, tags: ['wind_effect'], notes: '' };
      await store.set('journal', id, entry);
      await store.set('journalContext', id, { entryId: id, date, resort: 'vail', predicted: { powderStars: ours, groomerStars: 3, snowIn: 4, confidence: 0.8 }, observed: null, conditions: null, createdAt: 0 });
    }
  }

  it('learns that he rates powder higher than we do, per tag too', async () => {
    const store = new MemoryStore();
    await seed(store, 12, 4.5, 3);
    const cal = await recalibrate(store, 1);
    expect(cal.powder).toBeGreaterThan(0.25);
    expect(cal.groomer).toBe(0);
    expect(cal.n.powder).toBe(12);
    expect(cal.byTag['wind_effect']).toMatchObject({ n: 12, meanPowderDiff: 1.5 });
    expect(await store.get('config', 'calibration')).toMatchObject({ powder: cal.powder });
  });

  it('ignores days he did not ski and other resorts', async () => {
    const store = new MemoryStore();
    await seed(store, 12, 5, 2);
    for (const id of ['e00', 'e01', 'e02']) await store.set('journal', id, { date: '2026-12-01', resort: 'other', skied: true, powder: 5, groomer: null, tags: [], notes: '' });
    const cal = await recalibrate(store, 1);
    expect(cal.n.powder).toBe(9);
  });

  it('attaches predicted vs observed context from the archived morning report and actuals', async () => {
    const store = new MemoryStore();
    await store.set('viewsArchive', 'morning_2026-12-05', { resorts: [{ resort: 'vail', today: { powder: { stars: 4 }, groomer: { stars: 3 }, snow24: { median: 6 }, confidence: 0.9, conditions: { overnightLowF: 12, topGustMph: 20, topTempF: 8 } } }] } as unknown as MorningView);
    await store.set('actuals', '2026-12-05', { byResort: { vail: { usable: true, inches: 7.2, liquidIn: 0.72, observedRatio: 11 } } } as unknown as DayActuals);
    const ctx = await buildJournalContext(store, 'x', { date: '2026-12-05', resort: 'vail', skied: true, powder: 5, groomer: null, resortReportedIn: 4, worth: null, tags: [], notes: '' }, 99);
    expect(ctx.resortReportedIn).toBe(4);
    expect(ctx.predicted).toEqual({ powderStars: 4, groomerStars: 3, snowIn: 6, confidence: 0.9 });
    expect(ctx.observed).toEqual({ inches: 7.2, liquidIn: 0.72, ratio: 11 });
    // A day with no archive still produces a (null-prediction) context rather than failing.
    const none = await buildJournalContext(store, 'y', { date: '2026-12-06', resort: 'vail', skied: true, powder: 3, groomer: null, resortReportedIn: null, worth: null, tags: [], notes: '' }, 99);
    expect(none.predicted).toBeNull();
  });
});

describe('ratio suggestion', () => {
  it('needs several storms, bounds the result, and is a suggestion only', async () => {
    const store = new MemoryStore();
    const mk = (ratio: number) => ({ final: true, byResort: { vail: { usable: true, observedRatio: ratio } } });
    for (let i = 0; i < 3; i++) await store.set('actuals', `2026-12-0${i + 1}`, mk(11));
    const NOW = Date.UTC(2026, 11, 10, 18);
    expect((await updateRatioSuggestion(store, NOW)).suggested).toBeNull(); // only 3 storms
    for (let i = 3; i < 7; i++) await store.set('actuals', `2026-12-0${i + 1}`, mk(30));
    const r = await updateRatioSuggestion(store, NOW);
    expect(r.n).toBe(7);
    expect(r.suggested).toBe(20); // clamped to the upper bound
    expect(await store.get('config', 'app')).toBeNull(); // never auto-applied
  });
});

describe('learning stats', () => {
  it('groups hindsight answers by our verdict, and measures the station-vs-resort gap', async () => {
    const store = new MemoryStore();
    const mk = async (i: number, verdict: 'go' | 'maybe' | 'wait', worth: 'yes' | 'meh' | 'no' | null, measured: number, reported: number | null) => {
      const id = `s${i}`;
      const entry: JournalEntry = { date: `2026-12-${String(i + 1).padStart(2, '0')}`, resort: 'vail', skied: worth !== null, powder: 4, groomer: null, resortReportedIn: reported, worth, tags: [] , notes: '' };
      await store.set('journal', id, entry);
      await store.set('journalContext', id, { entryId: id, date: entry.date, resort: 'vail', predicted: { powderStars: 4, groomerStars: 3, snowIn: 4, confidence: 0.8, verdict }, observed: { inches: measured, liquidIn: measured / 10, ratio: null }, resortReportedIn: reported, worth, conditions: null, createdAt: 0 });
    };
    await mk(0, 'go', 'yes', 2, 4);
    await mk(1, 'go', 'yes', 3, 5);
    await mk(2, 'go', 'meh', 4, 6);
    await mk(3, 'wait', 'no', 0, null);
    await mk(4, 'maybe', null, 1, null);
    const cal = await recalibrate(store, 1);
    expect(cal.verdicts?.go).toEqual({ n: 3, yes: 2, meh: 1, no: 0 });
    expect(cal.verdicts?.wait).toEqual({ n: 1, yes: 0, meh: 0, no: 1 });
    expect(cal.verdicts?.maybe.n).toBe(0);
    expect(cal.resortGap?.vail?.n).toBe(3);
    expect(cal.resortGap?.vail?.factor).toBeCloseTo(15 / 9, 2);
    expect(cal.entries?.total).toBe(5);
  });
});
