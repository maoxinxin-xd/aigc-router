import type { CapabilityDef } from "@miragari/async-exec/core";
import type { UiCard } from "./types.js";
/**
 * 零配置自动派生前端展示卡片（无需手写任何厂商字段映射）：
 * - 新增能力进入 aigc-capabilities 后，前端 Tab / 场景 / 通用控件显隐自动长出来
 */
export declare function buildUiCards(capabilities: readonly CapabilityDef[]): UiCard[];
