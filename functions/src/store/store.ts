/**
 * Minimal document-store interface so the pipeline is testable without Firestore.
 * Collections are flat; ids are strings. Values must be JSON-serialisable (no undefined, no Dates).
 */
export interface Store {
  get<T>(collection: string, id: string): Promise<T | null>;
  set(collection: string, id: string, data: object, opts?: { merge?: boolean }): Promise<void>;
  /**
   * List docs ordered by id ascending (optionally by id prefix), up to `limit`.
   * Deliberately no descending/other orderings: Firestore needs a composite index for those, and the
   * in-memory test store can't catch a missing one. Keep latest-pointer docs or prefix queries instead.
   */
  list<T>(collection: string, opts?: { prefix?: string; limit?: number }): Promise<{ id: string; data: T }[]>;
}

/** Strip `undefined` (Firestore rejects it) and non-finite numbers; deep. */
export function clean<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (typeof v === 'number' && !Number.isFinite(v) ? null : v)),
  ) as T;
}
