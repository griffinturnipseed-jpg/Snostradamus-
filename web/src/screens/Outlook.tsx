import { Empty, GROOMER, Header, Loading, POWDER } from '../components/parts';
import { dayNum, dowInitial, dowShort, fmtRange, fmtStars, leadByDate, nextShot, resortShort, updatedLabel, verdictName } from '../lib/derive';
import type { ViewsState } from '../lib/hooks';
import type { OutlookView, Verdict } from '../lib/types';

const FILL: Record<Verdict, string> = { go: '#CC2418', maybe: '#F2CF6B', wait: '#D6C4A0' };

function Chart({ o }: { o: OutlookView }) {
  const rows = leadByDate(o);
  const n = Math.max(rows.length, 1);
  const slot = 342 / n;
  const bar = Math.min(22, slot - 6);
  const max = Math.max(4, ...rows.map((r) => r.lead?.snow24.median ?? 0));
  const scale = 99 / max;
  const summary = rows.map((r) => `${dowShort(r.date)} ${r.lead ? Math.round(r.lead.snow24.median) : 0} inches`).join(', ');
  return (
    <svg role="img" aria-label={`Expected new snow by day: ${summary}`} viewBox="0 0 342 150" width="100%" style={{ display: 'block' }}>
      <line x1="0" y1="120.5" x2="342" y2="120.5" stroke="#14233B" strokeWidth="1" />
      {rows.map((r, i) => {
        const v = r.lead?.snow24.median ?? 0;
        const h = Math.max(2, v * scale);
        const x = i * slot + (slot - bar) / 2;
        const verdict = r.lead?.verdict ?? 'wait';
        return (
          <g key={r.date}>
            <rect x={x} y={120 - h} width={bar} height={h} fill={FILL[verdict]} />
            {v >= 3 && (
              <text x={x + bar / 2} y={120 - h - 6} textAnchor="middle" fontFamily="Work Sans, sans-serif" fontSize="12" fontWeight="600" fill="#14233B">
                {Math.round(v)}″
              </text>
            )}
            <text x={x + bar / 2} y="140" textAnchor="middle" fontFamily="Work Sans, sans-serif" fontSize="11" fontWeight="600" fill="#6F6148" letterSpacing="1">
              {dowInitial(r.date)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function Outlook({ state, nowMs }: { state: ViewsState; nowMs: number }) {
  const o = state.views.outlook;
  const upd = o ? updatedLabel(o.generatedAt, nowMs) : { top: 'Updated', bottom: '—' };
  if (!o) {
    return (
      <>
        <Header top={upd.top} bottom={upd.bottom} />
        <div className="rule" />
        {state.loading ? (
          <Loading />
        ) : (
          <Empty title="No outlook yet" onRetry={state.reload}>
            {state.offline ? 'Could not reach the forecast data. Check your connection and try again.' : 'The outlook publishes with each update.'}
          </Empty>
        )}
      </>
    );
  }
  const rows = leadByDate(o);
  const next = nextShot(o, o.today);
  const nextRow = next ? rows.find((r) => r.date === next.date) : null;
  return (
    <>
      <Header top={upd.top} bottom={upd.bottom} />
      <div className="rule" />
      <div className="pad" style={{ paddingTop: 34 }}>
        <div className="label">Outlook</div>
        <h1 className="h1">The next ten days</h1>
        <p style={{ fontSize: 15, lineHeight: 1.45, margin: '12px 0 0' }}>The better of Vail and Beaver Creek each morning, with Eagle Valley underneath. Bars show expected new snow; color is the ski call.</p>
      </div>

      <div className="pad" style={{ paddingTop: 28 }}>
        <Chart o={o} />
        <div className="legend">
          <span>
            <i style={{ background: FILL.go }} />
            Go
          </span>
          <span>
            <i style={{ background: FILL.maybe }} />
            Watch
          </span>
          <span>
            <i style={{ background: FILL.wait }} />
            Wait
          </span>
        </div>
      </div>

      <div className="panel" style={{ margin: '28px 24px 0' }}>
        <div className="label dark">Next shot</div>
        <div style={{ fontSize: 16, lineHeight: 1.5, marginTop: 8 }}>
          {nextRow?.lead
            ? `${nextRow.lead.label} looks best: ${verdictName(nextRow.lead.verdict)} at ${resortShort(nextRow.lead.resort) === 'BC' ? 'Beaver Creek' : 'Vail'}, ${Math.round(nextRow.lead.confidence * 100)}% confidence.${nextRow.lead.confidence < 0.5 ? ' It is still a long shot, so check back as it gets closer.' : ''}`
            : 'Nothing worth skipping for in the next ten days yet.'}
        </div>
      </div>

      <div className="pad" style={{ paddingTop: 40 }}>
        <div className="between" style={{ borderBottom: '1px solid var(--ink)', paddingBottom: 10 }}>
          <div className="label">Day by day</div>
          <div className="label" style={{ display: 'flex', gap: 14 }}>
            <span style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
              <i className="sq" style={{ background: 'var(--red)' }} />
              Powder
            </span>
            <span style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
              <i className="sq" style={{ background: 'var(--blue)' }} />
              Groomer
            </span>
          </div>
        </div>
        {rows.map((r) => (
          <div key={r.date} className="day">
            <div className="d">
              <div className="label">{dowShort(r.date)}</div>
              <div className="n">{dayNum(r.date)}</div>
            </div>
            <div className="m">
              {r.lead ? (
                <>
                  <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                    <span className={`chip ${r.lead.verdict}`}>{verdictName(r.lead.verdict)}</span>
                    <span className="num" style={{ fontSize: 15, fontWeight: 500 }}>
                      {fmtRange(r.lead.snow24)}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--umber)' }}>{resortShort(r.lead.resort)}</span>
                  </div>
                  <div className="num" style={{ display: 'flex', gap: 18, marginTop: 10, fontSize: 14 }}>
                    <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <i className="sq" style={{ background: POWDER }} />
                      {fmtStars(r.lead.powder.stars)}
                    </span>
                    <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <i className="sq" style={{ background: GROOMER }} />
                      {fmtStars(r.lead.groomer.stars)}
                    </span>
                  </div>
                </>
              ) : (
                <div style={{ fontSize: 14, color: 'var(--umber)' }}>No ski forecast for this day</div>
              )}
              {r.valley && (
                <div style={{ marginTop: 10, fontSize: 13, color: 'var(--umber2)', display: 'flex', gap: 8 }}>
                  <span className="label" style={{ paddingTop: 1, fontSize: 10.5 }}>
                    Valley
                  </span>
                  <span>{r.valley.summary}</span>
                </div>
              )}
            </div>
            <div className="c">
              {r.lead && (
                <>
                  <div className="num" style={{ fontSize: 15, fontWeight: 600 }}>
                    {Math.round(r.lead.confidence * 100)}%
                  </div>
                  <div className="cbar">
                    <div style={{ width: `${Math.round(r.lead.confidence * 100)}%` }} />
                  </div>
                  <div className="label" style={{ marginTop: 6, fontSize: 10.5 }}>
                    Conf.
                  </div>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="foot">Confidence falls with lead time and when models disagree. Valley notes cover snow, the commute and plowing in Eagle.</div>
    </>
  );
}
