export interface FetchRetryOptions {
    fetch: typeof fetch;
    timeoutMs: number;
    maxRetries: number;
    retryDelayMs: number;
    signal?: AbortSignal;
}
export declare function fetchWithRetry(url: string, init: RequestInit, opts: FetchRetryOptions): Promise<Response>;
