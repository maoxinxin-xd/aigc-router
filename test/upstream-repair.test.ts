import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createExecutor, MemoryStore, type CapabilityDef, type Driver } from "@miragari/async-exec/core";
import { createRouter, type LlmAdapter } from "../src/index.js";

const mockImageCap: CapabilityDef = {
  id: "demo.image",
  description: "测试生图能力",
  input: {
    type: "object",
    required: ["prompt"],
    properties: {
      prompt: { type: "string", minLength: 1 },
      imgRatio: { type: "string", enum: ["1:1", "16:9", "custom"] },
      width: { type: "integer", minimum: 64, maximum: 2048 },
      height: { type: "integer", minimum: 64, maximum: 2048 },
    },
    additionalProperties: false,
  },
  execution: { driver: "x-upstream-repair-test" },
  completion: { mode: "sync", result: "$.url" },
};

function makeDriver(submit: Driver["submit"]): Driver {
  return {
    name: "x-upstream-repair-test",
    validate: () => [],
    templates: () => [],
    supportsCancel: () => false,
    submit,
  };
}

describe("aigc-router 上游 400/422 原样报错自修重试与取消处理", () => {
  it("上游 HTTP 400（acceptedByUpstream=false）回灌原样报错与已提交参数，拼参 LLM 自修后重提成功", async () => {
    const seenInputs: Record<string, unknown>[] = [];

    const driver = makeDriver(async (_exec, ctx) => {
      const input = (ctx.template.vars.input ?? {}) as Record<string, unknown>;
      seenInputs.push(structuredClone(input));
      if (input.imgRatio === "16:9" && (input.width === undefined || input.height === undefined)) {
        return {
          kind: "rejected",
          retry: false,
          error: {
            code: "UPSTREAM_REJECTED",
            message: 'Mivo HTTP 400: {"detail":"Value error, 该比例必须同时提供 width 和 height"}',
            retryable: false,
            httpStatus: 400,
            acceptedByUpstream: false,
            nextAction: "fix_input",
          },
        };
      }
      return {
        kind: "accepted",
        reply: { status: 200, json: { url: "https://cdn.example.test/repaired.png" }, text: "" },
      };
    });

    const executor = await createExecutor({ store: new MemoryStore(), drivers: [driver] }, [mockImageCap]);

    let compileCount = 0;
    const repairLlm: LlmAdapter = {
      name: "mock-repair",
      async complete(req) {
        compileCount += 1;
        const text = req.messages.map((m) => m.content).join("\n");
        if (compileCount === 1) {
          return {
            text: JSON.stringify({
              status: "ready",
              input: { prompt: "$PROMPT", imgRatio: "16:9" },
              summary: "首轮拼参（缺宽高）",
            }),
          };
        }
        assert.ok(text.includes("该比例必须同时提供 width 和 height"), "应把上游原样报错回灌给拼参 LLM");
        return {
          text: JSON.stringify({
            status: "ready",
            input: { prompt: "$PROMPT", imgRatio: "16:9", width: 1344, height: 768 },
            summary: "自修补齐 width/height",
          }),
        };
      },
    };

    const router = createRouter({
      executor,
      llm: repairLlm,
      capabilities: [mockImageCap],
      policy: { maxUpstreamRepairAttempts: 3 },
    });

    const res = await router.run({
      intent: "画一张 16:9 动漫风景",
      prompt: "画一张 16:9 动漫风景",
      target: "demo.image",
    });
    executor.stop();

    assert.equal(res.status, "succeeded");
    assert.equal(seenInputs.length, 2);
    assert.equal(seenInputs[1]?.width, 1344);
    assert.equal(seenInputs[1]?.height, 768);
    assert.equal(res.trace.executionAttempts.length, 2);
    assert.equal(res.trace.executionAttempts[0]?.upstreamRepairTriggered, true);
    assert.equal(res.trace.executionAttempts[1]?.status, "succeeded");
  });

  it("支持连续多次（最多 3 次）上游 400 自修并在第 3 次重提成功", async () => {
    let submits = 0;
    const driver = makeDriver(async () => {
      submits += 1;
      if (submits <= 3) {
        return {
          kind: "rejected",
          retry: false,
          error: {
            code: "UPSTREAM_REJECTED",
            message: `HTTP 400: attempt ${submits} rejected`,
            retryable: false,
            httpStatus: 400,
            acceptedByUpstream: false,
          },
        };
      }
      return { kind: "accepted", reply: { status: 200, json: { url: "https://cdn.example.test/ok3.png" }, text: "" } };
    });

    const executor = await createExecutor({ store: new MemoryStore(), drivers: [driver] }, [mockImageCap]);
    const alwaysReadyLlm: LlmAdapter = {
      name: "mock-always-ready",
      async complete() {
        return { text: JSON.stringify({ status: "ready", input: { prompt: "$PROMPT" }, summary: "ok" }) };
      },
    };

    const router = createRouter({
      executor,
      llm: alwaysReadyLlm,
      capabilities: [mockImageCap],
      policy: { maxUpstreamRepairAttempts: 3 },
    });

    const res = await router.run({ intent: "test", prompt: "test", target: "demo.image" });
    executor.stop();

    assert.equal(res.status, "succeeded");
    assert.equal(submits, 4); // 首次 + 3 次自修重试
  });

  it("硬红线：上游状态为 HTTP 402 / 非参数拒单时绝不触发上游自修重提", async () => {
    let submits = 0;
    const driver = makeDriver(async () => {
      submits += 1;
      return {
        kind: "rejected",
        retry: false,
        error: {
          code: "UPSTREAM_REJECTED",
          message: "HTTP 402 insufficient balance",
          retryable: false,
          httpStatus: 402,
          acceptedByUpstream: false,
        },
      };
    });

    const executor = await createExecutor({ store: new MemoryStore(), drivers: [driver] }, [mockImageCap]);
    const simpleLlm: LlmAdapter = {
      name: "mock-simple",
      async complete() {
        return { text: JSON.stringify({ status: "ready", input: { prompt: "$PROMPT" }, summary: "ok" }) };
      },
    };

    const router = createRouter({
      executor,
      llm: simpleLlm,
      capabilities: [mockImageCap],
      policy: { maxUpstreamRepairAttempts: 3, maxFallbacks: 0 },
    });

    const res = await router.run({ intent: "test", prompt: "test", target: "demo.image" });
    executor.stop();

    assert.equal(res.status, "failed");
    assert.equal(submits, 1);
  });

  it("拼参期间外部 signal.abort(err) 应返回「请求已取消（Aborted）」，不误报为 LLM 失败", async () => {
    const ac = new AbortController();
    const abortAwareLlm: LlmAdapter = {
      name: "mock-abort",
      async complete(req) {
        ac.abort(new Error("Mivo HTTP 400 from sibling node"));
        if (req.signal?.aborted) throw req.signal.reason;
        return { text: "{}" };
      },
    };

    const router = createRouter({
      llm: abortAwareLlm,
      capabilities: [mockImageCap],
    });

    const plan = await router.plan({
      intent: "test",
      prompt: "test",
      target: "demo.image",
      signal: ac.signal,
    });

    assert.equal(plan.status, "failed");
    assert.equal(plan.message, "请求已取消（Aborted）");
  });
});
