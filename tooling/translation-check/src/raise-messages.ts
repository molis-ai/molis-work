import ts from "typescript";
import type { TranslationSnapshot } from "./types.js";

/** A raise site whose message carries words in a person's language. */
export interface RaisedInWords { readonly file: string; readonly line: number; readonly callee: string }

// The one approved gate of batch 104-2 (decision 97): a raise site's message is a diagnostic for developers, in English. What a
// person reads is named by key. Han characters in the message are the floor this checks; it reads code the repository wrote, never
// a person's text, and decides nothing at run time.
const HAN = /\p{Script=Han}/u;
const ERROR_CLASSES = new Set(["Error", "TypeError", "RangeError"]);

/** The text written into a message: a literal, a template's fixed parts, a concatenation of those; null when none is written. */
function writtenText(node: ts.Expression | undefined): string | null {
  if (!node) return null;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return writtenText(node.expression);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(span => span.literal.text).join("");
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return (writtenText(node.left) ?? "") + (writtenText(node.right) ?? "");
  if (ts.isConditionalExpression(node)) return (writtenText(node.whenTrue) ?? "") + (writtenText(node.whenFalse) ?? "");
  return null;
}

const sourceOf = (file: string, text: string) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /x$/u.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/**
 * Every raise site in `isSource` files whose message is written in a person's words: `new ActionError(code, message)`, a raiser of
 * `defineErrorCodes` (`errors.reason(message, …)` or `errors[reason](message, …)`, by the name it is bound to anywhere in the
 * snapshot), and `new Error(message)` and its plain kin.
 */
export function raiseMessagesInWords(snapshot: TranslationSnapshot, isSource: (file: string) => boolean): RaisedInWords[] {
  const sources: ts.SourceFile[] = [];
  for (const file of snapshot.files.filter(isSource)) {
    const text = snapshot.read(file);
    if (text !== null) sources.push(sourceOf(file, text));
  }
  const raisers = new Set<string>();
  for (const source of sources) {
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)
        && ts.isIdentifier(node.initializer.expression) && node.initializer.expression.text === "defineErrorCodes") raisers.add(node.name.text);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  const found: RaisedInWords[] = [];
  for (const source of sources) {
    const at = (node: ts.Node, callee: string, message: ts.Expression | undefined) => {
      const text = writtenText(message);
      if (text !== null && HAN.test(text)) found.push({ file: source.fileName, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, callee });
    };
    const visit = (node: ts.Node) => {
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
        const name = node.expression.text;
        if (name === "ActionError") at(node, name, node.arguments?.[1]);
        else if (ERROR_CLASSES.has(name)) at(node, name, node.arguments?.[0]);
      } else if (ts.isCallExpression(node) && (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression))
        && ts.isIdentifier(node.expression.expression) && raisers.has(node.expression.expression.text)) {
        at(node, node.expression.getText(source), node.arguments[0]);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}
