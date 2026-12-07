/**
 * 浏览器可移植性检查：从 src/index.ts 沿静态导入图递归检查所有可达源码，
 * 确保主入口不引入任何 node:* 内置模块、原生模块或非 /core 的 @miragari/async-exec 入口。
 */
import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import ts from "typescript";

const NODE_BUILTINS = new Set(builtinModules.flatMap((m) => [m, m.replace(/^node:/, ""), `node:${m.replace(/^node:/, "")}`]));
const rootDir = path.resolve(process.cwd(), "src");
const entry = path.join(rootDir, "index.ts");

const visited = new Set<string>();
const violations: string[] = [];

function resolveLocal(fromFile: string, spec: string): string | undefined {
  const base = path.resolve(path.dirname(fromFile), spec.replace(/\.js$/, ""));
  for (const cand of [`${base}.ts`, path.join(base, "index.ts")]) {
    if (fs.existsSync(cand)) return cand;
  }
  return undefined;
}

function walk(file: string): void {
  if (visited.has(file)) return;
  visited.add(file);
  const src = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.ES2022, true);
  const checkSpec = (spec: string) => {
    if (spec.startsWith(".")) {
      const next = resolveLocal(file, spec);
      if (next) walk(next);
      return;
    }
    if (NODE_BUILTINS.has(spec) || spec.startsWith("node:")) {
      violations.push(`${path.relative(process.cwd(), file)} imports Node builtin "${spec}"`);
    } else if (spec === "@miragari/async-exec" || spec.startsWith("@miragari/async-exec/sqlite") || spec.startsWith("@miragari/async-exec/pg")) {
      violations.push(`${path.relative(process.cwd(), file)} imports non-portable "${spec}" (use @miragari/async-exec/core)`);
    }
  };
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      checkSpec(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      checkSpec(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

walk(entry);

if (violations.length) {
  console.error("Portable check failed:");
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
console.log(`portable ✓ (${visited.size} reachable source files from src/index.ts, zero node: builtins)`);
