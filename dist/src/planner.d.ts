import type { CapabilityDef } from "@miragari/async-exec/core";
import type { CapabilityCatalog } from "./catalog.js";
import type { LlmAdapter } from "./llm/types.js";
import type { PlanResult, RouterPolicy, RouterRequest, RouterTrace } from "./types.js";
import { createVault } from "./vault.js";
/** 从 LLM 文本中稳健提取 JSON 对象（兼容 ```json 代码块或前后夹杂说明文字） */
export declare function extractJsonObject(text: string): {
    ok: true;
    value: Record<string, unknown>;
} | {
    ok: false;
    error: string;
};
export declare function runPlan(opts: {
    catalog: CapabilityCatalog;
    llm: LlmAdapter;
    request: RouterRequest;
    policy: Required<RouterPolicy>;
    routeHints?: string;
    compileHints?: string;
    prefilter?: (request: RouterRequest, defs: readonly CapabilityDef[]) => readonly CapabilityDef[];
}): Promise<PlanResult>;
export declare function compileForAddress(opts: {
    catalog: CapabilityCatalog;
    llm: LlmAdapter;
    address: string;
    fallbacks: string[];
    request: RouterRequest;
    vault: ReturnType<typeof createVault>;
    policy: Required<RouterPolicy>;
    trace: RouterTrace;
    startedAt: number;
    extraContext?: string;
    compileHints?: string;
    /** 是否属于上游 400/422 拒单触发的参数自修复重编译 */
    isUpstreamRepair?: boolean;
}): Promise<PlanResult>;
