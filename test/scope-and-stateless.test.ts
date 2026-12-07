import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createExecutor, defineCapability, MemoryStore, type CapabilityDef } from "@miragari/async-exec/core";
import { createLlmClient, createRouter } from "../src/index.js";

const jsonRes = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const capA: CapabilityDef = defineCapability({
  id: "img.alpha",
  version: "1",
  config: { BASE_URL: { type: "string", pattern: "^https://" } },
  secrets: { API_KEY: {} },
  input: { type: "object", required: ["prompt"], properties: { prompt: { type: "string" } } },
  http: {
    submit: {
      method: "POST",
      url: "{{config.BASE_URL}}/jobs",
      headers: { Authorization: "Bearer {{secret.API_KEY}}" },
      body: { prompt: "{{input.prompt}}" },
    },
    poll: {
      method: "GET",
      url: "{{config.BASE_URL}}/jobs/{{remoteId}}",
      headers: { Authorization: "Bearer {{secret.API_KEY}}" },
      intervalMs: 1000,
      backoff: 1,
      maxIntervalMs: 1000,
    },
  },
  completion: {
    mode: "poll",
    remoteId: "$.id",
    status: { path: "$.status", map: { running: "running", done: "succeeded" } },
    result: "$.out",
  },
});

const capB: CapabilityDef = defineCapability({
  id: "img.beta",
  version: "1",
  input: { type: "object", required: ["prompt"], properties: { prompt: { type: "string" } } },
  http: {
    submit: { method: "POST", url: "https://beta.example.com/gen", body: { prompt: "{{input.prompt}}" } },
  },
  completion: { mode: "sync", result: "$.url" },
});

describe("aigc-router：executionScope / enabledCapabilityIds / 无状态 dispatchMode", () => {
  it("plan() 按请求级 enabledCapabilityIds 动态收窄目录", async () => {
    const promptsSeen: string[] = [];
    const llm = createLlmClient("mock-plan", async (input) => {
      promptsSeen.push(input.prompt);
      if (input.prompt.includes("步骤 1") || input.prompt.includes("能力目录")) {
        return { text: JSON.stringify({ primary: "img.beta", fallbacks: [], reason: "only beta enabled" }) };
      }
      return { text: JSON.stringify({ status: "ready", input: { prompt: "$PROMPT" }, summary: "beta gen" }) };
    });
    const router = createRouter({ capabilities: [capA, capB], llm });
    const res = await router.plan({
      intent: "画一只猫",
      prompt: "一只猫",
      enabledCapabilityIds: ["img.beta"],
    });
    assert.equal(res.status, "ready");
    assert.equal(res.address, "img.beta");
    // Step 1 提示词中绝不能出现未授权的 img.alpha
    assert.ok(!promptsSeen[0]?.includes("img.alpha"));
    assert.ok(promptsSeen[0]?.includes("img.beta"));
  });

  it("dispatchMode: submitNow 在无状态 Executor 下直达上游拿 remoteId，并透传 executionScope 与 clientRequestId", async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const store = new MemoryStore();
    const executor = await createExecutor(
      {
        store,
        mode: "stateless",
        configProvider: (_name, ctx) => (ctx.scope?.channelId === "byok-1" ? "https://byok.example.com" : "https://platform.example.com"),
        secrets: (_name, ctx) => (ctx?.scope?.channelId === "byok-1" ? "sk-byok-secret" : "sk-platform-secret"),
        fetch: async (input, init) => {
          const url = String(input);
          const auth = new Headers(init?.headers).get("authorization");
          calls.push({ url, auth });
          if (url.endsWith("/jobs")) return jsonRes(200, { id: "rm-byok-9" });
          return jsonRes(200, { status: "done", out: { url: "https://cdn.example.com/1.png" } });
        },
      },
      [capA, capB],
    );

    const llm = createLlmClient("mock-dispatch", async () => ({
      text: JSON.stringify({ status: "ready", input: { prompt: "$PROMPT" }, summary: "ok" }),
    }));

    const router = createRouter({ capabilities: [capA, capB], llm, executor, dispatchMode: "submitNow" });
    const dispatched = await router.dispatch({
      intent: "画图",
      prompt: "hello",
      target: "img.alpha",
      executionScope: { tenantId: "u_9", channelId: "byok-1" },
      clientRequestId: "u9:req-1",
    });

    assert.equal(dispatched.status, "submitted");
    assert.equal(dispatched.task?.status, "running");
    assert.equal(dispatched.task?.remoteId, "rm-byok-9");
    assert.deepEqual(dispatched.task?.scope, { tenantId: "u_9", channelId: "byok-1" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, "https://byok.example.com/jobs");
    assert.equal(calls[0]?.auth, "Bearer sk-byok-secret");

    // 懒轮询完成
    const done = await executor.pollOnce(dispatched.taskId!, { force: true });
    assert.equal(done?.status, "succeeded");
    assert.equal(calls[1]?.url, "https://byok.example.com/jobs/rm-byok-9");
    assert.equal(calls[1]?.auth, "Bearer sk-byok-secret");
  });

  it("replay() 与 run() Fallback 正确透传 executionScope 及防冲突 clientRequestId", async () => {
    const submittedOpts: Array<{ address: string; opts: unknown }> = [];
    let attempt = 0;
    const mockExecutor = {
      async submit(address: string, _params: unknown, opts?: Record<string, unknown>) {
        submittedOpts.push({ address, opts });
        attempt++;
        return { taskId: `t-${attempt}` };
      },
      async wait(taskId: string) {
        if (taskId === "t-1") {
          return {
            id: taskId,
            capabilityId: "img.alpha",
            capabilityVersion: "1",
            status: "failed" as const,
            input: {},
            submitting: false,
            error: { code: "RATE_LIMIT" as const, message: "429", retryable: true, acceptedByUpstream: false as const, rule: "rate-limit" },
            createdAt: 1,
            updatedAt: 1,
            finishedAt: 2,
          };
        }
        return {
          id: taskId,
          capabilityId: "img.beta",
          capabilityVersion: "1",
          status: "succeeded" as const,
          input: {},
          result: "https://ok.example.com/x.png",
          submitting: false,
          createdAt: 1,
          updatedAt: 1,
          finishedAt: 2,
        };
      },
    };

    const llm = createLlmClient("mock-fallback", async (input) => {
      if (input.prompt.includes("能力目录")) {
        return { text: JSON.stringify({ primary: "img.alpha", fallbacks: ["img.beta"], reason: "try alpha" }) };
      }
      return { text: JSON.stringify({ status: "ready", input: { prompt: "$PROMPT" }, summary: "gen" }) };
    });

    const router = createRouter({ capabilities: [capA, capB], llm, executor: mockExecutor });
    const runRes = await router.run({
      intent: "画图",
      prompt: "sunset",
      executionScope: { tenantId: "t1" },
      clientRequestId: "idem-1",
    });
    assert.equal(runRes.status, "succeeded");
    assert.equal(submittedOpts.length, 2);
    assert.deepEqual(submittedOpts[0], { address: "img.alpha", opts: { scope: { tenantId: "t1" }, clientRequestId: "idem-1" } });
    assert.deepEqual(submittedOpts[1], { address: "img.beta", opts: { scope: { tenantId: "t1" }, clientRequestId: "idem-1:fb1" } });

    const replayRes = await router.replay("img.beta", { prompt: "sunset" }, { executionScope: { tenantId: "t2" }, clientRequestId: "rep-1" });
    assert.equal(replayRes.status, "succeeded");
    assert.deepEqual(submittedOpts[2], { address: "img.beta", opts: { scope: { tenantId: "t2" }, clientRequestId: "rep-1" } });
  });

  it("dispatchReplay / pollTask / cancelTask 构成零 LLM 无状态非阻塞闭环", async () => {
    let llmCalls = 0;
    const llm = createLlmClient("never-called", async () => {
      llmCalls++;
      return { text: "{}" };
    });

    const store = new MemoryStore();
    let pollCount = 0;
    const executor = await createExecutor(
      {
        store,
        mode: "stateless",
        configProvider: () => "https://stateless.example.com",
        secrets: () => "sk-test",
        fetch: async (input) => {
          const url = String(input);
          if (url.endsWith("/jobs")) return jsonRes(200, { id: "rm-pin-1" });
          pollCount++;
          if (pollCount === 1) return jsonRes(200, { status: "running" });
          return jsonRes(200, { status: "done", out: { url: "https://cdn.example.com/pinned.png" } });
        },
      },
      [capA, capB],
    );

    const router = createRouter({ capabilities: [capA, capB], llm, executor, dispatchMode: "submitNow" });

    // 1) 参数校验失败时优雅返回 failed，不调用上游也不调用 LLM
    const invalid = await router.dispatchReplay("img.alpha", {});
    assert.equal(invalid.status, "failed");
    assert.equal(invalid.error?.code, "VALIDATION_FAILED");
    assert.equal(llmCalls, 0);

    // 2) 合法参数零 LLM 非阻塞提交，立即拿到 running + remoteId
    const events: string[] = [];
    const dispatched = await router.dispatchReplay(
      "img.alpha",
      { prompt: "cat" },
      {
        executionScope: { tenantId: "u_pin" },
        clientRequestId: "wf:node_1",
        onEvent: (e) => events.push(e.type),
      },
    );
    assert.equal(dispatched.status, "submitted");
    assert.equal(dispatched.task?.status, "running");
    assert.equal(dispatched.task?.remoteId, "rm-pin-1");
    assert.deepEqual(events, ["execute_start", "execute_submitted"]);
    assert.equal(llmCalls, 0);

    // 3) pollTask 懒轮询：首次仍 running，第二次 succeeded
    const t1 = await router.pollTask(dispatched.taskId!, { force: true });
    assert.equal(t1?.status, "running");
    const t2 = await router.pollTask(dispatched.taskId!, { force: true });
    assert.equal(t2?.status, "succeeded");
    assert.deepEqual(t2?.result, { url: "https://cdn.example.com/pinned.png" });

    // 4) cancelTask 取消另一个在途任务
    const dispatched2 = await router.dispatchReplay("img.alpha", { prompt: "dog" }, { clientRequestId: "wf:node_2" });
    assert.equal(dispatched2.status, "submitted");
    await router.cancelTask(dispatched2.taskId!);
    const afterCancel = await router.pollTask(dispatched2.taskId!, { force: true });
    assert.equal(afterCancel?.status, "cancelled");
  });

  it("pollTask 在底层 executor 仅实现 get 时自动降级", async () => {
    const llm = createLlmClient("noop", async () => ({ text: "{}" }));
    const router = createRouter({
      capabilities: [capB],
      llm,
      executor: {
        async submit() {
          return { taskId: "t-get" };
        },
        async wait() {
          return undefined;
        },
        async get(taskId) {
          return {
            id: taskId,
            capabilityId: "img.beta",
            capabilityVersion: "1",
            status: "succeeded",
            input: {},
            result: "https://ok.example.com/get.png",
            submitting: false,
            createdAt: 1,
            updatedAt: 2,
            finishedAt: 2,
          };
        },
      },
    });
    const polled = await router.pollTask("t-get");
    assert.equal(polled?.status, "succeeded");
    assert.equal(polled?.result, "https://ok.example.com/get.png");
  });

  it("beforeDispatch / canFallback / onLlmUsage 钩子：按选中能力动态分配 channelId、按策略拦 Fallback 并上报 Token 用量", async () => {
    const usages: Array<{ stage: string; tokens?: number; address?: string }> = [];
    const dispatchedScopes: Array<{ address: string; scope: unknown; fallbackIndex: number }> = [];
    let allowFb = true;

    const mockExecutor = {
      async submit(address: string, _params: unknown, opts?: Record<string, unknown>) {
        dispatchedScopes.push({ address, scope: opts?.scope, fallbackIndex: dispatchedScopes.length });
        return { taskId: `t-${dispatchedScopes.length}` };
      },
      async wait(taskId: string) {
        if (taskId === "t-1") {
          return {
            id: taskId,
            capabilityId: "img.alpha",
            capabilityVersion: "1",
            status: "failed" as const,
            input: {},
            submitting: false,
            error: {
              code: "RATE_LIMIT" as const,
              message: "429",
              retryable: true,
              acceptedByUpstream: false as const,
              rule: "rate-limit",
            },
            createdAt: 1,
            updatedAt: 1,
            finishedAt: 2,
          };
        }
        return {
          id: taskId,
          capabilityId: "img.beta",
          capabilityVersion: "1",
          status: "succeeded" as const,
          input: {},
          result: "https://ok.example.com/fb.png",
          submitting: false,
          createdAt: 1,
          updatedAt: 1,
          finishedAt: 2,
        };
      },
    };

    const llm = createLlmClient("mock-hooks-llm", async (input) => {
      if (input.prompt.includes("能力目录")) {
        return {
          text: JSON.stringify({ primary: "img.alpha", fallbacks: ["img.beta"], reason: "try alpha" }),
          usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        };
      }
      return {
        text: JSON.stringify({ status: "ready", input: { prompt: "$PROMPT" }, summary: "ok" }),
        usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
      };
    });

    const router = createRouter({
      capabilities: [capA, capB],
      llm,
      executor: mockExecutor,
      beforeDispatch: (ctx) => {
        if (ctx.input.prompt === "FORBIDDEN") {
          return { abort: { code: "POLICY_BLOCKED", message: "content blocked" } };
        }
        return {
          executionScope: {
            channelId: ctx.capabilityId === "img.alpha" ? "ch_alpha_1" : "ch_beta_2",
          },
        };
      },
      canFallback: () => allowFb,
      onLlmUsage: (e) => usages.push({ stage: e.stage, tokens: e.usage.totalTokens, address: e.address }),
    });

    // 1) 主选与 Fallback 各自拿到对应能力专属 channelId，同时上报 route + compile + fallback compile 三次用量
    const res = await router.run({
      intent: "画图",
      prompt: "hello",
      executionScope: { tenantId: "u_hook" },
    });
    assert.equal(res.status, "succeeded");
    assert.equal(dispatchedScopes.length, 2);
    assert.deepEqual(dispatchedScopes[0]?.scope, { tenantId: "u_hook", channelId: "ch_alpha_1" });
    assert.deepEqual(dispatchedScopes[1]?.scope, { tenantId: "u_hook", channelId: "ch_beta_2" });
    assert.deepEqual(
      usages.map((u) => u.stage),
      ["route", "compile", "compile"],
    );

    // 2) beforeDispatch abort 拦截，不触达 executor
    const blocked = await router.dispatchReplay("img.beta", { prompt: "FORBIDDEN" });
    assert.equal(blocked.status, "failed");
    assert.equal(blocked.error?.code, "POLICY_BLOCKED");
    assert.equal(dispatchedScopes.length, 2);

    // 3) canFallback 返回 false 时阻止切换备选
    allowFb = false;
    dispatchedScopes.length = 0;
    const noFb = await router.run({ intent: "画图", prompt: "no-fb" });
    assert.equal(noFb.status, "failed");
    assert.equal(dispatchedScopes.length, 1);
  });
});
