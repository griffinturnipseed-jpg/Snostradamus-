export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export interface HttpOptions {
  headers?: Record<string, string>;
  /** Total attempts (1 = no retry). */
  attempts?: number;
  timeoutMs?: number;
  /** Base backoff in ms (doubles each attempt). Tests set 0. */
  backoffMs?: number;
  fetchImpl?: FetchLike;
}

export class HttpError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GET JSON with timeout + retry on network errors / 429 / 5xx. 4xx (other than 429) fail fast. */
export async function getJson<T = unknown>(url: string, opts: HttpOptions = {}): Promise<T> {
  const { attempts = 3, timeoutMs = 20_000, backoffMs = 1_000, headers } = opts;
  const f: FetchLike = opts.fetchImpl ?? ((u, i) => fetch(u, i) as ReturnType<FetchLike>);
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await f(url, { headers, signal: ctl.signal });
      if (res.ok) return (await res.json()) as T;
      const retryable = res.status === 429 || res.status >= 500;
      const err = new HttpError(`HTTP ${res.status} for ${redact(url)}`, res.status);
      if (!retryable) throw err;
      lastErr = err;
    } catch (e) {
      if (e instanceof HttpError && e.status !== undefined && e.status !== 429 && e.status < 500) throw e;
      lastErr = e;
    } finally {
      clearTimeout(timer);
    }
    if (i < attempts - 1) await sleep(backoffMs * 2 ** i);
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** Keep URLs short in logs. */
const redact = (u: string) => (u.length > 160 ? `${u.slice(0, 157)}...` : u);
