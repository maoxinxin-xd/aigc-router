import { isTerminal, } from "@miragari/async-exec/core";
import { CapabilityCatalog } from "./catalog.js";
import { compileForAddress, runPlan } from "./planner.js";
import { buildUiCards } from "./ui-cards.js";
import { parseAddress, validateScenarioInput } from "./validator.js";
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
const DEFAULT_POLICY = {
    maxRepairAttempts: 2,
    maxUpstreamRepairAttempts: 2,
    maxFallbacks: 1,
    lockPromptByDefault: true,
    fallbackableRules: DEFAULT_FALLBACKABLE_RULES,
    defaultWaitTimeoutMs: 180_000,
};
function resolveWaitTimeoutMs(explicitTimeoutMs, def, fallbackDefaultMs) {
    if (typeof explicitTimeoutMs === "number" && Number.isFinite(explicitTimeoutMs) && explicitTimeoutMs > 0) {
        return explicitTimeoutMs;
    }
    const capDeadline = def?.policy?.deadlineMs;
    if (typeof capDeadline === "number" && Number.isFinite(capDeadline) && capDeadline > 0) {
        return capDeadline;
    }
    return fallbackDefaultMs;
}
/**
 * 判断一次失败是否属于「上游明确参数拒单（0 扣费安全）」、适合把原样报错回灌给拼参 LLM 自修重提：
 * - 硬红线：仅当 `acceptedByUpstream === false` 时允许（上游已接单或 unknown 绝对禁止）；
 * - 若带 HTTP 状态码，仅限 400 / 422（不把 401/402/403/404/429/5xx 当参数错误）；
 * - 若未带 HTTP 状态码（自定义 Driver），仅限 VALIDATION / UPSTREAM_REJECTED / fix_input。
 */
function canSafeUpstreamRepair(err) {
    if (!err || err.acceptedByUpstream !== false)
        return false;
    if (err.httpStatus !== undefined) {
        return err.httpStatus === 400 || err.httpStatus === 422;
    }
    return err.code === "VALIDATION" || err.code === "UPSTREAM_REJECTED" || err.nextAction === "fix_input";
}
function buildUpstreamRepairContext(address, attemptIndex, maxAttempts, history) {
    const rounds = history
        .map((h, idx) => `### 第 ${idx + 1} 次提交失败\n- 已提交参数：\n\`\`\`json\n${JSON.stringify(h.input, null, 2)}\n\`\`\`\n- 上游原样报错：${h.error}`)
        .join("\n\n");
    return [
        `上游参数校验拒单自修复（第 ${attemptIndex}/${maxAttempts} 次，能力：${address}；上游明确未接单未扣费）：`,
        rounds,
        "",
        "修复要求：",
        "1. 请仔细阅读上面「上游原样报错」的字面提示，针对性修正导致拒单的参数字段（例如补齐必需的联动字段 width/height、调整枚举值/分辨率/比例、或删去冲突参数）。",
        "2. 严格遵守能力说明书的 JSON Schema，严禁编造 Schema 中不存在的字段。",
        "3. 保持用户核心创作意图与保险箱占位符（如 $PROMPT / $IMG_1）完整不变。",
    ].join("\n");
}
/**
 * 判断一次失败是否明确未扣费、可安全切换备选能力：
 * - 硬红线：上游已接单（true）或结果不明（"unknown"）绝对禁止切换；
 * - 命中 fallbackableRules 白名单，或上游明确未接单（acceptedByUpstream === false）且非用户入参错误（fix_input）时允许切换。
 */
function canSafeFallback(err, fallbackRules) {
    if (!err)
        return false;
    if (err.acceptedByUpstream === true || err.acceptedByUpstream === "unknown")
        return false;
    if (err.rule && fallbackRules.has(err.rule))
        return true;
    if (err.acceptedByUpstream === false && err.nextAction !== "fix_input")
        return true;
    return false;
}
async function waitTaskWithObservability(opts) {
    const { executor, taskId, address, timeoutMs, signal, onEvent } = opts;
    let lastProgress;
    let lastStatus;
    const onUpdate = (t) => {
        if (t.id !== taskId)
            return;
        if (t.progress !== lastProgress || t.status !== lastStatus) {
            lastProgress = t.progress;
            lastStatus = t.status;
            onEvent?.({
                type: "execute_progress",
                address,
                taskId,
                status: t.status,
                ...(t.progress !== undefined ? { progress: t.progress } : {}),
            });
        }
    };
    if (onEvent && typeof executor.on === "function") {
        executor.on("update", onUpdate);
    }
    const onAbort = () => {
        if (typeof executor.cancel === "function") {
            void executor.cancel(taskId).catch(() => { });
        }
    };
    if (signal) {
        if (signal.aborted)
            onAbort();
        else
            signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
        return await executor.wait(taskId, { timeoutMs });
    }
    finally {
        if (onEvent && typeof executor.off === "function") {
            executor.off("update", onUpdate);
        }
        if (signal) {
            signal.removeEventListener("abort", onAbort);
        }
    }
}
function buildSubmitOptions(executionScope, clientRequestId) {
    if (executionScope === undefined && clientRequestId === undefined)
        return undefined;
    return {
        ...(executionScope !== undefined ? { scope: executionScope } : {}),
        ...(clientRequestId !== undefined ? { clientRequestId } : {}),
    };
}
export function createRouter(opts) {
    const catalog = new CapabilityCatalog(opts.capabilities, {
        enabledCapabilityIds: opts.enabledCapabilityIds,
        includeExperimental: opts.includeExperimental,
        includeTags: opts.includeTags,
        excludeTags: opts.excludeTags,
    });
    const dispatchMode = opts.dispatchMode ?? "submit";
    const policy = {
        ...DEFAULT_POLICY,
        ...(opts.policy ?? {}),
        fallbackableRules: opts.policy?.fallbackableRules ?? DEFAULT_FALLBACKABLE_RULES,
    };
    const fallbackRules = new Set(policy.fallbackableRules);
    const catalogFor = (request) => request.enabledCapabilityIds !== undefined ? catalog.narrow(request.enabledCapabilityIds) : catalog;
    const emitLlmUsage = (trace, fromCompileIndex, includeRoute, executionScope) => {
        if (!opts.onLlmUsage)
            return;
        if (includeRoute && trace.route && !trace.route.skipped && trace.route.usage) {
            try {
                opts.onLlmUsage({
                    stage: "route",
                    usage: trace.route.usage,
                    durationMs: trace.route.durationMs,
                    address: trace.route.primary,
                    ...(executionScope ? { executionScope } : {}),
                });
            }
            catch {
                // 忽略用量回调异常
            }
        }
        for (let i = fromCompileIndex; i < trace.compileAttempts.length; i++) {
            const attempt = trace.compileAttempts[i];
            if (!attempt?.usage)
                continue;
            try {
                opts.onLlmUsage({
                    stage: attempt.attempt > 1 ? "repair" : "compile",
                    usage: attempt.usage,
                    durationMs: attempt.durationMs,
                    address: attempt.address,
                    ...(executionScope ? { executionScope } : {}),
                });
            }
            catch {
                // 忽略用量回调异常
            }
        }
    };
    const runBeforeDispatch = async (args) => {
        if (!opts.beforeDispatch) {
            return {
                ok: true,
                input: args.input,
                executionScope: args.executionScope,
                clientRequestId: args.clientRequestId,
            };
        }
        const { id: capabilityId, scenario } = parseAddress(args.address);
        const decision = await opts.beforeDispatch({
            address: args.address,
            capabilityId,
            ...(scenario !== undefined ? { scenario } : {}),
            input: args.input,
            ...(args.executionScope ? { executionScope: { ...args.executionScope } } : {}),
            ...(args.clientRequestId !== undefined ? { clientRequestId: args.clientRequestId } : {}),
            isReplay: args.isReplay,
            fallbackIndex: args.fallbackIndex,
            ...(args.request ? { request: args.request } : {}),
        });
        if (!decision) {
            return {
                ok: true,
                input: args.input,
                executionScope: args.executionScope,
                clientRequestId: args.clientRequestId,
            };
        }
        if (decision.abort) {
            return { ok: false, error: decision.abort };
        }
        const nextScope = decision.executionScope
            ? { ...(args.executionScope ?? {}), ...decision.executionScope }
            : args.executionScope;
        return {
            ok: true,
            input: decision.input ?? args.input,
            executionScope: nextScope,
            clientRequestId: decision.clientRequestId ?? args.clientRequestId,
        };
    };
    return {
        catalog,
        uiCards() {
            return buildUiCards(catalog.defs);
        },
        async plan(request) {
            const plan = await runPlan({
                catalog: catalogFor(request),
                llm: request.llm ?? opts.llm,
                request,
                policy,
                routeHints: opts.routeHints,
                compileHints: opts.compileHints,
                prefilter: opts.prefilter,
            });
            emitLlmUsage(plan.trace, 0, true, request.executionScope);
            return plan;
        },
        async dispatch(request) {
            const startedAt = Date.now();
            const activeCatalog = catalogFor(request);
            const plan = await runPlan({
                catalog: activeCatalog,
                llm: request.llm ?? opts.llm,
                request,
                policy,
                routeHints: opts.routeHints,
                compileHints: opts.compileHints,
                prefilter: opts.prefilter,
            });
            emitLlmUsage(plan.trace, 0, true, request.executionScope);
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
            const pre = await runBeforeDispatch({
                address: plan.address,
                input: plan.input,
                executionScope: request.executionScope,
                clientRequestId: request.clientRequestId,
                isReplay: false,
                fallbackIndex: 0,
                request,
            });
            if (!pre.ok) {
                plan.trace.totalDurationMs = Date.now() - startedAt;
                return {
                    status: "failed",
                    plan,
                    address: plan.address,
                    input: plan.input,
                    summary: plan.summary,
                    error: pre.error,
                    trace: plan.trace,
                };
            }
            const submitOpts = buildSubmitOptions(pre.executionScope, pre.clientRequestId);
            request.onEvent?.({ type: "execute_start", address: plan.address });
            let taskId;
            let task;
            if (dispatchMode === "submitNow" && typeof opts.executor.submitNow === "function") {
                task = submitOpts
                    ? await opts.executor.submitNow(plan.address, pre.input, submitOpts)
                    : await opts.executor.submitNow(plan.address, pre.input);
                taskId = task.id;
            }
            else {
                const res = submitOpts
                    ? await opts.executor.submit(plan.address, pre.input, submitOpts)
                    : await opts.executor.submit(plan.address, pre.input);
                taskId = res.taskId;
            }
            request.onEvent?.({ type: "execute_submitted", address: plan.address, taskId });
            plan.trace.totalDurationMs = Date.now() - startedAt;
            return {
                status: "submitted",
                plan,
                address: plan.address,
                input: pre.input,
                summary: plan.summary,
                taskId,
                ...(task ? { task } : {}),
                trace: plan.trace,
            };
        },
        async dispatchReplay(address, input, replayOpts) {
            const startedAt = Date.now();
            const trace = {
                totalDurationMs: 0,
                vaultSummary: { promptLocked: false, assets: [] },
                compileAttempts: [],
                executionAttempts: [],
            };
            if (!opts.executor) {
                trace.totalDurationMs = Date.now() - startedAt;
                return {
                    status: "failed",
                    address,
                    input,
                    error: { code: "NO_EXECUTOR", message: "未配置 async-exec executor，无法执行 dispatchReplay" },
                    trace,
                };
            }
            const pre = await runBeforeDispatch({
                address,
                input,
                executionScope: replayOpts?.executionScope,
                clientRequestId: replayOpts?.clientRequestId,
                isReplay: true,
                fallbackIndex: 0,
            });
            if (!pre.ok) {
                trace.totalDurationMs = Date.now() - startedAt;
                return {
                    status: "failed",
                    address,
                    input,
                    error: pre.error,
                    trace,
                };
            }
            const resolved = catalog.resolve(address);
            if (resolved) {
                const check = validateScenarioInput(resolved.def, resolved.scenario, pre.input);
                if (!check.ok) {
                    trace.totalDurationMs = Date.now() - startedAt;
                    return {
                        status: "failed",
                        address,
                        input: pre.input,
                        error: {
                            code: "VALIDATION_FAILED",
                            message: `参数校验失败: ${check.issues.join("; ")}`,
                            issues: check.issues,
                        },
                        trace,
                    };
                }
            }
            const submitOpts = buildSubmitOptions(pre.executionScope, pre.clientRequestId);
            replayOpts?.onEvent?.({ type: "execute_start", address, isReplay: true });
            let taskId;
            let task;
            if (dispatchMode === "submitNow" && typeof opts.executor.submitNow === "function") {
                task = submitOpts
                    ? await opts.executor.submitNow(address, pre.input, submitOpts)
                    : await opts.executor.submitNow(address, pre.input);
                taskId = task.id;
            }
            else {
                const res = submitOpts
                    ? await opts.executor.submit(address, pre.input, submitOpts)
                    : await opts.executor.submit(address, pre.input);
                taskId = res.taskId;
            }
            replayOpts?.onEvent?.({ type: "execute_submitted", address, taskId, isReplay: true });
            trace.totalDurationMs = Date.now() - startedAt;
            return {
                status: "submitted",
                address,
                input: pre.input,
                taskId,
                ...(task ? { task } : {}),
                trace,
            };
        },
        async pollTask(taskId, pollOpts) {
            if (!opts.executor)
                return undefined;
            if (typeof opts.executor.pollOnce === "function") {
                return pollOpts ? await opts.executor.pollOnce(taskId, pollOpts) : await opts.executor.pollOnce(taskId);
            }
            if (typeof opts.executor.get === "function") {
                return await opts.executor.get(taskId);
            }
            return undefined;
        },
        async cancelTask(taskId) {
            if (!opts.executor || typeof opts.executor.cancel !== "function")
                return undefined;
            return await opts.executor.cancel(taskId);
        },
        async replay(address, input, replayOpts) {
            const startedAt = Date.now();
            const trace = {
                totalDurationMs: 0,
                vaultSummary: { promptLocked: false, assets: [] },
                compileAttempts: [],
                executionAttempts: [],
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
            const def = catalog.resolve(address)?.def;
            const waitTimeoutMs = resolveWaitTimeoutMs(replayOpts?.waitTimeoutMs, def, policy.defaultWaitTimeoutMs);
            const pre = await runBeforeDispatch({
                address,
                input,
                executionScope: replayOpts?.executionScope,
                clientRequestId: replayOpts?.clientRequestId,
                isReplay: true,
                fallbackIndex: 0,
            });
            if (!pre.ok) {
                trace.totalDurationMs = Date.now() - startedAt;
                return {
                    status: "failed",
                    address,
                    input,
                    error: pre.error,
                    trace,
                };
            }
            const submitOpts = buildSubmitOptions(pre.executionScope, pre.clientRequestId);
            const tExec = Date.now();
            replayOpts?.onEvent?.({ type: "execute_start", address, isReplay: true });
            let taskId;
            let immediateTask;
            if (dispatchMode === "submitNow" && typeof opts.executor.submitNow === "function") {
                immediateTask = submitOpts
                    ? await opts.executor.submitNow(address, pre.input, submitOpts)
                    : await opts.executor.submitNow(address, pre.input);
                taskId = immediateTask.id;
            }
            else {
                const res = submitOpts
                    ? await opts.executor.submit(address, pre.input, submitOpts)
                    : await opts.executor.submit(address, pre.input);
                taskId = res.taskId;
            }
            replayOpts?.onEvent?.({ type: "execute_submitted", address, taskId, isReplay: true });
            const task = immediateTask && isTerminal(immediateTask.status)
                ? immediateTask
                : await waitTaskWithObservability({
                    executor: opts.executor,
                    taskId,
                    address,
                    timeoutMs: waitTimeoutMs,
                    signal: replayOpts?.signal,
                    onEvent: replayOpts?.onEvent,
                });
            const status = task?.status === "succeeded" ? "succeeded" : task?.status === "unknown" ? "unknown" : "failed";
            const step = {
                address,
                taskId,
                status,
                ...(task?.error ? { error: task.error } : {}),
                durationMs: Date.now() - tExec,
            };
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
        async run(request) {
            const startedAt = Date.now();
            const activeCatalog = catalogFor(request);
            const plan = await runPlan({
                catalog: activeCatalog,
                llm: request.llm ?? opts.llm,
                request,
                policy,
                routeHints: opts.routeHints,
                compileHints: opts.compileHints,
                prefilter: opts.prefilter,
            });
            emitLlmUsage(plan.trace, 0, true, request.executionScope);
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
            const llm = request.llm ?? opts.llm;
            const lockPrompt = request.allowPromptRewrite === true ? false : policy.lockPromptByDefault;
            const vault = createVault({ prompt: request.prompt, lockPrompt, assets: request.assets });
            let currentPlan = plan;
            const tried = new Set([currentPlan.address]);
            const fallbackQueue = [...currentPlan.fallbacks];
            let fallbackUsed = 0;
            let upstreamRepairUsed = 0;
            let upstreamRepairHistory = [];
            while (true) {
                const currentDef = activeCatalog.resolve(currentPlan.address)?.def;
                const waitTimeoutMs = resolveWaitTimeoutMs(request.waitTimeoutMs, currentDef, policy.defaultWaitTimeoutMs);
                const attemptClientReqId = request.clientRequestId !== undefined
                    ? fallbackUsed === 0 && upstreamRepairUsed === 0
                        ? request.clientRequestId
                        : `${request.clientRequestId}${fallbackUsed > 0 ? `:fb${fallbackUsed}` : ""}${upstreamRepairUsed > 0 ? `:ur${upstreamRepairUsed}` : ""}`
                    : undefined;
                const pre = await runBeforeDispatch({
                    address: currentPlan.address,
                    input: currentPlan.input,
                    executionScope: request.executionScope,
                    clientRequestId: attemptClientReqId,
                    isReplay: false,
                    fallbackIndex: fallbackUsed,
                    request,
                });
                if (!pre.ok) {
                    plan.trace.totalDurationMs = Date.now() - startedAt;
                    return {
                        status: "failed",
                        plan: currentPlan,
                        address: currentPlan.address,
                        input: currentPlan.input,
                        summary: currentPlan.summary,
                        error: pre.error,
                        trace: plan.trace,
                    };
                }
                const submitOpts = buildSubmitOptions(pre.executionScope, pre.clientRequestId);
                const tExec = Date.now();
                request.onEvent?.({ type: "execute_start", address: currentPlan.address });
                let taskId;
                let immediateTask;
                if (dispatchMode === "submitNow" && typeof opts.executor.submitNow === "function") {
                    immediateTask = submitOpts
                        ? await opts.executor.submitNow(currentPlan.address, pre.input, submitOpts)
                        : await opts.executor.submitNow(currentPlan.address, pre.input);
                    taskId = immediateTask.id;
                }
                else {
                    const res = submitOpts
                        ? await opts.executor.submit(currentPlan.address, pre.input, submitOpts)
                        : await opts.executor.submit(currentPlan.address, pre.input);
                    taskId = res.taskId;
                }
                request.onEvent?.({ type: "execute_submitted", address: currentPlan.address, taskId });
                const task = immediateTask && isTerminal(immediateTask.status)
                    ? immediateTask
                    : await waitTaskWithObservability({
                        executor: opts.executor,
                        taskId,
                        address: currentPlan.address,
                        timeoutMs: waitTimeoutMs,
                        signal: request.signal,
                        onEvent: request.onEvent,
                    });
                if (task?.status === "succeeded") {
                    const step = {
                        address: currentPlan.address,
                        taskId,
                        status: "succeeded",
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
                        status: "unknown",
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
                // 优先：上游明确参数拒单（HTTP 400/422 且 acceptedByUpstream === false，0 扣费安全）→ 原样回灌报错让拼参 LLM 原地自修重提
                const canUpstreamRepair = !request.signal?.aborted &&
                    upstreamRepairUsed < policy.maxUpstreamRepairAttempts &&
                    canSafeUpstreamRepair(err);
                if (canUpstreamRepair && err) {
                    const nextRepairIndex = upstreamRepairUsed + 1;
                    const repairReason = `上游参数拒单未扣费 (${err.httpStatus ?? err.code})，第 ${nextRepairIndex}/${policy.maxUpstreamRepairAttempts} 次回灌报错自修`;
                    const failStep = {
                        address: currentPlan.address,
                        taskId,
                        status: "failed",
                        error: err,
                        upstreamRepairTriggered: true,
                        upstreamRepairReason: repairReason,
                        durationMs: Date.now() - tExec,
                    };
                    plan.trace.executionAttempts.push(failStep);
                    request.onEvent?.({ type: "execute_done", step: failStep });
                    upstreamRepairUsed = nextRepairIndex;
                    upstreamRepairHistory.push({
                        input: currentPlan.placeholderInput,
                        error: err.hint ? `${err.message}（提示：${err.hint}）` : err.message,
                    });
                    const beforeCompileLen = plan.trace.compileAttempts.length;
                    const repairedPlan = await compileForAddress({
                        catalog: activeCatalog,
                        llm,
                        address: currentPlan.address,
                        fallbacks: currentPlan.fallbacks,
                        request,
                        vault,
                        policy,
                        trace: plan.trace,
                        startedAt,
                        compileHints: [opts.compileHints, request.compileHints].filter(Boolean).join("\n").trim() || undefined,
                        extraContext: buildUpstreamRepairContext(currentPlan.address, upstreamRepairUsed, policy.maxUpstreamRepairAttempts, upstreamRepairHistory),
                        isUpstreamRepair: true,
                    });
                    emitLlmUsage(plan.trace, beforeCompileLen, false, request.executionScope);
                    if (repairedPlan.status === "ready") {
                        currentPlan = repairedPlan;
                        continue;
                    }
                    if (repairedPlan.status === "need_input") {
                        plan.trace.totalDurationMs = Date.now() - startedAt;
                        return {
                            status: "need_input",
                            needInput: repairedPlan,
                            address: repairedPlan.address,
                            summary: repairedPlan.summary,
                            trace: plan.trace,
                        };
                    }
                    plan.trace.totalDurationMs = Date.now() - startedAt;
                    return {
                        status: "failed",
                        plan: currentPlan,
                        address: currentPlan.address,
                        input: currentPlan.input,
                        summary: currentPlan.summary,
                        taskId,
                        task,
                        error: err,
                        trace: plan.trace,
                    };
                }
                const canFallback = !request.signal?.aborted &&
                    allowFallback &&
                    fallbackUsed < policy.maxFallbacks &&
                    canSafeFallback(err, fallbackRules);
                let nextAddress = canFallback ? fallbackQueue.find((addr) => !tried.has(addr)) : undefined;
                if (nextAddress && opts.canFallback) {
                    const permitted = await opts.canFallback({
                        address: currentPlan.address,
                        nextAddress,
                        error: err,
                        fallbackUsed,
                        request,
                    });
                    if (!permitted)
                        nextAddress = undefined;
                }
                const reasonTag = err?.rule ?? err?.code ?? "unknown_error";
                const failStep = {
                    address: currentPlan.address,
                    taskId,
                    status: "failed",
                    error: err,
                    fallbackTriggered: Boolean(nextAddress),
                    ...(nextAddress ? { fallbackReason: `上游未扣费失败 (${reasonTag})，自动切换至 ${nextAddress}` } : {}),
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
                const beforeCompileLen = plan.trace.compileAttempts.length;
                const nextPlan = await compileForAddress({
                    catalog: activeCatalog,
                    llm,
                    address: nextAddress,
                    fallbacks: fallbackQueue.filter((a) => !tried.has(a)),
                    request,
                    vault,
                    policy,
                    trace: plan.trace,
                    startedAt,
                    compileHints: [opts.compileHints, request.compileHints].filter(Boolean).join("\n").trim() || undefined,
                    extraContext: `备选容灾：原能力 ${currentPlan.address} 因 "${reasonTag}" 失败（${err?.message ?? ""}），现在改为使用 ${nextAddress} 完成同样需求。`,
                });
                emitLlmUsage(plan.trace, beforeCompileLen, false, request.executionScope);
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
                upstreamRepairUsed = 0;
                upstreamRepairHistory = [];
            }
        },
    };
}
