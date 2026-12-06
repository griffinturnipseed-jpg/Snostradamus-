import { useEffect, useMemo, useState } from 'react';
import { GROOMER, Header, POWDER } from '../components/parts';
import { addDays, denverNow, fmtDateLong, fmtInches, fmtStars, JOURNAL_TAGS, predictedFor, resortReportFor } from '../lib/derive';
import { getDocument } from '../lib/firestore';
import type { ReferenceGap } from '../lib/types';
import type { JournalTag } from '../lib/derive';
import type { ViewsState } from '../lib/hooks';
import { describeAuthError, loadRemote, readLocal, replaceLocal, saveLocal, saveRemote, signIn, signOutUser, syncConfigured, watchUser } from '../lib/journalStore';
import type { JournalEntry } from '../lib/journalStore';

const TAGS: Record<JournalTag, [string, string]> = {
  blower_pow: ['Blower pow', 'M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9'],
  heavy_pow: ['Heavy pow', 'M12 3c3 4 6 7 6 11a6 6 0 0 1-12 0c0-4 3-7 6-11z'],
  wind_effect: ['Wind effect', 'M3 9h11a3 3 0 1 0-3-3M3 15h15a3 3 0 1 1-3 3'],
  wind_buff: ['Wind buff', 'M3 10c3-4 5-4 8 0s5 4 8 0M3 16c3-4 5-4 8 0s5 4 8 0'],
  persistent_crust: ['Persistent crust', 'M3 9h18M5 14h14M8 19h8'],
  breakable_crust: ['Breakable crust', 'M3 11h6l2 3 2-3h8M7 17l2 3M15 17l2 3'],
  ice: ['Ice', 'M12 3l8 9-8 9-8-9z'],
  corduroy: ['Corduroy', 'M6 4v16M10 4v16M14 4v16M18 4v16'],
  chalky: ['Chalky', 'M7 8h.01M12 6h.01M17 8h.01M9 13h.01M15 13h.01M7 18h.01M12 17h.01M17 18h.01'],
  slush: ['Slush', 'M3 12c2-3 4-3 6 0s4 3 6 0 4-3 6 0M3 18h18'],
  tracked_out: ['Tracked out', 'M8 3c-2 6 2 9 0 18M16 3c-2 6 2 9 0 18'],
  flat_light: ['Flat light', 'M7 18a4 4 0 0 1-.5-8 5.5 5.5 0 0 1 10.7 1A3.5 3.5 0 0 1 17 18z'],
  bluebird: ['Bluebird', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2'],
  storming: ['Storming', 'M13 3L5 14h6l-1 7 8-11h-6z'],
  thin_cover: ['Thin cover', 'M3 18h18M6 18l3-6 3 6M13 18l2-4 3 4'],
  lift_holds: ['Lift holds', 'M8 5v14M16 5v14'],
};

type Resort = 'vail' | 'beaver-creek';
const RESORTS: [Resort, string][] = [
  ['vail', 'Vail'],
  ['beaver-creek', 'Beaver Creek'],
];

function StarPicker({ name, value, cls, onPick }: { name: string; value: number | null; cls: 'p' | 'g'; onPick: (n: number) => void }) {
  return (
    <div className="starbtns" role="group" aria-label={name}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" className={value !== null && n <= value ? `on ${cls}` : ''} aria-label={`${name} ${n} of 5`} aria-pressed={value === n} onClick={() => onPick(n)}>
          ★
        </button>
      ))}
    </div>
  );
}

export function Journal({ state, nowMs }: { state: ViewsState; nowMs: number }) {
  const today = denverNow(nowMs).date;
  const wantsYesterday = typeof window !== 'undefined' && /[?&]d=yesterday/.test(window.location.hash);
  const [date, setDate] = useState(wantsYesterday ? addDays(today, -1) : today);
  const [resort, setResort] = useState<Resort>('vail');
  const [powder, setPowder] = useState<number | null>(null);
  const [groomer, setGroomer] = useState<number | null>(null);
  const [tags, setTags] = useState<JournalTag[]>([]);
  const [notes, setNotes] = useState('');
  const [reported, setReported] = useState('');
  const [refGap, setRefGap] = useState<ReferenceGap | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    getDocument<ReferenceGap>('config/referenceGap', ac.signal)
      .then(setRefGap)
      .catch(() => setRefGap(null));
    return () => ac.abort();
  }, []);
  const [skied, setSkied] = useState(true);
  const [worth, setWorth] = useState<'yes' | 'meh' | 'no' | null>(null);
  const [entries, setEntries] = useState<JournalEntry[]>(() => readLocal());
  const [email, setEmail] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'local' | 'error'>('idle');
  const [authMsg, setAuthMsg] = useState<string | null>(null);

  useEffect(() => {
    let off = () => {};
    let alive = true;
    void watchUser(setEmail, setAuthMsg).then((u) => (alive ? (off = u) : u()));
    return () => {
      alive = false;
      off();
    };
  }, []);

  useEffect(() => {
    if (!email) return;
    void loadRemote()
      .then((remote) => {
        const merged = new Map<string, JournalEntry>();
        for (const e of [...readLocal(), ...remote]) {
          const k = `${e.date}_${e.resort}`;
          const cur = merged.get(k);
          if (!cur || e.updatedAt >= cur.updatedAt) merged.set(k, e);
        }
        const all = [...merged.values()].sort((a, b) => a.date.localeCompare(b.date));
        replaceLocal(all);
        setEntries(all);
      })
      .catch(() => {});
  }, [email]);

  const existing = useMemo(() => entries.find((e) => e.date === date && e.resort === resort) ?? null, [entries, date, resort]);

  // Load an existing entry into the form when the day or resort changes.
  useEffect(() => {
    setPowder(existing?.powder ?? null);
    setGroomer(existing?.groomer ?? null);
    setTags(existing?.tags ?? []);
    setNotes(existing?.notes ?? '');
    setReported(existing?.resortReportedIn != null ? String(existing.resortReportedIn) : '');
    setSkied(existing?.skied ?? true);
    setWorth(existing?.worth ?? null);
    setStatus('idle');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, resort]);

  const forecast = predictedFor(state.views, date, resort);
  const m = state.views.morning;
  const measuredIn = m && m.date === date ? (m.resorts.find((r) => r.resort === resort)?.overnight.observedInches ?? null) : null;
  const reportedNum = reported.trim() === '' ? null : Number(reported);
  const diff = powder !== null && forecast ? powder - forecast.powder.stars : null;
  const diffText =
    diff === null
      ? null
      : Math.abs(diff) < 0.25
        ? 'Right on the forecast.'
        : `You scored powder ${fmtStars(Math.abs(diff))} ${diff < 0 ? 'under' : 'over'} the forecast.`;

  const touch = () => setStatus('idle');
  const toggle = (t: JournalTag) => {
    setTags((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));
    touch();
  };

  async function save() {
    const rep = reported.trim() === '' ? null : Math.min(60, Math.max(0, Number(reported)));
    const entry: JournalEntry = {
      date,
      resort,
      skied,
      powder: skied ? powder : null,
      groomer: skied ? groomer : null,
      resortReportedIn: rep !== null && Number.isFinite(rep) ? rep : null,
      worth,
      tags: skied ? tags : [],
      notes: notes.slice(0, 1000),
      updatedAt: Date.now(),
    };
    setEntries(saveLocal(entry));
    if (!email) {
      setStatus('local');
      return;
    }
    setStatus('saving');
    try {
      await saveRemote(entry);
      setStatus('saved');
    } catch {
      setStatus('error');
    }
  }

  const canSave = worth !== null || powder !== null || groomer !== null || reported.trim() !== '' || tags.length > 0 || notes.trim().length > 0;
  const days: [string, string][] = [
    [today, 'Today'],
    [addDays(today, -1), 'Yesterday'],
  ];

  return (
    <>
      <Header top="Journal" bottom="Your notes" />
      <div className="rule" />
      <div className="pad" style={{ paddingTop: 34 }}>
        <div className="label">Journal</div>
        <h1 className="h1">How was it?</h1>
        <p style={{ fontSize: 15, lineHeight: 1.45, margin: '12px 0 0' }}>{fmtDateLong(date)}. Your ratings are the answer key for the forecast.</p>

        <div className="label" style={{ marginTop: 28 }}>
          Day
        </div>
        <div className="seg" style={{ gridTemplateColumns: '1fr 1fr' }}>
          {days.map(([d, label]) => (
            <button key={d} type="button" className={d === date ? 'on' : ''} onClick={() => setDate(d)}>
              {label}
            </button>
          ))}
        </div>

        <div className="label" style={{ marginTop: 24 }}>
          Where
        </div>
        <div className="seg" style={{ gridTemplateColumns: '1fr 1fr' }}>
          {RESORTS.map(([id, label]) => (
            <button key={id} type="button" className={id === resort ? 'on' : ''} onClick={() => setResort(id)}>
              {label}
            </button>
          ))}
        </div>

        <div className="label" style={{ marginTop: 24 }}>
          Did you ski?
        </div>
        <div className="seg" style={{ gridTemplateColumns: '1fr 1fr' }} role="group" aria-label="Did you ski?">
          {([true, false] as const).map((v) => (
            <button key={String(v)} type="button" className={skied === v ? 'on' : ''} aria-pressed={skied === v} onClick={() => (setSkied(v), touch())}>
              {v ? 'Yes' : 'No'}
            </button>
          ))}
        </div>

        <div className="label" style={{ marginTop: 28 }}>
          {skied ? 'Worth skipping work for?' : 'Was it a Go morning anyway?'}
        </div>
        <div className="seg" style={{ gridTemplateColumns: '1fr 1fr 1fr' }} role="group" aria-label="Hindsight verdict">
          {(
            [
              ['yes', skied ? 'Worth it' : 'Missed out'],
              ['meh', 'Meh'],
              ['no', skied ? 'Not worth it' : 'Right call'],
            ] as const
          ).map(([v, label]) => (
            <button key={v} type="button" className={worth === v ? 'on' : ''} aria-pressed={worth === v} onClick={() => (setWorth(worth === v ? null : v), touch())}>
              {label}
            </button>
          ))}
        </div>

        {skied && (
          <>
        <div className="label" style={{ marginTop: 28, color: POWDER }}>
          Powder
        </div>
        <StarPicker name="Powder" value={powder} cls="p" onPick={(n) => (setPowder(n), touch())} />
        <div className="label" style={{ marginTop: 20, color: GROOMER }}>
          Groomer
        </div>
        <StarPicker name="Groomer" value={groomer} cls="g" onPick={(n) => (setGroomer(n), touch())} />

          </>
        )}

        <div className="label" style={{ marginTop: 28 }}>
          Resort reported (optional)
        </div>
        <input
          className="num-in"
          type="text"
          inputMode="decimal"
          aria-label="New snow the resort reported, in inches"
          placeholder="Inches of new snow, e.g. 4"
          value={reported}
          onChange={(e) => (setReported(e.target.value.replace(/[^0-9.]/g, '').slice(0, 4)), touch())}
        />
        {reported.trim() === '' && resortReportFor(refGap, date, resort) !== null && (
          <button type="button" className="tag" style={{ marginTop: 10 }} onClick={() => (setReported(String(resortReportFor(refGap, date, resort))), touch())}>
            Use the resort’s own report: {fmtInches(resortReportFor(refGap, date, resort)!)}
          </button>
        )}

        {skied && (
          <>
            <div className="label" style={{ marginTop: 28 }}>
              What it was like
            </div>
            <div className="tags">
              {JOURNAL_TAGS.map((t) => (
                <button key={t} type="button" className={`tag${tags.includes(t) ? ' on' : ''}`} aria-pressed={tags.includes(t)} onClick={() => toggle(t)}>
                  <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                    <path d={TAGS[t][1]} />
                  </svg>
                  <span>{TAGS[t][0]}</span>
                </button>
              ))}
            </div>
          </>
        )}

        <div className="label" style={{ marginTop: 28 }}>
          Notes
        </div>
        <textarea
          aria-label="Notes"
          maxLength={1000}
          placeholder="Snow quality, lifts, anything worth remembering"
          value={notes}
          onChange={(e) => (setNotes(e.target.value), touch())}
        />
      </div>

      {(forecast || (measuredIn !== null && reportedNum !== null)) && (
        <div className="panel" style={{ margin: '28px 24px 0' }}>
          <div className="label dark">Forecast vs. you</div>
          {forecast && (
            <div className="num" style={{ display: 'flex', gap: 28, marginTop: 10, fontSize: 15 }}>
              <span>
                Forecast powder <b>{fmtStars(forecast.powder.stars)}</b>
              </span>
              <span>
                You <b>{powder !== null ? fmtStars(powder) : '—'}</b>
              </span>
            </div>
          )}
          {diffText && <div style={{ marginTop: 8, fontSize: 14, color: 'var(--umber2)' }}>{diffText}</div>}
          {measuredIn !== null && reportedNum !== null && Number.isFinite(reportedNum) && (
            <div className="num" style={{ marginTop: 8, fontSize: 14, color: 'var(--umber2)' }}>
              Station measured {fmtInches(measuredIn)}; the resort reported {fmtInches(reportedNum)}.
            </div>
          )}
        </div>
      )}

      <div className="pad" style={{ paddingTop: 28 }}>
        <button type="button" className="save" disabled={!canSave || status === 'saving'} onClick={() => void save()}>
          {status === 'saving' ? 'Saving' : status === 'saved' || status === 'local' ? 'Saved' : 'Save to journal'}
        </button>
        <div role="status" aria-live="polite" style={{ marginTop: 12, fontSize: 13, lineHeight: 1.45, color: status === 'error' ? 'var(--red)' : 'var(--umber)' }}>
          {status === 'local' && (syncConfigured ? 'Saved on this phone. Sign in below to sync it.' : 'Saved on this phone.')}
          {status === 'saved' && 'Saved and synced.'}
          {status === 'error' && 'Saved on this phone, but syncing failed. Try again in a moment.'}
        </div>
        {authMsg && (
          <div role="alert" style={{ marginTop: 12, fontSize: 13, lineHeight: 1.45, color: 'var(--red)' }}>
            {authMsg}
          </div>
        )}
        {syncConfigured && (
          <div style={{ marginTop: 14, fontSize: 13, color: 'var(--umber)' }}>
            {email ? (
              <>
                Syncing as {email}.{' '}
                <button type="button" className="link" onClick={() => void signOutUser()}>
                  Sign out
                </button>
              </>
            ) : (
              <button type="button" className="link" onClick={() => {
                  setAuthMsg(null);
                  void signIn().catch((e: unknown) => setAuthMsg(describeAuthError(e)));
                }}>
                Sign in with Google to sync
              </button>
            )}
          </div>
        )}
      </div>
      <div className="foot">
        {entries.length} {entries.length === 1 ? 'day' : 'days'} logged{syncConfigured ? '' : ' on this phone'}.
      </div>
    </>
  );
}
