import { BaseLlmClient } from "./base.js";
import { fetchWithRetry } from "./http-helper.js";
/** Google Gemini LLM 客户端类（继承 BaseLlmClient，支持官方端点与兼容代理） */
export class GeminiLlm extends BaseLlmClient {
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
        this.name = `gemini:${opts.model}`;
        this.base = opts.baseURL.replace(/\/+$/, "");
        this.doFetch = opts.fetch ?? globalThis.fetch;
        this.timeoutMs = opts.timeoutMs ?? 60_000;
        this.maxRetries = opts.maxRetries ?? 1;
        this.retryDelayMs = opts.retryDelayMs ?? 600;
    }
    async invoke(req) {
        const body = {
            systemInstruction: { parts: [{ text: req.system }] },
            contents: req.messages.map((m) => ({
                role: m.role === "assistant" ? "model" : "user",
                parts: [{ text: m.content }],
            })),
            generationConfig: {
                temperature: req.temperature ?? 0.1,
                ...(req.maxTokens ? { maxOutputTokens: req.maxTokens } : {}),
                ...(req.jsonMode ? { responseMimeType: "application/json" } : {}),
            },
        };
        const res = await fetchWithRetry(`${this.base}/models/${encodeURIComponent(this.opts.model)}:generateContent`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "x-goog-api-key": this.opts.apiKey,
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
            throw new Error(`Gemini LLM HTTP ${res.status} (${this.opts.model}): ${text.slice(0, 300)}`);
        }
        const data = JSON.parse(text);
        const content = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
        return {
            text: content,
            model: this.opts.model,
            usage: data.usageMetadata
                ? {
                    inputTokens: data.usageMetadata.promptTokenCount,
                    outputTokens: data.usageMetadata.candidatesTokenCount,
                    totalTokens: data.usageMetadata.totalTokenCount,
                }
                : undefined,
        };
    }
}
export function geminiLlm(opts) {
    return new GeminiLlm(opts);
}
