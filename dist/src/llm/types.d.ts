export interface LlmMessage {
    role: "user" | "assistant";
    content: string;
}
export interface LlmUsage {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
}
export interface LlmCompleteRequest {
    system: string;
    messages: LlmMessage[];
    /** 要求输出合法 JSON 对象 */
    jsonMode?: boolean;
    temperature?: number;
    maxTokens?: number;
    /** 可选取消信号，透传给底层 HTTP 请求 */
    signal?: AbortSignal;
}
export interface LlmCompleteResponse {
    text: string;
    usage?: LlmUsage;
    model?: string;
}
/**
 * 传给 BaseLlmClient.invoke() 的标准化入参：
 * - 标准聊天模型可直接读取 system + messages
 * - 非标准模型（只接收单个自然语言 prompt 字符串的内部 RPC/老接口）可直接读取已拼接好的 prompt
 */
export interface LlmInvokeInput extends LlmCompleteRequest {
    /** 已自动把 system 和多轮纠错对话合并好的完整自然语言 prompt */
    prompt: string;
}
/**
 * BaseLlmClient.invoke() 允许返回的任意常见形态：
 * - string：原始模型输出文本（允许带 ```json 代码块）
 * - Record<string, unknown>：模型/内部 SDK 已直接返回 JSON 对象
 * - LlmCompleteResponse：带 usage/model 元数据的完整响应
 */
export type LlmInvokeOutput = string | Record<string, unknown> | LlmCompleteResponse;
export interface LlmAdapter {
    readonly name: string;
    complete(req: LlmCompleteRequest): Promise<LlmCompleteResponse>;
}
