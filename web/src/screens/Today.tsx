import { Fragment, useEffect, useState } from 'react';
import { FiveDay } from '../components/FiveDay';
import { Empty, GROOMER, Header, Illustration, Loading, Meter, POWDER, Stars } from '../components/parts';
import {
  type Primary,
  addDays,
  denverNow,
  awaitingResortReport,
  capFirst,
  fmtTime,
  resortReportsFor,
  detailLines,
  factorTone,
  fmtClockHour,
  forecastNotes,
  fmtDateLong,
  fmtInches,
  fmtRange,
  fmtStars,
  heroLine,
  leader,
  nextShot,
  pickPrimary,
  primaryAfd,
  primaryAlerts,
  primaryValley,
  resortCalls,
  timelineAt,
  updatedLabel,
  verdictName,
} from '../lib/derive';
import { useReferenceGap } from '../lib/hooks';
import type { ViewsState } from '../lib/hooks';
import { dismissPrompt, dismissedPrompt, readLocal, recalledCall, rememberCall } from '../lib/journalStore';
import type { CommuteRisk, ValleyDay, WeatherAlert } from '../lib/types';

const STATION: Record<string, string> = { vail: 'SNOTEL Vail Mountain', 'beaver-creek': 'SNOTEL McCoy Park' };

const denverShort = (iso: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

function AlertBlock({ alerts, nowMs }: { alerts: WeatherAlert[]; nowMs: number }) {
  const live = alerts.filter((a) => !a.ends || Date.parse(a.ends) > nowMs);
  if (!live.length) return null;
  return (
    <section className="alert" aria-label="Weather alerts">
      <div className="label">Weather alert{live.length > 1 ? 's' : ''}</div>
      {live.map((a) => {
        const started = !a.onset || Date.parse(a.onset) <= nowMs;
        return (
          <div key={a.event + (a.onset ?? '')} style={{ marginBottom: 10 }}>
            <div className="ev">{a.event}</div>
            <div className="when">
              {started ? (a.ends ? `Until ${denverShort(a.ends)}` : 'In effect') : `From ${denverShort(a.onset!)}${a.ends ? ` until ${denverShort(a.ends)}` : ''}`}
            </div>
          </div>
        );
      })}
    </section>
  );
}

function Drive({ title, c }: { title: string; c: CommuteRisk }) {
  return (
    <div className="cm">
      <div className="between">
        <div className="label">
          {title} &nbsp;·&nbsp; {c.window}
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <span style={{ fontSize: 15, fontWeight: 600 }}>{c.label}</span>
          <Meter level={c.level} />
        </div>
      </div>
      <p>{c.note}</p>
    </div>
  );
}

function Valley({ v, when }: { v: ValleyDay; when: 'today' | 'tomorrow' | 'stale' }) {
  const lead = when === 'tomorrow' ? 'Tomorrow in Eagle' : 'Overnight in Eagle';
  const range = fmtRange(v.overnight.high >= 0.5 ? v.overnight : v.day);
  const big = v.rain && v.day.high < 0.4 ? 'Rain' : range === 'Trace' ? 'Dry' : range;
  const bits = [v.lowF !== null ? `Low ${v.lowF}°F` : null, v.gustMph !== null && v.gustMph >= 20 ? `gusts ${v.gustMph} mph` : v.gustMph !== null ? 'light wind' : null].filter(Boolean);
  return (
    <section className="sec" aria-label="Eagle Valley">
      <div className="label">Eagle Valley</div>
      <h2 className="h2">Down the valley</h2>
      <div className="panel between" style={{ marginTop: 18 }}>
        <div className="fed" style={{ fontSize: 48, lineHeight: 1 }}>
          {big}
        </div>
        <div style={{ textAlign: 'right', fontSize: 13, lineHeight: 1.5, color: 'var(--umber2)' }}>
          {lead}
          <br />
          {bits.join(' · ')}
        </div>
      </div>
      <div style={{ marginTop: 6 }}>
        <Drive title="Morning drive" c={v.morning} />
        <Drive title="Evening drive" c={v.evening} />
        <div className="cm">
          <div className="between">
            <div className="label">Plowing</div>
            <div style={{ fontSize: 15, fontWeight: 600 }}>{v.plow.label}</div>
          </div>
          <p>{v.plow.note}</p>
        </div>
      </div>
    </section>
  );
}

function Afd({ text, issued }: { text: string; issued: string }) {
  const paras = text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 14);
  return (
    <details className="afd">
      <summary>
        <span className="label">The forecaster · NWS Grand Junction</span>
        <span className="label">Read</span>
      </summary>
      <div className="label" style={{ marginTop: 6 }}>
        Issued {denverShort(issued)}
      </div>
      {paras.map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </details>
  );
}

/** Asks how yesterday went when we called it Go or Watch and nothing is logged yet. */
function YesterdayPrompt({ nowMs }: { nowMs: number }) {
  const yesterday = addDays(denverNow(nowMs).date, -1);
  const [hidden, setHidden] = useState(() => dismissedPrompt() === yesterday);
  const verdict = recalledCall(yesterday);
  if (hidden || (verdict !== 'go' && verdict !== 'maybe')) return null;
  if (readLocal().some((e) => e.date === yesterday)) return null;
  return (
    <div className="panel between" style={{ margin: '20px 24px 0' }}>
      <div>
        <div className="label dark">How was yesterday?</div>
        <div style={{ fontSize: 14, marginTop: 6, color: 'var(--umber2)' }}>We called it {verdict === 'go' ? 'a Go' : 'a Watch'}. Thirty seconds teaches it more.</div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end' }}>
        <a className="link" href="#/journal?d=yesterday">
          Log it
        </a>
        <button
          type="button"
          className="link"
          style={{ fontWeight: 500, color: 'var(--umber)' }}
          onClick={() => {
            dismissPrompt(yesterday);
            setHidden(true);
          }}
        >
          Not now
        </button>
      </div>
    </div>
  );
}

/** The resorts' own morning reports, shown as soon as they are out. */
function ResortReports({ nowMs }: { nowMs: number }) {
  const gap = useReferenceGap();
  const date = denverNow(nowMs).date;
  const rows = resortReportsFor(gap, date);
  if (rows.length === 0) {
    if (!awaitingResortReport(nowMs, false)) return null;
    return (
      <section className="sec" aria-label="Resort reports">
        <div className="label">Resort reports</div>
        <p style={{ fontSize: 14, lineHeight: 1.5, margin: '10px 0 0', color: 'var(--umber)' }}>The resorts post around 5:30 AM. Theirs will appear here as soon as it is out.</p>
      </section>
    );
  }
  const at = rows.find((r) => r.reportedAt)?.reportedAt ?? null;
  const val = (x: number | null) => (x === null ? '—' : fmtInches(x));
  return (
    <section className="sec" aria-label="Resort reports">
      <div className="label">Resort reports{at ? ` · ${fmtTime(at)}` : ''}</div>
      <div className="tbl num" style={{ gridTemplateColumns: '1.3fr repeat(3, minmax(0, 1fr))', marginTop: 8 }}>
        <div className="h" />
        <div className="h label">New</div>
        <div className="h label">48 hr</div>
        <div className="h label">Base</div>
        {rows.map((r, i) => (
          <Fragment key={r.resort}>
            <div className={`k${i === rows.length - 1 ? ' last' : ''}`}>{r.resort === 'vail' ? 'Vail' : 'Beaver Creek'}</div>
            <div className={`v num${i === rows.length - 1 ? ' last' : ''}`}>{val(r.newIn)}</div>
            <div className={`v num${i === rows.length - 1 ? ' last' : ''}`}>{val(r.h48In)}</div>
            <div className={`v num${i === rows.length - 1 ? ' last' : ''}`}>{val(r.baseIn)}</div>
          </Fragment>
        ))}
      </div>
    </section>
  );
}

function Content({ p, nowMs, state }: { p: Primary; nowMs: number; state: ViewsState }) {
  const calls = resortCalls(p);
  const lead = leader(calls);
  const leadVerdict = lead?.day?.verdict ?? null;
  useEffect(() => {
    if (leadVerdict) rememberCall(p.target, leadVerdict);
  }, [p.target, leadVerdict]);
  const day = lead?.day ?? null;
  const next = nextShot(state.views.outlook, p.target);
  const valley = primaryValley(p);
  const alerts = primaryAlerts(p);
  const afd = primaryAfd(p);
  const best = day ? (day.best === 'powder' ? day.powder : day.groomer) : null;
  const tl = lead ? timelineAt(lead.timeline, 8) : null;
  const heading = p.when === 'tomorrow' ? 'Tomorrow’s call' : p.when === 'today' ? 'Today’s call' : 'Last call';
  const kindName = p.kind === 'morning' ? 'Morning report' : 'Evening briefing';
  const degraded = (p.morning ?? p.evening)?.degraded ?? [];
  const recap = p.evening?.todayRecap.find((r) => r.resort === lead?.resort);

  return (
    <>
      {p.when === 'stale' && (
        <div className="banner" role="status">
          This report is from {fmtDateLong(p.target)}. A fresh one is published at 5:30 AM, 12:45 PM and 6:45 PM.
        </div>
      )}
      <YesterdayPrompt nowMs={nowMs} />
      <div className="pad label" style={{ paddingTop: 20 }}>
        {fmtDateLong(p.target)} &nbsp;·&nbsp; {kindName}
      </div>
      <Illustration />

      {day && lead ? (
        <>
          <div className="verdict">
            <div>
              <div className="label">{heading}</div>
              <div className={`word ${day.verdict}`}>{verdictName(day.verdict)}.</div>
            </div>
            <div className="conf">
              <div className="big num">{Math.round(day.confidence * 100)}%</div>
              <div className="label" style={{ marginTop: 6 }}>
                Confidence
              </div>
              <div style={{ fontSize: 12, color: 'var(--umber)', marginTop: 2 }}>{day.modelsUsed} models</div>
            </div>
          </div>
          <div className="lede">{heroLine(lead, p, next)}</div>
          <div className="ratings">
            <div>
              <div className="label">Powder</div>
              <div className="big num">{fmtStars(day.powder.stars)}</div>
              <Stars value={day.powder.stars} color={POWDER} size={24} />
            </div>
            <div>
              <div className="label">Groomer</div>
              <div className="big num">{fmtStars(day.groomer.stars)}</div>
              <Stars value={day.groomer.stars} color={GROOMER} size={24} />
            </div>
          </div>

          <ResortReports nowMs={nowMs} />

          {best && best.factors.length > 0 && (
            <section className="sec" aria-label="Why">
              <div className="label">Why</div>
              <div style={{ marginTop: 10 }}>
                {best.factors.slice(0, 4).map((f) => {
                  const tone = factorTone(f);
                  return (
                    <div key={f} className="why">
                      <div className={`mk ${tone}`} aria-hidden="true">
                        {tone === 'plus' ? '+' : '−'}
                      </div>
                      <div>{capFirst(f)}.</div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          {forecastNotes(day).length > 0 && (
            <section className="sec" aria-label="What changed">
              <div className="label">What changed</div>
              <div style={{ marginTop: 10 }}>
                {forecastNotes(day).map((n) => (
                  <div key={n.text} className="why">
                    <div className={`mk ${n.tone}`} aria-hidden="true">
                      {n.tone === 'plus' ? '+' : '−'}
                    </div>
                    <div>{n.text}.</div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      ) : (
        <div className="pad" style={{ paddingTop: 26 }}>
          <div className="h2">No call yet</div>
          <p style={{ fontSize: 16, lineHeight: 1.5 }}>The forecast models did not return data for this run. The next update is on its way.</p>
        </div>
      )}

      <FiveDay calls={calls} outlook={state.views.outlook} target={p.target} when={p.when} />

      {lead && day && (
        <section className="sec" aria-label="On the hill">
          <div className="label">
            On the hill &nbsp;·&nbsp; {lead.name} &nbsp;·&nbsp; {tl ? fmtClockHour(tl.hour) : '8 AM'}
          </div>
          {tl && (
            <div className="tbl num" role="table" aria-label="Temperature by elevation">
              <div className="h" />
              <div className="h label">Top</div>
              <div className="h label">Mid</div>
              <div className="h label">Base</div>
              <div className="k last">Temp</div>
              <div className="v last">{tl.tempTopF ?? '—'}°F</div>
              <div className="v last">{tl.tempMidF ?? '—'}°F</div>
              <div className="v last">{tl.tempBaseF ?? '—'}°F</div>
            </div>
          )}
          {day.conditions.topFeelsF !== null && (
            <p style={{ margin: '14px 0 0', fontSize: 15, lineHeight: 1.5 }} className="num">
              Up top it feels like {day.conditions.topFeelsF}°F, with wind {day.conditions.topWindMph ?? '—'} mph
              {day.conditions.topGustMph ? ` and gusts to ${day.conditions.topGustMph}` : ''}.
            </p>
          )}
          {lead.measured && (
            <div className="panel between" style={{ marginTop: 20 }}>
              <div>
                <div className="label dark">Measured {lead.measured.partial ? 'since 6 PM' : 'overnight'}</div>
                <div style={{ fontSize: 13, color: 'var(--umber2)', marginTop: 6, lineHeight: 1.4 }}>
                  {lead.measured.range ? `Range ${lead.measured.range[0]}–${fmtInches(lead.measured.range[1])}` : ''}
                  {lead.measured.ratio ? ` · ${Math.round(lead.measured.ratio)}:1 ratio` : ''}
                  <br />
                  {STATION[lead.resort]}
                </div>
              </div>
              <div className="fed num" style={{ fontSize: 52, lineHeight: 1 }}>
                {fmtInches(lead.measured.inches)}
              </div>
            </div>
          )}
          {lead.detail && (
            <details className="how">
              <summary className="label">How this was measured</summary>
              <ul style={{ margin: '10px 0 0', paddingLeft: 18, fontSize: 13, lineHeight: 1.6, color: 'var(--umber2)' }}>
                {detailLines(lead.detail).map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
              <p style={{ margin: '10px 0 0', fontSize: 12, lineHeight: 1.5, color: 'var(--umber)' }}>One SNOTEL station reads this, so it can differ from the resort’s own report.</p>
            </details>
          )}
          {recap && recap.observedInches !== null && (
            <div className="panel between" style={{ marginTop: 20 }}>
              <div>
                <div className="label dark">Measured today</div>
                <div style={{ fontSize: 13, color: 'var(--umber2)', marginTop: 6 }}>{recap.forecastInches !== null ? `Forecast said ${fmtInches(recap.forecastInches)}` : lead.name}</div>
              </div>
              <div className="fed num" style={{ fontSize: 52, lineHeight: 1 }}>
                {fmtInches(recap.observedInches)}
              </div>
            </div>
          )}
        </section>
      )}

      {valley && <Valley v={valley} when={p.when} />}
      <AlertBlock alerts={alerts} nowMs={nowMs} />
      {afd && <Afd text={afd.text} issued={afd.issued} />}

      <div className="foot">
        {degraded.length > 0 && (
          <>
            Partial data this run ({degraded.join(', ')}). <br />
          </>
        )}
        Built from {day?.modelsUsed ?? 0} forecast models and Vail, McCoy Park and Beaver Creek SNOTEL stations. Ratings are rough guides; your journal teaches them.
        {state.failed.length > 0 && <> Some data could not refresh just now.</>}
      </div>
    </>
  );
}

export function Today({ state, nowMs }: { state: ViewsState; nowMs: number }) {
  const p = pickPrimary(state.views, nowMs);
  const upd = p ? updatedLabel(p.generatedAt, nowMs) : { top: 'Updated', bottom: '—' };
  return (
    <>
      <Header top={upd.top} bottom={upd.bottom} />
      <div className="rule" />
      {p ? (
        <Content p={p} nowMs={nowMs} state={state} />
      ) : state.loading ? (
        <Loading />
      ) : (
        <Empty title="Nothing yet" onRetry={state.reload}>
          {state.offline ? 'Could not reach the forecast data. Check your connection and try again.' : 'The first report publishes at 5:30 AM, 12:45 PM and 6:45 PM Mountain.'}
        </Empty>
      )}
    </>
  );
}
