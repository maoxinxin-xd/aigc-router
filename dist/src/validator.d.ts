import { type CapabilityDef, type CheckDef, type JsonSchema } from "@miragari/async-exec/core";
export interface ProjectedScenario {
    address: string;
    capabilityId: string;
    scenario?: string;
    schema: JsonSchema;
    fixed: Record<string, unknown>;
    omit: string[];
    checks: CheckDef[];
    example?: Record<string, unknown>;
}
export type ValidateResult = {
    ok: true;
    input: Record<string, unknown>;
} | {
    ok: false;
    issues: string[];
};
export declare function parseAddress(address: string): {
    id: string;
    scenario?: string;
};
export declare function formatAddress(id: string, scenario?: string): string;
export declare function listAddresses(def: CapabilityDef): string[];
/** 将“共享 input + 场景增量”合并为该场景的完整扁平 Schema（与 async-exec 保持一致） */
export declare function projectScenario(def: CapabilityDef, scenario?: string): ProjectedScenario;
/** 与 async-exec 相同的严格化规则：未声明 additionalProperties 的对象一律禁止未知字段 */
export declare function strictifySchema(schema: JsonSchema): JsonSchema;
/** 零副作用本地强校验：复用 async-exec 校验引擎，不创建 Task、不发起任何网络请求 */
export declare function validateScenarioInput(def: CapabilityDef, scenario: string | undefined, rawInput: unknown): ValidateResult;
