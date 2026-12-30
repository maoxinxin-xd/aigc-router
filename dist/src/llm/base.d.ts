import type { LlmAdapter, LlmCompleteRequest, LlmCompleteResponse, LlmInvokeInput, LlmInvokeOutput, LlmMessage } from "./types.js";
/**
 * 将 system + 多轮对话拼成一段干净的单字符串 prompt，
 * 方便只支持“单轮纯文本输入”的非标准 LLM / 内部网关直接接入。
 */
export declare function flattenMessagesToPrompt(system: string, messages: LlmMessage[]): string;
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
export declare abstract class BaseLlmClient implements LlmAdapter {
    abstract readonly name: string;
    /** 子类只需实现这 1 个方法：输入自然语言/多轮消息，返回文本、JSON 对象或完整响应 */
    protected abstract invoke(input: LlmInvokeInput): Promise<LlmInvokeOutput>;
    /** 供 aigc-router 内部调用的统一入口（模板方法：自动拼装 prompt + 标准化输出） */
    complete(req: LlmCompleteRequest): Promise<LlmCompleteResponse>;
}
/**
 * 快捷封装：如果不想单独写子类，也可以直接传入一个回调函数创建客户端。
 */
export declare class FunctionLlmClient extends BaseLlmClient {
    readonly name: string;
    private readonly fn;
    constructor(name: string, fn: (input: LlmInvokeInput) => Promise<LlmInvokeOutput>);
    protected invoke(input: LlmInvokeInput): Promise<LlmInvokeOutput>;
}
export declare function createLlmClient(name: string, fn: (input: LlmInvokeInput) => Promise<LlmInvokeOutput>): BaseLlmClient;
