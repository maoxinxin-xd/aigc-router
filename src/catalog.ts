import type { CapabilityDef } from "@miragari/async-exec/core";
import type { CapabilityCatalogFilter, CapabilityRoutingHint } from "./types.js";
import { formatAddress, listAddresses, parseAddress, projectScenario } from "./validator.js";

export interface CatalogEntry {
  def: CapabilityDef;
  addresses: string[];
}

export class CapabilityCatalog {
  private readonly byId = new Map<string, CapabilityDef>();
  readonly defs: CapabilityDef[];

  constructor(capabilities: readonly CapabilityDef[], filterOrEnabledIds?: string[] | CapabilityCatalogFilter) {
    const filter: CapabilityCatalogFilter = Array.isArray(filterOrEnabledIds)
      ? { enabledCapabilityIds: filterOrEnabledIds }
      : (filterOrEnabledIds ?? {});
    const allow = filter.enabledCapabilityIds ? new Set(filter.enabledCapabilityIds) : undefined;
    const includeExperimental = filter.includeExperimental ?? true;
    const includeTags = filter.includeTags?.length ? new Set(filter.includeTags) : undefined;
    const excludeTags = filter.excludeTags?.length ? new Set(filter.excludeTags) : undefined;

    this.defs = capabilities.filter((d) => {
      if (d.status === "deprecated") return false;
      if (!includeExperimental && d.status === "experimental") return false;
      if (allow && !allow.has(d.id)) return false;
      const tags = d.tags ?? [];
      if (includeTags && !tags.some((t) => includeTags.has(t))) return false;
      if (excludeTags && tags.some((t) => excludeTags.has(t))) return false;
      return true;
    });
    for (const d of this.defs) this.byId.set(d.id, d);
  }

  get(id: string): CapabilityDef | undefined {
    return this.byId.get(id);
  }

  /** 按请求级白名单返回交集视图（不修改原目录） */
  narrow(enabledCapabilityIds: readonly string[]): CapabilityCatalog {
    return new CapabilityCatalog(this.defs, { enabledCapabilityIds: [...enabledCapabilityIds] });
  }

  resolve(address: string): { def: CapabilityDef; scenario?: string; canonicalAddress: string } | undefined {
    const { id, scenario } = parseAddress(address);
    const def = this.byId.get(id);
    if (!def) return undefined;
    if (!def.scenarios) {
      if (scenario) return undefined;
      return { def, scenario: undefined, canonicalAddress: def.id };
    }
    if (!scenario || !(scenario in def.scenarios)) return undefined;
    return { def, scenario, canonicalAddress: `${def.id}#${scenario}` };
  }

  allAddresses(): string[] {
    return this.defs.flatMap((d) => listAddresses(d));
  }

  /** 生成给 Step 1 路由用的紧凑目录（可限定单能力或外部粗排后的子集） */
  buildTocPrompt(onlyCapabilityId?: string, subset?: readonly CapabilityDef[]): string {
    const source = subset ?? this.defs;
    const list = onlyCapabilityId ? source.filter((d) => d.id === onlyCapabilityId) : source;
    const lines: string[] = [];

    for (const def of list) {
      const tags = (def.tags ?? []).join("/");
      const billing = def["x-billing"] as { unit?: string } | undefined;
      const routing = def["x-routing"] as CapabilityRoutingHint | undefined;
      lines.push(`### ${def.id} [${tags}]${billing?.unit ? ` (计费单位: ${billing.unit})` : ""}`);
      if (def.description) lines.push(def.description);
      if (routing?.whenToUse?.length) {
        lines.push(`适用：${routing.whenToUse.join("；")}`);
      }
      if (routing?.whenNotToUse?.length) {
        lines.push(`不适用：${routing.whenNotToUse.join("；")}`);
      }
      if (def.scenarios) {
        lines.push("可选场景（必须以 `id#scenario` 形式选择）：");
        for (const [name, sc] of Object.entries(def.scenarios)) {
          lines.push(`- \`${def.id}#${name}\`: ${sc.summary}${sc.when ? ` —— 适用：${sc.when}` : ""}`);
        }
      } else {
        lines.push(`- 唯一调用地址：\`${def.id}\``);
      }
      lines.push("");
    }
    return lines.join("\n").trim();
  }

  /** 生成给 Step 2 拼参用的单能力/单场景精准说明书 */
  buildManualPrompt(address: string): string {
    const resolved = this.resolve(address);
    if (!resolved) throw new Error(`未知能力地址: ${address}`);
    const { def, scenario, canonicalAddress } = resolved;
    const projected = projectScenario(def, scenario);
    const scMeta = scenario && def.scenarios ? def.scenarios[scenario] : undefined;

    const parts: string[] = [
      `# 目标能力：\`${canonicalAddress}\``,
      `说明：${scMeta ? scMeta.summary : def.description}`,
    ];
    if (scMeta?.when) parts.push(`适用场景：${scMeta.when}`);

    if (Object.keys(projected.fixed).length > 0) {
      parts.push(
        `\n## 系统自动固定字段（禁止出现在你的 input JSON 中）\n${JSON.stringify(projected.fixed, null, 2)}`,
      );
    }
    if (projected.omit.length > 0) {
      parts.push(`\n## 本场景禁传字段（omit）\n${projected.omit.join(", ")}`);
    }

    parts.push(`\n## 允许的入参 JSON Schema（严格模式，禁止传入未定义字段）\n\`\`\`json\n${JSON.stringify(projected.schema, null, 2)}\n\`\`\``);

    if (projected.checks.length > 0) {
      parts.push(`\n## 额外强校验规则（checks）\n\`\`\`json\n${JSON.stringify(projected.checks, null, 2)}\n\`\`\``);
    }

    const relevantRules = (def.rules ?? [])
      .map((r) => (typeof r === "string" ? { text: r } : r))
      .filter((r) => !scenario || !r.scenarios || r.scenarios.includes(scenario));
    if (relevantRules.length > 0) {
      parts.push("\n## 关键业务约束（rules）");
      for (const r of relevantRules) {
        parts.push(`- ${r.text}`);
      }
    }

    if (projected.example) {
      parts.push(`\n## 官方示例 input\n\`\`\`json\n${JSON.stringify(projected.example, null, 2)}\n\`\`\``);
    }

    return parts.join("\n");
  }

  /** 将某个能力列表转为人类可读的默认 address（用于单能力无场景或指定场景） */
  defaultAddressFor(target?: string): { exact?: string; scopeCapabilityId?: string } {
    if (!target) return {};
    const trimmed = target.trim();
    if (!trimmed) return {};
    if (this.resolve(trimmed)) return { exact: trimmed };
    const { id } = parseAddress(trimmed);
    const def = this.byId.get(id);
    if (!def) return {};
    if (!def.scenarios) return { exact: formatAddress(def.id) };
    return { scopeCapabilityId: def.id };
  }
}
