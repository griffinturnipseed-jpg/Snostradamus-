import type { ReferenceGap, DayForecast, EveningView, HourPoint, MorningView, ObservedDetail, OutlookView, Range, ResortId, ValleyDay, Verdict, Views, WeatherAlert } from './types';

const TZ = 'America/Denver';

// ---------------------------------------------------------------------------
// Dates and times (everything the backend publishes is America/Denver)
// ---------------------------------------------------------------------------

export function denverNow(nowMs: number): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(nowMs));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) };
}

/** Calendar-day arithmetic on an ISO date, independent of time zone. */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const t = Date.UTC(y, m - 1, d) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

const utcNoon = (date: string) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, 12));
};

export const fmtDateLong = (date: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(utcNoon(date));
export const dowShort = (date: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' }).format(utcNoon(date));
export const dowInitial = (date: string) => dowShort(date).slice(0, 1);
export const dayNum = (date: string) => String(Number(date.slice(8, 10)));
export const fmtTime = (ms: number) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
export const fmtClockHour = (hour: number) => `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? 'AM' : 'PM'}`;

/** "5:31 AM" today, "Fri 5:31 AM" earlier than today. */
export function updatedLabel(ms: number, nowMs: number): { top: string; bottom: string } {
  const sameDay = denverNow(ms).date === denverNow(nowMs).date;
  return { top: 'Updated', bottom: sameDay ? fmtTime(ms) : `${dowShort(denverNow(ms).date)} ${fmtTime(ms)}` };
}

// ---------------------------------------------------------------------------
// Words and numbers
// ---------------------------------------------------------------------------

export const verdictName = (v: Verdict) => (v === 'go' ? 'Go' : v === 'maybe' ? 'Watch' : 'Wait');
export const starPct = (stars: number) => Math.max(0, Math.min(100, (stars / 5) * 100));
export const fmtStars = (s: number) => s.toFixed(1);
export const fmtInches = (x: number) => `${Math.round(x * 10) / 10}″`.replace('.0″', '″');

/** "8–10″", "~4″", "Trace" for new-snow amounts. */
export function fmtRange(r: Range): string {
  if (r.high < 0.5) return 'Trace';
  const hi = Math.round(r.high);
  const lo = Math.round(r.low);
  if (hi - lo >= 2) return `${lo}–${hi}″`;
  return `~${Math.max(1, Math.round(r.median))}″`;
}

const NEGATIVE = /heavy snow|windy|gusty|rain|capped|thaw|no real|little to no|very cold|flat light|may lag/i;
/** Rating factors are neutral phrases; tint them as a plus or a minus for the "Why" list. */
export const factorTone = (f: string): 'plus' | 'minus' => (NEGATIVE.test(f) ? 'minus' : 'plus');
export const capFirst = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

// ---------------------------------------------------------------------------
// Which report to show
// ---------------------------------------------------------------------------

export type PrimaryKind = 'morning' | 'evening';
export interface Primary {
  kind: PrimaryKind;
  /** The ski morning this report is about. */
  target: string;
  /** today / tomorrow when fresh; stale when it describes a day already past. */
  when: 'today' | 'tomorrow' | 'stale';
  morning: MorningView | null;
  evening: EveningView | null;
  generatedAt: number;
}

/**
 * The morning report is about today's ski morning; the evening briefing is about tomorrow's. After about 5 pm
 * the evening briefing is the more useful read; after midnight last night's briefing becomes "today".
 */
export function pickPrimary(v: Views, nowMs: number): Primary | null {
  const { date: today, hour } = denverNow(nowMs);
  const cands: Primary[] = [];
  if (v.morning) cands.push({ kind: 'morning', target: v.morning.date, when: 'stale', morning: v.morning, evening: null, generatedAt: v.morning.generatedAt });
  if (v.evening) cands.push({ kind: 'evening', target: v.evening.tomorrow, when: 'stale', morning: null, evening: v.evening, generatedAt: v.evening.generatedAt });
  if (!cands.length) return null;
  const want = hour >= 17 ? addDays(today, 1) : today;
  const newest = (xs: Primary[]) => [...xs].sort((a, b) => b.generatedAt - a.generatedAt)[0]!;
  const exact = cands.filter((c) => c.target === want);
  let pool: Primary[];
  if (exact.length) pool = exact;
  else {
    const future = cands.filter((c) => c.target >= today).sort((a, b) => a.target.localeCompare(b.target));
    pool = future.length ? future.filter((c) => c.target === future[0]!.target) : cands;
  }
  const pick = newest(pool);
  const when = pick.target === today ? 'today' : pick.target === addDays(today, 1) ? 'tomorrow' : 'stale';
  return { ...pick, when };
}

export interface ResortCall {
  resort: ResortId;
  name: string;
  day: DayForecast | null;
  /** Measured snow so far (morning report only). */
  measured: { inches: number; range: [number, number] | null; ratio: number | null; partial: boolean } | null;
  /** Station readings behind the measurement, for the "how measured" note. */
  detail: ObservedDetail | null;
  timeline: HourPoint[];
}

export function resortCalls(p: Primary): ResortCall[] {
  if (p.morning) {
    return p.morning.resorts.map((r) => ({
      resort: r.resort,
      name: r.name,
      day: r.today,
      measured: r.overnight.usable && r.overnight.observedInches !== null ? { inches: r.overnight.observedInches, range: r.overnight.observedRange, ratio: r.overnight.observedRatio, partial: r.overnight.partial } : null,
      detail: r.overnight.detail ?? null,
      timeline: r.timeline,
    }));
  }
  return (p.evening?.resorts ?? []).map((r) => ({ resort: r.resort, name: r.name, day: r.tomorrow, measured: null, detail: null, timeline: r.timeline }));
}

export const bestStars = (d: DayForecast) => Math.max(d.powder.stars, d.groomer.stars);

/** The resort to feature: best rating, ties broken by confidence. */
export function leader(calls: ResortCall[]): ResortCall | null {
  const withDay = calls.filter((c): c is ResortCall & { day: DayForecast } => c.day !== null);
  if (!withDay.length) return null;
  return [...withDay].sort((a, b) => bestStars(b.day) - bestStars(a.day) || b.day.confidence - a.day.confidence)[0]!;
}

export const primaryValley = (p: Primary): ValleyDay | null => p.morning?.valley ?? p.evening?.valley ?? null;
export const primaryAlerts = (p: Primary): WeatherAlert[] => p.morning?.alerts ?? p.evening?.alerts ?? [];
export const primaryAfd = (p: Primary) => p.morning?.afd ?? p.evening?.afd ?? null;

// ---------------------------------------------------------------------------
// Hero copy
// ---------------------------------------------------------------------------

export interface NextShot {
  date: string;
  label: string;
  verdict: Verdict;
}

/** First upcoming day (after the featured one) that is a Go or a Watch. */
export function nextShot(outlook: OutlookView | null, afterDate: string): NextShot | null {
  if (!outlook) return null;
  const rows = leadByDate(outlook).filter((r) => r.date > afterDate && r.lead && r.lead.verdict !== 'wait');
  const go = rows.find((r) => r.lead!.verdict === 'go');
  const first = go ?? rows[0];
  return first ? { date: first.date, label: first.lead!.label, verdict: first.lead!.verdict } : null;
}

export function heroLine(lead: ResortCall | null, p: Primary, next: NextShot | null): string {
  if (!lead?.day) return 'No forecast is available right now.';
  const d = lead.day;
  const kind = d.best === 'powder' ? 'powder' : 'groomers';
  const snow = lead.measured ? fmtInches(lead.measured.inches) : fmtRange(d.snow24);
  const noSnow = snow === 'Trace';
  const when = p.when === 'tomorrow' ? 'Tomorrow' : 'Today';
  if (d.verdict === 'go') {
    return noSnow ? `${lead.name} ${kind} are the pick. ${when === 'Today' ? 'Call in late.' : 'Plan on it.'}` : `${lead.name} ${kind}, ${snow} of new snow. ${when === 'Today' ? 'Call in late.' : 'Plan on it.'}`;
  }
  if (d.verdict === 'maybe') return `A close call at ${lead.name}. Keep an eye on it.`;
  return next ? `Not worth skipping for. Next shot: ${next.label}.` : 'Not worth skipping for.';
}

// ---------------------------------------------------------------------------
// Outlook
// ---------------------------------------------------------------------------

export interface OutlookRow {
  date: string;
  lead: DayForecast | null;
  valley: ValleyDay | null;
}

export function leadByDate(o: OutlookView): OutlookRow[] {
  return o.dates.map((date, i) => {
    const days = o.resorts.map((r) => r.days.find((d) => d.date === date)).filter((d): d is DayForecast => !!d);
    const lead = days.length ? [...days].sort((a, b) => bestStars(b) - bestStars(a) || b.confidence - a.confidence)[0]! : null;
    return { date, lead, valley: o.valley?.[i] ?? null };
  });
}

/** Short "▲ 3″" tag for a forecast that moved by an inch or more since yesterday, else null. */
export function trendTag(d: DayForecast): string | null {
  const t = d.trend;
  if (!t || t.dir === 'steady') return null;
  return `${t.dir === 'up' ? '▲' : '▼'} ${fmtInches(Math.abs(t.deltaIn))}`;
}

/** Plain-language notes on what changed or was adjusted in this call. */
export function forecastNotes(d: DayForecast): { text: string; tone: 'plus' | 'minus' }[] {
  const out: { text: string; tone: 'plus' | 'minus' }[] = [];
  const t = d.trend;
  if (t && t.dir !== 'steady') {
    const since = t.sinceHours >= 20 && t.sinceHours <= 28 ? 'since yesterday' : `in the last ${t.sinceHours} hours`;
    out.push({ text: `Forecast ${t.dir === 'up' ? 'up' : 'down'} ${fmtInches(Math.abs(t.deltaIn))} ${since}`, tone: t.dir === 'up' ? 'plus' : 'minus' });
  }
  const n = d.nudge;
  if (n) {
    out.push({
      text: `${fmtInches(n.soFarIn)} has already fallen versus ${fmtInches(n.modelSoFarIn)} forecast, so the rest of the storm is ${n.factor > 1 ? 'raised' : 'trimmed'} ${Math.round(Math.abs(n.factor - 1) * 100)}%`,
      tone: n.factor > 1 ? 'plus' : 'minus',
    });
  }
  if (d.ratio !== undefined && d.snow24.median >= 1 && (d.ratio >= 14 || d.ratio <= 8)) {
    out.push({ text: d.ratio >= 14 ? `Light, dry snow (about ${Math.round(d.ratio)}:1), so inches pile up fast` : `Heavy, wet snow (about ${Math.round(d.ratio)}:1), so inches come slowly`, tone: d.ratio >= 14 ? 'plus' : 'minus' });
  }
  return out;
}

const FLAG_TEXT: Record<string, string> = {
  'depth-assisted': 'Light snow: counted from depth gain, confirmed by the water gauges',
  'low-coverage': 'Station data had gaps',
  'no-data': 'No station data',
  'above-freezing-hours': 'Some hours were above freezing',
  'net-melt': 'The pack lost water overall',
  'swe-prec-disagree': 'Water gauges disagreed',
  'swe-missing': 'Snow-water gauge missing',
  'prec-missing': 'Precipitation gauge missing',
};

/** Plain-language lines explaining what the station saw. */
export function detailLines(d: ObservedDetail): string[] {
  const inch = (x: number | null) => (x === null ? 'no reading' : fmtInches(x));
  const lines = [`Snow water gained: ${inch(d.sweNetIn)}`, `Precip gauge: ${inch(d.precGrossIn)}`, `Depth gained (cold hours): ${inch(d.depthGrossIn)}`, `Data coverage: ${Math.round(d.coverage * 100)}%`];
  for (const f of d.flags) if (FLAG_TEXT[f]) lines.push(FLAG_TEXT[f]!);
  return lines;
}

export const resortShort = (r: ResortId) => (r === 'vail' ? 'Vail' : 'BC');

// ---------------------------------------------------------------------------
// Journal
// ---------------------------------------------------------------------------

export const JOURNAL_TAGS = [
  'blower_pow', 'heavy_pow', 'wind_effect', 'wind_buff', 'persistent_crust', 'breakable_crust', 'ice', 'corduroy',
  'chalky', 'slush', 'tracked_out', 'flat_light', 'bluebird', 'storming', 'thin_cover', 'lift_holds',
] as const;
export type JournalTag = (typeof JOURNAL_TAGS)[number];

export const JOURNAL_TAG_LABELS: Record<string, string> = {
  blower_pow: 'Blower pow', heavy_pow: 'Heavy pow', wind_effect: 'Wind effect', wind_buff: 'Wind buff', persistent_crust: 'Persistent crust',
  breakable_crust: 'Breakable crust', ice: 'Ice', corduroy: 'Corduroy', chalky: 'Chalky', slush: 'Slush', tracked_out: 'Tracked out',
  flat_light: 'Flat light', bluebird: 'Bluebird', storming: 'Storming', thin_cover: 'Thin cover', lift_holds: 'Lift holds',
};

/** What the app predicted for a resort's morning, to show beside the journal rating. */
export function predictedFor(v: Views, date: string, resort: ResortId): DayForecast | null {
  const fromMorning = v.morning && v.morning.date === date ? v.morning.resorts.find((r) => r.resort === resort)?.today : null;
  if (fromMorning) return fromMorning;
  const fromEvening = v.evening && v.evening.tomorrow === date ? v.evening.resorts.find((r) => r.resort === resort)?.tomorrow : null;
  return fromEvening ?? null;
}

/** Hour-of-day row from a timeline (nearest available hour). */
export function timelineAt(tl: HourPoint[], hour: number): HourPoint | null {
  if (!tl.length) return null;
  return [...tl].sort((a, b) => Math.abs(a.hour - hour) - Math.abs(b.hour - hour))[0]!;
}

/** What the resort reported for a morning, from the published reference check. */
export function resortReportFor(gap: ReferenceGap | null, date: string, resort: ResortId): number | null {
  return gap?.recent.find((r) => r.date === date && r.resort === resort)?.resortIn ?? null;
}

/** One plain sentence on how our station numbers compare with the resort's. */
export function gapSentence(name: string, g: NonNullable<ReferenceGap['byResort'][ResortId]>): string {
  const days = `${g.n} ${g.n === 1 ? 'morning' : 'mornings'}`;
  const near = `within 2″ on ${g.within2} of ${g.n}`;
  const lean = g.factor === null ? '' : g.factor >= 1.15 ? ` On snowy days ${name} reports about ${g.factor.toFixed(1)}× what the station sees.` : g.factor <= 0.87 ? ` On snowy days the station reads about ${(1 / g.factor).toFixed(1)}× what ${name} reports.` : ' On snowy days the two track closely.';
  return `${name}: over ${days} the station averaged ${fmtInches(g.meanMeasuredIn)} and the resort ${fmtInches(g.meanResortIn)}, ${near}.${lean}`;
}

export interface ResortReportRow {
  resort: ResortId;
  newIn: number | null;
  h48In: number | null;
  baseIn: number | null;
  reportedAt: number | null;
}

/** The resorts' own reports for one morning, in resort order, or [] if none are out yet. */
export function resortReportsFor(gap: ReferenceGap | null, date: string): ResortReportRow[] {
  const rows = (gap?.recent ?? []).filter((r) => r.date === date);
  return (['vail', 'beaver-creek'] as ResortId[])
    .map((id) => rows.find((r) => r.resort === id))
    .filter((r): r is NonNullable<typeof r> => !!r && (r.resortIn !== null || (r.overnightIn ?? null) !== null))
    .map((r) => ({ resort: r.resort, newIn: r.resortIn ?? r.overnightIn ?? null, h48In: r.h48In ?? null, baseIn: r.baseDepthIn ?? null, reportedAt: r.reportedAt ?? null }));
}

/** True in the early-morning window when the resorts' reports are due but not out yet (5:00 to 9:00 am). */
export const awaitingResortReport = (nowMs: number, haveRows: boolean) => !haveRows && denverNow(nowMs).hour >= 5 && denverNow(nowMs).hour < 9;
