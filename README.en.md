# @miragari/aigc-router

[![npm](https://img.shields.io/npm/v/@miragari/aigc-router.svg)](https://www.npmjs.com/package/@miragari/aigc-router)
[![license](https://img.shields.io/npm/l/@miragari/aigc-router.svg)](https://github.com/maoxinxin-xd/aigc-router/blob/main/LICENSE)

**AI-First intent router, parameter compiler, validator-guided repair loop, and field-mapping-free form bridge** for [@miragari/async-exec](https://github.com/maoxinxin-xd/async-exec) and [@miragari/aigc-capabilities](https://github.com/maoxinxin-xd/aigc-capabilities).

[中文](https://github.com/maoxinxin-xd/aigc-router/blob/main/README.md)

## Philosophy

Instead of hand-coding brittle parameter adapters across dozens of AIGC vendors (`1024x1024` vs `1024*1024` vs `1K/2K`, `content[]` vs `media[]` vs `parts[]`), `@miragari/aigc-router` lets an LLM read each capability's schema and rules while deterministic code enforces hard guardrails:

- **Asset & Prompt Vault**: Locks the user's raw `prompt` as `$PROMPT` (preventing unwanted rewrites) and replaces media URLs/DataURLs with `$IMG_1`/`$VID_1`/`$AUD_1` placeholders to eliminate URL hallucinations.
- **Zero-side-effect Local Validation & Self-Repair**: Validates compiled JSON against `@miragari/async-exec/core` (strict JSON Schema, `omit`/`fixed`, `pixelArea`, and `count` checks) before any paid API call, feeding exact errors back to the LLM for automatic repair.
- **Billing Safety & Controlled Fallback**: Only falls back to alternate capabilities on confirmed unpaid failures; hard-stops on `unknown`; supports zero-LLM-cost `replay()`.
- **Field-Mapping-Free UI Bridge**: `formToIntent()` + `buildUiCards()` let frontends render universal human-friendly controls without coupling to vendor field names.
- **Plug In Any LLM**: Extend `BaseLlmClient` and implement a single `invoke(input)` method to integrate any standard or proprietary internal LLM.
- **Portable**: Zero `node:*` imports in `src/` — works in Node, browsers, and plugin sandboxes.

## Install

```bash
npm install @miragari/async-exec @miragari/aigc-capabilities @miragari/aigc-router
```

### GitHub builds

```bash
pnpm add "@miragari/aigc-router@github:maoxinxin-xd/aigc-router#dist"
```

After each push to `main`, GitHub Actions runs the release checks and publishes the compiled package to [`dist`](https://github.com/maoxinxin-xd/aigc-router/tree/dist). Failed checks leave the previous build in place. Install peer dependencies as described above. Update the dependency explicitly and commit the lockfile to pick up a newer build. The package’s `gitHead` identifies its source commit. Stable npm releases remain independent.

## Quick Start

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
  routeHints: "Prefer Seedream 5.5 for image generation.",
  compileHints: "Disable watermarks unless requested.",
});

// 1. Natural language: route -> compile -> validate/repair -> execute
const res = await router.run({
  intent: "Generate a 16:9 2K celadon teacup in ink-wash style, no watermark",
  onEvent: (ev) => console.log(ev.type),
});

// 2. Universal form (skips Step 1 routing when target includes #scenario)
const plan = await router.plan(
  formToIntent({
    target: "image.seedream-5-5#generate",
    prompt: "Minimalist ceramic white cat figurine",
    resolution: "1K",
    extraNotes: "no watermark, PNG format",
  }),
);

// 3. Zero-LLM-cost replay
if (plan.status === "ready") {
  const rerun = await router.replay(plan.address, plan.input);
}
```

## Plugging In Any / Non-Standard LLM

Extend `BaseLlmClient` and implement `invoke(input)`:
- `input.prompt` provides a pre-flattened single string combining `system` and conversation turns (standard chat APIs can read `input.system` + `input.messages`).
- Return a raw `string` (even wrapped in ```` ```json ````), a plain JSON object, or a full `LlmCompleteResponse`.

```ts
import { BaseLlmClient, createLlmClient, type LlmInvokeInput } from "@miragari/aigc-router";

class MyCompanyLlm extends BaseLlmClient {
  readonly name = "company-rpc-llm";

  protected async invoke(input: LlmInvokeInput) {
    return await callMyInternalRpc(input.prompt);
  }
}

// Or a one-liner:
const quickLlm = createLlmClient("quick-llm", async ({ prompt }) => callMyInternalRpc(prompt));
```

Built-in clients (both extend `BaseLlmClient`, with `AbortSignal` and transient 429/5xx retries):
- `new OpenAiCompatibleLlm({ baseURL, apiKey, model, extraBody })`
- `new GeminiLlm({ baseURL, apiKey, model })`

## Development

```bash
npm run typecheck
npm test
npm run build
npm run eval        # 17-capability plan() eval (zero media generation cost)
ARK_API_KEY=... ROUTER_LLM_API_KEY=... npm run demo
```

## License

MIT
