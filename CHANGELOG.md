# 更新日志 / Changelog

格式参考 [Keep a Changelog](https://keepachangelog.com/)，版本号遵循 [SemVer](https://semver.org/)（0.x 阶段次版本号可能包含不兼容变更）。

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
