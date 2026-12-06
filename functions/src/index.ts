import { logger, setGlobalOptions } from 'firebase-functions/v2';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { PullKind, REPORT_WATCH, SCHEDULES, TZ } from './config';
import { checkForTodaysReport, inReportWatch } from './domain/reference';
import { denverDate } from './time';
import { JournalEntrySchema, buildJournalContext, recalibrate } from './journal';
import { runPull } from './pipeline';
import { FirestoreStore } from './store/firestore';

setGlobalOptions({ region: 'us-central1', memory: '512MiB', maxInstances: 2 });

let store: FirestoreStore | undefined;
const getStore = () => (store ??= new FirestoreStore());

const job = (kind: PullKind) =>
  onSchedule(
    {
      schedule: SCHEDULES[kind].cron,
      timeZone: TZ,
      timeoutSeconds: 300,
      // The 5:30 am report has a hard "ready by 6" goal: retry fast, give up before the next job.
      retryCount: kind === 'morning' ? 3 : 2,
      minBackoffSeconds: 20,
      maxBackoffSeconds: 60,
      maxRetrySeconds: kind === 'morning' ? 240 : 600,
    },
    async () => {
      const res = await runPull(kind, {
        store: getStore(),
        now: () => Date.now(),
        nwsContact: process.env.NWS_CONTACT ?? 'unset@example.com',
        log: (msg, data) => logger.warn(msg, data),
      });
      logger.info('pull complete', res);
    },
  );

export const pullMorning = job('morning');
export const pullMidday = job('midday');
export const pullEvening = job('evening');

/** Picks up the resorts' own morning reports soon after they post, so the app can show them first thing. */
export const watchResortReports = onSchedule(
  { schedule: REPORT_WATCH.cron, timeZone: TZ, timeoutSeconds: 60, retryCount: 0, memory: '256MiB' },
  async () => {
    const now = Date.now();
    // The cron fires from 5:00; the reports aren't out before about 5:30, so start at 5:45.
    if (!inReportWatch(now)) return;
    const result = await checkForTodaysReport(getStore(), { attempts: 2, backoffMs: 500 }, now, denverDate(now));
    logger.info('resort report check', { result });
  },
);

/**
 * Journal entry written/updated by Griffin → attach server-side context (what we predicted vs what fell),
 * then recalibrate. Context lives in its own collection so clients can never forge it.
 */
export const onJournalWrite = onDocumentWritten({ document: 'journal/{id}', memory: '256MiB' }, async (event) => {
  const after = event.data?.after;
  const id = event.params.id;
  const s = getStore();
  if (!after?.exists) {
    // Deleted entry: it no longer counts toward calibration (its context doc is simply orphaned).
    await recalibrate(s, Date.now());
    return;
  }
  const parsed = JournalEntrySchema.safeParse(after.data());
  if (!parsed.success) {
    logger.warn('invalid journal entry ignored', { id, issues: parsed.error.issues.map((i) => i.message) });
    return;
  }
  const ctx = await buildJournalContext(s, id, parsed.data, Date.now());
  await s.set('journalContext', id, ctx);
  await recalibrate(s, Date.now());
});
