# @miragari/aigc-router

[![npm](https://img.shields.io/npm/v/@miragari/aigc-router.svg)](https://www.npmjs.com/package/@miragari/aigc-router)
[![license](https://img.shields.io/npm/l/@miragari/aigc-router.svg)](https://github.com/maoxinxin-xd/aigc-router/blob/main/LICENSE)

**AI-First 意图路由、参数编译、强校验自修复与无字段映射表单协议层**，配合 [@miragari/async-exec](https://github.com/maoxinxin-xd/async-exec) 和 [@miragari/aigc-capabilities](https://github.com/maoxinxin-xd/aigc-capabilities) 使用。

[English](https://github.com/maoxinxin-xd/aigc-router/blob/main/README.en.md)

## 核心理念

传统 AIGC 聚合层需要为每家厂商手写参数映射（`1024x1024` vs `1024*1024` vs `1K/2K`、`content[]` vs `media[]` vs `parts[]`）。`@miragari/aigc-router` 采用 **AI-First** 架构：

- **代码只当“裁判和保安”**：
  1. **Vault 资产保险箱**：原始 `prompt` 默认锁定为 `$PROMPT`，素材 URL/DataURL 替换为 `$IMG_1`/`$VID_1`/`$AUD_1`，杜绝 AI 擅自改词或抄错长链接。
  2. **零副作用本地强校验**：复用 `@miragari/async-exec/core` 校验引擎（严格 Schema + `omit/fixed` + `pixelArea`/`count` checks），校验不通过则自动把精确报错回喂给 LLM 自修复。
  3. **花钱熔断 & 安全 Fallback**：仅对明确未扣费的上游失败自动切换备选能力；遇到 `unknown` 严格熔断；`replay()` 支持零 LLM 成本原样重跑。
- **前端零厂商字段映射**：前端只维护一套人话通用控件，经 `formToIntent()` 转为意图请求；已选具体能力/场景时自动跳过 Step 1 路由。
- **任意 LLM 无缝接入**：继承抽象基类 `BaseLlmClient` 实现唯一的 `invoke(input)` 方法，即可接入任何标准或非标准内部 LLM。
- **纯可移植**：核心包无 `node:*` 依赖，Node / 浏览器 / 插件沙箱通用。

## 安装

```bash
npm install @miragari/async-exec @miragari/aigc-capabilities @miragari/aigc-router
```

### GitHub 快速通道

```bash
pnpm add "@miragari/aigc-router@github:maoxinxin-xd/aigc-router#dist"
```

每次推送到 `main` 后，GitHub Actions 会跑完发布前检查，把编译好的包推到 [`dist`](https://github.com/maoxinxin-xd/aigc-router/tree/dist)。检查失败时保留上次成功的构建。依赖仍按上方说明安装。锁文件会固定构建提交，如需升级请显式更新依赖并提交锁文件。包内 `package.json` 的 `gitHead` 标明源码提交。npm 正式版独立发布。

## 快速开始

```ts
import { createExecutor, envSecrets, MemoryStore } from "@miragari/async-exec";
import { capabilities } from "@miragari/aigc-capabilities";
import { createRouter, formToIntent, OpenAiCompatibleLlm } from "@miragari/aigc-router";

const executor = await createExecutor({ store: new MemoryStore(), secrets: envSecrets() }, capabilities);

const llm = new OpenAiCompatibleLlm({
  baseURL: process.env.ROUTER_LLM_BASE_URL!,
  apiKey: process.env.ROUTER_LLM_API_KEY!,
  model: "qwen3.8-flash",
  extraBody: { enable_thinking: false },
});

const router = createRouter({
  executor,
  capabilities,
  llm,
  routeHints: "图像需求优先使用 Seedream 5.5",
  compileHints: "除非用户要求，否则默认关闭水印",
});

// 1. 纯自然语言：自动选能力 + 拼参数 + 校验自修复 + 执行
const res = await router.run({
  intent: "画一张 16:9 2K 的宋代水墨青瓷茶杯，不要水印",
  onEvent: (ev) => console.log(ev.type), // 支持实时推送给 SSE / 前端进度流
});

// 2. 前端无字段映射表单（指定具体场景自动跳过 Step 1 路由）
const plan = await router.plan(
  formToIntent({
    target: "image.seedream-5-5#generate",
    prompt: "一只极简陶瓷白猫摆件",
    resolution: "1K",
    extraNotes: "不要水印，PNG 格式",
  }),
);

// 3. 零 LLM 成本原样重跑
if (plan.status === "ready") {
  const rerun = await router.replay(plan.address, plan.input);
}
```

## 接入任意 / 非标准 LLM

只需继承 `BaseLlmClient` 并实现唯一一个 `invoke(input)` 方法：
- `input.prompt` 已自动把 `system` 与多轮纠错对话合并为单段自然语言（标准聊天 API 也可直接读取 `input.system` + `input.messages`）。
- 返回值支持 `string`（哪怕带 ```` ```json ````）、普通 JSON 对象或带 `usage` 的完整响应对象。

```ts
import { BaseLlmClient, createLlmClient, type LlmInvokeInput } from "@miragari/aigc-router";

// 方式 1：继承抽象基类
class MyCompanyLlm extends BaseLlmClient {
  readonly name = "company-rpc-llm";

  protected async invoke(input: LlmInvokeInput) {
    return await callMyInternalRpc(input.prompt);
  }
}

// 方式 2：一行函数封装
const quickLlm = createLlmClient("quick-llm", async ({ prompt }) => callMyInternalRpc(prompt));
```

内置客户端（均继承 `BaseLlmClient`，自带 `AbortSignal` 与瞬时 429/5xx 自动重试）：
- `new OpenAiCompatibleLlm({ baseURL, apiKey, model, extraBody })`
- `new GeminiLlm({ baseURL, apiKey, model })`

## 开发、评测与演示

```bash
npm run typecheck   # 类型检查
npm test            # 单元测试（本地 mock，不联网）
npm run build       # 构建 dist/
npm run eval        # 覆盖全部 17 个能力的 plan() 离线评测（仅调路由 LLM，0 生图费用）
ARK_API_KEY=... ROUTER_LLM_API_KEY=... npm run demo   # 启动本地交互演示台
```

## 许可证

MIT
