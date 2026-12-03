import { CapabilityCatalog } from "./catalog.js";
import { compileForAddress, runPlan } from "./planner.js";
import type {
  PlanResult,
  RouterOptions,
  RouterPolicy,
  RouterRequest,
  RunResult,
  UiCard,
} from "./types.js";
import { buildUiCards } from "./ui-cards.js";
import { createVault } from "./vault.js";

const DEFAULT_FALLBACKABLE_RULES = [
  "rate-limit",
  "quota-exceeded",
  "insufficient-quota",
  "account-overdue",
  "model-not-open",
  "service-unavailable",
  "auth",
];

const DEFAULT_POLICY: Required<RouterPolicy> = {
  maxRepairAttempts: 2,
  maxFallbacks: 1,
  lockPromptByDefault: true,
  fallbackableRules: DEFAULT_FALLBACKABLE_RULES,
  defaultWaitTimeoutMs: 180_000,
};

export interface AigcRouter {
  readonly catalog: CapabilityCatalog;
  /** 生成给前端渲染 Tab/通用控件的轻量卡片（零字段映射） */
  uiCards(): UiCard[];
  /** 只规划与本地强校验（不花厂商费用） */
  plan(request: RouterRequest): Promise<PlanResult>;
  /** 规划 + 执行 + 未扣费失败自动安全 Fallback（unknown 严格熔断） */
  run(request: RouterRequest): Promise<RunResult>;
  /** 零 LLM 成本原样重跑：直接复用之前已校验通过的 (address, input) */
  replay(
    address: string,
    input: Record<string, unknown>,
    opts?: { waitTimeoutMs?: number; onEvent?: RouterRequest["onEvent"] },
  ): Promise<RunResult>;
}

export function createRouter(opts: RouterOptions): AigcRouter {
  const catalog = new CapabilityCatalog(opts.capabilities, opts.enabledCapabilityIds);
  const policy: Required<RouterPolicy> = {
    ...DEFAULT_POLICY,
    ...(opts.policy ?? {}),
    fallbackableRules: opts.policy?.fallbackableRules ?? DEFAULT_FALLBACKABLE_RULES,
  };
  const fallbackRules = new Set(policy.fallbackableRules);

  return {
    catalog,

    uiCards(): UiCard[] {
      return buildUiCards(catalog.defs);
    },

    async plan(request: RouterRequest): Promise<PlanResult> {
      return runPlan({
        catalog,
        llm: request.llm ?? opts.llm,
        request,
        policy,
        routeHints: opts.routeHints,
        compileHints: opts.compileHints,
      });
    },

    async replay(
      address: string,
      input: Record<string, unknown>,
      replayOpts?: { waitTimeoutMs?: number; onEvent?: RouterRequest["onEvent"] },
    ): Promise<RunResult> {
      const startedAt = Date.now();
      const trace = {
        totalDurationMs: 0,
        vaultSummary: { promptLocked: false, assets: [] },
        compileAttempts: [],
        executionAttempts: [] as RunResult["trace"]["executionAttempts"],
      };
      if (!opts.executor) {
        trace.totalDurationMs = Date.now() - startedAt;
        return {
          status: "failed",
          address,
          input,
          error: { code: "NO_EXECUTOR", message: "未配置 async-exec executor，无法执行 replay" },
          trace,
        };
      }
      const tExec = Date.now();
      replayOpts?.onEvent?.({ type: "execute_start", address, isReplay: true });
      const { taskId } = await opts.executor.submit(address, input);
      const task = await opts.executor.wait(taskId, { timeoutMs: replayOpts?.waitTimeoutMs ?? policy.defaultWaitTimeoutMs });
      const status = task?.status === "succeeded" ? "succeeded" : task?.status === "unknown" ? "unknown" : "failed";
      const step = {
        address,
        taskId,
        status,
        ...(task?.error ? { error: task.error } : {}),
        durationMs: Date.now() - tExec,
      } as const;
      trace.executionAttempts.push(step);
      replayOpts?.onEvent?.({ type: "execute_done", step });
      trace.totalDurationMs = Date.now() - startedAt;
      return {
        status,
        address,
        input,
        taskId,
        task,
        ...(task?.error ? { error: task.error } : {}),
        trace,
      };
    },

    async run(request: RouterRequest): Promise<RunResult> {
      const startedAt = Date.now();
      const plan = await runPlan({
        catalog,
        llm: request.llm ?? opts.llm,
        request,
        policy,
        routeHints: opts.routeHints,
        compileHints: opts.compileHints,
      });

      if (plan.status === "need_input") {
        return { status: "need_input", needInput: plan, address: plan.address, summary: plan.summary, trace: plan.trace };
      }
      if (plan.status === "failed") {
        return {
          status: "failed",
          address: plan.address,
          error: { code: "PLAN_FAILED", message: plan.message, issues: plan.issues },
          trace: plan.trace,
        };
      }
      if (!opts.executor) {
        return {
          status: "failed",
          plan,
          address: plan.address,
          input: plan.input,
          summary: plan.summary,
          error: { code: "NO_EXECUTOR", message: "未配置 async-exec executor，请改用 plan() 或传入 executor" },
          trace: plan.trace,
        };
      }

      const allowFallback = request.allowFallback ?? policy.maxFallbacks > 0;
      const waitTimeoutMs = request.waitTimeoutMs ?? policy.defaultWaitTimeoutMs;
      const llm = request.llm ?? opts.llm;
      const lockPrompt = request.allowPromptRewrite === true ? false : policy.lockPromptByDefault;
      const vault = createVault({ prompt: request.prompt, lockPrompt, assets: request.assets });

      let currentPlan = plan;
      const tried = new Set<string>([currentPlan.address]);
      const fallbackQueue = [...currentPlan.fallbacks];
      let fallbackUsed = 0;

      while (true) {
        const tExec = Date.now();
        request.onEvent?.({ type: "execute_start", address: currentPlan.address });
        const { taskId } = await opts.executor.submit(currentPlan.address, currentPlan.input);
        const task = await opts.executor.wait(taskId, { timeoutMs: waitTimeoutMs });

        if (task?.status === "succeeded") {
          const step = {
            address: currentPlan.address,
            taskId,
            status: "succeeded" as const,
            durationMs: Date.now() - tExec,
          };
          plan.trace.executionAttempts.push(step);
          request.onEvent?.({ type: "execute_done", step });
          plan.trace.totalDurationMs = Date.now() - startedAt;
          return {
            status: "succeeded",
            plan: currentPlan,
            address: currentPlan.address,
            input: currentPlan.input,
            summary: currentPlan.summary,
            taskId,
            task,
            trace: plan.trace,
          };
        }

        // 硬红线：unknown 结果不明，可能已扣费，绝对禁止自动重跑或 Fallback！
        if (task?.status === "unknown") {
          const step = {
            address: currentPlan.address,
            taskId,
            status: "unknown" as const,
            error: task.error,
            durationMs: Date.now() - tExec,
          };
          plan.trace.executionAttempts.push(step);
          request.onEvent?.({ type: "execute_done", step });
          plan.trace.totalDurationMs = Date.now() - startedAt;
          return {
            status: "unknown",
            plan: currentPlan,
            address: currentPlan.address,
            input: currentPlan.input,
            summary: currentPlan.summary,
            taskId,
            task,
            error: task.error,
            trace: plan.trace,
          };
        }

        const err = task?.error;
        const canFallback =
          allowFallback &&
          fallbackUsed < policy.maxFallbacks &&
          Boolean(err?.rule && fallbackRules.has(err.rule));

        const nextAddress = canFallback ? fallbackQueue.find((addr) => !tried.has(addr)) : undefined;

        const failStep = {
          address: currentPlan.address,
          taskId,
          status: "failed" as const,
          error: err,
          fallbackTriggered: Boolean(nextAddress),
          ...(nextAddress ? { fallbackReason: `上游未扣费失败 (${err?.rule})，自动切换至 ${nextAddress}` } : {}),
          durationMs: Date.now() - tExec,
        };
        plan.trace.executionAttempts.push(failStep);
        request.onEvent?.({ type: "execute_done", step: failStep });

        if (!nextAddress) {
          plan.trace.totalDurationMs = Date.now() - startedAt;
          return {
            status: "failed",
            plan: currentPlan,
            address: currentPlan.address,
            input: currentPlan.input,
            summary: currentPlan.summary,
            taskId,
            task,
            error: err ?? { code: "EXECUTION_FAILED", message: "任务执行失败" },
            trace: plan.trace,
          };
        }

        tried.add(nextAddress);
        fallbackUsed += 1;

        const nextPlan = await compileForAddress({
          catalog,
          llm,
          address: nextAddress,
          fallbacks: fallbackQueue.filter((a) => !tried.has(a)),
          request,
          vault,
          policy,
          trace: plan.trace,
          startedAt,
          compileHints: [opts.compileHints, request.compileHints].filter(Boolean).join("\n").trim() || undefined,
          extraContext: `备选容灾：原能力 ${currentPlan.address} 因 "${err?.rule ?? err?.code}" 失败（${err?.message ?? ""}），现在改为使用 ${nextAddress} 完成同样需求。`,
        });

        if (nextPlan.status !== "ready") {
          plan.trace.totalDurationMs = Date.now() - startedAt;
          return {
            status: "failed",
            address: nextAddress,
            error: {
              code: "FALLBACK_PLAN_FAILED",
              message: nextPlan.status === "failed" ? nextPlan.message : nextPlan.summary,
            },
            trace: plan.trace,
          };
        }

        currentPlan = nextPlan;
      }
    },
  };
}
