import { describe, expect, it } from 'vitest';
import { computeModelBias } from '../src/domain/modelbias';
import { VerificationDoc } from '../src/domain/verify';

/** One verification doc per day: a model's forecast vs what the station measured. */
function docs(n: number, rows: (i: number) => Record<string, { fc: number; obs: number }>): VerificationDoc[] {
  return Array.from({ length: n }, (_, i) => {
    const r = rows(i);
    const obs = Object.values(r)[0]!.obs;
    const row = Object.fromEntries(Object.entries(r).map(([m, v]) => [m, { fc: v.fc, obs: v.obs, err: v.fc - v.obs, leadHours: 20 }]));
    return { date: `2026-12-${String(i + 1).padStart(2, '0')}`, observed: { vail: obs }, scored: { vail: { d0: row } } };
  });
}

describe('computeModelBias', () => {
  it('pulls a model that runs wet toward the station, shrunk and clamped, and leaves an accurate one alone', () => {
    const d = docs(12, () => ({ wet: { fc: 0.4, obs: 0.2 }, good: { fc: 0.3, obs: 0.3 } }));
    const b = computeModelBias(d, 1);
    expect(b.models.wet?.rawRatio).toBe(0.5);
    // shrink weight 12/27 → 1 + (0.5-1)*0.444 = 0.78
    expect(b.factors.wet).toBeCloseTo(0.78, 2);
    expect(b.factors.good).toBeUndefined();
  });

  it('does nothing until there is enough evidence', () => {
    const b = computeModelBias(docs(6, () => ({ wet: { fc: 0.4, obs: 0.1 } })), 1);
    expect(b.factors).toEqual({});
  });

  it('ignores dry days, far-lead forecasts and the ensemble row', () => {
    const dry = docs(20, () => ({ wet: { fc: 0.01, obs: 0.0 } }));
    expect(computeModelBias(dry, 1).models.wet).toBeUndefined();
    const far = docs(20, () => ({ wet: { fc: 0.4, obs: 0.1 } })).map((x) => ({ ...x, scored: { vail: { 'd8-10': x.scored.vail!.d0! } } }));
    expect(computeModelBias(far, 1).models.wet).toBeUndefined();
    const ens = docs(20, () => ({ ensemble: { fc: 0.4, obs: 0.1 } }));
    expect(computeModelBias(ens, 1).models.ensemble).toBeUndefined();
  });

  it('clamps extreme corrections', () => {
    const b = computeModelBias(docs(60, () => ({ dry: { fc: 0.1, obs: 0.5 } })), 1);
    expect(b.factors.dry).toBe(1.35);
  });
});
