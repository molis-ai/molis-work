// A source inventory of static, relative imports and re-exports in production modules.
// --json includes every resolved edge and every relative reference outside the scanned source set.
import path from "node:path";
import ts from "typescript";
import { workingTreeSnapshot } from "./gates/package-inventory.mjs";
import { isMainScript } from "./script-paths.mjs";

const productionRoot = /^(apps|horizontal|modules|packages|plugins|server)\//u;
const source = /\/(src|adapters)\/.*\.[cm]?[jt]sx?$/u;
const excluded = /(?:\.d\.[cm]?ts|\.test\.[cm]?[jt]sx?)$/u;

function relativeImport(statement) {
  if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return null;
  const specifier = statement.moduleSpecifier;
  if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith(".")) return null;
  const clause = statement.importClause;
  if (clause?.isTypeOnly || statement.isTypeOnly) return null;
  const names = clause?.namedBindings ?? statement.exportClause;
  if (!clause?.name && names?.elements?.length && names.elements.every(item => item.isTypeOnly)) return null;
  return specifier.text;
}

function resolveSource(file, specifier, files) {
  const relative = path.posix.join(path.posix.dirname(file), specifier);
  const extension = path.posix.extname(relative);
  const stem = relative.slice(0, relative.length - extension.length);
  const alternatives = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"], "": [".ts", ".tsx", ".js", "/index.ts"] };
  return [relative, ...(alternatives[extension] ?? []).map(suffix => stem + suffix)].find(file => files.has(file));
}

/** Tarjan's strongly connected components. Only return components that contain a cycle. */
function cyclicComponents(edges) {
  const numbers = new Map(), low = new Map(), active = new Set(), stack = [], groups = [];
  function visit(file) {
    const number = numbers.size;
    numbers.set(file, number);
    low.set(file, number);
    stack.push(file);
    active.add(file);
    for (const target of edges.get(file)) {
      if (!numbers.has(target)) {
        visit(target);
        low.set(file, Math.min(low.get(file), low.get(target)));
      } else if (active.has(target)) {
        low.set(file, Math.min(low.get(file), numbers.get(target)));
      }
    }
    if (low.get(file) !== number) return;
    const group = [];
    let member;
    do {
      member = stack.pop();
      active.delete(member);
      group.push(member);
    } while (member !== file);
    if (group.length > 1 || edges.get(file).includes(file)) groups.push(group.sort());
  }
  for (const file of edges.keys()) if (!numbers.has(file)) visit(file);
  return groups.sort((left, right) => right.length - left.length || left[0].localeCompare(right[0]));
}

export function inspectModuleGraph(snapshot) {
  const files = new Map();
  for (const file of snapshot.files) {
    if (!productionRoot.test(file) || !source.test(file) || excluded.test(file)) continue;
    const text = snapshot.read(file);
    if (text !== null) files.set(file, text);
  }
  const edges = new Map(), outside = [];
  for (const [file, text] of files) {
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    const targets = new Set();
    for (const statement of tree.statements) {
      const specifier = relativeImport(statement);
      if (!specifier) continue;
      const target = resolveSource(file, specifier, files);
      if (target) targets.add(target);
      else outside.push({ file, specifier });
    }
    edges.set(file, [...targets].sort());
  }
  return { edges: Object.fromEntries(edges), outside, cycles: cyclicComponents(edges) };
}

if (isMainScript(import.meta.url)) {
  const report = inspectModuleGraph(workingTreeSnapshot(process.cwd()));
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(report));
  } else {
    const vertices = Object.values(report.edges);
    const edges = vertices.reduce((sum, targets) => sum + targets.length, 0);
    console.log(`${vertices.length} source modules, ${edges} relative edges, ${report.cycles.length} cyclic components`);
    for (const group of report.cycles) console.log(`${group.length}\t${group[0]}`);
  }
}
