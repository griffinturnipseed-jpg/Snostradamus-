import { useCallback, useEffect, useRef, useState } from 'react';
import { getDocument, loadViews } from './firestore';
import type { ReferenceGap, Views } from './types';

const CACHE_KEY = 'snos.views.v1';
const EMPTY: Views = { morning: null, evening: null, outlook: null, trends: null };

function readCache(): Views | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as Views) : null;
  } catch {
    return null;
  }
}

export interface ViewsState {
  views: Views;
  /** True until the first network response (cached data may already be showing). */
  loading: boolean;
  /** Names of documents that failed to load on the last attempt. */
  failed: string[];
  /** True when nothing at all could be loaded and there is no cache. */
  offline: boolean;
  reload: () => void;
}

/** Loads the published views, shows the last good copy instantly, and refreshes every 10 minutes and on return to the tab. */
export function useViews(): ViewsState {
  const cached = useRef(readCache());
  const [views, setViews] = useState<Views>(cached.current ?? EMPTY);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string[]>([]);
  const [offline, setOffline] = useState(false);
  const inflight = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    inflight.current?.abort();
    const ac = new AbortController();
    inflight.current = ac;
    try {
      const res = await loadViews(ac.signal);
      if (ac.signal.aborted) return;
      const gotAny = Object.values(res.views).some(Boolean);
      setFailed(res.failed);
      if (gotAny) {
        // Keep the last good copy of any document that failed this time.
        setViews((prev) => {
          const merged: Views = { ...prev };
          (Object.keys(res.views) as (keyof Views)[]).forEach((k) => {
            if (res.views[k]) (merged as unknown as Record<string, unknown>)[k] = res.views[k];
          });
          try {
            localStorage.setItem(CACHE_KEY, JSON.stringify(merged));
          } catch {
            /* storage full or blocked: fine */
          }
          return merged;
        });
        setOffline(false);
      } else {
        setOffline(res.failed.length > 0 && !cached.current);
      }
    } catch {
      if (!ac.signal.aborted) setOffline(!cached.current);
    } finally {
      if (!ac.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => void load(), 10 * 60_000);
    const onVis = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
      inflight.current?.abort();
    };
  }, [load]);

  return { views, loading, failed, offline, reload: () => void load() };
}

/** Current time, refreshed each minute so "today" rolls over without a reload. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

export type Route = 'today' | 'outlook' | 'journal' | 'trends';
const ROUTES: Route[] = ['today', 'outlook', 'journal', 'trends'];
const fromHash = (): Route => {
  const h = window.location.hash.replace(/^#\/?/, '').split('?')[0] ?? '';
  return (ROUTES as string[]).includes(h) ? (h as Route) : 'today';
};

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(fromHash);
  useEffect(() => {
    const on = () => {
      setRoute(fromHash());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

const REF_CACHE_KEY = 'snos.ref.v1';

/** The resorts' own morning reports (config/referenceGap). Cached for instant paint; refreshed every 5 minutes and on return to the tab. */
export function useReferenceGap(): ReferenceGap | null {
  const [gap, setGap] = useState<ReferenceGap | null>(() => {
    try {
      const raw = localStorage.getItem(REF_CACHE_KEY);
      return raw ? (JSON.parse(raw) as ReferenceGap) : null;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    let ac = new AbortController();
    const load = () => {
      ac.abort();
      ac = new AbortController();
      const mine = ac;
      getDocument<ReferenceGap>('config/referenceGap', mine.signal)
        .then((g) => {
          if (mine.signal.aborted || !g) return;
          setGap(g);
          try {
            localStorage.setItem(REF_CACHE_KEY, JSON.stringify(g));
          } catch {
            /* fine */
          }
        })
        .catch(() => undefined);
    };
    load();
    const id = window.setInterval(load, 5 * 60_000);
    const onVis = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
      ac.abort();
    };
  }, []);
  return gap;
}
