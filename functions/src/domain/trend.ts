import { ResortId } from '../config';
import { HOUR_MS } from '../time';
import { LedgerDoc } from './verify';

/** How the pure ensemble forecast of each ski morning moved since about a day ago. */
export interface LedgerTrend {
  deltaLiquidIn: number;
  sinceHours: number;
}
export type TrendsByDate = Record<string, Partial<Record<ResortId, LedgerTrend>>>;

const TARGET_GAP_H = 24;
const TOLERANCE_H = 8;

/**
 * Compare this pull's ledger entry with the one closest to 24 h earlier (±8 h). Only dates this pull
 * actually recorded are covered — later runs of the same day contain hours that have already happened.
 */
export function ledgerTrends(docs: Record<string, LedgerDoc>, pullId: string): TrendsByDate {
  const out: TrendsByDate = {};
  for (const [date, doc] of Object.entries(docs)) {
    const cur = doc.entries[pullId];
    if (!cur) continue;
    let prev: (typeof cur) | null = null;
    let bestGap = Infinity;
    for (const e of Object.values(doc.entries)) {
      if (e.pullId === pullId || e.pulledAt >= cur.pulledAt) continue;
      const gap = Math.abs((cur.pulledAt - e.pulledAt) / HOUR_MS - TARGET_GAP_H);
      if (gap <= TOLERANCE_H && gap < bestGap) {
        bestGap = gap;
        prev = e;
      }
    }
    if (!prev) continue;
    const row: TrendsByDate[string] = {};
    for (const [resort, models] of Object.entries(cur.byResort)) {
      const before = prev.byResort[resort]?.ensemble;
      const now = models.ensemble;
      if (typeof before !== 'number' || typeof now !== 'number') continue;
      row[resort as ResortId] = { deltaLiquidIn: Math.round((now - before) * 1000) / 1000, sinceHours: Math.round((cur.pulledAt - prev.pulledAt) / HOUR_MS) };
    }
    if (Object.keys(row).length) out[date] = row;
  }
  return out;
}
