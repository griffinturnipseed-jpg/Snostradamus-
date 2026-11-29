import { useState } from 'react';
import { dayNum, dowShort, fmtRange, resortShort } from '../lib/derive';
import type { OutlookView, ResortId } from '../lib/types';
import { Chip, GROOMER, POWDER, Stars } from './parts';

const NAMES: Record<ResortId, string> = { vail: 'Vail', 'beaver-creek': 'Beaver Creek' };

/** Five-day star forecast, one resort at a time, in the spirit of a surf-report outlook. */
export function FiveDay({ outlook, initial }: { outlook: OutlookView; initial?: ResortId }) {
  const resorts = outlook.resorts.filter((r) => r.days.length > 0);
  const [pick, setPick] = useState<ResortId | null>(initial ?? null);
  if (!resorts.length) return null;
  const active = resorts.find((r) => r.resort === pick) ?? resorts[0]!;
  const days = [...active.days].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 5);

  return (
    <section className="sec" aria-label="Five-day forecast">
      <div className="label">Next 5 days</div>
      <h2 className="h2">Star forecast</h2>
      {resorts.length > 1 && (
        <div className="seg" style={{ gridTemplateColumns: `repeat(${resorts.length}, 1fr)` }} role="group" aria-label="Resort">
          {resorts.map((r) => (
            <button key={r.resort} type="button" className={r.resort === active.resort ? 'on' : ''} aria-pressed={r.resort === active.resort} onClick={() => setPick(r.resort)}>
              {NAMES[r.resort] ?? resortShort(r.resort)}
            </button>
          ))}
        </div>
      )}
      <div style={{ marginTop: 6 }}>
        {days.map((d) => (
          <div key={d.date} className="day">
            <div className="d">
              <div className="label">{dowShort(d.date)}</div>
              <div className="n">{dayNum(d.date)}</div>
            </div>
            <div className="m num">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <i className="sq" style={{ background: POWDER }} />
                <Stars value={d.powder.stars} color={POWDER} size={17} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                <i className="sq" style={{ background: GROOMER }} />
                <Stars value={d.groomer.stars} color={GROOMER} size={17} />
              </div>
            </div>
            <div className="c" style={{ width: 92 }}>
              <Chip verdict={d.verdict} />
              <div className="num" style={{ fontSize: 15, fontWeight: 600, marginTop: 8 }}>
                {fmtRange(d.snow24)}
              </div>
              <div className="num" style={{ fontSize: 12, color: 'var(--umber)', marginTop: 2 }}>
                {d.conditions.topTempF !== null ? `${Math.round(d.conditions.topTempF)}°` : '—'}
                {d.conditions.topWindMph !== null ? ` · ${Math.round(d.conditions.topWindMph)} mph` : ''}
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="label" style={{ marginTop: 14, textTransform: 'none', letterSpacing: 0, fontWeight: 500, fontSize: 12 }}>
        Red is powder, blue is groomer. Snow is the forecast for the morning; temperature and wind are at the summit.
      </div>
    </section>
  );
}
