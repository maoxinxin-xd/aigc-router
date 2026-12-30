import { validateScenarioInput } from "./validator.js";
import { createVault } from "./vault.js";
/** 从 LLM 文本中稳健提取 JSON 对象（兼容 ```json 代码块或前后夹杂说明文字） */
export function extractJsonObject(text) {
    const trimmed = text.trim();
    const candidates = [trimmed];
    const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence?.[1])
        candidates.unshift(fence[1].trim());
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
        candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
    }
    for (const c of candidates) {
        try {
            const parsed = JSON.parse(c);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                return { ok: true, value: parsed };
            }
        }
        catch {
            // try next candidate
        }
    }
    return { ok: false, error: `LLM 输出不是合法的 JSON 对象（前 160 字：${trimmed.slice(0, 160)}）` };
}
const ROUTE_SYSTEM = `你是 AIGC 能力路由器。你的唯一任务是根据用户意图和已上传素材，从【可用能力目录】中选出最匹配的能力调用地址（address），并可选给出 0–2 个同类型的备选地址（fallbacks）。

严格输出一个 JSON 对象，禁止输出任何多余文字：
{
  "primary": "能力id 或 能力id#场景",
  "fallbacks": ["备选地址1"],
  "reason": "用一句简洁中文说明为什么选这个能力/场景"
}

选择规则：
1. 只能从【可用能力目录】里逐字复制 address，绝不能发明不存在的 id 或场景。
2. 若用户要求“透明背景 / 抠图 / PNG 透明底”，优先选支持 rgba 的场景。
3. 若用户要求“拆图层 / 分层 / PSD / 元素拆解”，优先选支持 layers 的场景。
4. 若用户没传图但想生图/生视频，不要选强依赖首帧图/原图的场景，除非用户明确说要基于某张图编辑。`;
function buildCompileSystem(promptLocked) {
    const promptRule = promptLocked
        ? '1. 占位符规则：资产清单已锁定 `$PROMPT`，必须在提示词字段原样填写 "$PROMPT"，严禁改写或翻译；引用素材时必须直接填 `$IMG_1` / `$VID_1` / `$AUD_1`，严禁编造 example.com 等假 URL。'
        : "1. 提示词与素材规则：请直接把【用户需求】中的画面/操作描述（哪怕很简短，例如“图一图二融合”“把背景换成海边”）作为字符串填入目标提示词字段，绝不要使用任何未提供的占位符；引用已上传素材时必须直接填 `$IMG_1` / `$VID_1` / `$AUD_1`，严禁编造 example.com 等假 URL。";
    return `你是 AIGC 参数编译器。请仔细阅读【能力说明书】，把用户的人话意图与素材准确拼装成严格符合该能力 JSON Schema 的参数对象。

严格输出以下两种 JSON 结构之一（禁止输出任何多余文字）：

情况 1 — 参数齐全、可以执行（优先选择）：
{
  "status": "ready",
  "input": { ... 严格符合该能力入参 Schema 的字段 ... },
  "summary": "一句简洁中文摘要，说明最终拼出的核心参数（画幅/尺寸/模型场景/特殊开关等）"
}

情况 2 — 确实缺少该场景硬性必填的素材（例如图生图/抠图/分层但用户一张图都没传）或用户指定的硬参数违反模型限制无法自行替代：
{
  "status": "need_input",
  "summary": "一句中文说明缺少什么",
  "missing": [
    { "fieldHint": "image", "question": "请上传一张需要处理的参考图片", "kind": "image" }
  ]
}

铁律：
${promptRule}
2. 不要因为用户的描述简短（例如“图一图二融合”“换成动漫风”）就返回 need_input——只要必填素材已齐，就直接用用户的描述填进提示词字段并返回 status="ready"。
3. 严禁传入系统已 fixed 或 omit 的字段，严禁传入 Schema 未声明的字段。
4. 未被用户提及的可选参数直接省略（让厂商走默认值），不要胡乱猜测；用户明确要求的条件（如不要水印、指定比例/分辨率/自定义像素、特定图层数等）务必准确映射。
5. 特别注意不同厂商的尺寸格式（如 "2K"、"2048x2048"、"1280*720"、"auto"）和像素面积限制。`;
}
export async function runPlan(opts) {
    const startedAt = Date.now();
    const { catalog, request, policy } = opts;
    const llm = request.llm ?? opts.llm;
    const signal = request.signal;
    const mergedRouteHints = [opts.routeHints, request.routeHints].filter(Boolean).join("\n").trim();
    const mergedCompileHints = [opts.compileHints, request.compileHints].filter(Boolean).join("\n").trim();
    const lockPrompt = request.allowPromptRewrite === true ? false : policy.lockPromptByDefault;
    const vault = createVault({ prompt: request.prompt, lockPrompt, assets: request.assets });
    const trace = {
        totalDurationMs: 0,
        vaultSummary: {
            promptLocked: vault.promptLocked,
            assets: vault.assets.map((a) => ({ ref: a.ref, kind: a.kind, ...(a.roleHint ? { roleHint: a.roleHint } : {}) })),
        },
        compileAttempts: [],
        executionAttempts: [],
    };
    const emit = request.onEvent;
    emit?.({ type: "vault", promptLocked: trace.vaultSummary.promptLocked, assets: trace.vaultSummary.assets });
    if (catalog.defs.length === 0) {
        trace.totalDurationMs = Date.now() - startedAt;
        return { status: "failed", message: "当前没有可用的已注册能力", issues: ["能力目录为空"], trace };
    }
    // ───────── Step 1: Route（可选跳过） ─────────
    const targetResolution = catalog.defaultAddressFor(request.target);
    if (request.target && !targetResolution.exact && !targetResolution.scopeCapabilityId) {
        trace.totalDurationMs = Date.now() - startedAt;
        return {
            status: "failed",
            address: request.target,
            message: `指定的目标能力 "${request.target}" 未注册或不可用`,
            issues: [`可用地址：${catalog.allAddresses().join(", ")}`],
            trace,
        };
    }
    let primaryAddress = targetResolution.exact;
    let fallbacks = [];
    if (primaryAddress) {
        trace.route = {
            skipped: true,
            reason: `已指定 ${primaryAddress}，跳过路由`,
            primary: primaryAddress,
            fallbacks: [],
            durationMs: 0,
        };
        emit?.({ type: "route_done", step: trace.route });
    }
    else {
        if (signal?.aborted) {
            trace.totalDurationMs = Date.now() - startedAt;
            return { status: "failed", message: "请求已取消（Aborted）", issues: ["Aborted"], trace };
        }
        const tRoute = Date.now();
        emit?.({ type: "route_start", scope: targetResolution.scopeCapabilityId });
        const filteredDefs = !targetResolution.scopeCapabilityId && opts.prefilter
            ? opts.prefilter(request, catalog.defs)
            : undefined;
        const candidateDefs = filteredDefs && filteredDefs.length > 0 ? filteredDefs : catalog.defs;
        const toc = catalog.buildTocPrompt(targetResolution.scopeCapabilityId, candidateDefs);
        const routeSystem = mergedRouteHints ? `${ROUTE_SYSTEM}\n\n## 业务方路由偏好\n${mergedRouteHints}` : ROUTE_SYSTEM;
        const routeUser = [
            `## 用户意图\n${request.intent}`,
            `\n## 资产与提示词信息\n${vault.describeForLlm()}`,
            `\n## 可用能力目录\n${toc}`,
        ].join("\n");
        let routeRes;
        try {
            routeRes = await llm.complete({
                system: routeSystem,
                messages: [{ role: "user", content: routeUser }],
                jsonMode: true,
                signal,
            });
        }
        catch (e) {
            trace.totalDurationMs = Date.now() - startedAt;
            if (signal?.aborted) {
                return {
                    status: "failed",
                    message: "请求已取消（Aborted）",
                    issues: ["Aborted"],
                    trace,
                };
            }
            return {
                status: "failed",
                message: `路由阶段调用 LLM 失败：${e instanceof Error ? e.message : String(e)}`,
                issues: [e instanceof Error ? e.message : String(e)],
                trace,
            };
        }
        const parsed = extractJsonObject(routeRes.text);
        const candidatePrimary = parsed.ok && typeof parsed.value.primary === "string" ? parsed.value.primary.trim() : "";
        const resolvedPrimary = candidatePrimary ? catalog.resolve(candidatePrimary) : undefined;
        if (!resolvedPrimary) {
            const allowed = targetResolution.scopeCapabilityId
                ? catalog.allAddresses().filter((a) => a.startsWith(`${targetResolution.scopeCapabilityId}#`) || a === targetResolution.scopeCapabilityId)
                : catalog.allAddresses();
            trace.route = {
                skipped: false,
                reason: `LLM 返回了无效地址 "${candidatePrimary}"`,
                primary: candidatePrimary,
                fallbacks: [],
                durationMs: Date.now() - tRoute,
                usage: routeRes.usage,
            };
            trace.totalDurationMs = Date.now() - startedAt;
            return {
                status: "failed",
                message: `路由阶段未选出合法能力地址（返回："${candidatePrimary}"）`,
                issues: [`合法地址列表：${allowed.join(", ")}`],
                trace,
            };
        }
        primaryAddress = resolvedPrimary.canonicalAddress;
        const rawFallbacks = parsed.ok && Array.isArray(parsed.value.fallbacks) ? parsed.value.fallbacks : [];
        fallbacks = rawFallbacks
            .filter((f) => typeof f === "string")
            .map((f) => catalog.resolve(f.trim())?.canonicalAddress)
            .filter((f) => Boolean(f && f !== primaryAddress));
        trace.route = {
            skipped: false,
            reason: parsed.ok && typeof parsed.value.reason === "string" ? parsed.value.reason : "由 AI 自动选择",
            primary: primaryAddress,
            fallbacks,
            durationMs: Date.now() - tRoute,
            usage: routeRes.usage,
        };
        emit?.({ type: "route_done", step: trace.route });
    }
    // ───────── Step 2: Compile & Repair ─────────
    return compileForAddress({
        catalog,
        llm,
        address: primaryAddress,
        fallbacks,
        request,
        vault,
        policy,
        trace,
        startedAt,
        compileHints: mergedCompileHints || undefined,
    });
}
export async function compileForAddress(opts) {
    const { catalog, llm, address, fallbacks, request, vault, policy, trace, startedAt, extraContext, compileHints, isUpstreamRepair } = opts;
    const resolved = catalog.resolve(address);
    if (!resolved) {
        trace.totalDurationMs = Date.now() - startedAt;
        return { status: "failed", address, message: `未知能力地址 "${address}"`, issues: ["能力未注册"], trace };
    }
    const manual = catalog.buildManualPrompt(resolved.canonicalAddress);
    const initialUser = [
        manual,
        `\n---\n## 用户需求\n${request.intent}`,
        `\n## 资产与提示词保险箱\n${vault.describeForLlm()}`,
        extraContext ? `\n## 额外上下文\n${extraContext}` : "",
    ]
        .filter(Boolean)
        .join("\n");
    const messages = [{ role: "user", content: initialUser }];
    const maxAttempts = Math.max(1, 1 + policy.maxRepairAttempts);
    let lastIssues = [];
    const baseCompileSystem = buildCompileSystem(vault.promptLocked);
    const compileSystem = compileHints ? `${baseCompileSystem}\n\n## 业务方拼参偏好\n${compileHints}` : baseCompileSystem;
    const emit = request.onEvent;
    const signal = request.signal;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (signal?.aborted) {
            trace.totalDurationMs = Date.now() - startedAt;
            return { status: "failed", address: resolved.canonicalAddress, message: "请求已取消（Aborted）", issues: ["Aborted"], trace };
        }
        const t0 = Date.now();
        emit?.({ type: "compile_start", attempt, address: resolved.canonicalAddress, isRepair: attempt > 1 || Boolean(isUpstreamRepair) });
        let res;
        try {
            res = await llm.complete({
                system: compileSystem,
                messages,
                jsonMode: true,
                signal,
            });
        }
        catch (e) {
            trace.totalDurationMs = Date.now() - startedAt;
            if (signal?.aborted) {
                return { status: "failed", address: resolved.canonicalAddress, message: "请求已取消（Aborted）", issues: ["Aborted"], trace };
            }
            const msg = e instanceof Error ? e.message : String(e);
            trace.compileAttempts.push({
                attempt,
                address: resolved.canonicalAddress,
                status: "invalid_json",
                issues: [msg],
                durationMs: Date.now() - t0,
            });
            return { status: "failed", address: resolved.canonicalAddress, message: `拼参阶段调用 LLM 失败：${msg}`, issues: [msg], trace };
        }
        messages.push({ role: "assistant", content: res.text });
        const parsed = extractJsonObject(res.text);
        if (!parsed.ok) {
            lastIssues = [parsed.error];
            const step = {
                attempt,
                address: resolved.canonicalAddress,
                status: "invalid_json",
                issues: lastIssues,
                durationMs: Date.now() - t0,
                usage: res.usage,
            };
            trace.compileAttempts.push(step);
            emit?.({ type: "compile_attempt", step });
            messages.push({ role: "user", content: `你的回复无法解析为 JSON 对象：${parsed.error}。请严格只输出合法 JSON 对象。` });
            continue;
        }
        const body = parsed.value;
        if (body.status === "need_input") {
            const missing = Array.isArray(body.missing)
                ? body.missing
                : [{ fieldHint: "input", question: String(body.summary ?? "请补充必要信息"), kind: "text" }];
            const summary = typeof body.summary === "string" ? body.summary : "需要用户补充信息";
            const step = {
                attempt,
                address: resolved.canonicalAddress,
                status: "need_input",
                durationMs: Date.now() - t0,
                usage: res.usage,
            };
            trace.compileAttempts.push(step);
            emit?.({ type: "compile_attempt", step, summary });
            trace.totalDurationMs = Date.now() - startedAt;
            return { status: "need_input", address: resolved.canonicalAddress, missing, summary, trace };
        }
        const rawInput = body.input;
        const summary = typeof body.summary === "string" ? body.summary : `已为 ${resolved.canonicalAddress} 生成参数`;
        // 1) Vault 占位符安全还原
        const hydrated = vault.hydrate(rawInput);
        if (!hydrated.ok) {
            lastIssues = hydrated.issues;
            const step = {
                attempt,
                address: resolved.canonicalAddress,
                rawPlaceholderInput: rawInput && typeof rawInput === "object" ? rawInput : undefined,
                status: "validation_failed",
                issues: lastIssues,
                durationMs: Date.now() - t0,
                usage: res.usage,
            };
            trace.compileAttempts.push(step);
            emit?.({ type: "compile_attempt", step });
            messages.push({
                role: "user",
                content: `占位符检查未通过，请修正后重新输出完整 JSON：\n- ${lastIssues.join("\n- ")}`,
            });
            continue;
        }
        // 2) async-exec 零副作用强校验
        const checked = validateScenarioInput(resolved.def, resolved.scenario, hydrated.value);
        if (!checked.ok) {
            lastIssues = checked.issues;
            const step = {
                attempt,
                address: resolved.canonicalAddress,
                rawPlaceholderInput: rawInput,
                status: "validation_failed",
                issues: lastIssues,
                durationMs: Date.now() - t0,
                usage: res.usage,
            };
            trace.compileAttempts.push(step);
            emit?.({ type: "compile_attempt", step });
            messages.push({
                role: "user",
                content: `async-exec 本地 Schema 校验失败，请严格按错误修正后重新输出完整 JSON：\n- ${lastIssues.join("\n- ")}`,
            });
            continue;
        }
        const okStep = {
            attempt,
            address: resolved.canonicalAddress,
            rawPlaceholderInput: rawInput,
            status: "ready",
            durationMs: Date.now() - t0,
            usage: res.usage,
        };
        trace.compileAttempts.push(okStep);
        emit?.({ type: "compile_attempt", step: okStep, summary });
        trace.totalDurationMs = Date.now() - startedAt;
        return {
            status: "ready",
            address: resolved.canonicalAddress,
            capabilityId: resolved.def.id,
            scenario: resolved.scenario,
            input: checked.input,
            placeholderInput: (rawInput && typeof rawInput === "object" ? rawInput : {}),
            summary,
            fallbacks,
            trace,
        };
    }
    trace.totalDurationMs = Date.now() - startedAt;
    return {
        status: "failed",
        address: resolved.canonicalAddress,
        message: `经过 ${maxAttempts} 次尝试仍未通过本地校验`,
        issues: lastIssues,
        trace,
    };
}
