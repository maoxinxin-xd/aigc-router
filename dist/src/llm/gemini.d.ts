import { BaseLlmClient } from "./base.js";
import type { LlmCompleteResponse, LlmInvokeInput } from "./types.js";
export interface GeminiLlmOptions {
    /** Base URL（含 /v1beta，不带末尾斜杠），如 https://generativelanguage.googleapis.com/v1beta 或代理地址 */
    baseURL: string;
    apiKey: string;
    model: string;
    headers?: Record<string, string>;
    fetch?: typeof fetch;
    timeoutMs?: number;
    /** 对瞬时 429/502/503/504 与网络抖动的重试次数，默认 1 */
    maxRetries?: number;
    /** 首次重试间隔毫秒，默认 600 */
    retryDelayMs?: number;
}
/** Google Gemini LLM 客户端类（继承 BaseLlmClient，支持官方端点与兼容代理） */
export declare class GeminiLlm extends BaseLlmClient {
    readonly name: string;
    private readonly base;
    private readonly doFetch;
    private readonly timeoutMs;
    private readonly maxRetries;
    private readonly retryDelayMs;
    private readonly opts;
    constructor(opts: GeminiLlmOptions);
    protected invoke(req: LlmInvokeInput): Promise<LlmCompleteResponse>;
}
export declare function geminiLlm(opts: GeminiLlmOptions): GeminiLlm;
