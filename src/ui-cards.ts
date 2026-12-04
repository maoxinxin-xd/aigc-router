import type { CapabilityDef, JsonSchema } from "@miragari/async-exec/core";
import type { CapabilityUiHint, UiCard, UiFieldRole, UiScenarioCard } from "./types.js";
import { projectScenario } from "./validator.js";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function getUiHint(def: CapabilityDef): CapabilityUiHint | undefined {
  const raw = def["x-ui"];
  return isObj(raw) ? (raw as CapabilityUiHint) : undefined;
}

function findFieldByRole(
  props: Record<string, JsonSchema>,
  hint: CapabilityUiHint | undefined,
  role: UiFieldRole,
): { name: string; schema: JsonSchema } | undefined {
  if (!hint?.fieldRoles) return undefined;
  for (const [name, r] of Object.entries(hint.fieldRoles)) {
    if (r === role && name in props) return { name, schema: props[name]! };
  }
  return undefined;
}

const SCENARIO_LABELS: Record<string, string> = {
  generate: "生成 / 融合",
  edit: "图生图编辑",
  layers: "图层拆分",
  rgba: "透明背景 (RGBA)",
  text: "文生",
  image: "图生",
  first_frame: "首帧生视频",
  first_last_frame: "首尾帧生视频",
  reference: "全模态参考",
  extend: "视频延长",
  simple: "灵感模式",
  custom: "自定义词曲",
};

function inferCategory(def: CapabilityDef): UiCard["category"] {
  const prefix = def.id.split(".")[0];
  if (prefix === "image" || prefix === "video" || prefix === "audio" || prefix === "model3d") return prefix;
  const tags = def.tags ?? [];
  if (tags.includes("image")) return "image";
  if (tags.includes("video")) return "video";
  if (tags.includes("audio") || tags.includes("music")) return "audio";
  if (tags.includes("3d") || tags.includes("model3d")) return "model3d";
  return "other";
}

function collectEnumStrings(prop: unknown): string[] | undefined {
  if (!isObj(prop)) return undefined;
  if (Array.isArray(prop.enum)) return prop.enum.filter((v): v is string => typeof v === "string");
  if (Array.isArray(prop.oneOf)) {
    const out: string[] = [];
    for (const branch of prop.oneOf) {
      if (isObj(branch) && Array.isArray(branch.enum)) {
        for (const v of branch.enum) if (typeof v === "string") out.push(v);
      }
    }
    return out.length ? out : undefined;
  }
  return undefined;
}

function hasPattern(prop: unknown): boolean {
  if (!isObj(prop)) return false;
  if (typeof prop.pattern === "string") return true;
  if (Array.isArray(prop.oneOf)) return prop.oneOf.some((b) => isObj(b) && typeof b.pattern === "string");
  return false;
}

function deriveScenarioCard(def: CapabilityDef, scenarioName?: string): UiScenarioCard {
  const projected = projectScenario(def, scenarioName);
  const uiHint = getUiHint(def);
  const hidden = new Set(uiHint?.hiddenFields ?? []);
  const rawProps = isObj(projected.schema.properties) ? (projected.schema.properties as Record<string, JsonSchema>) : {};
  const props: Record<string, JsonSchema> = {};
  for (const [k, v] of Object.entries(rawProps)) {
    if (!hidden.has(k)) props[k] = v;
  }
  const required = new Set(Array.isArray(projected.schema.required) ? (projected.schema.required as string[]) : []);
  const scMeta = scenarioName && def.scenarios ? def.scenarios[scenarioName] : undefined;
  const schemaText = JSON.stringify({ ...projected.schema, properties: props });

  // 1) Prompt
  const rolePrompt = findFieldByRole(props, uiHint, "prompt");
  const hasPromptField =
    Boolean(rolePrompt) || "prompt" in props || "text" in props || "messages" in props || "contents" in props || "content" in props;
  const promptRequired =
    (rolePrompt ? required.has(rolePrompt.name) : false) ||
    required.has("prompt") ||
    required.has("text") ||
    required.has("messages") ||
    required.has("contents");
  const prompt: UiScenarioCard["controls"]["prompt"] = !hasPromptField
    ? "hidden"
    : promptRequired
      ? "required"
      : "optional";

  // 2) Media slots
  let images: UiScenarioCard["controls"]["images"];
  let videos: UiScenarioCard["controls"]["videos"];
  let audios: UiScenarioCard["controls"]["audios"];

  const roleImage = findFieldByRole(props, uiHint, "image");
  const roleVideo = findFieldByRole(props, uiHint, "video");
  const roleAudio = findFieldByRole(props, uiHint, "audio");

  if (roleImage || "image" in props || "images" in props) {
    const imgKey = roleImage?.name ?? ("image" in props ? "image" : "images");
    const imgProp = roleImage?.schema ?? props.image ?? props.images;
    const isArr = isObj(imgProp) && imgProp.type === "array";
    const maxItems = isArr && typeof imgProp.maxItems === "number" ? imgProp.maxItems : undefined;
    const oneOfMax =
      isObj(imgProp) && Array.isArray(imgProp.oneOf)
        ? imgProp.oneOf.find((b) => isObj(b) && typeof b.maxItems === "number")?.maxItems
        : undefined;
    const max = typeof maxItems === "number" ? maxItems : typeof oneOfMax === "number" ? Number(oneOfMax) : 1;
    const min = required.has(imgKey) || required.has("image") || required.has("images") ? 1 : 0;
    const roles = "image_tail" in props ? ["首帧", "尾帧"] : undefined;
    images = { min, max: "image_tail" in props ? 2 : max, ...(roles ? { roles } : {}) };
  } else if ("media" in props || "content" in props || "messages" in props || "contents" in props) {
    if (/image_url|first_frame|last_frame|inlineData|"image"/.test(schemaText)) {
      const roles: string[] = [];
      if (schemaText.includes("first_frame")) roles.push("首帧");
      if (schemaText.includes("last_frame")) roles.push("尾帧");
      if (schemaText.includes("reference_image")) roles.push("参考图");
      const reqImg = projected.checks.some(
        (c) => c.kind === "count" && c.min && c.min > 0 && /image|frame/i.test(JSON.stringify(c)),
      );
      images = { min: reqImg ? 1 : 0, max: roles.length ? Math.max(roles.length, 4) : 4, ...(roles.length ? { roles } : {}) };
    }
    if (/video_url|reference_video/.test(schemaText)) {
      videos = { min: 0, max: 3 };
    }
    if (/audio_url|driving_audio|reference_audio/.test(schemaText)) {
      audios = { min: 0, max: 3 };
    }
  }
  if (!videos && roleVideo) {
    const isArr = isObj(roleVideo.schema) && roleVideo.schema.type === "array";
    const max = isArr && typeof roleVideo.schema.maxItems === "number" ? roleVideo.schema.maxItems : 1;
    videos = { min: required.has(roleVideo.name) ? 1 : 0, max };
  }
  if (!audios && roleAudio) {
    const isArr = isObj(roleAudio.schema) && roleAudio.schema.type === "array";
    const max = isArr && typeof roleAudio.schema.maxItems === "number" ? roleAudio.schema.maxItems : 1;
    audios = { min: required.has(roleAudio.name) ? 1 : 0, max };
  }

  // 3) Ratio & Resolution / Size
  const roleRatio = findFieldByRole(props, uiHint, "ratio");
  const roleRes = findFieldByRole(props, uiHint, "resolution");
  const ratioProp = roleRatio?.schema ?? props.ratio ?? props.aspect_ratio ?? props.aspectRatio;
  const resProp = roleRes?.schema ?? props.resolution ?? props.imageSize ?? props.size;
  const ratioPresets = collectEnumStrings(ratioProp);
  const resPresets = collectEnumStrings(resProp);
  const allowCustomSize = Boolean("size" in props && hasPattern(props.size));

  const ratio: UiScenarioCard["controls"]["ratio"] | undefined =
    ratioProp || allowCustomSize
      ? {
          show: true,
          presets: ratioPresets ?? ["1:1", "16:9", "9:16", "4:3", "3:4"],
        }
      : undefined;

  const resolution: UiScenarioCard["controls"]["resolution"] | undefined = resProp
    ? {
        show: true,
        presets: resPresets,
        allowCustomSize,
      }
    : undefined;

  // 4) Duration
  const durProp = findFieldByRole(props, uiHint, "duration")?.schema ?? props.duration;
  const duration: UiScenarioCard["controls"]["duration"] | undefined = durProp
    ? {
        show: true,
        min: isObj(durProp) && typeof durProp.minimum === "number" ? durProp.minimum : undefined,
        max: isObj(durProp) && typeof durProp.maximum === "number" ? durProp.maximum : undefined,
        unit: "s",
      }
    : undefined;

  // 5) Count
  const countProp = findFieldByRole(props, uiHint, "count")?.schema ?? props.n;
  const count: UiScenarioCard["controls"]["count"] | undefined = countProp
    ? {
        show: true,
        min: isObj(countProp) && typeof countProp.minimum === "number" ? countProp.minimum : 1,
        max: isObj(countProp) && typeof countProp.maximum === "number" ? countProp.maximum : 4,
      }
    : undefined;

  // 6) Hints for free-form extraNotes（告诉用户哪些特色参数可以直接用人话写在备注里）
  const tips: string[] = [...(uiHint?.tips ?? [])];
  if ("watermark" in props) tips.push("可写「不要水印」");
  if ("layer_decomposition_options" in props) tips.push("可写「拆成 N 个图层」「开启文字识别」");
  if ("output_format" in props) tips.push(`输出格式可选：${(collectEnumStrings(props.output_format) ?? []).join("/")}`);
  if ("sequential_image_generation" in props) tips.push("可写「生成一组连贯组图」");
  if ("optimize_prompt_options" in props) tips.push("可写「开启快速/标准提示词优化」");
  if ("generate_audio" in props || "audio" in props || "sound" in props) tips.push("可写「带同步音效/不要音频」");
  if ("thinking_mode" in props) tips.push("可写「开启思考模式」");
  if ("seed" in props) tips.push("可指定固定随机种子（如 seed 42）");
  if (allowCustomSize) tips.push("支持自定义宽高像素（AI 自动处理 x/* 格式与面积约束）");

  return {
    name: scenarioName ?? "default",
    address: projected.address,
    label: scenarioName ? (SCENARIO_LABELS[scenarioName] ?? scenarioName) : "默认模式",
    description: scMeta?.summary ?? def.description ?? def.id,
    controls: {
      prompt,
      ...(images ? { images } : {}),
      ...(videos ? { videos } : {}),
      ...(audios ? { audios } : {}),
      ...(ratio ? { ratio } : {}),
      ...(resolution ? { resolution } : {}),
      ...(duration ? { duration } : {}),
      ...(count ? { count } : {}),
    },
    tips,
    ...(projected.example ? { example: projected.example } : {}),
  };
}

/**
 * 零配置自动派生前端展示卡片（无需手写任何厂商字段映射）：
 * - 新增能力进入 aigc-capabilities 后，前端 Tab / 场景 / 通用控件显隐自动长出来
 */
export function buildUiCards(capabilities: readonly CapabilityDef[]): UiCard[] {
  return capabilities
    .filter((d) => d.status !== "deprecated")
    .map((def) => {
      const uiHint = getUiHint(def);
      const scenarios = def.scenarios
        ? Object.keys(def.scenarios).map((name) => deriveScenarioCard(def, name))
        : [deriveScenarioCard(def, undefined)];
      const fallbackTitle = def.id
        .replace(/^(image|video|audio|model3d)\./, "")
        .split("-")
        .map((w) => (w.length ? w[0]!.toUpperCase() + w.slice(1) : w))
        .join(" ");
      const billing = def["x-billing"] as UiCard["billing"] | undefined;
      const model = typeof def["x-model"] === "string" ? def["x-model"] : undefined;
      const desc = def.description ?? def.id;

      return {
        id: def.id,
        title: uiHint?.title ?? fallbackTitle,
        category: uiHint?.category ?? inferCategory(def),
        tags: def.tags ?? [],
        tagline: uiHint?.tagline ?? (desc.split("。")[0] ?? desc),
        ...(model ? { model } : {}),
        ...(billing ? { billing } : {}),
        ...(uiHint?.fields?.length ? { fields: uiHint.fields } : {}),
        scenarios,
      };
    });
}
