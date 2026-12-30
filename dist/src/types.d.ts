import type { CapabilityDef, PollOnceOptions, SubmitOptions, Task, TaskError, TaskScope } from "@miragari/async-exec/core";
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
    /** 额外透传给 executor.wait() 的等待超时 */
    waitTimeoutMs?: number;
    /** 透传给 async-exec 的非敏感任务作用域（如 `{ tenantId, channelId }`） */
    executionScope?: TaskScope;
    /** 透传给 async-exec 的幂等请求 ID（Fallback 重试备选能力时自动拼接候选序号防冲突） */
    clientRequestId?: string;
    /** 请求级能力白名单（与 router 级目录取交集，用于按当前租户已配渠道动态裁剪路由范围） */
    enabledCapabilityIds?: string[];
    /** 单次请求可临时覆盖的 LLM（例如前端切换模型对比或用户 BYOK LLM） */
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
export type RouterEvent = {
    type: "vault";
    promptLocked: boolean;
    assets: Array<{
        ref: string;
        kind: AssetKind;
        roleHint?: string;
    }>;
} | {
    type: "route_start";
    scope?: string;
} | {
    type: "route_done";
    step: RouteTraceStep;
} | {
    type: "compile_start";
    attempt: number;
    address: string;
    isRepair: boolean;
} | {
    type: "compile_attempt";
    step: CompileAttemptTrace;
    summary?: string;
} | {
    type: "execute_start";
    address: string;
    isReplay?: boolean;
} | {
    type: "execute_submitted";
    address: string;
    taskId: string;
    isReplay?: boolean;
} | {
    type: "execute_progress";
    address: string;
    taskId: string;
    status: Task["status"];
    progress?: number;
} | {
    type: "execute_done";
    step: ExecutionAttemptTrace;
};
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
    /** 本次失败后是否触发了上游拒单参数自修复重试（仅在 acceptedByUpstream === false 时可能为 true） */
    upstreamRepairTriggered?: boolean;
    upstreamRepairReason?: string;
    fallbackTriggered?: boolean;
    fallbackReason?: string;
    durationMs: number;
}
export interface RouterTrace {
    totalDurationMs: number;
    vaultSummary: {
        promptLocked: boolean;
        assets: Array<{
            ref: string;
            kind: AssetKind;
            roleHint?: string;
        }>;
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
    error?: TaskError | {
        code: string;
        message: string;
        issues?: string[];
    };
    trace: RouterTrace;
}
export interface DispatchResult {
    status: "submitted" | "need_input" | "failed";
    plan?: ReadyPlan;
    needInput?: NeedInputPlan;
    address?: string;
    input?: Record<string, unknown>;
    summary?: string;
    taskId?: string;
    /** 当使用 `dispatchMode: "submitNow"` 时附带最新任务快照（含 remoteId 或同步结果） */
    task?: Task;
    error?: TaskError | {
        code: string;
        message: string;
        issues?: string[];
    };
    trace: RouterTrace;
}
export interface ReplayOptions {
    waitTimeoutMs?: number;
    /** 透传给 async-exec 的非敏感任务作用域（如 `{ tenantId, channelId }`） */
    executionScope?: TaskScope;
    /** 透传给 async-exec 的幂等请求 ID */
    clientRequestId?: string;
    signal?: AbortSignal;
    onEvent?: RouterRequest["onEvent"];
}
export interface RouterPolicy {
    /** 本地 Schema / 占位符校验失败时最多让 LLM 自修的次数，默认 2 */
    maxRepairAttempts?: number;
    /** 上游明确参数拒单（HTTP 400/422 且 acceptedByUpstream === false，0 扣费安全）时，把原样报错回灌给拼参 LLM 自修并重提的最大次数，默认 2 */
    maxUpstreamRepairAttempts?: number;
    /** 未扣费失败时最多自动切换备选能力的次数，默认 1 */
    maxFallbacks?: number;
    /** 默认是否锁定用户原始 prompt 不被 AI 改写，默认 true */
    lockPromptByDefault?: boolean;
    /** 允许自动 Fallback 的错误规则白名单（均须为明确未扣费的错误） */
    fallbackableRules?: string[];
    /** 等待异步任务终态的默认超时毫秒数，默认 180_000（若能力声明了 policy.deadlineMs 则优先采用） */
    defaultWaitTimeoutMs?: number;
}
export interface CapabilityCatalogFilter {
    /** 可选运行时过滤：只允许指定能力 ID 被路由（例如已配好 Key 的能力） */
    enabledCapabilityIds?: string[];
    /** 是否包含 status === "experimental" 的能力（默认 true，向后兼容） */
    includeExperimental?: boolean;
    /** 仅保留包含任一指定 tag 的能力 */
    includeTags?: string[];
    /** 排除包含任一指定 tag 的能力（如排除 "event" / "internal"） */
    excludeTags?: string[];
}
export type RouterDispatchMode = "submit" | "submitNow";
export interface RouterExecutor {
    submit(address: string, params: unknown, opts?: SubmitOptions): Promise<{
        taskId: string;
    }>;
    /** 可选：无状态立即提交（async-exec >=0.5.0），配合 `dispatchMode: "submitNow"` 使用 */
    submitNow?(address: string, params: unknown, opts?: SubmitOptions): Promise<Task>;
    /** 可选：无状态按需懒轮询（async-exec >=0.5.0） */
    pollOnce?(taskId: string, opts?: PollOnceOptions): Promise<Task | undefined>;
    /** 可选：查询任务最新快照（无状态只读回退） */
    get?(taskId: string): Promise<Task | undefined>;
    wait(taskId: string, opts?: {
        timeoutMs?: number;
    }): Promise<Task | undefined>;
    cancel?(taskId: string): Promise<unknown>;
    on?(event: "update", listener: (task: Task) => void): unknown;
    off?(event: "update", listener: (task: Task) => void): unknown;
}
export interface BeforeDispatchContext {
    address: string;
    capabilityId: string;
    scenario?: string;
    input: Record<string, unknown>;
    executionScope?: TaskScope;
    clientRequestId?: string;
    isReplay: boolean;
    /** 动态 run() 场景下的 Fallback 序号（主选为 0，第 1 次切换备选为 1） */
    fallbackIndex: number;
    /** 动态 plan/dispatch/run 时传入原始请求；replay / dispatchReplay 时省略 */
    request?: RouterRequest;
}
export interface BeforeDispatchDecision {
    /** 合并追加到提交给 async-exec 的 executionScope（如按最终选中的 capabilityId 分配并锁定 channelId） */
    executionScope?: TaskScope;
    /** 可选覆盖/微调原生输入参数 */
    input?: Record<string, unknown>;
    /** 可选覆盖幂等请求 ID */
    clientRequestId?: string;
    /** 显式中止本次派发（不调用 async-exec，返回 status="failed"） */
    abort?: {
        code: string;
        message: string;
        issues?: string[];
    };
}
export interface CanFallbackContext {
    address: string;
    nextAddress: string;
    error?: TaskError;
    fallbackUsed: number;
    request: RouterRequest;
}
export interface RouterLlmUsageEvent {
    stage: "route" | "compile" | "repair";
    usage: LlmUsage;
    durationMs: number;
    address?: string;
    executionScope?: TaskScope;
}
export interface RouterOptions extends CapabilityCatalogFilter {
    /** 已注册好能力的 async-exec Executor 实例（若只调 plan() 可省略） */
    executor?: RouterExecutor;
    /**
     * `dispatch()` 提交模式：
     * - `"submit"`（默认）：调用 `executor.submit()`（适用于 worker 模式后台队列）
     * - `"submitNow"`：调用 `executor.submitNow()` 立即发上游拿到 `remoteId` 或同步结果（适用于无状态多实例网关）
     */
    dispatchMode?: RouterDispatchMode;
    /** 全部可路由的能力定义 */
    capabilities: readonly CapabilityDef[];
    /** 默认 LLM 适配器 */
    llm: LlmAdapter;
    /** Step 1 路由前的可选动态粗排钩子（缩小海量能力目录上下文） */
    prefilter?: (request: RouterRequest, defs: readonly CapabilityDef[]) => readonly CapabilityDef[];
    /**
     * 真正调用 executor 提交之前的钩子（覆盖 dispatch / dispatchReplay / run / Fallback / replay）：
     * 适用于在模型最终确定（或 Fallback 切换）后动态分配 channelId、做按量计费预检或策略拦截。
     */
    beforeDispatch?: (ctx: BeforeDispatchContext) => Promise<BeforeDispatchDecision | void> | BeforeDispatchDecision | void;
    /**
     * 可选容灾裁决钩子：仅在通过防双扣硬红线（明确未扣费）后触发，可按租户/预算/渠道健康度决定是否允许切换至 nextAddress。
     * 返回 false 时阻止 Fallback。
     */
    canFallback?: (ctx: CanFallbackContext) => Promise<boolean> | boolean;
    /** 每次路由/拼参/自修复 LLM 调用产出 usage 时的回调（便于成本归集与监控） */
    onLlmUsage?: (event: RouterLlmUsageEvent) => void;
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
        images?: {
            min: number;
            max: number;
            roles?: string[];
        };
        videos?: {
            min: number;
            max: number;
        };
        audios?: {
            min: number;
            max: number;
        };
        ratio?: {
            show: boolean;
            presets?: string[];
        };
        resolution?: {
            show: boolean;
            presets?: string[];
            allowCustomSize?: boolean;
        };
        duration?: {
            show: boolean;
            min?: number;
            max?: number;
            unit: "s";
        };
        count?: {
            show: boolean;
            min?: number;
            max?: number;
        };
    };
    tips: string[];
    example?: Record<string, unknown>;
}
/** 包无关的通用路由提示扩展（写在 CapabilityDef["x-routing"]） */
export interface CapabilityRoutingHint {
    whenToUse?: string[];
    whenNotToUse?: string[];
}
export type UiFieldRole = "prompt" | "image" | "video" | "audio" | "ratio" | "resolution" | "duration" | "count";
export interface UiCustomField {
    name: string;
    label?: string;
    kind?: string;
    required?: boolean;
    description?: string;
    default?: unknown;
    options?: Array<string | {
        value: string;
        label?: string;
    }>;
}
/** 包无关的通用 UI 提示扩展（写在 CapabilityDef["x-ui"]） */
export interface CapabilityUiHint {
    title?: string;
    category?: "image" | "video" | "audio" | "model3d" | "other";
    tagline?: string;
    /** 隐藏不面向普通用户展示的系统/内部字段（如会话 ID） */
    hiddenFields?: string[];
    /** 将非标准字段名映射到通用控件角色（如 { imgRatio: "ratio" }） */
    fieldRoles?: Record<string, UiFieldRole>;
    /** 额外展示给用户的提示 */
    tips?: string[];
    /** 显式声明的业务表单字段（如复合工作流的槽位列表） */
    fields?: UiCustomField[];
}
export interface UiCard {
    id: string;
    title: string;
    category: "image" | "video" | "audio" | "model3d" | "other";
    tags: string[];
    tagline: string;
    model?: string;
    billing?: {
        paid?: boolean;
        unit?: string;
        notes?: string[];
    };
    /** 来自 x-ui.fields 的显式业务表单字段（如有） */
    fields?: UiCustomField[];
    scenarios: UiScenarioCard[];
}
