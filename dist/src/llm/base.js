/**
 * 将 system + 多轮对话拼成一段干净的单字符串 prompt，
 * 方便只支持“单轮纯文本输入”的非标准 LLM / 内部网关直接接入。
 */
export function flattenMessagesToPrompt(system, messages) {
    const sections = [];
    if (system.trim()) {
        sections.push(`【系统指令】\n${system.trim()}`);
    }
    if (messages.length === 1 && messages[0].role === "user") {
        sections.push(`【任务输入】\n${messages[0].content}`);
    }
    else {
        const turns = messages.map((m) => `${m.role === "user" ? "用户" : "助手"}：\n${m.content}`);
        sections.push(`【对话上下文】\n${turns.join("\n\n")}`);
    }
    return sections.join("\n\n");
}
function isCompleteResponse(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v) && typeof v.text === "string";
}
/**
 * 抽象基类：接入任意 LLM（包括非标准内部接口、私有 SDK、RPC 网关）只需继承此类并实现 `invoke()` 即可。
 *
 * 示例（接入只收单段自然语言、直接返回字符串或 JSON 对象的非标准 LLM）：
 * ```ts
 * class MyCompanyLlm extends BaseLlmClient {
 *   readonly name = "my-company-llm";
 *   protected async invoke(input: LlmInvokeInput) {
 *     // input.prompt 已经把 system 和多轮纠错对话拼成完整自然语言
 *     return await callInternalLlm(input.prompt);
 *   }
 * }
 * ```
 */
export class BaseLlmClient {
    /** 供 aigc-router 内部调用的统一入口（模板方法：自动拼装 prompt + 标准化输出） */
    async complete(req) {
        const invokeInput = {
            ...req,
            prompt: flattenMessagesToPrompt(req.system, req.messages),
        };
        const raw = await this.invoke(invokeInput);
        if (typeof raw === "string") {
            return { text: raw, model: this.name };
        }
        if (isCompleteResponse(raw)) {
            return { model: this.name, ...raw };
        }
        if (raw && typeof raw === "object") {
            return { text: JSON.stringify(raw), model: this.name };
        }
        throw new Error(`LLM "${this.name}" 返回了无法识别的结果类型: ${typeof raw}`);
    }
}
/**
 * 快捷封装：如果不想单独写子类，也可以直接传入一个回调函数创建客户端。
 */
export class FunctionLlmClient extends BaseLlmClient {
    name;
    fn;
    constructor(name, fn) {
        super();
        this.name = name;
        this.fn = fn;
    }
    invoke(input) {
        return this.fn(input);
    }
}
export function createLlmClient(name, fn) {
    return new FunctionLlmClient(name, fn);
}
