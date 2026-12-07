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
});
