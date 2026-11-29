import type { Views } from './types';

/**
 * Reads the public view documents straight from Firestore's REST API. The security rules allow public
 * read on `views/*`, so no SDK, API key or sign-in is needed, and the site stays small and fast.
 */
export const PROJECT_ID = 'snostradamus';
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

type FsValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number | string }
  | { timestampValue: string }
  | { stringValue: string }
  | { arrayValue: { values?: FsValue[] } }
  | { mapValue: { fields?: Record<string, FsValue> } };

/** Decode a Firestore REST typed value into plain JSON. */
export function decode(v: FsValue): unknown {
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('timestampValue' in v) return Date.parse(v.timestampValue);
  if ('stringValue' in v) return v.stringValue;
  if ('arrayValue' in v) return (v.arrayValue.values ?? []).map(decode);
  if ('mapValue' in v) return decodeFields(v.mapValue.fields ?? {});
  return null;
}

export function decodeFields(fields: Record<string, FsValue>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) out[k] = decode(v);
  return out;
}

export async function getDocument<T>(path: string, signal?: AbortSignal): Promise<T | null> {
  const res = await fetch(`${BASE}/${path}`, { signal });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Firestore ${path}: ${res.status}`);
  const json = (await res.json()) as { fields?: Record<string, FsValue> };
  return decodeFields(json.fields ?? {}) as T;
}

export interface LoadResult {
  views: Views;
  /** Collections that failed to load (network or permission), by name. */
  failed: string[];
}

/** Load all four view documents in parallel; one failing does not block the others. */
export async function loadViews(signal?: AbortSignal): Promise<LoadResult> {
  const names = ['morning', 'evening', 'outlook', 'trends'] as const;
  const results = await Promise.allSettled(names.map((n) => getDocument(`views/${n}`, signal)));
  const views: Views = { morning: null, evening: null, outlook: null, trends: null };
  const failed: string[] = [];
  results.forEach((r, i) => {
    const name = names[i]!;
    if (r.status === 'fulfilled') (views as unknown as Record<string, unknown>)[name] = r.value;
    else failed.push(name);
  });
  return { views, failed };
}
