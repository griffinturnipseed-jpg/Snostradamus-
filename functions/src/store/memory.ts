import { Store, clean } from './store';

/** Firestore constraints we must respect, enforced in tests: no nested arrays, ~1 MiB docs, sane keys. */
function assertFirestoreSafe(path: string, value: unknown, inArray = false): void {
  if (Array.isArray(value)) {
    if (inArray) throw new Error(`Firestore forbids nested arrays (${path})`);
    value.forEach((v, i) => assertFirestoreSafe(`${path}[${i}]`, v, true));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === '' || /^__.*__$/.test(k) || k.includes('/')) throw new Error(`invalid Firestore field name '${k}' (${path})`);
      assertFirestoreSafe(`${path}.${k}`, v, false);
    }
  }
}
const MAX_DOC_BYTES = 900_000;

/** In-memory Store for tests and local dry-runs. */
export class MemoryStore implements Store {
  private data = new Map<string, Map<string, object>>();

  private col(name: string) {
    let c = this.data.get(name);
    if (!c) this.data.set(name, (c = new Map()));
    return c;
  }

  async get<T>(collection: string, id: string): Promise<T | null> {
    const v = this.col(collection).get(id);
    return v ? (structuredClone(v) as T) : null;
  }

  async set(collection: string, id: string, data: object, opts?: { merge?: boolean }): Promise<void> {
    const c = this.col(collection);
    const next = clean(data);
    assertFirestoreSafe(`${collection}/${id}`, next);
    if (JSON.stringify(next).length > MAX_DOC_BYTES) throw new Error(`document too large: ${collection}/${id}`);
    c.set(id, opts?.merge ? { ...(c.get(id) ?? {}), ...next } : next);
  }

  async list<T>(collection: string, opts: { prefix?: string; limit?: number; descending?: boolean } = {}) {
    let ids = [...this.col(collection).keys()].sort();
    if (opts.prefix) ids = ids.filter((i) => i.startsWith(opts.prefix!));
    if (opts.descending) ids.reverse();
    if (opts.limit) ids = ids.slice(0, opts.limit);
    return ids.map((id) => ({ id, data: structuredClone(this.col(collection).get(id)!) as T }));
  }

  /** Test helper. */
  ids(collection: string): string[] {
    return [...this.col(collection).keys()].sort();
  }
}
