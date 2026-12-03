# AGENTS.md

给在本仓库工作的 Agent（和人）的说明。仓库是 `@miragari/aigc-router`：AI-First 的 AIGC 意图路由、参数编译、强校验自修复与无字段映射表单协议层，配合 [@miragari/async-exec](https://github.com/maoxinxin-xd/async-exec) 和 [@miragari/aigc-capabilities](https://github.com/maoxinxin-xd/aigc-capabilities) 使用。

文档以中文为主；修改 `README.md` 时同步更新 `README.en.md`。

## 设计原则

- **纯可移植核心**：`src/` 仅依赖 `@miragari/async-exec/core`，不引入任何 `node:*` 模块，保证浏览器、Node 与插件沙箱均可运行。
- **校验逻辑自包含**：本地零副作用校验在 `src/validator.ts` 内独立维护（基于 `async-exec/core` 导出的 `validatorEngine()`），不要求修改 `async-exec`。
- **零硬编码密钥与内网地址**：任何密钥、Token、私有 Consul/代理地址均只通过环境变量传入，绝不写入源码、测试、演示文件或提交历史。
- **提交身份**：使用 GitHub noreply 邮箱提交，不留下个人邮箱。

## 常用命令

```bash
npm run typecheck    # TypeScript 严格类型检查
npm test             # 离线单元测试（node:test，不联网）
npm run build        # 构建 dist/
npm run eval         # 运行覆盖全部 17 个能力的 plan() 离线评测（仅调用路由 LLM，不产生生图费用）
npm run demo         # 启动本地交互演示台（需通过环境变量传入密钥）
```

改动后至少执行：`npm run prepublishOnly`。
