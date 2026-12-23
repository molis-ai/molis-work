import { transformSync } from "esbuild";
import ts from "typescript";

/** Only literal values in the assembled client. Leave directives, import paths and declarations alone. */
function valueLiteral(node) {
  const parent = node.parent;
  return ts.isCallExpression(parent) && parent.expression.kind !== ts.SyntaxKind.ImportKeyword && parent.expression !== node
    || ts.isPropertyAssignment(parent) && parent.initializer === node
    || ts.isArrayLiteralExpression(parent) || ts.isReturnStatement(parent)
    || ts.isBinaryExpression(parent) || ts.isConditionalExpression(parent);
}

/** The two default-export forms emitted by the native builds. Keep the bundle's names local
 * even when tools inspect several clients together. Leave other module shapes untouched. */
function factoryReturn(file) {
  const last = file.statements.at(-1);
  if (!last || file.statements.slice(0, -1).some(node =>
    ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isExportAssignment(node)
    || node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))) return;
  if (ts.isExportAssignment(last) && !last.isExportEquals) {
    return { start: last.getStart(), end: last.expression.getStart(), text: "return " };
  }
  if (ts.isExportDeclaration(last) && !last.moduleSpecifier && last.exportClause
    && ts.isNamedExports(last.exportClause) && last.exportClause.elements.length === 1) {
    const spec = last.exportClause.elements[0];
    if (spec.name.text === "default" && spec.propertyName && ts.isIdentifier(spec.propertyName)) {
      return { start: last.getStart(), end: last.end, text: `return ${spec.propertyName.text};` };
    }
  }
}

/**
 * The preinstalled clients are self-contained ESM bundles. Share keys within one bundle, before
 * its digest is calculated. obj.method() becomes obj[key](), so neither the public spelling nor
 * the receiver changes. No shared runtime, host dictionary or dependency on another plugin.
 */
export function compactPluginModule(source) {
  const file = ts.createSourceFile("client.mjs", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const result = factoryReturn(file);
  if (!result) return source;
  const names = new Set(), groups = new Map();

  function record(value, start, end, member) {
    if (value.length < 4) return;
    const refs = groups.get(value) ?? [];
    refs.push({ start, end, member });
    groups.set(value, refs);
  }

  function visit(node) {
    if (ts.isIdentifier(node)) names.add(node.text);
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)) {
      // Keep ?. for optional access. Private names and import.meta aren't ordinary keys.
      record(node.name.text, node.questionDotToken?.end ?? node.expression.end, node.end, true);
    } else if (ts.isStringLiteral(node) && valueLiteral(node)) {
      record(node.text, node.getStart(), node.end, false);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);

  const declarations = [], edits = [];
  let sequence = 0;
  for (const [value, refs] of groups) {
    if (refs.length < 2) continue;
    const literal = JSON.stringify(value);
    // Estimate two bytes per short name, plus brackets for access. Skip marginal savings
    // where gzip already handles the repetition well and extra bindings would cost more.
    let saved = -Buffer.byteLength(literal) - 4;
    for (const { start, end, member } of refs) saved += Buffer.byteLength(source.slice(start, end)) - (member ? 4 : 2);
    if (saved < 10) continue;
    let name;
    do { name = `_molisKey${sequence++}`; } while (names.has(name));
    declarations.push(`${name}=${literal}`);
    for (const { start, end, member } of refs) {
      edits.push({ start, end, text: member ? `[${name}]` : ` ${name} ` });
    }
  }
  if (!edits.length) return source;
  edits.push(result);

  let offset = 0;
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    offset = statement.end;
  }
  const parts = ["export default (()=>{", source.slice(0, offset), `;const ${declarations.join(",")};`];
  for (const { start, end, text } of edits.sort((a, b) => a.start - b.start)) {
    parts.push(source.slice(offset, start), text);
    offset = end;
  }
  parts.push(source.slice(offset), "\n})();");
  const { code } = transformSync(parts.join(""), {
    format: "esm", target: "es2022", charset: "utf8", minify: true, legalComments: "none",
  });
  return Buffer.byteLength(code) < Buffer.byteLength(source) ? code : source;
}
