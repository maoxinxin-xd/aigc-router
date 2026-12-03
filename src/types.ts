import type { CapabilityDef, Task, TaskError } from "@miragari/async-exec/core";
import type { LlmAdapter, LlmUsage } from "./llm/types.js";

export type AssetKind = "image" | "video" | "audio";

export interface InputAsset {
  /** 可选自定义代号（省略则自动分配 $IMG_1 / $VID_1 / $AUD_1） */
  ref?: string;
  kind: AssetKind;
  /** 真实公网 URL 或 Base64 Data URL（绝不原样交给 LLM 抄写） */
  url: string;
  /** 可选角色提示，如 "首帧" / "尾帧" / "原图" / "参考图" / "驱动音频" */
  roleHint?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  mimeType?: string;
  label?: string;
}

export interface RouterRequest {
  /** 完整自然语言需求，或由 formToIntent() 拼出的结构化人话说明 */
  intent: string;
  /** 可选的原始提示词；默认锁定为 $PROMPT，防 AI 擅自改写 */
  prompt?: string;
  /** 用户附带的素材列表；自动替换为 $IMG_1 / $VID_1 / $AUD_1 */
  assets?: InputAsset[];
  /**
   * 可选目标能力：
   * - 传 `"image.seedream-5-5#generate"` → 直接跳过 Step 1 路由，直奔拼参
   * - 传 `"image.seedream-5-5"` → 仅在该能力的场景间自动选择
   * - 不传 → Step 1 在全部已注册且可用能力中路由
   */
  target?: string;
  /** 允许 AI 改写/润色/翻译原始 prompt（默认 false，锁定 $PROMPT） */
  allowPromptRewrite?: boolean;
  /** 是否允许在未扣费失败时自动切换备选能力（默认沿用 router policy） */
  allowFallback?: boolean;
  /** 额外透传给 executor.submit() 的客户端幂等键或等待超时 */
  waitTimeoutMs?: number;
  /** 单次请求可临时覆盖的 LLM（例如前端切换模型对比） */
  llm?: LlmAdapter;
  /** 可选路由偏好提示（叠加在 router 级 routeHints 之后），如“优先预算低的模型” */
  routeHints?: string;
  /** 可选拼参偏好提示（叠加在 router 级 compileHints 之后），如“默认关闭水印” */
  compileHints?: string;
  /** 可选取消信号：中断进行中的 LLM 路由/拼参调用 */
  signal?: AbortSignal;
  /** 可选实时事件回调（用于 SSE / 前端动态直播内部执行过程） */
  onEvent?: (event: RouterEvent) => void;
}

export type RouterEvent =
  | { type: "vault"; promptLocked: boolean; assets: Array<{ ref: string; kind: AssetKind; roleHint?: string }> }
  | { type: "route_start"; scope?: string }
  | { type: "route_done"; step: RouteTraceStep }
  | { type: "compile_start"; attempt: number; address: string; isRepair: boolean }
  | { type: "compile_attempt"; step: CompileAttemptTrace; summary?: string }
  | { type: "execute_start"; address: string; isReplay?: boolean }
  | { type: "execute_done"; step: ExecutionAttemptTrace };

export interface MissingFieldPrompt {
  fieldHint: string;
  question: string;
  kind: "image" | "video" | "audio" | "text" | "choice";
  options?: string[];
}

export interface RouteTraceStep {
  skipped: boolean;
  reason: string;
  primary: string;
  fallbacks: string[];
  durationMs: number;
  usage?: LlmUsage;
}

export interface CompileAttemptTrace {
  attempt: number;
  address: string;
  rawPlaceholderInput?: Record<string, unknown>;
  status: "ready" | "need_input" | "invalid_json" | "validation_failed";
  issues?: string[];
  durationMs: number;
  usage?: LlmUsage;
}

export interface ExecutionAttemptTrace {
  address: string;
  taskId?: string;
  status: "succeeded" | "failed" | "unknown";
  error?: TaskError;
  fallbackTriggered?: boolean;
  fallbackReason?: string;
  durationMs: number;
}

export interface RouterTrace {
  totalDurationMs: number;
  vaultSummary: {
    promptLocked: boolean;
    assets: Array<{ ref: string; kind: AssetKind; roleHint?: string }>;
  };
  route?: RouteTraceStep;
  compileAttempts: CompileAttemptTrace[];
  executionAttempts: ExecutionAttemptTrace[];
}

export interface ReadyPlan {
  status: "ready";
  address: string;
  capabilityId: string;
  scenario?: string;
  /** 经过 async-exec 强校验通过、且已还原真实 prompt/URL 的原生协议入参 */
  input: Record<string, unknown>;
  /** 带占位符的版本，便于脱敏展示与日志记录 */
  placeholderInput: Record<string, unknown>;
  /** 给人类看的一句话参数摘要 */
  summary: string;
  /** 备选能力列表（供 run() 容灾切换） */
  fallbacks: string[];
  trace: RouterTrace;
}

export interface NeedInputPlan {
  status: "need_input";
  address?: string;
  missing: MissingFieldPrompt[];
  summary: string;
  trace: RouterTrace;
}

export interface FailedPlan {
  status: "failed";
  address?: string;
  message: string;
  issues: string[];
  trace: RouterTrace;
}

export type PlanResult = ReadyPlan | NeedInputPlan | FailedPlan;

export interface RunResult {
  status: "succeeded" | "need_input" | "failed" | "unknown";
  plan?: ReadyPlan;
  needInput?: NeedInputPlan;
  address?: string;
  input?: Record<string, unknown>;
  summary?: string;
  taskId?: string;
  task?: Task;
  error?: TaskError | { code: string; message: string; issues?: string[] };
  trace: RouterTrace;
}

export interface RouterPolicy {
  /** 校验失败时最多让 LLM 自修的次数，默认 2 */
  maxRepairAttempts?: number;
  /** 未扣费失败时最多自动切换备选能力的次数，默认 1 */
  maxFallbacks?: number;
  /** 默认是否锁定用户原始 prompt 不被 AI 改写，默认 true */
  lockPromptByDefault?: boolean;
  /** 允许自动 Fallback 的错误规则白名单（均须为明确未扣费的错误） */
  fallbackableRules?: string[];
  /** 等待异步任务终态的默认超时毫秒数，默认 180_000 */
  defaultWaitTimeoutMs?: number;
}

export interface RouterOptions {
  /** 已注册好能力的 async-exec Executor 实例（若只调 plan() 可省略） */
  executor?: {
    submit(address: string, params: unknown, opts?: Record<string, unknown>): Promise<{ taskId: string }>;
    wait(taskId: string, opts?: { timeoutMs?: number }): Promise<Task | undefined>;
  };
  /** 全部可路由的能力定义 */
  capabilities: readonly CapabilityDef[];
  /** 默认 LLM 适配器 */
  llm: LlmAdapter;
  /** 可选运行时过滤：只允许指定能力 ID 被路由（例如已配好 Key 的能力） */
  enabledCapabilityIds?: string[];
  /** 全局路由偏好提示（注入 Step 1 系统提示词，无需修改源码） */
  routeHints?: string;
  /** 全局拼参偏好提示（注入 Step 2 系统提示词，如业务术语与默认风格约定） */
  compileHints?: string;
  policy?: RouterPolicy;
}

/** 前端通用人话表单状态（无任何厂商字段名耦合） */
export interface UniversalFormState {
  /** 前端选中的能力或场景，如 "image.seedream-5-5" 或 "image.seedream-5-5#layers" */
  target?: string;
  prompt?: string;
  negativePrompt?: string;
  assets?: InputAsset[];
  /** 通用人话画幅比例，如 "16:9" / "1:1" / "9:16" / "auto" */
  ratio?: string;
  /** 通用人话清晰度，如 "1K" / "2K" / "4K" / "720P" / "1080P" */
  resolution?: string;
  /** 可选自定义宽高（像素） */
  customWidth?: number;
  customHeight?: number;
  /** 可选生成数量 */
  count?: number;
  /** 可选视频/音频时长（秒） */
  durationSec?: number;
  /** 可选自由补充要求，如 "不要水印、透明背景、拆成3个图层并识别文字" */
  extraNotes?: string;
  /** 是否允许 AI 润色/扩写 prompt */
  allowPromptRewrite?: boolean;
}

/** 给前端展示用的轻量卡片描述（零字段映射，只控制 Tab/控件显隐/提示） */
export interface UiScenarioCard {
  name: string;
  address: string;
  label: string;
  description: string;
  controls: {
    prompt: "required" | "optional" | "hidden";
    images?: { min: number; max: number; roles?: string[] };
    videos?: { min: number; max: number };
    audios?: { min: number; max: number };
    ratio?: { show: boolean; presets?: string[] };
    resolution?: { show: boolean; presets?: string[]; allowCustomSize?: boolean };
    duration?: { show: boolean; min?: number; max?: number; unit: "s" };
    count?: { show: boolean; min?: number; max?: number };
  };
  tips: string[];
  example?: Record<string, unknown>;
}

export interface UiCard {
  id: string;
  title: string;
  category: "image" | "video" | "audio" | "model3d" | "other";
  tags: string[];
  tagline: string;
  model?: string;
  billing?: { paid?: boolean; unit?: string; notes?: string[] };
  scenarios: UiScenarioCard[];
}
