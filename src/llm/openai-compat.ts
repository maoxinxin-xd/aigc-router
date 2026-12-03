import { BaseLlmClient } from "./base.js";
import { fetchWithRetry } from "./http-helper.js";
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
export class OpenAiCompatibleLlm extends BaseLlmClient {
  readonly name: string;
  private readonly base: string;
  private readonly doFetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly opts: OpenAiCompatibleOptions;

  constructor(opts: OpenAiCompatibleOptions) {
    super();
    this.opts = opts;
    this.name = `openai-compat:${opts.model}`;
    this.base = opts.baseURL.replace(/\/+$/, "");
    this.doFetch = opts.fetch ?? globalThis.fetch;
    this.timeoutMs = opts.timeoutMs ?? 45_000;
    this.maxRetries = opts.maxRetries ?? 1;
    this.retryDelayMs = opts.retryDelayMs ?? 600;
  }

  protected async invoke(req: LlmInvokeInput): Promise<LlmCompleteResponse> {
    const body: Record<string, unknown> = {
      model: this.opts.model,
      messages: [{ role: "system", content: req.system }, ...req.messages],
      temperature: req.temperature ?? 0.1,
      ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
      ...(req.jsonMode ? { response_format: { type: "json_object" } } : {}),
      ...(this.opts.extraBody ?? {}),
    };

    const res = await fetchWithRetry(
      `${this.base}/chat/completions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: `Bearer ${this.opts.apiKey}`,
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
      throw new Error(`LLM HTTP ${res.status} (${this.opts.model}): ${text.slice(0, 300)}`);
    }
    const data = JSON.parse(text) as {
      model?: string;
      choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const rawContent = data.choices?.[0]?.message?.content;
    const content =
      typeof rawContent === "string"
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

export function openaiCompatibleLlm(opts: OpenAiCompatibleOptions): OpenAiCompatibleLlm {
  return new OpenAiCompatibleLlm(opts);
}
