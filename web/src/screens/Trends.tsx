import { Empty, Header, Loading } from '../components/parts';
import { fmtInches, resortShort, updatedLabel } from '../lib/derive';
import type { ViewsState } from '../lib/hooks';
import type { ResortId } from '../lib/types';

const nameOf = (r: string) => (r === 'vail' ? 'Vail' : r === 'beaver-creek' ? 'Beaver Creek' : r);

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
