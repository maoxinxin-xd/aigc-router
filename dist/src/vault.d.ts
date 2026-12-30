import type { AssetKind, InputAsset } from "./types.js";
export interface VaultAssetMeta {
    ref: string;
    kind: AssetKind;
    roleHint?: string;
    width?: number;
    height?: number;
    durationSec?: number;
    mimeType?: string;
    label?: string;
}
export interface SealedVault {
    readonly promptLocked: boolean;
    readonly promptPreview?: string;
    readonly assets: VaultAssetMeta[];
    /** 生成给 LLM 阅读的精简资产清单文本 */
    describeForLlm(): string;
    /**
     * 将 LLM 输出的带占位符 JSON 深层还原为真实值：
     * - 精准替换 $PROMPT / $IMG_1 / $VID_1 / $AUD_1
     * - 发现未知占位符时立即返回错误列表，绝不带进下游
     */
    hydrate(value: unknown): {
        ok: true;
        value: unknown;
    } | {
        ok: false;
        issues: string[];
    };
}
export declare function createVault(opts: {
    prompt?: string;
    lockPrompt: boolean;
    assets?: InputAsset[];
}): SealedVault;
