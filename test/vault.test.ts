import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createVault } from "../src/vault.js";

describe("Vault 资产与提示词保险箱", () => {
  it("锁定 $PROMPT 与素材占位符，深层还原真实值", () => {
    const vault = createVault({
      prompt: "一只戴红围巾的橘猫，电影感逆光",
      lockPrompt: true,
      assets: [
        { kind: "image", url: "https://cdn.real.test/cat.png", roleHint: "首帧", width: 1024, height: 1024 },
        { kind: "video", url: "https://cdn.real.test/ref.mp4", durationSec: 5 },
      ],
    });
    assert.equal(vault.promptLocked, true);
    assert.match(vault.describeForLlm(), /\$PROMPT/);
    assert.match(vault.describeForLlm(), /\$IMG_1/);
    assert.match(vault.describeForLlm(), /\$VID_1/);

    const out = vault.hydrate({
      prompt: "$PROMPT",
      content: [
        { type: "text", text: "$PROMPT" },
        { type: "image_url", image_url: { url: "$IMG_1" } },
        { type: "video_url", video_url: { url: "$VID_1" } },
      ],
    });
    assert.equal(out.ok, true);
    if (out.ok) {
      const v = out.value as any;
      assert.equal(v.prompt, "一只戴红围巾的橘猫，电影感逆光");
      assert.equal(v.content[1].image_url.url, "https://cdn.real.test/cat.png");
      assert.equal(v.content[2].video_url.url, "https://cdn.real.test/ref.mp4");
    }
  });

  it("拦截未知占位符与编造的 example.com 假链接", () => {
    const vault = createVault({ prompt: "hello", lockPrompt: true, assets: [] });
    const r1 = vault.hydrate({ image: "$IMG_1" });
    assert.equal(r1.ok, false);
    if (!r1.ok) assert.match(r1.issues[0]!, /\$IMG_1/);

    const r2 = vault.hydrate({ image: "https://example.com/fake.png" });
    assert.equal(r2.ok, false);
    if (!r2.ok) assert.match(r2.issues[0]!, /编造/);
  });
});
