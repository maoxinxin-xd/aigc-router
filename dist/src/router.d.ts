import { type PollOnceOptions, type Task } from "@miragari/async-exec/core";
import { CapabilityCatalog } from "./catalog.js";
import type { DispatchResult, PlanResult, ReplayOptions, RouterOptions, RouterRequest, RunResult, UiCard } from "./types.js";
export interface AigcRouter {
    readonly catalog: CapabilityCatalog;
    /** 生成给前端渲染 Tab/通用控件的轻量卡片（零字段映射） */
    uiCards(): UiCard[];
    /** 只规划与本地强校验（不花厂商费用） */
    plan(request: RouterRequest): Promise<PlanResult>;
    /** 规划并仅提交至 async-exec（立刻返回 taskId，不阻塞等待终态，适合长任务/异步工作流/无状态网关） */
    dispatch(request: RouterRequest): Promise<DispatchResult>;
    /** 零 LLM 成本非阻塞提交：本地校验后直接将 (address, input) 提交至 async-exec 并立即返回（适合无状态 pinned 节点/模板重放） */
    dispatchReplay(address: string, input: Record<string, unknown>, opts?: ReplayOptions): Promise<DispatchResult>;
    /** 无状态按需懒轮询单次推进（优先调用 executor.pollOnce，未实现时降级 executor.get） */
    pollTask(taskId: string, opts?: PollOnceOptions): Promise<Task | undefined>;
    /** 取消在途的 async-exec 任务（若底层 executor 支持 cancel） */
    cancelTask(taskId: string): Promise<unknown>;
    /** 规划 + 执行 + 未扣费失败自动安全 Fallback（unknown 严格熔断） */
    run(request: RouterRequest): Promise<RunResult>;
    /** 零 LLM 成本原样重跑：直接复用之前已校验通过的 (address, input) */
    replay(address: string, input: Record<string, unknown>, opts?: ReplayOptions): Promise<RunResult>;
}
export declare function createRouter(opts: RouterOptions): AigcRouter;
