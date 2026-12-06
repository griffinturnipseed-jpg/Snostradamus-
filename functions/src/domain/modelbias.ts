import { Store } from '../store/store';
import { VerificationDoc } from './verify';

/**
 * Per-model bias correction learned from the forecast ledger.
 *
 * Every finished ski morning we already compare each model's 24 h liquid forecast with what SNOTEL measured
 * (verification docs). A model that runs dry or wet at our station is nudged toward reality before the
 * ensemble median is taken. This is deliberately timid: only wet days count, only near-term leads, the factor is
 * shrunk toward 1 until there is plenty of evidence, and it is clamped. Raw model values are never altered in the
 * ledger, so the learning can't feed on its own corrections.
 */

export interface ModelBias {
  updatedAt: number;
  /** Multiplier applied to each model's liquid forecast (1 = no change). Only models with enough evidence appear. */
  factors: Record<string, number>;
  /** Evidence per model: wet rows used and the raw (unshrunk) observed/forecast ratio. */
  models: Record<string, { n: number; rawRatio: number | null; factor: number }>;
  minRows: number;
}

const NEAR_BUCKETS = new Set(['d0', 'd1', 'd2-3']);
const WET_SIGNAL = 0.05; // liquid inches: a row counts only if the model or the station saw at least this
export const BIAS_MIN_ROWS = 10;
const SHRINK_K = 15;
const CLAMP: [number, number] = [0.75, 1.35];

export function computeModelBias(docs: VerificationDoc[], now: number): ModelBias {
  const acc: Record<string, { n: number; fc: number; obs: number }> = {};
  for (const d of docs) {
    for (const buckets of Object.values(d.scored)) {
      for (const [bucket, rows] of Object.entries(buckets)) {
        if (!NEAR_BUCKETS.has(bucket)) continue;
        for (const [model, r] of Object.entries(rows)) {
          if (model === 'ensemble') continue;
          if (r.fc < WET_SIGNAL && r.obs < WET_SIGNAL) continue;
          const a = (acc[model] ??= { n: 0, fc: 0, obs: 0 });
          a.n++;
          a.fc += r.fc;
          a.obs += r.obs;
        }
      }
    }
  }
  const factors: ModelBias['factors'] = {};
  const models: ModelBias['models'] = {};
  for (const [model, a] of Object.entries(acc)) {
    const raw = a.fc >= 0.3 ? a.obs / a.fc : null;
    let factor = 1;
    if (raw !== null && a.n >= BIAS_MIN_ROWS) {
      const w = a.n / (a.n + SHRINK_K);
      factor = Math.round(Math.max(CLAMP[0], Math.min(CLAMP[1], 1 + (raw - 1) * w)) * 100) / 100;
      if (Math.abs(factor - 1) >= 0.03) factors[model] = factor;
    }
    models[model] = { n: a.n, rawRatio: raw === null ? null : Math.round(raw * 100) / 100, factor };
  }
  return { updatedAt: now, factors, models, minRows: BIAS_MIN_ROWS };
}

export async function updateModelBias(store: Store, now: number): Promise<ModelBias> {
  const docs = (await store.list<VerificationDoc>('verification', { limit: 400 })).map((d) => d.data);
  const bias = computeModelBias(docs, now);
  await store.set('config', 'modelBias', bias);
  return bias;
}
