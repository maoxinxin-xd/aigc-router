import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CapabilityDef, Task } from "@miragari/async-exec/core";
import { createRouter, type LlmAdapter, type RouterEvent, type RouterExecutor } from "../src/index.js";

function scriptLlm(replies: string[]): LlmAdapter {
  let i = 0;
  return {
    name: "script-llm",
    async complete() {
      const text = replies[Math.min(i++, replies.length - 1)]!;
      return { text };
    },
  };
}

const capA: CapabilityDef = {
  id: "image.vendor-a",
  version: "1",
  status: "stable",
  tags: ["image", "creative"],
  description: "厂商 A 生图",
  input: {
    type: "object",
    required: ["prompt"],
    properties: {
      prompt: { type: "string", minLength: 1 },
      chatSessionId: { type: "string" },
      imgRatio: { type: "string", enum: ["1:1", "16:9"] },
    },
  },
  execution: { driver: "x-vendor-a" },
  completion: { mode: "poll", remoteId: "$.id", status: { path: "$.s", map: { done: "succeeded" } } },
  policy: { deadlineMs: 900_000 },
  "x-routing": {
    whenToUse: ["需要高速批量生图"],
    whenNotToUse: ["需要生成视频或音频"],
  },
  "x-ui": {
    title: "Vendor A 画图",
    hiddenFields: ["chatSessionId"],
    fieldRoles: { imgRatio: "ratio" },
    tips: ["支持极速出图"],
    fields: [{ name: "prompt", label: "画面描述", kind: "text", required: true }],
  },
};

const capB: CapabilityDef = {
  id: "image.vendor-b",
  version: "1",
  status: "stable",
  tags: ["image", "creative"],
  description: "厂商 B 备选生图",
  input: {
    type: "object",
    required: ["prompt"],
    properties: { prompt: { type: "string", minLength: 1 } },
  },
  execution: { driver: "http", submit: { method: "POST", url: "https://example.com/gen" } },
  completion: { mode: "sync", result: "$" },
};

const capEvent: CapabilityDef = {
  id: "event.internal-hook",
  version: "1",
  status: "experimental",
  tags: ["event", "internal"],
  description: "内部事件回调能力",
  input: { type: "object", properties: {} },
  execution: { driver: "x-vendor-a" },
  completion: { mode: "sync", result: "$" },
};

describe("aigc-router 收口能力：安全 Fallback、长任务、目录治理、x-ui", () => {
  it("acceptedByUpstream=false（非 fix_input）即使 rule 不在默认白名单也安全 Fallback；acceptedByUpstream=true 禁止 Fallback", async () => {
    const submitted: string[] = [];
    const seenWaitTimeouts: number[] = [];

    const mockExec: RouterExecutor = {
      async submit(address) {
        submitted.push(address);
        return { taskId: `t-${submitted.length}` };
      },
      async wait(taskId, opts) {
        if (opts?.timeoutMs) seenWaitTimeouts.push(opts.timeoutMs);
        if (taskId === "t-1") {
          return {
            id: taskId,
            capabilityId: "image.vendor-a",
            capabilityVersion: "1",
            status: "failed",
            input: {},
            submitting: false,
            createdAt: 0,
            updatedAt: 0,
            error: {
              code: "RATE_LIMIT",
              rule: "mivo-rate-limited", // 不在默认白名单，但 acceptedByUpstream=false
              message: "too many requests",
              retryable: true,
              acceptedByUpstream: false,
              nextAction: "wait",
            },
          };
        }
        return {
          id: taskId,
          capabilityId: "image.vendor-b",
          capabilityVersion: "1",
          status: "succeeded",
          input: {},
          result: { url: "https://cdn.example.com/ok.png" },
          submitting: false,
          createdAt: 0,
          updatedAt: 0,
        };
      },
    };

    const router = createRouter({
      executor: mockExec,
      capabilities: [capA, capB],
      llm: scriptLlm([
        JSON.stringify({ primary: "image.vendor-a", fallbacks: ["image.vendor-b"], reason: "选 A" }),
        JSON.stringify({ status: "ready", input: { prompt: "$PROMPT" }, summary: "A 参数" }),
        JSON.stringify({ status: "ready", input: { prompt: "$PROMPT" }, summary: "B 参数" }),
      ]),
    });

    const res = await router.run({ intent: "画一只猫", prompt: "一只猫" });
    assert.equal(res.status, "succeeded");
    assert.deepEqual(submitted, ["image.vendor-a", "image.vendor-b"]);
    // 第一次执行动态采用了 capA.policy.deadlineMs (900_000)
    assert.equal(seenWaitTimeouts[0], 900_000);
    // 第二次 capB 未设 deadlineMs，回退到默认 180_000
    assert.equal(seenWaitTimeouts[1], 180_000);
  });

  it("acceptedByUpstream=true 即使命中规则名也严禁 Fallback（防双扣）", async () => {
    const submitted: string[] = [];
    const mockExec: RouterExecutor = {
      async submit(address) {
        submitted.push(address);
        return { taskId: "t-1" };
      },
      async wait(taskId) {
        return {
          id: taskId,
          capabilityId: "image.vendor-a",
          capabilityVersion: "1",
          status: "failed",
          input: {},
          submitting: false,
          createdAt: 0,
          updatedAt: 0,
          error: {
            code: "REMOTE_TASK_FAILED",
            rule: "service-unavailable",
            message: "upstream failed after charging",
            retryable: false,
            acceptedByUpstream: true,
          },
        };
      },
    };

    const router = createRouter({
      executor: mockExec,
      capabilities: [capA, capB],
      llm: scriptLlm([
        JSON.stringify({ primary: "image.vendor-a", fallbacks: ["image.vendor-b"], reason: "选 A" }),
        JSON.stringify({ status: "ready", input: { prompt: "$PROMPT" }, summary: "A 参数" }),
      ]),
    });

    const res = await router.run({ intent: "画一只猫", prompt: "一只猫" });
    assert.equal(res.status, "failed");
    assert.deepEqual(submitted, ["image.vendor-a"]);
  });

  it("dispatch() 仅规划并提交、立刻返回 taskId 不阻塞等待；run() 透传进度与 signal 取消", async () => {
    let waitCalled = false;
    let cancelledId: string | undefined;
    const listeners = new Set<(t: Task) => void>();

    const mockExec: RouterExecutor = {
      async submit() {
        return { taskId: "task-long-1" };
      },
      async wait(taskId) {
        waitCalled = true;
        for (const fn of listeners) {
          fn({
            id: taskId,
            capabilityId: "image.vendor-a",
            capabilityVersion: "1",
            status: "running",
            progress: 0.5,
            input: {},
            submitting: false,
            createdAt: 0,
            updatedAt: 0,
          });
        }
        await new Promise((r) => setTimeout(r, 30));
        return {
          id: taskId,
          capabilityId: "image.vendor-a",
          capabilityVersion: "1",
          status: "cancelled",
          input: {},
          submitting: false,
          createdAt: 0,
          updatedAt: 0,
        };
      },
      async cancel(taskId) {
        cancelledId = taskId;
      },
      on(_ev, fn) {
        listeners.add(fn);
      },
      off(_ev, fn) {
        listeners.delete(fn);
      },
    };

    const router = createRouter({
      executor: mockExec,
      capabilities: [capA],
      llm: scriptLlm([
        JSON.stringify({ status: "ready", input: { prompt: "$PROMPT" }, summary: "ok" }),
        JSON.stringify({ status: "ready", input: { prompt: "$PROMPT" }, summary: "ok" }),
      ]),
    });

    // 1) dispatch 不调用 wait
    const dispatched = await router.dispatch({ target: "image.vendor-a", intent: "画猫", prompt: "猫" });
    assert.equal(dispatched.status, "submitted");
    assert.equal(dispatched.taskId, "task-long-1");
    assert.equal(waitCalled, false);

    // 2) run 透传 execute_submitted / execute_progress 并响应 abort 调 cancel
    const ac = new AbortController();
    const events: RouterEvent[] = [];
    const runPromise = router.run({
      target: "image.vendor-a",
      intent: "画猫",
      prompt: "猫",
      signal: ac.signal,
      onEvent: (e) => {
        events.push(e);
        if (e.type === "execute_progress") ac.abort();
      },
    });
    const runRes = await runPromise;
    assert.equal(runRes.status, "failed");
    assert.equal(cancelledId, "task-long-1");
    assert.ok(events.some((e) => e.type === "execute_submitted" && e.taskId === "task-long-1"));
    assert.ok(events.some((e) => e.type === "execute_progress" && e.progress === 0.5));
  });

  it("Catalog 过滤、x-routing 目录与 x-ui 卡片声明生效", () => {
    const router = createRouter({
      capabilities: [capA, capB, capEvent],
      excludeTags: ["event"],
      includeExperimental: false,
      llm: scriptLlm([]),
    });

    assert.deepEqual(router.catalog.defs.map((d) => d.id), ["image.vendor-a", "image.vendor-b"]);
    const toc = router.catalog.buildTocPrompt();
    assert.match(toc, /适用：需要高速批量生图/);
    assert.match(toc, /不适用：需要生成视频或音频/);

    const cards = router.uiCards();
    const cardA = cards.find((c) => c.id === "image.vendor-a")!;
    assert.equal(cardA.title, "Vendor A 画图");
    assert.deepEqual(cardA.scenarios[0]!.controls.ratio?.presets, ["1:1", "16:9"]);
    assert.ok(cardA.scenarios[0]!.tips.includes("支持极速出图"));
    assert.equal(cardA.fields?.[0]?.label, "画面描述");
  });
});
