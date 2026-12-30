# 更新日志 / Changelog

格式参考 [Keep a Changelog](https://keepachangelog.com/)，版本号遵循 [SemVer](https://semver.org/)（0.x 阶段次版本号可能包含不兼容变更）。

## [0.6.0] — 2026-12-09

### 新增 / Added

- 上游明确拒绝请求的参数错误（含 HTTP 400 / 422）可回传给 LLM 修正参数后重提。`maxUpstreamRepairAttempts` 控制重试次数，执行轨迹记录修复原因。
- Feed upstream parameter errors, including HTTP 400 / 422, back to the LLM for repair and resubmission when the upstream explicitly rejected the request. `maxUpstreamRepairAttempts` sets the retry limit, and the execution trace records the reason.

### 修复 / Fixed

- 拼参时的请求取消返回取消状态。
- Report cancellation during parameter compilation as an aborted request.

## [0.5.0] — 2026-12-07

### 新增 / Added

- **调度与计费控制钩子（`RouterOptions`）**：
  - 新增 `beforeDispatch`：在 `dispatch()`、`dispatchReplay()`、`replay()` 以及 `run()`（含每次 Fallback 尝试）提交至执行器之前调用；支持注入/覆写 `executionScope`（例如按能力与租户动态绑定上游渠道 `channelId`）、覆写 `clientRequestId` 或拦截拒绝执行（`abort`）。
  - 新增 `canFallback`：严格在内置防双扣硬红线（`acceptedByUpstream !== true && acceptedByUpstream !== "unknown"`）通过之后调用，允许网关按熔断器、租户策略或预算决定是否放行跨能力 Fallback，绝无法绕过防双扣保护。
  - 新增 `onLlmUsage`：在 `route` / `compile` / `repair` 阶段每次 LLM 调用结束后上报模型名、token 用量与耗时（异常自动隔离），便于精准核算路由层成本。
  - 导出对应类型 `BeforeDispatchContext`、`BeforeDispatchDecision`、`CanFallbackContext`、`RouterLlmUsageEvent`。

## [0.4.0] — 2026-12-07

### 新增 / Added

- **零 LLM 无状态非阻塞重放与任务控制**：
  - `AigcRouter` 新增 `dispatchReplay(address, input, opts?)`：零 LLM 成本，经本地 Schema 校验后按 `dispatchMode`（`"submitNow"` 优先）非阻塞提交至 `async-exec`，直接返回 `{ status: "submitted", taskId, task }`，支撑无状态 pinned 节点与模板重放。
  - `AigcRouter` 新增 `pollTask(taskId, opts?)`（优先调用 `executor.pollOnce`，未实现时降级 `executor.get`）与 `cancelTask(taskId)`（透传 `executor.cancel`）。
  - `RouterExecutor` 新增可选 `get?(taskId)`，完整对齐 `@miragari/async-exec >= 0.5.0`。

## [0.3.0] — 2026-12-07

### 新增 / Added

- **多租户 / BYOK 作用域与请求级能力白名单透传**：
  - `RouterRequest` 新增 `executionScope?: TaskScope`、`clientRequestId?: string`、`enabledCapabilityIds?: string[]`（与 router 级目录取交集，`CapabilityCatalog` 同步新增 `narrow()` 方法）。
  - 新增并导出 `ReplayOptions`，`router.replay()` 同步支持透传 `executionScope` 与 `clientRequestId`。
  - `router.run()` 触发未扣费容灾 Fallback 时自动给 `clientRequestId` 拼接 `:fbN` 后缀防去重键冲突。
- **无状态网关提交模式（`dispatchMode: "submitNow"`）**：
  - `RouterExecutor` 对齐 `@miragari/async-exec >= 0.5.0` 的 `SubmitOptions`、`submitNow?` 与 `pollOnce?`。
  - `RouterOptions` 新增 `dispatchMode?: "submit" | "submitNow"`；在无状态多实例网关中设 `"submitNow"` 时，`dispatch()` 一次直达上游拿到 `remoteId`（或同步终态）并在 `DispatchResult.task` 返回。
- **浏览器可移植性自动化门禁**：新增 `npm run check:portable` 纳入 `prepublishOnly`。

## [0.2.0] — 2026-12-04

### 新增 / Added

- **长任务与非阻塞提交支持**：
  - 新增 `router.dispatch(request)`，完成规划校验并提交至 `async-exec` 后立刻返回 `{ status: "submitted", taskId, ... }`，不阻塞等待终态；
  - `run()` 与 `replay()` 自动优先采用目标能力声明的 `policy.deadlineMs` 作为等待上限，并在等待期间透传 `execute_submitted`、`execute_progress` 实时进度事件以及 `AbortSignal` 取消联动（自动调用 `executor.cancel(taskId)`）。
- **大规模能力目录治理**：`CapabilityCatalog` 与 `RouterOptions` 支持 `includeExperimental`、`includeTags`、`excludeTags` 与动态 `prefilter` 粗排钩子，Step 1 目录自动读取通用的 `x-routing`（`whenToUse` / `whenNotToUse`）。
- **包无关通用 UI 协议 (`x-ui`)**：`buildUiCards()` 优先读取 `CapabilityDef["x-ui"]`（`title`、`category`、`tagline`、`hiddenFields`、`fieldRoles`、`tips`、`fields`），兼容任意能力包与固化工作流能力。

### 改进 / Changed

- **基于标准语义的安全 Fallback**：`run()` 结合 `TaskError.acceptedByUpstream` 判断未扣费失败（`acceptedByUpstream === false` 且 `nextAction !== "fix_input"` 时自动允许跨能力/跨 Driver 安全切换；`acceptedByUpstream === true | "unknown"` 严格禁止切换）。

## 0.1.0 — 2026-12-03

首个开源版本，配合 `@miragari/async-exec`（≥ 0.3.0）与 `@miragari/aigc-capabilities`（≥ 0.2.0）使用。

First open-source release, built for `@miragari/async-exec` (≥ 0.3.0) and `@miragari/aigc-capabilities` (≥ 0.2.0).

### 新增 / Added

- **AI-First 两阶段规划与执行核心**：`createRouter()` 提供 `plan()`（零生图费用预演）、`run()`（执行与未扣费自动 Fallback、`unknown` 硬熔断）与 `replay()`（零 LLM 成本原样重跑）。
- **Vault 资产与提示词保险箱**：`createVault()` 默认锁定原始 `prompt` 为 `$PROMPT` 防止 AI 篡改，并将图片/视频/音频替换为 `$IMG_1`/`$VID_1`/`$AUD_1` 占位符，拦截未知占位符与编造 URL。
- **自包含零副作用强校验**：`validateScenarioInput()` 复用 `@miragari/async-exec/core` 校验引擎（严格 JSON Schema + `omit/fixed` + `pixelArea`/`count` checks），未通过时自动将精确错误回喂 LLM 修复。
- **任意 LLM 抽象基类**：`BaseLlmClient`（只需实现 `invoke(input)` 即可接入标准或非标准内部 LLM）与 `createLlmClient()`，内置 `OpenAiCompatibleLlm`、`GeminiLlm`（支持 `AbortSignal` 与瞬时错误自动重试）。
- **无字段映射前端桥接**：`formToIntent()` 与 `buildUiCards()`（零配置自动覆盖全部能力与场景）。
- **可观测性与可控性**：全链路 `Trace`、`onEvent` 实时流式事件回调、`AbortSignal` 取消支持、`routeHints` / `compileHints` 业务偏好注入。
- **评测与演示**：内置覆盖 `@miragari/aigc-capabilities` 全部 17 个能力的离线评测脚本（`scripts/eval.ts`，实测 21/21 一次通过）以及本地 SSE 交互演示台（`demo/`）。
