import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { seedream55 } from "@miragari/aigc-capabilities";
import {
  BaseLlmClient,
  GeminiLlm,
  OpenAiCompatibleLlm,
  createLlmClient,
  createRouter,
  type LlmInvokeInput,
} from "../src/index.js";

/** 模拟一个完全非标准的内部 LLM：只吃单段自然语言 prompt，且直接返回 JS 对象或带 markdown 代码块的文本 */
class NonStandardCompanyLlm extends BaseLlmClient {
  readonly name = "company-internal-rpc-llm";
  readonly seenPrompts: string[] = [];

  protected async invoke(input: LlmInvokeInput) {
    this.seenPrompts.push(input.prompt);
    // 第 1 次返回带 markdown 代码块的非法参数，验证基类自动拼装多轮纠错 prompt
    if (this.seenPrompts.length === 1) {
      return '好的，帮你生成：\n```json\n{"status":"ready","input":{"prompt":"$PROMPT","size":"200x200"},"summary":"too small"}\n```';
    }
    // 第 2 次看到报错后直接返回普通 JS 对象（连 JSON.stringify 都不用写）
    assert.match(input.prompt, /像素总数/);
    return {
      status: "ready",
      input: { prompt: "$PROMPT", size: "1K", watermark: false },
      summary: "已修正为 1K 无水印",
    };
  }
}

describe("BaseLlmClient 抽象基类扩展机制", () => {
  it("继承 BaseLlmClient 只需实现 invoke() 即可接入任意非标准 LLM（支持纯 prompt 输入、markdown 输出与直接返回 JSON 对象）", async () => {
    const llm = new NonStandardCompanyLlm();
    assert.ok(llm instanceof BaseLlmClient);

    const router = createRouter({ capabilities: [seedream55], llm });
    const plan = await router.plan({
      target: "image.seedream-5-5#generate",
      intent: "画一只白猫，无水印",
      prompt: "极简白猫",
    });

    assert.equal(plan.status, "ready");
    if (plan.status === "ready") {
      assert.equal(llm.seenPrompts.length, 2);
      assert.match(llm.seenPrompts[0]!, /【系统指令】/);
      assert.match(llm.seenPrompts[1]!, /【对话上下文】/);
      assert.equal(plan.input.prompt, "极简白猫");
      assert.equal(plan.input.size, "1K");
      assert.equal(plan.input.watermark, false);
    }
  });

  it("支持一行 createLlmClient() 回调接入；内置 OpenAiCompatibleLlm / GeminiLlm 均继承自 BaseLlmClient", async () => {
    const quick = createLlmClient("quick-fn", async ({ prompt }) => {
      assert.ok(prompt.length > 0);
      return { status: "ready", input: { prompt: "$PROMPT", size: "2K" }, summary: "ok" };
    });
    assert.ok(quick instanceof BaseLlmClient);

    const router = createRouter({ capabilities: [seedream55], llm: quick });
    const plan = await router.plan({
      target: "image.seedream-5-5#generate",
      intent: "2K 海报",
      prompt: "复古太空海报",
    });
    assert.equal(plan.status, "ready");
    if (plan.status === "ready") assert.equal(plan.input.size, "2K");

    const oai = new OpenAiCompatibleLlm({ baseURL: "https://api.example.com/v1", apiKey: "k", model: "m" });
    const gem = new GeminiLlm({ baseURL: "https://api.example.com/v1beta", apiKey: "k", model: "m" });
    assert.ok(oai instanceof BaseLlmClient);
    assert.ok(gem instanceof BaseLlmClient);
  });
});
