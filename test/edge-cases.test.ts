import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createExecutor, Executor, MemoryStore } from "@miragari/async-exec";
import { seedream55 } from "@miragari/aigc-capabilities";
import {
  GeminiLlm,
  OpenAiCompatibleLlm,
  createLlmClient,
  createRouter,
  extractJsonObject,
  type RouterEvent,
} from "../src/index.js";

const executors: Executor[] = [];
afterEach(() => {
  while (executors.length) executors.pop()!.stop();
});

describe("边界条件、事件流、取消信号、偏好注入与 HTTP 重试", () => {
  it("extractJsonObject 稳健提取纯 JSON、markdown 代码块与夹杂说明文本，并拒绝数组/非法文本", () => {
    assert.deepEqual(extractJsonObject('{"a":1}'), { ok: true, value: { a: 1 } });
    assert.deepEqual(extractJsonObject('说明\n```json\n{"a":2}\n```\n尾部'), { ok: true, value: { a: 2 } });
    assert.deepEqual(extractJsonObject('好的：{"a":3} 完成'), { ok: true, value: { a: 3 } });
    assert.equal(extractJsonObject("[1, 2, 3]").ok, false);
    assert.equal(extractJsonObject("完全不是 JSON").ok, false);
  });

  it("onEvent 按精确顺序推送全阶段事件（含自修复 isRepair=true 与执行）", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ model: "doubao-seedream-5-5-261028", data: [{ url: "https://cdn.test/1.png", size: "1024x1024" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const executor = await createExecutor({ store: new MemoryStore(), fetch: fakeFetch, secrets: () => "k" }, [seedream55]);
    executors.push(executor);

    let step = 0;
    const llm = createLlmClient("seq-mock", async () => {
      step += 1;
      if (step === 1) return { primary: "image.seedream-5-5#generate", fallbacks: [], reason: "文生图" };
      if (step === 2) return { status: "ready", input: { prompt: "白猫", size: "200x200" }, summary: "bad" };
      return { status: "ready", input: { prompt: "白猫", size: "1K" }, summary: "ok" };
    });

    const events: string[] = [];
    const onEvent = (ev: RouterEvent) => {
      if (ev.type === "compile_start") events.push(`compile_start(${ev.attempt},repair=${ev.isRepair})`);
      else if (ev.type === "compile_attempt") events.push(`compile_attempt(${ev.step.status})`);
      else if (ev.type === "execute_done") events.push(`execute_done(${ev.step.status})`);
      else events.push(ev.type);
    };

    const router = createRouter({ executor, capabilities: [seedream55], llm });
    const res = await router.run({ intent: "画一只白猫", onEvent });
    assert.equal(res.status, "succeeded");
    assert.ok(events.includes("execute_progress"));
    assert.deepEqual(
      events.filter((e) => e !== "execute_progress"),
      [
        "vault",
        "route_start",
        "route_done",
        "compile_start(1,repair=false)",
        "compile_attempt(validation_failed)",
        "compile_start(2,repair=true)",
        "compile_attempt(ready)",
        "execute_start",
        "execute_submitted",
        "execute_done(succeeded)",
      ],
    );
  });

  it("自由对话未锁定 prompt 时，系统提示中不含 $PROMPT；routeHints 与 compileHints 正确叠加注入", async () => {
    const seenSystems: string[] = [];
    const llm = createLlmClient("inspect-sys", async (input) => {
      seenSystems.push(input.system);
      if (seenSystems.length === 1) {
        return { primary: "image.seedream-5-5#generate", fallbacks: [], reason: "ok" };
      }
      return { status: "ready", input: { prompt: "图一图二融合", image: ["$IMG_1", "$IMG_2"] }, summary: "ok" };
    });

    const router = createRouter({
      capabilities: [seedream55],
      llm,
      routeHints: "全局路由偏好A",
      compileHints: "全局拼参偏好B",
    });

    const plan = await router.plan({
      intent: "图一图二融合",
      assets: [
        { kind: "image", url: "https://cdn.test/1.png" },
        { kind: "image", url: "https://cdn.test/2.png" },
      ],
      routeHints: "单次路由偏好C",
      compileHints: "单次拼参偏好D",
    });

    assert.equal(plan.status, "ready");
    assert.match(seenSystems[0]!, /全局路由偏好A/);
    assert.match(seenSystems[0]!, /单次路由偏好C/);
    assert.match(seenSystems[1]!, /全局拼参偏好B/);
    assert.match(seenSystems[1]!, /单次拼参偏好D/);
    assert.doesNotMatch(seenSystems[1]!, /\$PROMPT/);
  });

  it("AbortSignal 已取消时直接返回失败且零 LLM 调用", async () => {
    let calls = 0;
    const llm = createLlmClient("never", async () => {
      calls += 1;
      return "{}";
    });
    const ac = new AbortController();
    ac.abort();

    const router = createRouter({ capabilities: [seedream55], llm });
    const plan = await router.plan({ intent: "画只猫", signal: ac.signal });
    assert.equal(plan.status, "failed");
    assert.equal(calls, 0);
  });

  it("OpenAiCompatibleLlm 与 GeminiLlm：对瞬时 503 自动重试成功，对 400 不重试", async () => {
    let oaiTries = 0;
    const oai = new OpenAiCompatibleLlm({
      baseURL: "https://api.test/v1",
      apiKey: "k",
      model: "m",
      maxRetries: 1,
      retryDelayMs: 5,
      fetch: async () => {
        oaiTries += 1;
        if (oaiTries === 1) return new Response("busy", { status: 503 });
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }], usage: { total_tokens: 10 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    const r1 = await oai.complete({ system: "s", messages: [{ role: "user", content: "u" }] });
    assert.equal(oaiTries, 2);
    assert.equal(r1.text, '{"ok":true}');

    let gemTries = 0;
    const gem = new GeminiLlm({
      baseURL: "https://api.test/v1beta",
      apiKey: "k",
      model: "m",
      maxRetries: 2,
      retryDelayMs: 5,
      fetch: async () => {
        gemTries += 1;
        return new Response("bad request", { status: 400 });
      },
    });
    await assert.rejects(() => gem.complete({ system: "s", messages: [{ role: "user", content: "u" }] }), /HTTP 400/);
    assert.equal(gemTries, 1);
  });
});
