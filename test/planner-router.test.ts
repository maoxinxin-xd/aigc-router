import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createExecutor, Executor, MemoryStore } from "@miragari/async-exec";
import { qwenImage3Pro, seedream55 } from "@miragari/aigc-capabilities";
import { createRouter, formToIntent, type LlmAdapter } from "../src/index.js";

function mockLlm(replies: string[]): LlmAdapter {
  const queue = [...replies];
  return {
    name: "mock-llm",
    async complete() {
      const next = queue.shift();
      if (!next) throw new Error("mockLlm queue exhausted");
      return { text: next, usage: { inputTokens: 100, outputTokens: 40, totalTokens: 140 } };
    },
  };
}

const executors: Executor[] = [];
afterEach(() => {
  while (executors.length) executors.pop()!.stop();
});

describe("Router 两阶段规划、自修复、Fallback 熔断与 Replay", () => {
  it("表单模式指定精确 target 时跳过 Step 1；校验失败自动把报错回喂给 AI 自修通过", async () => {
    const llm = mockLlm([
      // 第 1 次拼错：给了太小的 size 且误传了未知字段 foo
      JSON.stringify({ status: "ready", input: { prompt: "$PROMPT", size: "300x300", foo: 1 }, summary: "尝试生成" }),
      // 第 2 次收到报错后自修通过
      JSON.stringify({
        status: "ready",
        input: { prompt: "$PROMPT", size: "1K", watermark: false },
        summary: "Seedream 5.5 1K 无水印生图",
      }),
    ]);

    const router = createRouter({ capabilities: [seedream55], llm });
    const req = formToIntent({
      target: "image.seedream-5-5#generate",
      prompt: "水墨白猫",
      resolution: "1K",
      extraNotes: "不要水印",
    });

    const plan = await router.plan(req);
    assert.equal(plan.status, "ready");
    if (plan.status === "ready") {
      assert.equal(plan.trace.route?.skipped, true);
      assert.equal(plan.trace.compileAttempts.length, 2);
      assert.equal(plan.trace.compileAttempts[0]!.status, "validation_failed");
      assert.equal(plan.trace.compileAttempts[1]!.status, "ready");
      assert.equal(plan.input.prompt, "水墨白猫"); // $PROMPT 原样还原未被篡改
      assert.equal(plan.placeholderInput.prompt, "$PROMPT");
      assert.equal(plan.input.watermark, false);
    }
  });

  it("纯 AI 模式：自动路由到 layers 并检测到缺图时返回 need_input", async () => {
    const llm = mockLlm([
      JSON.stringify({ primary: "image.seedream-5-5#layers", fallbacks: [], reason: "用户需要拆分图层" }),
      JSON.stringify({
        status: "need_input",
        summary: "图层拆分需要上传一张待拆分原图",
        missing: [{ fieldHint: "image", question: "请上传要拆分图层的原图", kind: "image" }],
      }),
    ]);

    const router = createRouter({ capabilities: [seedream55], llm });
    const plan = await router.plan({ intent: "帮我把图片拆成前景和背景图层" });
    assert.equal(plan.status, "need_input");
    if (plan.status === "need_input") {
      assert.equal(plan.trace.route?.skipped, false);
      assert.equal(plan.address, "image.seedream-5-5#layers");
      assert.equal(plan.missing[0]!.kind, "image");
    }
  });

  it("run()：主模型欠费（未扣费失败）自动 Fallback 换备选模型；unknown 严格熔断；replay() 零 LLM 重跑", async () => {
    let fetchMode: "fallback" | "unknown" = "fallback";
    let fetchCalls = 0;
    const fakeFetch: typeof fetch = async (url) => {
      fetchCalls += 1;
      const u = String(url);
      if (fetchMode === "unknown") {
        return new Response(JSON.stringify({ error: { code: "InternalServiceError", message: "boom" } }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      if (u.includes("volces.com")) {
        return new Response(JSON.stringify({ error: { code: "AccountOverdueError", message: "overdue" } }), {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          request_id: "req-qwen",
          output: { choices: [{ finish_reason: "stop", message: { role: "assistant", content: [{ image: "https://cdn.test/qwen.png" }] } }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const executor = await createExecutor(
      {
        store: new MemoryStore(),
        fetch: fakeFetch,
        secrets: () => "fake-key",
      },
      [seedream55, qwenImage3Pro],
    );
    executors.push(executor);

    let llmCalls = 0;
    const baseLlm = mockLlm([
      // Route
      JSON.stringify({ primary: "image.seedream-5-5#generate", fallbacks: ["image.qwen-image-3-pro"], reason: "首选 Seedream 5.5" }),
      // Compile primary
      JSON.stringify({ status: "ready", input: { prompt: "$PROMPT", size: "1K" }, summary: "Seedream 5.5 1K" }),
      // Compile fallback
      JSON.stringify({
        status: "ready",
        input: { messages: [{ role: "user", content: [{ text: "$PROMPT" }] }], size: "1024*1024" },
        summary: "已自动降级为 Qwen Image 3.0 Pro",
      }),
      // For unknown test: compile primary
      JSON.stringify({ status: "ready", input: { prompt: "$PROMPT", size: "1K" }, summary: "Seedream 5.5 1K" }),
    ]);
    const countingLlm: LlmAdapter = {
      name: "counting",
      async complete(r) {
        llmCalls += 1;
        return baseLlm.complete(r);
      },
    };

    const router = createRouter({ executor, capabilities: [seedream55, qwenImage3Pro], llm: countingLlm });

    // 1) 未扣费失败自动 Fallback
    const res = await router.run({ intent: "画一只橘猫", prompt: "橘猫" });
    assert.equal(res.status, "succeeded");
    assert.equal(res.address, "image.qwen-image-3-pro");
    assert.equal(res.trace.executionAttempts.length, 2);
    assert.equal(res.trace.executionAttempts[0]!.fallbackTriggered, true);
    assert.equal(llmCalls, 3);

    // 2) replay() 零 LLM 调用
    const llmBeforeReplay = llmCalls;
    const rep = await router.replay(res.address!, res.input!);
    assert.equal(rep.status, "succeeded");
    assert.equal(llmCalls, llmBeforeReplay);

    // 3) unknown 严格熔断（绝不自动重试或换模型）
    fetchMode = "unknown";
    fetchCalls = 0;
    const resUnknown = await router.run({
      intent: "画一只橘猫",
      prompt: "橘猫",
      target: "image.seedream-5-5#generate",
    });
    assert.equal(resUnknown.status, "unknown");
    assert.equal(fetchCalls, 1);
    assert.equal(resUnknown.trace.executionAttempts.length, 1);
  });
});
