import { BaseLlmClient } from "./base.js";
import type { LlmCompleteResponse, LlmInvokeInput } from "./types.js";
export interface OpenAiCompatibleOptions {
    /** Base URL（含 /v1，不带末尾斜杠），如 https://dashscope.aliyuncs.com/compatible-mode/v1 */
    baseURL: string;
    apiKey: string;
    model: string;
    /** 额外合入请求体的厂商字段，如 Qwen 可传 { enable_thinking: false } 降低延迟 */
    extraBody?: Record<string, unknown>;
    /** 额外请求头 */
    headers?: Record<string, string>;
    fetch?: typeof fetch;
    timeoutMs?: number;
    /** 对瞬时 429/502/503/504 与网络抖动的重试次数，默认 1 */
    maxRetries?: number;
    /** 首次重试间隔毫秒，默认 600 */
    retryDelayMs?: number;
}
/** OpenAI Compatible LLM 客户端类（继承 BaseLlmClient，支持 OpenAI / Qwen / DeepSeek / 兼容代理） */
export declare class OpenAiCompatibleLlm extends BaseLlmClient {
    readonly name: string;
    private readonly base;
    private readonly doFetch;
    private readonly timeoutMs;
    private readonly maxRetries;
    private readonly retryDelayMs;
    private readonly opts;
    constructor(opts: OpenAiCompatibleOptions);
    protected invoke(req: LlmInvokeInput): Promise<LlmCompleteResponse>;
}
export declare function openaiCompatibleLlm(opts: OpenAiCompatibleOptions): OpenAiCompatibleLlm;
