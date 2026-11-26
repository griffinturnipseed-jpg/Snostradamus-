import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldPath, getFirestore } from 'firebase-admin/firestore';
import { Store, clean } from './store';

/** Firestore-backed Store. */
export class FirestoreStore implements Store {
  private db = (() => {
    if (getApps().length === 0) initializeApp();
    return getFirestore();
  })();

  async get<T>(collection: string, id: string): Promise<T | null> {
    const snap = await this.db.collection(collection).doc(id).get();
    return snap.exists ? (snap.data() as T) : null;
  }

  async set(collection: string, id: string, data: object, opts?: { merge?: boolean }): Promise<void> {
    await this.db.collection(collection).doc(id).set(clean(data), { merge: opts?.merge ?? false });
  }

  async list<T>(collection: string, opts: { prefix?: string; limit?: number; descending?: boolean } = {}) {
    let q = this.db
      .collection(collection)
      .orderBy(FieldPath.documentId(), opts.descending ? 'desc' : 'asc');
    if (opts.prefix) {
      // Prefix range on document id.
      const lo = opts.descending ? opts.prefix + '' : opts.prefix;
      const hi = opts.descending ? opts.prefix : opts.prefix + '';
      q = q.startAt(lo).endAt(hi);
    }
    if (opts.limit) q = q.limit(opts.limit);
    const snap = await q.get();
    return snap.docs.map((d) => ({ id: d.id, data: d.data() as T }));
  }
}
