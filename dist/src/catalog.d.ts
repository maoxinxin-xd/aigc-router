import type { CapabilityDef } from "@miragari/async-exec/core";
import type { CapabilityCatalogFilter } from "./types.js";
export interface CatalogEntry {
    def: CapabilityDef;
    addresses: string[];
}
export declare class CapabilityCatalog {
    private readonly byId;
    readonly defs: CapabilityDef[];
    constructor(capabilities: readonly CapabilityDef[], filterOrEnabledIds?: string[] | CapabilityCatalogFilter);
    get(id: string): CapabilityDef | undefined;
    /** 按请求级白名单返回交集视图（不修改原目录） */
    narrow(enabledCapabilityIds: readonly string[]): CapabilityCatalog;
    resolve(address: string): {
        def: CapabilityDef;
        scenario?: string;
        canonicalAddress: string;
    } | undefined;
    allAddresses(): string[];
    /** 生成给 Step 1 路由用的紧凑目录（可限定单能力或外部粗排后的子集） */
    buildTocPrompt(onlyCapabilityId?: string, subset?: readonly CapabilityDef[]): string;
    /** 生成给 Step 2 拼参用的单能力/单场景精准说明书 */
    buildManualPrompt(address: string): string;
    /** 将某个能力列表转为人类可读的默认 address（用于单能力无场景或指定场景） */
    defaultAddressFor(target?: string): {
        exact?: string;
        scopeCapabilityId?: string;
    };
}
