import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { createExecutor, MemoryStore } from "@miragari/async-exec";
import { seedream55 } from "@miragari/aigc-capabilities";
import {
  createRouter,
  formToIntent,
  geminiLlm,
  openaiCompatibleLlm,
  type LlmAdapter,
  type RouterRequest,
  type UniversalFormState,
} from "../src/index.js";
import { loadConsulDemoConfig } from "./consul.js";

const PORT = Number(process.env.PORT || 4310);
const HOST = process.env.HOST || "127.0.0.1";
const HTML_PATH = fileURLToPath(new URL("./index.html", import.meta.url));

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let total = 0;
  const maxBytes = 20 * 1024 * 1024; // 20MB，支持上传 Base64 参考图
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error("请求体超过 20MB 限制");
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

/** 对超长 data URL 做仅用于前端 JSON 面板展示的缩略副本，避免刷屏 */
function compactForDisplay(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.startsWith("data:") && value.length > 120) {
      return `${value.slice(0, 48)}…<DataURL ${Math.round(value.length / 1024)}KB>…${value.slice(-16)}`;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(compactForDisplay);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = compactForDisplay(v);
    return out;
  }
  return value;
}

async function main() {
  console.log("[aigc-router demo] 正在从 Consul 拉取运行期配置（纯内存）...");
  const cfg = await loadConsulDemoConfig();

  const llmMap = new Map<string, { id: string; label: string; adapter: LlmAdapter }>();
  if (cfg.qwen) {
    llmMap.set("qwen", {
      id: "qwen",
      label: `Qwen (${cfg.qwen.model} · DashScope 极速)`,
      adapter: openaiCompatibleLlm({
        baseURL: cfg.qwen.baseUrl,
        apiKey: cfg.qwen.apiKey,
        model: cfg.qwen.model,
        extraBody: { enable_thinking: false },
      }),
    });
  }
  if (cfg.gemini) {
    llmMap.set("gemini", {
      id: "gemini",
      label: `Gemini (${cfg.gemini.model} · baidu_sg)`,
      adapter: geminiLlm({
        baseURL: cfg.gemini.baseUrl,
        apiKey: cfg.gemini.apiKey,
        model: cfg.gemini.model,
      }),
    });
  }

  const defaultLlmEntry = llmMap.get("qwen") ?? [...llmMap.values()][0];
  if (!defaultLlmEntry) {
    throw new Error("未能从 Consul 初始化任何可用的路由器 LLM（需要 qwen 或 gemini 配置）");
  }

  // 仅注册 image.seedream-5-5（按测试要求）
  const executor = await createExecutor(
    {
      store: new MemoryStore(),
      secrets: (name) => (name === "ARK_API_KEY" ? cfg.arkApiKey : undefined),
      config: { BASE_URL: cfg.arkBaseUrl },
    },
    [seedream55],
  );

  const router = createRouter({
    executor,
    capabilities: [seedream55],
    llm: defaultLlmEntry.adapter,
    policy: {
      maxRepairAttempts: 2,
      maxFallbacks: 0,
      lockPromptByDefault: true,
    },
  });

  // 内存保存最近一次可 Replay 的完整 input（按 id 索引，避免前端来回传输大 Base64）
  const replayCache = new Map<string, { address: string; input: Record<string, unknown> }>();
  let replaySeq = 0;
  const cachePlan = (address: string, input: Record<string, unknown>) => {
    const id = `plan_${++replaySeq}`;
    replayCache.set(id, { address, input });
    if (replayCache.size > 50) {
      const oldest = replayCache.keys().next().value;
      if (oldest) replayCache.delete(oldest);
    }
    return id;
  };

  function buildRouterReq(body: any): RouterRequest {
    const llmChoice = typeof body.llmId === "string" ? llmMap.get(body.llmId)?.adapter : undefined;
    if (body.mode === "form") {
      const form: UniversalFormState = body.form ?? {};
      return {
        ...formToIntent(form),
        ...(llmChoice ? { llm: llmChoice } : {}),
      };
    }
    return {
      intent: String(body.intent ?? "").trim() || "请生成一张图片",
      ...(typeof body.prompt === "string" && body.prompt.trim() ? { prompt: body.prompt.trim() } : {}),
      ...(Array.isArray(body.assets) && body.assets.length ? { assets: body.assets } : {}),
      ...(typeof body.target === "string" && body.target.trim() ? { target: body.target.trim() } : {}),
      ...(typeof body.allowPromptRewrite === "boolean" ? { allowPromptRewrite: body.allowPromptRewrite } : {}),
      ...(llmChoice ? { llm: llmChoice } : {}),
    };
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);

      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        const html = readFileSync(HTML_PATH, "utf8");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/meta") {
        sendJson(res, 200, {
          ok: true,
          consulLoaded: true,
          arkBaseUrl: cfg.arkBaseUrl,
          defaultLlm: defaultLlmEntry.id,
          llms: [...llmMap.values()].map((x) => ({ id: x.id, label: x.label })),
          cards: router.uiCards(),
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/stream") {
        const body = await readJsonBody(req);
        const action = body.action === "run" ? "run" : body.action === "replay" ? "replay" : "plan";

        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });

        const push = (payload: unknown) => {
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        };

        try {
          if (action === "replay") {
            let address = typeof body.address === "string" ? body.address : "";
            let input = body.input as Record<string, unknown> | undefined;
            if (typeof body.replayId === "string" && replayCache.has(body.replayId)) {
              const cached = replayCache.get(body.replayId)!;
              address = cached.address;
              input = cached.input;
            }
            if (!address || !input) {
              push({ type: "final", data: { status: "failed", error: { code: "BAD_REQUEST", message: "缺少有效的 replayId" } } });
              res.end();
              return;
            }
            const result = await router.replay(address, input, { onEvent: (ev) => push(ev) });
            push({
              type: "final",
              action,
              data: {
                ...result,
                replayId: body.replayId,
                displayInput: compactForDisplay(input),
                input: compactForDisplay(input),
              },
            });
            res.end();
            return;
          }

          const routerReq = buildRouterReq(body);
          routerReq.onEvent = (ev) => push(ev);
          push({ type: "intent", intent: routerReq.intent });

          if (action === "plan") {
            const plan = await router.plan(routerReq);
            if (plan.status === "ready") {
              const replayId = cachePlan(plan.address, plan.input);
              push({
                type: "final",
                action,
                data: {
                  ...plan,
                  replayId,
                  displayInput: compactForDisplay(plan.input),
                  input: compactForDisplay(plan.input),
                  compiledIntent: routerReq.intent,
                },
              });
            } else {
              push({ type: "final", action, data: { ...plan, compiledIntent: routerReq.intent } });
            }
            res.end();
            return;
          }

          const result = await router.run(routerReq);
          const replayId = result.address && result.input ? cachePlan(result.address, result.input) : undefined;
          push({
            type: "final",
            action,
            data: {
              ...result,
              replayId,
              displayInput: result.input ? compactForDisplay(result.input) : undefined,
              input: result.input ? compactForDisplay(result.input) : undefined,
              plan: result.plan ? { ...result.plan, input: compactForDisplay(result.plan.input) } : undefined,
              compiledIntent: routerReq.intent,
            },
          });
          res.end();
          return;
        } catch (err) {
          push({
            type: "final",
            action,
            data: { status: "failed", error: { code: "STREAM_ERROR", message: err instanceof Error ? err.message : String(err) } },
          });
          res.end();
          return;
        }
      }

      if (req.method === "POST" && url.pathname === "/api/plan") {
        const body = await readJsonBody(req);
        const routerReq = buildRouterReq(body);
        const plan = await router.plan(routerReq);
        if (plan.status === "ready") {
          const replayId = cachePlan(plan.address, plan.input);
          sendJson(res, 200, {
            ...plan,
            replayId,
            displayInput: compactForDisplay(plan.input),
            input: compactForDisplay(plan.input),
            compiledIntent: routerReq.intent,
          });
          return;
        }
        sendJson(res, 200, { ...plan, compiledIntent: routerReq.intent });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/run") {
        const body = await readJsonBody(req);
        const routerReq = buildRouterReq(body);
        const result = await router.run(routerReq);
        const replayId = result.address && result.input ? cachePlan(result.address, result.input) : undefined;
        sendJson(res, 200, {
          ...result,
          replayId,
          displayInput: result.input ? compactForDisplay(result.input) : undefined,
          input: result.input ? compactForDisplay(result.input) : undefined,
          plan: result.plan
            ? { ...result.plan, input: compactForDisplay(result.plan.input) }
            : undefined,
          compiledIntent: routerReq.intent,
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/replay") {
        const body = await readJsonBody(req);
        let address = typeof body.address === "string" ? body.address : "";
        let input = body.input as Record<string, unknown> | undefined;
        if (typeof body.replayId === "string" && replayCache.has(body.replayId)) {
          const cached = replayCache.get(body.replayId)!;
          address = cached.address;
          input = cached.input;
        }
        if (!address || !input) {
          sendJson(res, 400, { status: "failed", error: { code: "BAD_REQUEST", message: "缺少有效的 replayId 或 (address, input)" } });
          return;
        }
        const result = await router.replay(address, input);
        sendJson(res, 200, {
          ...result,
          displayInput: compactForDisplay(input),
          input: compactForDisplay(input),
        });
        return;
      }

      sendJson(res, 404, { error: "Not Found" });
    } catch (e) {
      sendJson(res, 500, {
        status: "failed",
        error: { code: "SERVER_ERROR", message: e instanceof Error ? e.message : String(e) },
      });
    }
  });

  server.listen(PORT, HOST, () => {
    console.log(`[aigc-router demo] 已启动：http://${HOST}:${PORT}`);
    console.log(`[aigc-router demo] 已注册能力：image.seedream-5-5（场景：generate / layers / rgba）`);
    console.log(`[aigc-router demo] 默认路由 LLM：${defaultLlmEntry.label}`);
  });

  const shutdown = () => {
    executor.stop();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  console.error("[aigc-router demo] 启动失败:", e instanceof Error ? e.message : e);
  process.exit(1);
});
