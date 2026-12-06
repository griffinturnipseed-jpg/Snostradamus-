import { useState } from 'react';
import { dayNum, dowShort, fmtInches, fmtRange, trendTag, type ResortCall, verdictName } from '../lib/derive';
import type { DayForecast, OutlookView, ResortId } from '../lib/types';
import { Chip, GROOMER, POWDER, Stars } from './parts';

interface Row {
  date: string;
  label: string;
  num: string;
  day: DayForecast;
  /** Snow line under the verdict chip. */
  snow: string;
  isCall: boolean;
}

/** The day's call for each mountain plus the next five days of stars, one resort at a time. */
export function FiveDay({ calls, outlook, target, when }: { calls: ResortCall[]; outlook: OutlookView | null; target: string; when: 'today' | 'tomorrow' | 'stale' }) {
  const withDay = calls.filter((c) => c.day);
  const [pick, setPick] = useState<ResortId | null>(null);
  if (!withDay.length) return null;
  const active = withDay.find((c) => c.resort === pick) ?? [...withDay].sort((a, b) => Math.max(b.day!.powder.stars, b.day!.groomer.stars) - Math.max(a.day!.powder.stars, a.day!.groomer.stars))[0]!;

  const callDay = active.day!;
  const rows: Row[] = [
    {
      date: target,
      label: when === 'tomorrow' ? 'Tomorrow' : 'Today',
      num: dayNum(target),
      day: callDay,
      snow: active.measured ? `${fmtInches(active.measured.inches)} measured` : fmtRange(callDay.snow24),
      isCall: true,
    },
  ];
  const upcoming = (outlook?.resorts.find((r) => r.resort === active.resort)?.days ?? [])
    .filter((d) => d.date > target)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 5);
  for (const d of upcoming) rows.push({ date: d.date, label: dowShort(d.date), num: dayNum(d.date), day: d, snow: fmtRange(d.snow24), isCall: false });

  return (
    <section className="sec" aria-label="Forecast">
      <h2 className="h2" style={{ marginTop: 0 }}>
        The mountains
      </h2>
      <div className="label" style={{ marginTop: 8 }}>
        {when === 'tomorrow' ? 'Tomorrow’s call' : 'Today’s call'} and the next 5 days
      </div>
      <div className="seg" style={{ gridTemplateColumns: `repeat(${withDay.length}, 1fr)` }} role="group" aria-label="Resort">
        {withDay.map((c) => (
          <button key={c.resort} type="button" className={c.resort === active.resort ? 'on' : ''} aria-pressed={c.resort === active.resort} onClick={() => setPick(c.resort)}>
            {c.name} · {verdictName(c.day!.verdict)}
          </button>
        ))}
      </div>
      <div style={{ marginTop: 6 }}>
        {rows.map((r) => (
          <div key={r.date} className="day" style={r.isCall ? { background: 'var(--tan)', margin: '0 -24px', padding: '18px 24px' } : undefined}>
            <div className="d">
              <div className="label" style={r.label.length > 3 ? { fontSize: 10, letterSpacing: '0.06em' } : undefined}>
                {r.label}
              </div>
              <div className="n">{r.num}</div>
            </div>
            <div className="m num">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <i className="sq" style={{ background: POWDER }} />
                <Stars value={r.day.powder.stars} color={POWDER} size={17} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                <i className="sq" style={{ background: GROOMER }} />
                <Stars value={r.day.groomer.stars} color={GROOMER} size={17} />
              </div>
            </div>
            <div className="c" style={{ width: 92 }}>
              <Chip verdict={r.day.verdict} />
              <div className="num" style={{ fontSize: 15, fontWeight: 600, marginTop: 8 }}>
                {r.snow}
                {trendTag(r.day) && (
                  <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--umber)', marginLeft: 6 }} title="Change in the forecast since yesterday">
                    {trendTag(r.day)}
                  </span>
                )}
              </div>
              <div className="num" style={{ fontSize: 12, color: 'var(--umber)', marginTop: 2 }}>
                {r.day.conditions.topTempF !== null ? `${Math.round(r.day.conditions.topTempF)}°` : '—'}
                {r.day.conditions.topWindMph !== null ? ` · ${Math.round(r.day.conditions.topWindMph)} mph` : ''}
              </div>
            </div>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 14, fontSize: 12, lineHeight: 1.5, color: 'var(--umber)' }}>
        Red is powder, blue is groomer. Snow is the forecast for the morning; temperature and wind are at the summit. ▲ ▼ show how the forecast moved since yesterday.
      </div>
    </section>
  );
}
