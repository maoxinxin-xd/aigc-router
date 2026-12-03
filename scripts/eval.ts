/**
 * 离线回归评测（只执行 router.plan() + async-exec 本地强校验，0 厂商生图/生视频费用）。
 * 覆盖 @miragari/aigc-capabilities 全部 17 个能力 + 常见边界（多图、缺图追问、* 分隔符、字符串时长、content[]/media[]）。
 *
 * 运行方式：
 *   ROUTER_LLM_BASE_URL=... ROUTER_LLM_API_KEY=... ROUTER_LLM_MODEL=qwen3.8-flash npx tsx scripts/eval.ts
 * 或（有 Consul KV 时）：
 *   CONSUL_KV_URL=... npx tsx scripts/eval.ts
 */
import { capabilities } from "@miragari/aigc-capabilities";
import { createRouter, formToIntent, OpenAiCompatibleLlm, type RouterRequest } from "../src/index.js";
import { loadConsulDemoConfig } from "../demo/consul.js";

interface EvalCase {
  name: string;
  request: RouterRequest;
  expectStatus: "ready" | "need_input";
  expectAddress?: string | RegExp;
}

const IMG1 = { kind: "image" as const, url: "https://cdn.test.local/img1.png", roleHint: "首帧/原图" };
const IMG2 = { kind: "image" as const, url: "https://cdn.test.local/img2.png", roleHint: "尾帧/参考图" };
const AUD1 = { kind: "audio" as const, url: "https://cdn.test.local/voice.mp3", roleHint: "驱动音频" };

const CASES: EvalCase[] = [
  // 1. Seedream 5.0 Pro
  {
    name: "seedream-5-pro#generate (文生图 2K 无水印)",
    request: formToIntent({ target: "image.seedream-5-pro#generate", prompt: "一只戴红围巾的橘猫", resolution: "2K", extraNotes: "不要水印" }),
    expectStatus: "ready",
    expectAddress: "image.seedream-5-pro#generate",
  },
  // 2. Seedream 5.5 (多图融合 + 图层拆分)
  {
    name: "seedream-5-5#generate (自由对话简短多图融合)",
    request: { target: "image.seedream-5-5#generate", intent: "图一图二融合", assets: [IMG1, IMG2] },
    expectStatus: "ready",
    expectAddress: "image.seedream-5-5#generate",
  },
  {
    name: "seedream-5-5#layers (图层拆分 + 文字识别)",
    request: { target: "image.seedream-5-5#layers", intent: "拆成 3 个图层并开启文字识别", assets: [IMG1] },
    expectStatus: "ready",
    expectAddress: "image.seedream-5-5#layers",
  },
  {
    name: "seedream-5-5#rgba (缺图应追问 need_input)",
    request: { target: "image.seedream-5-5#rgba", intent: "帮我做成透明背景贴纸" },
    expectStatus: "need_input",
    expectAddress: "image.seedream-5-5#rgba",
  },
  // 3-4. Seedance 2.5 & Flash
  {
    name: "seedance-2-5#text (480p 5秒 16:9)",
    request: formToIntent({ target: "video.seedance-2-5#text", prompt: "微风吹过麦田", ratio: "16:9", resolution: "480p", durationSec: 5 }),
    expectStatus: "ready",
    expectAddress: "video.seedance-2-5#text",
  },
  {
    name: "seedance-2-5-flash#first_frame (首帧生视频)",
    request: formToIntent({ target: "video.seedance-2-5-flash#first_frame", prompt: "镜头缓慢拉远", assets: [IMG1], durationSec: 5 }),
    expectStatus: "ready",
    expectAddress: "video.seedance-2-5-flash#first_frame",
  },
  // 5-6. OpenAI GPT Image 2.6 Sunburst & Flare
  {
    name: "gpt-image-2-6-sunburst#generate (横图高画质)",
    request: formToIntent({ target: "image.gpt-image-2-6-sunburst#generate", prompt: "赛博朋克雨夜书店", ratio: "16:9", extraNotes: "高质量" }),
    expectStatus: "ready",
    expectAddress: "image.gpt-image-2-6-sunburst#generate",
  },
  {
    name: "gpt-image-2-6-flare#edit (JSON 图生图编辑)",
    request: { target: "image.gpt-image-2-6-flare#edit", intent: "把背景换成雪山日出", assets: [IMG1] },
    expectStatus: "ready",
    expectAddress: "image.gpt-image-2-6-flare#edit",
  },
  // 7-8. Google Gemini 3 Pro & 3.1 Flash Image
  {
    name: "gemini-3-pro-image (文生图 16:9 2K)",
    request: formToIntent({ target: "image.gemini-3-pro-image", prompt: "极简建筑摄影", ratio: "16:9", resolution: "2K" }),
    expectStatus: "ready",
    expectAddress: "image.gemini-3-pro-image",
  },
  {
    name: "gemini-3-1-flash-image (超宽比例 21:9)",
    request: formToIntent({ target: "image.gemini-3-1-flash-image", prompt: "海面极光全景", ratio: "21:9", resolution: "1K" }),
    expectStatus: "ready",
    expectAddress: "image.gemini-3-1-flash-image",
  },
  // 9-10. DashScope Qwen Image 3.0 Pro & Wan 2.7 Image Pro
  {
    name: "qwen-image-3-pro (* 分隔符自定义像素)",
    request: formToIntent({ target: "image.qwen-image-3-pro", prompt: "青花瓷茶具", customWidth: 1024, customHeight: 1024, extraNotes: "不要水印" }),
    expectStatus: "ready",
    expectAddress: "image.qwen-image-3-pro",
  },
  {
    name: "wan-2-7-image-pro (1K + 思考模式)",
    request: formToIntent({ target: "image.wan-2-7-image-pro", prompt: "宋代园林小景", resolution: "1K", extraNotes: "开启思考模式，不要水印" }),
    expectStatus: "ready",
    expectAddress: "image.wan-2-7-image-pro",
  },
  // 11-12. DashScope Wan 2.7 T2V & I2V
  {
    name: "wan-2-7-t2v (720P 16:9 5秒)",
    request: formToIntent({ target: "video.wan-2-7-t2v", prompt: "一杯冒热气的红茶", ratio: "16:9", resolution: "720P", durationSec: 5, extraNotes: "不要音频" }),
    expectStatus: "ready",
    expectAddress: "video.wan-2-7-t2v",
  },
  {
    name: "wan-2-7-i2v#first_last_frame (首尾帧 + 驱动音频 media[])",
    request: { target: "video.wan-2-7-i2v#first_last_frame", intent: "从第一帧平滑过渡到第二帧，720P 5秒，配合上传音频", assets: [IMG1, IMG2, AUD1] },
    expectStatus: "ready",
    expectAddress: "video.wan-2-7-i2v#first_last_frame",
  },
  // 13. Kling V3
  {
    name: "kling-v3#text (字符串 duration + 16:9 + pro)",
    request: formToIntent({ target: "video.kling-v3#text", prompt: "雪山云海延时摄影", ratio: "16:9", durationSec: 5, extraNotes: "pro 画质，开启音效" }),
    expectStatus: "ready",
    expectAddress: "video.kling-v3#text",
  },
  // 14. MiniMax H3
  {
    name: "minimax-h3#first_frame (content[] + first_frame)",
    request: formToIntent({ target: "video.minimax-h3#first_frame", prompt: "镜头缓缓推进", assets: [IMG1], resolution: "768P", durationSec: 6 }),
    expectStatus: "ready",
    expectAddress: "video.minimax-h3#first_frame",
  },
  // 15. ElevenLabs V4（同时验证 compileHints 业务默认音色注入）
  {
    name: "elevenlabs-v4 (语音合成 + compileHints 默认音色)",
    request: {
      target: "audio.elevenlabs-v4",
      intent: "把这句话读出来：欢迎使用智能路由执行器",
      prompt: "欢迎使用智能路由执行器",
      compileHints: "用户未指定音色时，ElevenLabs 默认使用 voice_id: CwhRBWXzGAHq8TQ4Fs17",
    },
    expectStatus: "ready",
    expectAddress: "audio.elevenlabs-v4",
  },
  // 16. Tripo3D v3.5
  {
    name: "tripo-v3-5#text (文生 3D 模型)",
    request: { target: "model3d.tripo-v3-5#text", intent: "生成一个可爱的陶瓷机械猫 3D 模型", prompt: "可爱的陶瓷机械猫" },
    expectStatus: "ready",
    expectAddress: "model3d.tripo-v3-5#text",
  },
  // 17. Suno V6
  {
    name: "suno-v6#simple (灵感纯音乐 + 回调 URL)",
    request: {
      target: "audio.suno-v6#simple",
      intent: "生成一首轻快的午后咖啡馆 Lo-Fi 纯音乐，不要人声，回调地址 https://hook.test.local/suno",
    },
    expectStatus: "ready",
    expectAddress: "audio.suno-v6#simple",
  },
  // 18. 全库自动路由测试（不传 target）
  {
    name: "全库路由：3D 建模自动选 Tripo3D",
    request: { intent: "帮我做一个赛博头盔的 3D 模型 GLB 文件" },
    expectStatus: "ready",
    expectAddress: /^model3d\.tripo-v3-5/,
  },
  {
    name: "全库路由：配音朗读自动选 ElevenLabs（未提供音色安全追问 need_input）",
    request: { intent: "帮我把这段欢迎词转成带时间戳的语音朗读：你好世界" },
    expectStatus: "need_input",
    expectAddress: "audio.elevenlabs-v4",
  },
];

async function buildLlm() {
  if (process.env.ROUTER_LLM_API_KEY && process.env.ROUTER_LLM_BASE_URL) {
    return new OpenAiCompatibleLlm({
      baseURL: process.env.ROUTER_LLM_BASE_URL,
      apiKey: process.env.ROUTER_LLM_API_KEY,
      model: process.env.ROUTER_LLM_MODEL || "qwen3.8-flash",
      extraBody: { enable_thinking: false },
    });
  }
  const cfg = await loadConsulDemoConfig();
  if (!cfg.qwen) throw new Error("未配置 ROUTER_LLM_API_KEY 或 Consul qwen");
  return new OpenAiCompatibleLlm({
    baseURL: cfg.qwen.baseUrl,
    apiKey: cfg.qwen.apiKey,
    model: cfg.qwen.model,
    extraBody: { enable_thinking: false },
  });
}

async function main() {
  const llm = await buildLlm();
  const router = createRouter({ capabilities, llm, policy: { maxRepairAttempts: 2 } });

  console.log(`\n开始评测 ${CASES.length} 条用例（覆盖全部 ${capabilities.length} 个能力，LLM: ${llm.name}）...\n`);

  let pass = 0;
  let firstTryPass = 0;
  let totalMs = 0;
  const failures: Array<{ name: string; detail: string }> = [];

  for (const c of CASES) {
    const plan = await router.plan(c.request);
    totalMs += plan.trace.totalDurationMs;
    const statusOk = plan.status === c.expectStatus;
    const addrOk =
      !c.expectAddress ||
      (typeof c.expectAddress === "string"
        ? plan.address === c.expectAddress
        : Boolean(plan.address && c.expectAddress.test(plan.address)));

    const ok = statusOk && addrOk;
    const attempts = plan.trace.compileAttempts.length;
    if (ok) {
      pass += 1;
      if (attempts <= 1) firstTryPass += 1;
      console.log(`  ✓ ${c.name}  [${plan.address ?? "-"} | attempts=${attempts} | ${plan.trace.totalDurationMs}ms]`);
    } else {
      const detail =
        plan.status === "failed"
          ? `failed: ${plan.message} | issues=${JSON.stringify(plan.issues)}`
          : `got status=${plan.status} addr=${plan.address}`;
      failures.push({ name: c.name, detail });
      console.log(`  ✗ ${c.name}  --> ${detail}`);
    }
  }

  console.log(`\n──────── 评测汇总 ────────`);
  console.log(`总通过率: ${pass}/${CASES.length} (${((pass / CASES.length) * 100).toFixed(1)}%)`);
  console.log(`一次通过率: ${firstTryPass}/${CASES.length} (${((firstTryPass / CASES.length) * 100).toFixed(1)}%)`);
  console.log(`平均耗时: ${Math.round(totalMs / CASES.length)}ms`);

  if (failures.length > 0) {
    console.log("\n失败详情：");
    for (const f of failures) console.log(`- ${f.name}: ${f.detail}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
