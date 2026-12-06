import { useEffect, useState } from 'react';
import { Empty, Header, Loading } from '../components/parts';
import { getDocument } from '../lib/firestore';
import { fmtInches, resortShort, updatedLabel } from '../lib/derive';
import type { ViewsState } from '../lib/hooks';
import type { Calibration, ModelBias, ResortId } from '../lib/types';
import { JOURNAL_TAG_LABELS } from '../lib/derive';

const nameOf = (r: string) => (r === 'vail' ? 'Vail' : r === 'beaver-creek' ? 'Beaver Creek' : r);

function Learned() {
  const [cal, setCal] = useState<Calibration | null | undefined>(undefined);
  const [bias, setBias] = useState<ModelBias | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    getDocument<ModelBias>('config/modelBias', ac.signal)
      .then(setBias)
      .catch(() => setBias(null));
    getDocument<Calibration>('config/calibration', ac.signal)
      .then(setCal)
      .catch(() => setCal(null));
    return () => ac.abort();
  }, []);
  if (cal === undefined) return null;
  const total = cal?.entries?.total ?? 0;
  const need = cal?.entries?.minForOffsets ?? 8;
  const scored = cal?.entries?.scored ?? 0;
  const off = (x: number) => (x === 0 ? 'no adjustment yet' : `${x > 0 ? '+' : '−'}${Math.abs(x).toFixed(2)} stars`);
  const verdictRows = (['go', 'maybe', 'wait'] as const).map((k) => [k, cal?.verdicts?.[k]] as const).filter(([, v]) => v && v.n > 0);
  const tags = Object.entries(cal?.byTag ?? {})
    .filter(([, t]) => t.n >= 3 && t.meanPowderDiff !== null && Math.abs(t.meanPowderDiff) >= 0.3)
    .sort((a, b) => Math.abs(b[1].meanPowderDiff ?? 0) - Math.abs(a[1].meanPowderDiff ?? 0))
    .slice(0, 3);
  const gaps = Object.entries(cal?.resortGap ?? {});
  return (
    <div className="pad" style={{ paddingTop: 36 }}>
      <div className="label" style={{ borderBottom: '1px solid var(--ink)', paddingBottom: 10 }}>
        What it’s learned from you
      </div>
      <p style={{ fontSize: 15, lineHeight: 1.5, marginTop: 14 }}>
        {total === 0
          ? 'Nothing logged yet. Each journal entry teaches the forecast how you rate a morning.'
          : `${total} ${total === 1 ? 'day' : 'days'} logged. Star adjustments switch on at ${need} rated days${scored >= need ? '.' : `, so ${Math.max(0, need - scored)} to go.`}`}
      </p>
      {scored >= need && cal && (
        <p className="num" style={{ fontSize: 14, lineHeight: 1.6, margin: '4px 0 0', color: 'var(--umber2)' }}>
          Powder: {off(cal.powder)}. Groomer: {off(cal.groomer)}.
        </p>
      )}
      {verdictRows.length > 0 && (
        <div className="tbl" style={{ gridTemplateColumns: '1.2fr repeat(3, minmax(0, 1fr))' }}>
          <div className="h label">Our call</div>
          <div className="h label">Worth it</div>
          <div className="h label">Meh</div>
          <div className="h label">No</div>
          {verdictRows.map(([k, v], i) => (
            <Row key={k} last={i === verdictRows.length - 1} cells={[k === 'go' ? 'Go' : k === 'maybe' ? 'Watch' : 'Wait', String(v!.yes), String(v!.meh), String(v!.no)]} />
          ))}
        </div>
      )}
      {tags.length > 0 && (
        <p style={{ fontSize: 14, lineHeight: 1.55, marginTop: 14 }}>
          Biggest swings on powder:{' '}
          {tags.map(([t, d]) => `${JOURNAL_TAG_LABELS[t] ?? t} (${(d.meanPowderDiff ?? 0) > 0 ? '+' : '−'}${Math.abs(d.meanPowderDiff ?? 0).toFixed(1)})`).join(', ')}.
        </p>
      )}
      {bias && (
        <p style={{ fontSize: 14, lineHeight: 1.55, marginTop: 14 }}>
          {Object.keys(bias.factors).length === 0
            ? `Weather model corrections: none yet. Each model needs ${bias.minRows} wet mornings checked against the station first.`
            : `Weather model corrections: ${Object.entries(bias.factors)
                .map(([m, f]) => `${m.replace(/_/g, ' ')} ×${f}`)
                .join(', ')}.`}
        </p>
      )}
      {gaps.map(([r, g]) => (
        <p key={r} className="num" style={{ fontSize: 14, lineHeight: 1.55, marginTop: 14 }}>
          {nameOf(r)}: station averaged {g.meanMeasuredIn}″, the resort reported {g.meanReportedIn}″ ({g.n} {g.n === 1 ? 'day' : 'days'}
          {g.factor ? `; the resort runs about ${g.factor}× the station` : `; needs 3 days`}).
        </p>
      ))}
    </div>
  );
}

export function Trends({ state, nowMs }: { state: ViewsState; nowMs: number }) {
  const t = state.views.trends;
  const upd = t ? updatedLabel(t.generatedAt, nowMs) : { top: 'Updated', bottom: '—' };
  if (!t) {
    return (
      <>
        <Header top={upd.top} bottom={upd.bottom} />
        <div className="rule" />
        {state.loading ? (
          <Loading />
        ) : (
          <Empty title="No trends yet" onRetry={state.reload}>
            {state.offline ? 'Could not reach the data. Check your connection and try again.' : 'Season totals and snowpack publish with each update.'}
          </Empty>
        )}
      </>
    );
  }
  const stations = [...t.snowpack].sort((a, b) => b.elevFt - a.elevFt);
  return (
    <>
      <Header top={upd.top} bottom={upd.bottom} />
      <div className="rule" />
      <div className="pad" style={{ paddingTop: 34 }}>
        <div className="label">Trends</div>
        <h1 className="h1">The season so far</h1>
        <p style={{ fontSize: 15, lineHeight: 1.45, margin: '12px 0 0' }}>Measured snowfall at the nearest SNOTEL stations, and how the snowpack is building.</p>
      </div>

      <div className="pad" style={{ paddingTop: 28 }}>
        <div className="label" style={{ borderBottom: '1px solid var(--ink)', paddingBottom: 10 }}>
          New snow
        </div>
        <div className="tbl" style={{ gridTemplateColumns: '1.3fr repeat(3, minmax(0, 1fr))', marginTop: 0 }}>
          <div className="h label">Resort</div>
          <div className="h label">7 days</div>
          <div className="h label">30 days</div>
          <div className="h label">Season</div>
          {t.totals.map((r, i) => (
            <Row key={r.resort} last={i === t.totals.length - 1} cells={[nameOf(r.resort), fmtInches(r.last7In), fmtInches(r.last30In), fmtInches(r.seasonIn)]} />
          ))}
        </div>
      </div>

      <div className="pad" style={{ paddingTop: 36 }}>
        <div className="label" style={{ borderBottom: '1px solid var(--ink)', paddingBottom: 10 }}>
          Snowpack
        </div>
        <div className="tbl" style={{ gridTemplateColumns: '1.5fr repeat(2, minmax(0, 1fr))', marginTop: 0 }}>
          <div className="h label">Station</div>
          <div className="h label">Depth</div>
          <div className="h label">Water</div>
          {stations.map((s, i) => (
            <Row key={s.stationId} last={i === stations.length - 1} cells={[`${s.name} · ${s.elevFt.toLocaleString('en-US')} ft`, s.depthIn === null ? '—' : fmtInches(s.depthIn), s.sweIn === null ? '—' : fmtInches(s.sweIn)]} />
          ))}
        </div>
      </div>

      <div className="pad" style={{ paddingTop: 36 }}>
        <div className="label" style={{ borderBottom: '1px solid var(--ink)', paddingBottom: 10 }}>
          Forecast report card
        </div>
        <p style={{ fontSize: 15, lineHeight: 1.5, marginTop: 14 }}>
          {t.scorecard && t.scorecard.daysScored > 0
            ? `${t.scorecard.daysScored} ${t.scorecard.daysScored === 1 ? 'day' : 'days'} scored this season (${t.scorecard.season}). Log your ski days in the journal and the forecast will learn how you rate them.`
            : 'No days scored yet. Log your ski days in the journal and the forecast will learn how you rate them.'}
        </p>
      </div>
      <Learned />
      <div className="foot">
        Totals use SNOTEL station readings near {(['vail', 'beaver-creek'] as ResortId[]).map(resortShort).join(' and ')}. Water is the snow water equivalent in the pack.
      </div>
    </>
  );
}

function Row({ cells, last }: { cells: string[]; last: boolean }) {
  return (
    <>
      {cells.map((c, i) => (
        <div key={i} className={`${i === 0 ? 'k' : 'v num'}${last ? ' last' : ''}`}>
          {c}
        </div>
      ))}
    </>
  );
}
