import { transformSync } from "esbuild";
import ts from "typescript";
import { poolModuleLiterals } from "./client-literals.mjs";

/** Only literal values in the assembled client. Leave directives, import paths and binding names alone. */
function valueLiteral(node) {
  const parent = node.parent;
  return ts.isCallExpression(parent) && parent.expression.kind !== ts.SyntaxKind.ImportKeyword && parent.expression !== node
    || ts.isPropertyAssignment(parent) && parent.initializer === node
    || ts.isVariableDeclaration(parent) && parent.initializer === node
    || ts.isCaseClause(parent) && parent.expression === node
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
  const program = poolModuleLiterals(file, result, valueLiteral);
  if (!program) return source;
  const { code } = transformSync(program, {
    format: "esm", target: "es2022", charset: "utf8", minify: true, legalComments: "none",
  });
  return Buffer.byteLength(code) < Buffer.byteLength(source) ? code : source;
}
