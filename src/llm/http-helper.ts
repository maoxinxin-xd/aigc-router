const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

export interface FetchRetryOptions {
  fetch: typeof fetch;
  timeoutMs: number;
  maxRetries: number;
  retryDelayMs: number;
  signal?: AbortSignal;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((r) => setTimeout(r, ms));
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function fetchWithRetry(url: string, init: RequestInit, opts: FetchRetryOptions): Promise<Response> {
  const attempts = Math.max(1, 1 + opts.maxRetries);
  let lastErr: unknown;

  for (let i = 1; i <= attempts; i++) {
    if (opts.signal?.aborted) {
      throw opts.signal.reason ?? new DOMException("Aborted", "AbortError");
    }

    const ac = new AbortController();
    const onExternalAbort = () => ac.abort(opts.signal?.reason);
    opts.signal?.addEventListener("abort", onExternalAbort, { once: true });
    const timer = setTimeout(() => ac.abort(new Error(`LLM request timed out after ${opts.timeoutMs}ms`)), opts.timeoutMs);

    try {
      const res = await opts.fetch(url, { ...init, signal: ac.signal });
      if (res.ok || !RETRYABLE_STATUS.has(res.status) || i === attempts) {
        return res;
      }
      await res.text().catch(() => {});
    } catch (err) {
      lastErr = err;
      if (opts.signal?.aborted || i === attempts) throw err;
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onExternalAbort);
    }

    await sleep(opts.retryDelayMs * i, opts.signal);
  }
  throw lastErr ?? new Error("LLM request failed");
}
