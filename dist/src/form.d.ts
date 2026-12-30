import type { RouterRequest, UniversalFormState } from "./types.js";
/**
 * 将前端“无字段映射”的通用人话表单，转换为标准 RouterRequest：
 * - 不关心任何厂商字段名（size 还是 resolution、* 还是 x、content[] 还是 media[] 全部交由 AI 看说明书编译）
 * - prompt 自动进入 Vault 锁定为 $PROMPT（除非显式开启 allowPromptRewrite）
 * - 素材自动进入 Vault 锁定为 $IMG_1 / $VID_1 / $AUD_1
 */
export declare function formToIntent(form: UniversalFormState): RouterRequest;
