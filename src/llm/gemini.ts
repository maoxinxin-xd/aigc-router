import { BaseLlmClient } from "./base.js";
import { fetchWithRetry } from "./http-helper.js";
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
export class GeminiLlm extends BaseLlmClient {
  readonly name: string;
  private readonly base: string;
  private readonly doFetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly opts: GeminiLlmOptions;

  constructor(opts: GeminiLlmOptions) {
    super();
    this.opts = opts;
    this.name = `gemini:${opts.model}`;
    this.base = opts.baseURL.replace(/\/+$/, "");
    this.doFetch = opts.fetch ?? globalThis.fetch;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
    this.maxRetries = opts.maxRetries ?? 1;
    this.retryDelayMs = opts.retryDelayMs ?? 600;
  }

  protected async invoke(req: LlmInvokeInput): Promise<LlmCompleteResponse> {
    const body: Record<string, unknown> = {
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

    const res = await fetchWithRetry(
      `${this.base}/models/${encodeURIComponent(this.opts.model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": this.opts.apiKey,
          ...(this.opts.headers ?? {}),
        },
        body: JSON.stringify(body),
      },
      {
        fetch: this.doFetch,
        timeoutMs: this.timeoutMs,
        maxRetries: this.maxRetries,
        retryDelayMs: this.retryDelayMs,
        signal: req.signal,
      },
    );

    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Gemini LLM HTTP ${res.status} (${this.opts.model}): ${text.slice(0, 300)}`);
    }
    const data = JSON.parse(text) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
    };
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

export function geminiLlm(opts: GeminiLlmOptions): GeminiLlm {
  return new GeminiLlm(opts);
}
