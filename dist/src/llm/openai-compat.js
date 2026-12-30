import { BaseLlmClient } from "./base.js";
import { fetchWithRetry } from "./http-helper.js";
/** OpenAI Compatible LLM 客户端类（继承 BaseLlmClient，支持 OpenAI / Qwen / DeepSeek / 兼容代理） */
export class OpenAiCompatibleLlm extends BaseLlmClient {
    name;
    base;
    doFetch;
    timeoutMs;
    maxRetries;
    retryDelayMs;
    opts;
    constructor(opts) {
        super();
        this.opts = opts;
        this.name = `openai-compat:${opts.model}`;
        this.base = opts.baseURL.replace(/\/+$/, "");
        this.doFetch = opts.fetch ?? globalThis.fetch;
        this.timeoutMs = opts.timeoutMs ?? 45_000;
        this.maxRetries = opts.maxRetries ?? 1;
        this.retryDelayMs = opts.retryDelayMs ?? 600;
    }
    async invoke(req) {
        const body = {
            model: this.opts.model,
            messages: [{ role: "system", content: req.system }, ...req.messages],
            temperature: req.temperature ?? 0.1,
            ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
            ...(req.jsonMode ? { response_format: { type: "json_object" } } : {}),
            ...(this.opts.extraBody ?? {}),
        };
        const res = await fetchWithRetry(`${this.base}/chat/completions`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                Authorization: `Bearer ${this.opts.apiKey}`,
                ...(this.opts.headers ?? {}),
            },
            body: JSON.stringify(body),
        }, {
            fetch: this.doFetch,
            timeoutMs: this.timeoutMs,
            maxRetries: this.maxRetries,
            retryDelayMs: this.retryDelayMs,
            signal: req.signal,
        });
        const text = await res.text();
        if (!res.ok) {
            throw new Error(`LLM HTTP ${res.status} (${this.opts.model}): ${text.slice(0, 300)}`);
        }
        const data = JSON.parse(text);
        const rawContent = data.choices?.[0]?.message?.content;
        const content = typeof rawContent === "string"
            ? rawContent
            : Array.isArray(rawContent)
                ? rawContent.map((p) => p.text ?? "").join("")
                : "";
        return {
            text: content,
            model: data.model ?? this.opts.model,
            usage: data.usage
                ? {
                    inputTokens: data.usage.prompt_tokens,
                    outputTokens: data.usage.completion_tokens,
                    totalTokens: data.usage.total_tokens,
                }
                : undefined,
        };
    }
}
export function openaiCompatibleLlm(opts) {
    return new OpenAiCompatibleLlm(opts);
}
