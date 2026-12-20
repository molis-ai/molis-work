import ts from "typescript";
import type { TranslationSnapshot } from "./types.js";

/** A raise site whose message carries words in a person's language. */
export interface RaisedInWords { readonly file: string; readonly line: number; readonly callee: string }

// The one approved gate of batch 104-2 (decision 97): a raise site's message is a diagnostic for developers, in English. What a
// person reads is named by key. CJK ideographs and Japanese kana in the message are the floor this checks; it reads code the
// repository wrote, never a person's text, and decides nothing at run time.
const PERSON_WORDS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const ERROR_CLASSES = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "URIError", "ReferenceError", "EvalError"]);

function unwrap(node: ts.Expression | undefined): ts.Expression | undefined {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node))) {
    node = node.expression;
  }
  return node;
}

/** Collect `defineErrorCodes` local aliases (including renamed imports) in a source file. */
export function defineErrorCodesAliases(source: ts.SourceFile): Set<string> {
  const aliases = new Set<string>(["defineErrorCodes"]);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause?.namedBindings) continue;
    const bindings = statement.importClause.namedBindings;
    if (!ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if ((element.propertyName ?? element.name).text === "defineErrorCodes") aliases.add(element.name.text);
    }
  }
  return aliases;
}

/** Names bound to `defineErrorCodes(...)` in a parsed source file, supporting type annotations, casts, and renamed imports. */
export function collectRaiserNames(source: ts.SourceFile): Set<string> {
  const aliases = defineErrorCodesAliases(source);
  const raisers = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const init = unwrap(node.initializer);
      if (init && ts.isCallExpression(init) && ts.isIdentifier(init.expression) && aliases.has(init.expression.text)) {
        raisers.add(node.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return raisers;
}

type LexicalScope = Map<string, ts.Expression | null>;

function collectBoundNames(name: ts.BindingName, out: string[]): void {
  if (ts.isIdentifier(name)) {
    out.push(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) collectBoundNames(element.name, out);
  }
}

function collectDeclarationList(list: ts.VariableDeclarationList, scope: LexicalScope): void {
  const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
  for (const decl of list.declarations) {
    if (isConst && ts.isIdentifier(decl.name) && decl.initializer) {
      scope.set(decl.name.text, decl.initializer);
    } else {
      const names: string[] = [];
      collectBoundNames(decl.name, names);
      for (const name of names) scope.set(name, null);
    }
  }
}

function isScopeBoundary(node: ts.Node): boolean {
  return ts.isSourceFile(node)
    || ts.isBlock(node)
    || ts.isModuleBlock(node)
    || ts.isFunctionLike(node)
    || ts.isForStatement(node)
    || ts.isForInStatement(node)
    || ts.isForOfStatement(node)
    || ts.isCatchClause(node)
    || ts.isCaseClause(node)
    || ts.isDefaultClause(node);
}

/** Collect direct lexical bindings introduced by `scopeNode` so inner scopes shadow outer consts cleanly. */
function constStringsInScope(scopeNode: ts.Node): LexicalScope {
  const scope: LexicalScope = new Map();
  if (ts.isFunctionLike(scopeNode)) {
    for (const param of scopeNode.parameters) {
      const names: string[] = [];
      collectBoundNames(param.name, names);
      for (const name of names) scope.set(name, null);
    }
  }
  if (ts.isCatchClause(scopeNode) && scopeNode.variableDeclaration) {
    const names: string[] = [];
    collectBoundNames(scopeNode.variableDeclaration.name, names);
    for (const name of names) scope.set(name, null);
  }
  if ((ts.isForStatement(scopeNode) || ts.isForInStatement(scopeNode) || ts.isForOfStatement(scopeNode))
    && scopeNode.initializer && ts.isVariableDeclarationList(scopeNode.initializer)) {
    collectDeclarationList(scopeNode.initializer, scope);
  }
  if (ts.isSourceFile(scopeNode) || ts.isBlock(scopeNode) || ts.isModuleBlock(scopeNode) || ts.isCaseClause(scopeNode) || ts.isDefaultClause(scopeNode)) {
    for (const stmt of scopeNode.statements) {
      if (ts.isVariableStatement(stmt)) collectDeclarationList(stmt.declarationList, scope);
    }
  }
  return scope;
}

/** The text written into a message: a literal, a template's fixed parts, a concatenation, conditional, or lexically visible local const; null when none is written. */
function writtenText(node: ts.Expression | undefined, scopes: readonly LexicalScope[], seen = new Set<string>()): string | null {
  const expr = unwrap(node);
  if (!expr) return null;
  if (ts.isIdentifier(expr)) {
    for (let i = scopes.length - 1; i >= 0; i--) {
      if (!scopes[i]!.has(expr.text)) continue;
      const init = scopes[i]!.get(expr.text);
      if (!init) return null;
      const key = `${i}:${expr.text}`;
      if (seen.has(key)) return null;
      seen.add(key);
      try {
        return writtenText(init, scopes.slice(0, i + 1), seen);
      } finally {
        seen.delete(key);
      }
    }
    return null;
  }
  if (ts.isStringLiteralLike(expr)) return expr.text;
  if (ts.isTemplateExpression(expr)) return expr.head.text + expr.templateSpans.map(span => span.literal.text).join("");
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) return (writtenText(expr.left, scopes, seen) ?? "") + (writtenText(expr.right, scopes, seen) ?? "");
  if (ts.isConditionalExpression(expr)) return (writtenText(expr.whenTrue, scopes, seen) ?? "") + (writtenText(expr.whenFalse, scopes, seen) ?? "");
  return null;
}

const scriptKindOf = (file: string) =>
  /\.tsx$/u.test(file) ? ts.ScriptKind.TSX
    : /\.(?:js|mjs|cjs)$/u.test(file) ? ts.ScriptKind.JS
      : ts.ScriptKind.TS;
const sourceOf = (file: string, text: string) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKindOf(file));

/**
 * Every raise site in `isSource` files whose message is written in a person's words: `new ActionError(code, message)`, a raiser of
 * `defineErrorCodes` (`errors.reason(message, …)` or `errors[reason](message, …)`, by the name it is bound to anywhere in the
 * snapshot, including typed declarations and renamed imports), and `new Error(message)` / `Error(message)` and its plain kin.
 */
export function raiseMessagesInWords(snapshot: TranslationSnapshot, isSource: (file: string) => boolean): RaisedInWords[] {
  const sources: ts.SourceFile[] = [];
  for (const file of snapshot.files.filter(isSource)) {
    const text = snapshot.read(file);
    if (text !== null) sources.push(sourceOf(file, text));
  }
  const raisers = new Set<string>();
  for (const source of sources) for (const name of collectRaiserNames(source)) raisers.add(name);
  const found: RaisedInWords[] = [];
  for (const source of sources) {
    const scopes: LexicalScope[] = [];
    const at = (node: ts.Node, callee: string, message: ts.Expression | undefined) => {
      const text = writtenText(message, scopes);
      if (text !== null && PERSON_WORDS.test(text)) found.push({ file: source.fileName, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, callee });
    };
    const visit = (node: ts.Node) => {
      const pushed = isScopeBoundary(node);
      if (pushed) scopes.push(constStringsInScope(node));
      try {
        if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression)) {
          const name = node.expression.text;
          if (name === "ActionError") at(node, name, node.arguments?.[1]);
          else if (ERROR_CLASSES.has(name)) at(node, name, node.arguments?.[0]);
        } else if (ts.isCallExpression(node) && (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression))
          && ts.isIdentifier(node.expression.expression) && raisers.has(node.expression.expression.text)) {
          at(node, node.expression.getText(source), node.arguments[0]);
        }
        ts.forEachChild(node, visit);
      } finally {
        if (pushed) scopes.pop();
      }
    };
    visit(source);
  }
  return found;
}
