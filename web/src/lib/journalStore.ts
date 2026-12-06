import type { JournalTag } from './derive';
import { PROJECT_ID } from './firestore';

export interface JournalEntry {
  date: string;
  resort: 'vail' | 'beaver-creek' | 'other';
  skied: boolean;
  powder: number | null;
  groomer: number | null;
  /** New snow the resort reported for that morning, inches. */
  resortReportedIn?: number | null;
  /** Hindsight: was the morning worth skipping work for (or, if he stayed home, was it a Go anyway)? */
  worth?: 'yes' | 'meh' | 'no' | null;
  tags: JournalTag[];
  notes: string;
  updatedAt: number;
}

const LOCAL_KEY = 'snos.journal.v1';

export function readLocal(): JournalEntry[] {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_KEY) ?? '[]') as JournalEntry[];
  } catch {
    return [];
  }
}

export function replaceLocal(all: JournalEntry[]): void {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(all));
  } catch {
    /* ignore */
  }
}

const CALLS_KEY = 'snos.calls.v1';
const DISMISS_KEY = 'snos.prompt.dismissed.v1';

/** Remember what we called each morning so the app can ask how it went the next day. */
export function rememberCall(date: string, verdict: 'go' | 'maybe' | 'wait'): void {
  try {
    const all = JSON.parse(localStorage.getItem(CALLS_KEY) ?? '{}') as Record<string, string>;
    all[date] = verdict;
    const keep = Object.fromEntries(Object.entries(all).sort(([a], [b]) => a.localeCompare(b)).slice(-30));
    localStorage.setItem(CALLS_KEY, JSON.stringify(keep));
  } catch {
    /* ignore */
  }
}

export function recalledCall(date: string): string | null {
  try {
    return (JSON.parse(localStorage.getItem(CALLS_KEY) ?? '{}') as Record<string, string>)[date] ?? null;
  } catch {
    return null;
  }
}

export const dismissedPrompt = (): string | null => {
  try {
    return localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
};
export function dismissPrompt(date: string): void {
  try {
    localStorage.setItem(DISMISS_KEY, date);
  } catch {
    /* ignore */
  }
}

export function saveLocal(e: JournalEntry): JournalEntry[] {
  const all = readLocal().filter((x) => !(x.date === e.date && x.resort === e.resort));
  all.push(e);
  all.sort((a, b) => a.date.localeCompare(b.date));
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(all));
  } catch {
    /* ignore */
  }
  return all;
}

/** Firebase web config comes from build-time env vars (they identify the project; they are not secrets). */
const cfg = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
  authDomain: (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined) ?? `${PROJECT_ID}.firebaseapp.com`,
};
export const syncConfigured = Boolean(cfg.apiKey && cfg.appId);

type Fb = {
  auth: import('firebase/auth').Auth;
  db: import('firebase/firestore').Firestore;
  fs: typeof import('firebase/firestore');
  au: typeof import('firebase/auth');
};
let fbPromise: Promise<Fb> | null = null;

function fb(): Promise<Fb> {
  if (!fbPromise) {
    fbPromise = (async () => {
      const [{ initializeApp }, au, fs] = await Promise.all([import('firebase/app'), import('firebase/auth'), import('firebase/firestore')]);
      const app = initializeApp({ apiKey: cfg.apiKey, appId: cfg.appId, authDomain: cfg.authDomain, projectId: PROJECT_ID });
      return { auth: au.getAuth(app), db: fs.getFirestore(app), fs, au };
    })();
  }
  return fbPromise;
}

/** Resolves the auth state; sign-in errors (including from a redirect) go to onError. */
export async function watchUser(cb: (email: string | null) => void, onError?: (msg: string) => void): Promise<() => void> {
  if (!syncConfigured) {
    cb(null);
    return () => {};
  }
  const { auth, au } = await fb();
  try {
    await au.getRedirectResult(auth);
  } catch (e) {
    onError?.(describeAuthError(e));
  }
  return au.onAuthStateChanged(auth, (u) => cb(u?.email ?? null));
}

export function describeAuthError(e: unknown): string {
  const code = typeof e === 'object' && e && 'code' in e ? String((e as { code: unknown }).code) : '';
  return code ? `Sign-in failed (${code}).` : 'Sign-in failed.';
}

/** Popup first (reliable on phones once the domain is authorized); redirect only if the browser refuses the popup. */
export async function signIn(): Promise<void> {
  const { auth, au } = await fb();
  const provider = new au.GoogleAuthProvider();
  try {
    await au.signInWithPopup(auth, provider);
  } catch (e) {
    const code = typeof e === 'object' && e && 'code' in e ? String((e as { code: unknown }).code) : '';
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
      await au.signInWithRedirect(auth, provider);
      return;
    }
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
    throw e;
  }
}

export async function signOutUser(): Promise<void> {
  const { auth, au } = await fb();
  await au.signOut(auth);
}

export const entryId = (e: Pick<JournalEntry, 'date' | 'resort'>) => `${e.date}_${e.resort}`;

/** Write to Firestore (rules allow only the owner's Google account and validate the shape). */
export async function saveRemote(e: JournalEntry): Promise<void> {
  const { db, fs } = await fb();
  await fs.setDoc(fs.doc(db, 'journal', entryId(e)), e);
}

export async function loadRemote(): Promise<JournalEntry[]> {
  const { db, fs } = await fb();
  const snap = await fs.getDocs(fs.collection(db, 'journal'));
  return snap.docs.map((d) => d.data() as JournalEntry).sort((a, b) => a.date.localeCompare(b.date));
}
