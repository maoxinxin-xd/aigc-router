import type { AssetKind, InputAsset } from "./types.js";

const PREFIX: Record<AssetKind, string> = {
  image: "$IMG_",
  video: "$VID_",
  audio: "$AUD_",
};

const PLACEHOLDER_RE = /\$(?:PROMPT|(?:IMG|VID|AUD)_[1-9]\d*)/g;

export interface VaultAssetMeta {
  ref: string;
  kind: AssetKind;
  roleHint?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  mimeType?: string;
  label?: string;
}

export interface SealedVault {
  readonly promptLocked: boolean;
  readonly promptPreview?: string;
  readonly assets: VaultAssetMeta[];
  /** 生成给 LLM 阅读的精简资产清单文本 */
  describeForLlm(): string;
  /**
   * 将 LLM 输出的带占位符 JSON 深层还原为真实值：
   * - 精准替换 $PROMPT / $IMG_1 / $VID_1 / $AUD_1
   * - 发现未知占位符时立即返回错误列表，绝不带进下游
   */
  hydrate(value: unknown): { ok: true; value: unknown } | { ok: false; issues: string[] };
}

export function createVault(opts: { prompt?: string; lockPrompt: boolean; assets?: InputAsset[] }): SealedVault {
  const table = new Map<string, string>();
  const counters: Record<AssetKind, number> = { image: 0, video: 0, audio: 0 };
  const assets: VaultAssetMeta[] = [];

  const promptLocked = Boolean(opts.lockPrompt && opts.prompt && opts.prompt.trim().length > 0);
  if (promptLocked && opts.prompt) {
    table.set("$PROMPT", opts.prompt);
  }

  for (const a of opts.assets ?? []) {
    counters[a.kind] += 1;
    const ref = a.ref && /^\$(?:IMG|VID|AUD)_[1-9]\d*$/.test(a.ref) ? a.ref : `${PREFIX[a.kind]}${counters[a.kind]}`;
    table.set(ref, a.url);
    assets.push({
      ref,
      kind: a.kind,
      ...(a.roleHint ? { roleHint: a.roleHint } : {}),
      ...(a.width ? { width: a.width } : {}),
      ...(a.height ? { height: a.height } : {}),
      ...(a.durationSec ? { durationSec: a.durationSec } : {}),
      ...(a.mimeType ? { mimeType: a.mimeType } : {}),
      ...(a.label ? { label: a.label } : {}),
    });
  }

  const promptPreview = opts.prompt
    ? opts.prompt.length > 160
      ? `${opts.prompt.slice(0, 160)}…（共 ${opts.prompt.length} 字符）`
      : opts.prompt
    : undefined;

  return {
    promptLocked,
    promptPreview,
    assets,

    describeForLlm(): string {
      const lines: string[] = [];
      if (promptLocked) {
        lines.push(`- 锁定提示词占位符 \`$PROMPT\`（必须原样填写 "$PROMPT" 进目标提示词字段，禁止改写；原文摘要：${promptPreview}）`);
      } else if (opts.prompt) {
        lines.push(`- 用户原始提示词（允许根据要求润色/翻译）：${opts.prompt}`);
      }
      if (assets.length > 0) {
        lines.push("- 已上传素材占位符（引用素材时必须直接填写占位符，禁止编造 URL）：");
        for (const m of assets) {
          const extras = [
            m.roleHint ? `用途=${m.roleHint}` : "",
            m.width && m.height ? `尺寸=${m.width}x${m.height}` : "",
            m.durationSec ? `时长=${m.durationSec}s` : "",
            m.label ? `名称=${m.label}` : "",
          ].filter(Boolean);
          lines.push(`  - \`${m.ref}\` (${m.kind}${extras.length ? `，${extras.join("，")}` : ""})`);
        }
      } else {
        lines.push("- 已上传素材：无（若所选场景必填图片/视频/音频，请返回 status=\"need_input\" 向用户索取，严禁编造 example.com 等假链接）");
      }
      return lines.join("\n");
    },

    hydrate(value: unknown) {
      const issues: string[] = [];

      const visit = (node: unknown, path: string): unknown => {
        if (typeof node === "string") {
          const trimmed = node.trim();
          if (table.has(trimmed)) return table.get(trimmed)!;
          // 检查字符串内嵌占位符或未知占位符
          let replaced = node;
          const matches = node.match(PLACEHOLDER_RE);
          if (matches) {
            for (const token of matches) {
              if (table.has(token)) {
                replaced = replaced.replaceAll(token, table.get(token)!);
              } else if (token === "$PROMPT") {
                issues.push(`${path || "input"} 不应填写 "$PROMPT"（本次未启用提示词占位符，请直接把用户的文字描述写成字符串填入该字段，不要返回 need_input）`);
              } else {
                issues.push(`${path || "input"} 引用了不存在的占位符 "${token}"（可用：${[...table.keys()].join(", ") || "无"}）`);
              }
            }
          }
          // 防御 LLM 编造明显假 URL
          if (/^https?:\/\/(?:example\.com|placeholder\.|your-domain\.|fake\.)/i.test(replaced)) {
            issues.push(`${path || "input"} 包含编造的占位链接 "${replaced}"；若缺少素材请返回 status="need_input"`);
          }
          return replaced;
        }
        if (Array.isArray(node)) {
          return node.map((item, i) => visit(item, `${path}[${i}]`));
        }
        if (node && typeof node === "object") {
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(node)) {
            out[k] = visit(v, path ? `${path}.${k}` : k);
          }
          return out;
        }
        return node;
      };

      const hydrated = visit(value, "");
      if (issues.length > 0) return { ok: false, issues };
      return { ok: true, value: hydrated };
    },
  };
}
