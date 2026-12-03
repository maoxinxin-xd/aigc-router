import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { capabilities, minimaxH3, qwenImage3Pro, seedream55 } from "@miragari/aigc-capabilities";
import { buildUiCards } from "../src/ui-cards.js";
import { validateScenarioInput } from "../src/validator.js";

describe("Validator 零副作用本地强校验 + UiCards 自动派生", () => {
  it("Seedream 5.5：拦截 pixelArea 超下限、fixed 字段误传与合法参数放行", () => {
    const ok = validateScenarioInput(seedream55, "generate", { prompt: "白瓷茶杯", size: "1K", watermark: false });
    assert.equal(ok.ok, true);

    const tooSmall = validateScenarioInput(seedream55, "generate", { prompt: "白瓷茶杯", size: "300x300" });
    assert.equal(tooSmall.ok, false);
    if (!tooSmall.ok) assert.match(tooSmall.issues.join(";"), /像素总数/);

    const fixedLeak = validateScenarioInput(seedream55, "rgba", {
      prompt: "透明图标",
      image: ["https://cdn.test/icon.png"],
      background: "transparent",
    });
    assert.equal(fixedLeak.ok, false);
    if (!fixedLeak.ok) assert.match(fixedLeak.issues.join(";"), /已由系统固定/);
  });

  it("Qwen Image 3.0 Pro：校验 * 分隔符正则；MiniMax H3：校验 count 规则", () => {
    const badSep = validateScenarioInput(qwenImage3Pro, undefined, {
      messages: [{ role: "user", content: [{ text: "猫" }] }],
      size: "1024x1024",
    });
    assert.equal(badSep.ok, false);

    const badCount = validateScenarioInput(minimaxH3, "first_frame", {
      content: [{ type: "text", text: "微风吹过" }],
    });
    assert.equal(badCount.ok, false);
    if (!badCount.ok) assert.match(badCount.issues.join(";"), /first-frame/);
  });

  it("buildUiCards 零报错自动覆盖全部 17 个能力", () => {
    const cards = buildUiCards(capabilities);
    assert.equal(cards.length, capabilities.length);
    const s55 = cards.find((c) => c.id === "image.seedream-5-5");
    assert.ok(s55);
    assert.deepEqual(
      s55.scenarios.map((s) => s.name),
      ["generate", "layers", "rgba"],
    );
    assert.equal(s55.scenarios[0]!.controls.resolution?.allowCustomSize, true);
  });
});
