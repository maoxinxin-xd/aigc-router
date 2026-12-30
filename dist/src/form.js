/**
 * 将前端“无字段映射”的通用人话表单，转换为标准 RouterRequest：
 * - 不关心任何厂商字段名（size 还是 resolution、* 还是 x、content[] 还是 media[] 全部交由 AI 看说明书编译）
 * - prompt 自动进入 Vault 锁定为 $PROMPT（除非显式开启 allowPromptRewrite）
 * - 素材自动进入 Vault 锁定为 $IMG_1 / $VID_1 / $AUD_1
 */
export function formToIntent(form) {
    const lines = [];
    if (form.target) {
        lines.push(`用户已在界面选择目标能力：${form.target}`);
    }
    if (form.prompt?.trim()) {
        lines.push(form.allowPromptRewrite
            ? `核心画面/内容提示词（允许根据需求适度润色）：${form.prompt.trim()}`
            : `核心画面/内容提示词：使用锁定占位符 $PROMPT`);
    }
    if (form.negativePrompt?.trim()) {
        lines.push(`反向/避免出现的内容：${form.negativePrompt.trim()}`);
    }
    if (form.customWidth && form.customHeight) {
        lines.push(`指定自定义像素尺寸：宽 ${form.customWidth} × 高 ${form.customHeight}（请按该能力要求的分隔符如 x 或 * 填写，并满足像素面积限制）`);
    }
    else {
        if (form.ratio?.trim()) {
            lines.push(`期望画幅比例：${form.ratio.trim()}`);
        }
        if (form.resolution?.trim()) {
            lines.push(`期望分辨率/清晰度：${form.resolution.trim()}`);
        }
    }
    if (typeof form.durationSec === "number" && Number.isFinite(form.durationSec)) {
        lines.push(`期望时长：${form.durationSec} 秒`);
    }
    if (typeof form.count === "number" && Number.isFinite(form.count) && form.count > 0) {
        lines.push(`期望生成数量：${form.count}`);
    }
    if (form.assets && form.assets.length > 0) {
        const desc = form.assets
            .map((a, idx) => `${idx + 1}. ${a.kind}${a.roleHint ? `（用途：${a.roleHint}）` : ""}`)
            .join("；");
        lines.push(`已附带素材：${desc}`);
    }
    if (form.extraNotes?.trim()) {
        lines.push(`用户补充要求：${form.extraNotes.trim()}`);
    }
    return {
        intent: lines.join("\n") || "按默认参数生成",
        ...(form.prompt?.trim() ? { prompt: form.prompt.trim() } : {}),
        ...(form.assets && form.assets.length > 0 ? { assets: form.assets } : {}),
        ...(form.target?.trim() ? { target: form.target.trim() } : {}),
        ...(form.allowPromptRewrite !== undefined ? { allowPromptRewrite: form.allowPromptRewrite } : {}),
    };
}
