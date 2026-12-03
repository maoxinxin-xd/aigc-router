import {
  validatorEngine,
  type CapabilityDef,
  type CheckDef,
  type JsonSchema,
  type Validator,
} from "@miragari/async-exec/core";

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

export type ValidateResult =
  | { ok: true; input: Record<string, unknown> }
  | { ok: false; issues: string[] };

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

export function parseAddress(address: string): { id: string; scenario?: string } {
  const idx = address.indexOf("#");
  return idx < 0 ? { id: address } : { id: address.slice(0, idx), scenario: address.slice(idx + 1) };
}

export function formatAddress(id: string, scenario?: string): string {
  return scenario ? `${id}#${scenario}` : id;
}

export function listAddresses(def: CapabilityDef): string[] {
  if (!def.scenarios) return [def.id];
  return Object.keys(def.scenarios).map((sc) => `${def.id}#${sc}`);
}

/** 将“共享 input + 场景增量”合并为该场景的完整扁平 Schema（与 async-exec 保持一致） */
export function projectScenario(def: CapabilityDef, scenario?: string): ProjectedScenario {
  if (!def.scenarios) {
    if (scenario) {
      throw new Error(`能力 ${def.id} 不包含场景，但收到了场景 "${scenario}"`);
    }
    return {
      address: def.id,
      capabilityId: def.id,
      schema: clone(def.input),
      fixed: {},
      omit: [],
      checks: [],
    };
  }
  const sc = scenario ? def.scenarios[scenario] : undefined;
  if (!sc) {
    const allowed = Object.keys(def.scenarios).join(", ");
    throw new Error(`能力 ${def.id} 必须指定合法场景（可选：${allowed}），当前收到："${scenario ?? ""}"`);
  }

  const baseProps = isPlainObject(def.input.properties) ? (def.input.properties as Record<string, unknown>) : {};
  const props: Record<string, unknown> = { ...baseProps };
  const omit = [...(sc.omit ?? [])];
  for (const k of omit) delete props[k];
  for (const [k, v] of Object.entries(sc.input?.properties ?? {})) props[k] = v;

  const schema: Record<string, unknown> = { ...clone(def.input), properties: clone(props) };
  const required =
    sc.input?.required ??
    (Array.isArray(def.input.required) ? (def.input.required as string[]).filter((k) => k in props) : []);
  if (required.length) schema.required = [...required];
  else delete schema.required;

  return {
    address: `${def.id}#${scenario}`,
    capabilityId: def.id,
    scenario,
    schema: schema as JsonSchema,
    fixed: clone(sc.fixed ?? {}),
    omit,
    checks: clone(sc.checks ?? []),
    example: sc.example ? clone(sc.example) : undefined,
  };
}

function introducesProps(node: Record<string, unknown>): boolean {
  for (const k of ["$ref", "oneOf", "anyOf"] as const) {
    if (k in node) return true;
  }
  if (Array.isArray(node.allOf)) {
    for (const sub of node.allOf) {
      if (isPlainObject(sub) && ("properties" in sub || introducesProps(sub))) return true;
    }
  }
  return false;
}

/** 与 async-exec 相同的严格化规则：未声明 additionalProperties 的对象一律禁止未知字段 */
export function strictifySchema(schema: JsonSchema): JsonSchema {
  const node = clone(schema) as Record<string, unknown>;
  const visit = (n: unknown): void => {
    if (!isPlainObject(n)) return;
    const isObj = n.type === "object" || isPlainObject(n.properties);
    if (isObj && n.additionalProperties === undefined && !introducesProps(n)) {
      n.additionalProperties = false;
    }
    for (const k of ["properties", "$defs", "definitions"] as const) {
      const m = n[k];
      if (isPlainObject(m)) Object.values(m).forEach(visit);
    }
    if (Array.isArray(n.prefixItems)) n.prefixItems.forEach(visit);
    for (const k of ["items", "additionalProperties", "contains"] as const) {
      const s = n[k];
      if (isPlainObject(s)) visit(s);
      else if (Array.isArray(s)) s.forEach(visit);
    }
  };
  visit(node);
  return node as JsonSchema;
}

const WXH_RE = /^(\d+)x(\d+)$/;

function runChecks(checks: CheckDef[], input: Record<string, unknown>): string[] {
  const issues: string[] = [];
  for (const c of checks) {
    if (c.kind === "count") {
      const arr = Array.isArray(input[c.field]) ? (input[c.field] as unknown[]) : [];
      const where = Object.entries(c.where ?? {});
      const n = arr.filter(
        (it) =>
          isPlainObject(it) &&
          where.every(([k, want]) => {
            const got = it[k];
            return Array.isArray(want) ? want.includes(got as never) : got === want;
          }),
      ).length;
      if ((c.min !== undefined && n < c.min) || (c.max !== undefined && n > c.max)) {
        const what = c.label ?? (where.length ? `匹配 ${JSON.stringify(c.where)} 的元素` : "元素");
        const want =
          c.min === c.max
            ? `恰好 ${c.min} 个`
            : c.max === undefined
              ? `至少 ${c.min} 个`
              : c.min === undefined || c.min === 0
                ? `最多 ${c.max} 个`
                : `${c.min}–${c.max} 个`;
        issues.push(`字段 "${c.field}" 中 ${what} 数量必须为 ${want}（当前 ${n} 个）`);
      }
    } else if (c.kind === "pixelArea") {
      const raw = input[c.field];
      if (typeof raw !== "string") continue;
      const m = raw.match(WXH_RE);
      if (!m) continue;
      const w = Number(m[1]);
      const h = Number(m[2]);
      const area = w * h;
      const ratio = w / h;
      if (c.min !== undefined && area < c.min) {
        issues.push(`字段 "${c.field}"="${raw}" 像素总数 ${area} 低于下限 ${c.min}（请增大宽高或改用档位如 "1K"/"2K"）`);
      }
      if (c.max !== undefined && area > c.max) {
        issues.push(`字段 "${c.field}"="${raw}" 像素总数 ${area} 超过上限 ${c.max}（请减小宽高）`);
      }
      if (c.ratio && ratio < c.ratio[0]) {
        issues.push(`字段 "${c.field}"="${raw}" 宽高比 ${ratio.toFixed(2)} 小于下限 ${c.ratio[0]}`);
      }
      if (c.ratio && ratio > c.ratio[1]) {
        issues.push(`字段 "${c.field}"="${raw}" 宽高比 ${ratio.toFixed(2)} 大于上限 ${c.ratio[1]}`);
      }
    }
  }
  return issues;
}

const validatorCache = new WeakMap<CapabilityDef, Map<string, Validator>>();

function getCompiledValidator(def: CapabilityDef, scenario?: string): { projected: ProjectedScenario; validate: Validator } {
  const projected = projectScenario(def, scenario);
  let perDef = validatorCache.get(def);
  if (!perDef) {
    perDef = new Map();
    validatorCache.set(def, perDef);
  }
  const key = scenario ?? "";
  let validate = perDef.get(key);
  if (!validate) {
    validate = validatorEngine().compile(strictifySchema(projected.schema), "input");
    perDef.set(key, validate);
  }
  return { projected, validate };
}

/** 零副作用本地强校验：复用 async-exec 校验引擎，不创建 Task、不发起任何网络请求 */
export function validateScenarioInput(def: CapabilityDef, scenario: string | undefined, rawInput: unknown): ValidateResult {
  if (!isPlainObject(rawInput)) {
    return { ok: false, issues: ["input 必须是一个 JSON 对象"] };
  }

  let projected: ProjectedScenario;
  let validate: Validator;
  try {
    ({ projected, validate } = getCompiledValidator(def, scenario));
  } catch (e) {
    return { ok: false, issues: [e instanceof Error ? e.message : String(e)] };
  }

  // 清除 LLM 偶发多填的 null/undefined 可选字段，避免无意义的类型报错
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawInput)) {
    if (v !== undefined && v !== null) cleaned[k] = v;
  }

  const issues: string[] = [];

  // 检查是否误传了该场景已 fixed 或 omit 的字段
  for (const k of Object.keys(projected.fixed)) {
    if (k in cleaned) {
      issues.push(`字段 "${k}" 在场景 ${projected.address} 中已由系统固定为 ${JSON.stringify(projected.fixed[k])}，请不要在 input 中传入它`);
    }
  }
  for (const k of projected.omit) {
    if (k in cleaned) {
      issues.push(`字段 "${k}" 在场景 ${projected.address} 中不可用（已 omit），请移除该字段`);
    }
  }

  const ok = validate(cleaned);
  if (!ok) {
    for (const err of validate.errors ?? []) {
      const path = err.instancePath ? err.instancePath.replace(/^\//, "").replace(/\//g, ".") : "(root)";
      const extra =
        err.keyword === "additionalProperties" && err.params?.additionalProperty
          ? `（不允许未知字段 "${String(err.params.additionalProperty)}"）`
          : err.keyword === "enum" && Array.isArray(err.params?.allowedValues)
            ? `（允许值：${(err.params.allowedValues as unknown[]).map((v) => JSON.stringify(v)).join(", ")}）`
            : err.keyword === "required" && err.params?.missingProperty
              ? `（缺少必填字段 "${String(err.params.missingProperty)}"）`
              : "";
      issues.push(`${path}: ${err.message ?? err.keyword}${extra}`);
    }
  }

  issues.push(...runChecks(projected.checks, cleaned));

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, input: cleaned };
}
