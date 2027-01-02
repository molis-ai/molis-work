import path from "node:path";
import ts from "typescript";
import { STABLE_KEY } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { TranslationCallArgs, TranslationFileScan, TranslationSnapshot } from "./index.js";

type Wrappers = Map<string, Set<number>>;
type ReadModule = (from: string, specifier: string) => ts.SourceFile | null;
type KeyChoices = { keys: { key: string; inferred: boolean }[]; dynamic: boolean; prefix?: string };

// Only the repository flags source-language literals in its translation tables.
const HAN = /\p{Script=Han}/u;
export const ownerOf = (file: string) => {
  const parts = file.split("/");
  if (parts[0] === "plugins") return parts[2] ?? parts[1];
  if (["apps", "horizontal", "modules", "packages", "server"].includes(parts[0])) return parts[1] ?? parts[0];
  return parts[0];
};
export const nameOf = (name: ts.Node | undefined) => {
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text;
  return null;
};
export function unwrap(node: ts.Expression): ts.Expression;
export function unwrap(node: ts.Expression | undefined): ts.Expression | undefined;
export function unwrap(node: ts.Expression | undefined) {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node))) node = node.expression;
  return node;
}
// "a" + "b" + `c` is "abc"; null when any part is not a literal.
export const literalText = (node: ts.Expression | undefined): string | null => {
  node = unwrap(node);
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = literalText(node.left), right = literalText(node.right);
    return left !== null && right !== null ? left + right : null;
  }
  return null;
};
function bindingIn(pattern: ts.BindingName, text: string): ts.BindingElement | undefined {
  if (!ts.isObjectBindingPattern(pattern) && !ts.isArrayBindingPattern(pattern)) return undefined;
  for (const item of pattern.elements) {
    if (ts.isBindingElement(item) && nameOf(item.name) === text) return item;
  }
  return undefined;
}
const isNamedDecl = (statement: ts.Statement, text: string): statement is ts.FunctionDeclaration | ts.TypeAliasDeclaration | ts.InterfaceDeclaration =>
  (ts.isFunctionDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) && statement.name?.text === text;
// Use lexical declarations so a local variable cannot inherit another function's table or TextRef.
function declaration(id: ts.Identifier, readModule?: ReadModule): ts.Declaration | undefined {
  for (let scope: ts.Node | undefined = id.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope)) {
      for (const parameter of scope.parameters) {
        if (nameOf(parameter.name) === id.text) return parameter;
        const item = bindingIn(parameter.name, id.text);
        if (item) return item;
      }
    }
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      if (ts.isVariableStatement(statement)) for (const variable of statement.declarationList.declarations) {
        if (nameOf(variable.name) === id.text) return variable;
        const item = bindingIn(variable.name, id.text);
        if (item) return item;
      }
      if (isNamedDecl(statement, id.text)) return statement;
    }
    if (readModule && ts.isSourceFile(scope)) {
      const imported = importedName(scope, id.text, readModule);
      if (imported) for (const statement of imported.source.statements) {
        // A separate export list may give the local declaration another name. Only look inside its own file here.
        if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
          const item = statement.exportClause.elements.find(entry => entry.name.text === imported.name);
          const local = item?.propertyName ?? item?.name;
          if (local && ts.isIdentifier(local)) return declaration(local);
        }
        if (!ts.canHaveModifiers(statement) || !ts.getModifiers(statement)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
        if (isNamedDecl(statement, imported.name)) return statement;
        if (ts.isVariableStatement(statement)) for (const item of statement.declarationList.declarations) if (nameOf(item.name) === imported.name) return item;
      }
    }
  }
}

type FieldPath = readonly (string | null)[];

function allKeys(choices: (string[] | undefined)[]) {
  if (!choices.length || choices.includes(undefined)) return;
  return [...new Set(choices.flatMap(choice => choice ?? []))];
}

// A type query can vouch for a key only while the initializer preserves its literal types.
function literalKeys(node: ts.Expression, path: FieldPath, readModule?: ReadModule): string[] | undefined {
  if (ts.isIdentifier(node)) {
    const table = declaration(node, readModule);
    if (!table || !ts.isVariableDeclaration(table) || !(table.parent.flags & ts.NodeFlags.Const) || table.type) return;
    let value = table.initializer;
    while (value && (ts.isSatisfiesExpression(value) || ts.isParenthesizedExpression(value))) value = value.expression;
    if (!value || !ts.isAsExpression(value) || typeText(value.type) !== "const") return;
    node = unwrap(value.expression);
  }
  if (!path.length) return ts.isStringLiteralLike(node) && STABLE_KEY.test(node.text) ? [node.text] : undefined;
  const [field, ...rest] = path;
  if (ts.isArrayLiteralExpression(node)) return allKeys(node.elements.filter((_, i) => field == null || field === String(i))
    .map(item => literalKeys(item, rest, readModule)));
  if (ts.isObjectLiteralExpression(node)) return allKeys(node.properties.filter(item => field == null || field === nameOf(item.name))
    .map(item => ts.isPropertyAssignment(item) ? literalKeys(item.initializer, rest, readModule)
      : ts.isShorthandPropertyAssignment(item) ? literalKeys(item.name, rest, readModule) : undefined));
}

// (typeof LIST)[number], (typeof TABLE)[keyof typeof TABLE], or a nested table's value type.
function keyType(type: ts.TypeNode | undefined, readModule?: ReadModule, seen = new Set<ts.Node>()): string[] | undefined {
  if (!type || seen.has(type)) return;
  const next = new Set(seen).add(type);
  if (ts.isUnionTypeNode(type)) return allKeys(type.types.filter(part => part.kind !== ts.SyntaxKind.UndefinedKeyword
    && !(ts.isLiteralTypeNode(part) && (part.literal.kind === ts.SyntaxKind.NullKeyword || ts.isStringLiteral(part.literal) && !part.literal.text)))
    .map(part => keyType(part, readModule, next)));
  if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
    const alias = declaration(type.typeName, readModule);
    if (alias && ts.isTypeAliasDeclaration(alias)) return keyType(alias.type, readModule, next);
  }
  const path: (string | null)[] = [];
  while (ts.isIndexedAccessTypeNode(type) || ts.isParenthesizedTypeNode(type)) {
    if (ts.isParenthesizedTypeNode(type)) { type = type.type; continue; }
    path.unshift(ts.isLiteralTypeNode(type.indexType) ? nameOf(type.indexType.literal) : null);
    type = type.objectType;
  }
  if (path.length && ts.isTypeQueryNode(type) && ts.isIdentifier(type.exprName)) return literalKeys(type.exprName, path, readModule);
}

// Follow the selected member to its leaves. A Record, mapped type or tuple of plain strings proves nothing.
function tableType(type: ts.TypeNode | undefined, path: FieldPath, readModule?: ReadModule, seen = new Set<ts.Node>()): string[] | undefined {
  if (!type || seen.has(type)) return;
  if (!path.length) return keyType(type, readModule);
  const next = new Set(seen).add(type), [field, ...rest] = path;
  const member = (value?: ts.TypeNode) => tableType(value, rest, readModule, next);
  if (ts.isTypeQueryNode(type) && ts.isIdentifier(type.exprName)) return literalKeys(type.exprName, path, readModule);
  if (ts.isMappedTypeNode(type)) return member(type.type);
  if (ts.isTupleTypeNode(type)) return allKeys(type.elements.filter((_, i) => field == null || field === String(i))
    .map(item => member(ts.isNamedTupleMember(item) ? item.type : item)));
  if (ts.isTypeLiteralNode(type)) return allKeys(type.members.filter(item => field == null || nameOf(item.name) === field)
    .map(item => ts.isPropertySignature(item) ? member(item.type) : undefined));
  if (ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.ReadonlyKeyword) return tableType(type.type, path, readModule, next);
  if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return;
  if (type.typeName.text === "Record") return member(type.typeArguments?.[1]);
  if (["Readonly", "Partial"].includes(type.typeName.text)) return tableType(type.typeArguments?.[0], path, readModule, next);
  const alias = declaration(type.typeName, readModule);
  if (alias && ts.isTypeAliasDeclaration(alias)) return tableType(alias.type, path, readModule, next);
}

type SdkTables = (name: string, index: number) => readonly ts.Expression[];
type Tables = (node: ts.Expression, path?: FieldPath) => string[] | undefined;

// Select before collecting. Only a computed index reads all entries at that level.
function tableReader(repository: boolean, readModule?: ReadModule, sdkTables?: SdkTables): Tables {
  const visiting = new Set<ts.Node>();
  const read: Tables = (value, path = []) => {
    const node = unwrap(value);
    if (visiting.has(node)) return;
    visiting.add(node);
    const result = values(node, path);
    visiting.delete(node);
    return result;
  };
  function values(node: ts.Expression, path: FieldPath): string[] | undefined {
    if (ts.isStringLiteralLike(node)) return !path.length && (STABLE_KEY.test(node.text) || repository && HAN.test(node.text)) ? [node.text] : [];
    if (ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node)) {
      const [field, ...rest] = path;
      const selected = ts.isObjectLiteralExpression(node)
        ? node.properties.flatMap(item => {
          if (field != null && field !== nameOf(item.name)) return [];
          return ts.isPropertyAssignment(item) ? [item.initializer] : ts.isShorthandPropertyAssignment(item) ? [item.name] : [];
        })
        : node.elements.filter((_, index) => field == null || field === String(index));
      if (!selected.length) return ts.isObjectLiteralExpression(node) && !node.properties.length ? [] : undefined;
      return allKeys(selected.map(value => read(value, rest)));
    }
    if (ts.isPropertyAccessExpression(node)) {
      if (repository && node.name.text === "text_key") return [];
      return read(node.expression, [node.name.text, ...path]);
    }
    if (ts.isElementAccessExpression(node)) {
      const field = ts.isNumericLiteral(node.argumentExpression) ? node.argumentExpression.text : literalText(node.argumentExpression);
      return read(node.expression, [field, ...path]);
    }
    if (ts.isCallExpression(node)) {
      if (calleeText(node.expression) === "Object.freeze" && node.arguments[0]) return read(node.arguments[0], path);
      if (!repository) return;
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "trim") return read(node.expression.expression, path);
      if (!ts.isIdentifier(node.expression)) return;
      const imported = readModule && importedName(node.getSourceFile(), node.expression.text, readModule);
      if (imported?.specifier === "@molis-ai/molis-work-contracts/platform/plugin-agent" && imported.name === "skillDisplayKey") return [];
      const fn = declaration(node.expression, readModule);
      if (!fn) return;
      const keys = ts.isFunctionDeclaration(fn) && keyType(fn.type, readModule);
      if (keys) return keys;
      const body = ts.isFunctionDeclaration(fn) ? fn.body : ts.isVariableDeclaration(fn) && fn.initializer && ts.isArrowFunction(fn.initializer) ? fn.initializer.body : undefined;
      if (!body) return;
      if (!ts.isBlock(body)) return read(body, path);
      const returns = body.statements.filter(ts.isReturnStatement);
      if (returns.length === 1 && returns[0].expression) return read(returns[0].expression, path);
    }
    if (ts.isConditionalExpression(node) || ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      const left = read(ts.isConditionalExpression(node) ? node.whenTrue : node.left, path);
      const right = read(ts.isConditionalExpression(node) ? node.whenFalse : node.right, path);
      return left && right ? [...left, ...right] : undefined;
    }
    if (!ts.isIdentifier(node)) return node.kind === ts.SyntaxKind.NullKeyword ? [] : undefined;
    if (node.text === "undefined") return [];
    const item = declaration(node, readModule);
    if (!item) return;
    if (ts.isBindingElement(item)) {
      const pattern = item.parent, variable = pattern.parent;
      const field = ts.isArrayBindingPattern(pattern) ? String(pattern.elements.indexOf(item)) : nameOf(item.propertyName ?? item.name);
      if (repository && field === "text_key") return [];
      if (ts.isParameter(variable)) return tableType(variable.type, [field, ...path], readModule);
      if (ts.isVariableDeclaration(variable) && variable.initializer) return read(variable.initializer, [field, ...path]);
    }
    if (!ts.isVariableDeclaration(item) && !ts.isParameter(item)) return;
    if (repository && item.type && path.at(-1) === "key" && textReferenceType(item.type, path.slice(0, -1), readModule)) return [];
    if (ts.isParameter(item)) {
      // The SDK takes each owner's literal table as a const generic. Read the arguments, never the generic constraint.
      const fn = item.parent;
      if (sdkTables && ts.isFunctionDeclaration(fn) && fn.name && item.type && fn.typeParameters
        && fn.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
        const type = ts.isIntersectionTypeNode(item.type) ? item.type.types[0] : item.type;
        if (ts.isTypeReferenceNode(type) && fn.typeParameters.some(parameter => parameter.name.text === typeText(type.typeName)
          && parameter.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ConstKeyword))) {
          return allKeys(sdkTables(fn.name.text, fn.parameters.indexOf(item)).map(argument => literalKeys(unwrap(argument), path, readModule)));
        }
      }
      return tableType(item.type, path, readModule);
    }
    const keys = repository && !path.length && keyType(item.type, readModule);
    if (keys) return keys;
    if (!item.initializer || !(item.parent.flags & ts.NodeFlags.Const)) return;
    const value = unwrap(item.initializer);
    const selected = read(value, path);
    if (!selected && repository && path[0] === "key" && ts.isObjectLiteralExpression(value) && value.properties.some(property => isTextKey(property, repository))) return [];
    return selected;
  }
  return read;
}

function keysOf(argument: ts.Expression, table: Tables, inferred: boolean): KeyChoices {
  const node = unwrap(argument);
  const direct = literalText(node);
  if (direct !== null) return { keys: [{ key: direct, inferred }], dynamic: false };
  const pair = ts.isConditionalExpression(node) ? [node.whenTrue, node.whenFalse] as const
    : ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.BarBarToken || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
      ? [node.left, node.right] as const : undefined;
  if (pair) {
    const a = keysOf(pair[0], table, inferred), b = keysOf(pair[1], table, inferred);
    return { keys: [...a.keys, ...b.keys], dynamic: a.dynamic || b.dynamic, prefix: a.prefix ?? b.prefix };
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return { keys: [], dynamic: true, prefix: literalText(node.left) ?? undefined };
  }
  const values = table(node);
  if (values) return { keys: values.map(key => ({ key, inferred: true })), dynamic: false };
  if (ts.isTemplateExpression(node)) return { keys: [], dynamic: true, prefix: node.head.text };
  return { keys: [], dynamic: true };
}

const isTextRefName = (name: string) => name.endsWith("TextRef") || name === "ActionErrorText";

function textReferenceType(type: ts.TypeNode, path: FieldPath = [], readModule?: ReadModule): boolean {
  if (ts.isUnionTypeNode(type)) return type.types.some(part => textReferenceType(part, path, readModule));
  if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
    if (!path.length && isTextRefName(type.typeName.text)) return true;
    const shape = declaration(type.typeName, readModule);
    if (!shape || !ts.isInterfaceDeclaration(shape)) return false;
    if (!path.length) {
      return shape.members.some(member => nameOf(member.name) === "key")
        && shape.members.every(member => textFields.has(nameOf(member.name) ?? ""));
    }
    const field = shape.members.find(member => nameOf(member.name) === path[0]);
    return !!field && ts.isPropertySignature(field) && !!field.type && textReferenceType(field.type, path.slice(1), readModule);
  }
  return !path.length && ts.isTypeLiteralNode(type) && type.members.some(member => nameOf(member.name) === "key")
    && type.members.every(member => textFields.has(nameOf(member.name) ?? ""));
}

function namedTextReferenceType(type: ts.TypeNode): boolean {
  if (ts.isParenthesizedTypeNode(type)) return namedTextReferenceType(type.type);
  if (ts.isUnionTypeNode(type)) return type.types.some(namedTextReferenceType);
  if (!ts.isTypeReferenceNode(type)) return false;
  const name = ts.isIdentifier(type.typeName) ? type.typeName.text : type.typeName.right.text;
  if (name === "Readonly" && type.typeArguments?.length === 1) return namedTextReferenceType(type.typeArguments[0]);
  return isTextRefName(name);
}

function outerExpression(node: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  return node;
}

function textRefContext(object: ts.ObjectLiteralExpression): { outer: ts.Expression; parent: ts.Node } {
  let outer: ts.Expression = outerExpression(object);
  for (;;) {
    if (ts.isAsExpression(outer.parent) && outer.parent.expression === outer && typeText(outer.parent.type) === "const") {
      outer = outerExpression(outer.parent);
      continue;
    }
    if (ts.isConditionalExpression(outer.parent) && outer.parent.condition !== outer) {
      outer = outerExpression(outer.parent);
      continue;
    }
    return { outer, parent: outer.parent };
  }
}

function hasExplicitTextRefType(outer: ts.Expression, parent: ts.Node): boolean {
  if ((ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent)) && parent.initializer === outer) {
    return !!parent.type && namedTextReferenceType(parent.type);
  }
  if ((ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)) && parent.expression === outer) {
    return namedTextReferenceType(parent.type);
  }
  if (ts.isReturnStatement(parent) && parent.expression === outer) {
    const fn = ts.findAncestor(parent, ts.isFunctionLike);
    return !!fn?.type && namedTextReferenceType(fn.type);
  }
  if (ts.isArrowFunction(parent) && parent.body === outer) {
    return !!parent.type && namedTextReferenceType(parent.type);
  }
  return false;
}

const textFields = new Set(["owner", "key", "args", "fallback"]);
// A lone `{ key }` handed to a function as its only argument is as often a record's, a cache entry's or a query's key
// (`lookup({ key })`) as a word's, and the call does not say which. It is a TextRef there only when the function reads
// words (`say`, `*.text`); a key written out as a literal counts as mentioned wherever it stands.
const hasTranslator = (callee: string, names: ReadonlySet<string>) => {
  const name = callee.endsWith(".text") ? callee.slice(0, -5) : callee;
  return names.has(name) || name.startsWith("this.") && names.has(name.slice(5));
};
const readsWords = (callee: ts.Expression, sayAliases?: Set<string>, reference?: Reference) => {
  if (ts.isIdentifier(callee) && callee.text === "say") return true;
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === "text") return true;
  if (sayAliases?.size && reference) {
    const target = reference(callee);
    if (target && hasTranslator(target, sayAliases)) return true;
  }
  return false;
};
/**
 * The words of a `defineErrorCodes` raiser, `errors.reason(message, { key, args? }, details?)`: the second argument of a call of a
 * member of a name bound to `defineErrorCodes(...)` (`raisers`, read from the sources), whatever names the message (a literal, a
 * variable, words read for it). Another call with a `{ key }` second argument (`client.invoke(action, { key })`) passes data.
 */
function raisedWords(call: ts.Node, argument: ts.Expression, raisers?: ReadonlySet<string>): call is ts.CallExpression {
  if (!raisers || !ts.isCallExpression(call) || call.arguments.length < 2 || call.arguments.length > 3 || call.arguments[1] !== argument) return false;
  if (!ts.isPropertyAccessExpression(call.expression) && !ts.isElementAccessExpression(call.expression)) return false;
  return ts.isIdentifier(call.expression.expression) && raisers.has(call.expression.expression.text);
}

/** Collect `defineErrorCodes` local aliases (including renamed imports) in a source file. */
function defineErrorCodesAliases(source: ts.SourceFile): Set<string> {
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

/** The names bound to `defineErrorCodes(...)` in these sources, extracted via the TypeScript AST (handles type annotations, casts, and renamed imports). */
function raiserNames(texts: Iterable<string>): Set<string> {
  const names = new Set<string>();
  for (const text of texts) {
    if (!text.includes("defineErrorCodes")) continue;
    for (const name of collectRaiserNames(sourceOf("source.tsx", text))) names.add(name);
  }
  return names;
}

function isTextKey(
  node: ts.Node,
  repository = true,
  sayAliases?: Set<string>,
  reference?: Reference,
  raisers?: ReadonlySet<string>,
): node is ts.PropertyAssignment | ts.ShorthandPropertyAssignment {
  if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node)) return false;
  const name = nameOf(node.name);
  if (name === "text_key") return true;
  const object = node.parent;
  if (name !== "key" || !ts.isObjectLiteralExpression(object)) return false;
  const fields = object.properties.filter(field => !ts.isSpreadAssignment(field));
  if (fields.some(field => !textFields.has(nameOf(field.name) ?? ""))) return false;
  if (ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.initializer)) return false;
  const { outer, parent } = textRefContext(object);
  if (hasExplicitTextRefType(outer, parent)) return true;
  if (ts.isCallExpression(parent) && parent.arguments[0] === outer && readsWords(parent.expression, sayAliases, reference)) return true;
  if (raisedWords(parent, outer, raisers) && ts.isPropertyAssignment(node) && object.properties.length === fields.length
    && fields.every(field => { const fieldName = nameOf(field.name); return fieldName === "key" || fieldName === "args"; })) return true;
  // In third-party plugin mode, heuristic `{ key }` data literals must not block packaging;
  // only explicit `text_key`, explicit `TextRef` annotations, `say`/`*.text` refs, and a raiser's ActionErrorText qualify.
  if (!repository) return false;
  if (fields.length > 1 || ts.isVariableDeclaration(object.parent) && object.parent.type && textReferenceType(object.parent.type)) return true;
  // A lone key in a partial update or a request's data argument also names records and resources.
  if (object.properties.length > 1 || ts.isCallExpression(object.parent)) return false;
  if (ts.isReturnStatement(object.parent)) {
    const fn = ts.findAncestor(object.parent, ts.isFunctionLike);
    return !fn?.type || textReferenceType(fn.type);
  }
  if (ts.isConditionalExpression(object.parent) && (ts.isSpreadAssignment(outerExpression(object.parent).parent)
    || ts.isObjectLiteralExpression(object.parent.whenFalse) && !object.parent.whenFalse.properties.length)) return false;
  return ts.isShorthandPropertyAssignment(node) || node.initializer.kind !== ts.SyntaxKind.FalseKeyword;
}

function importedName(source: ts.SourceFile, name: string, readModule: ReadModule) {
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteralLike(node.moduleSpecifier)) continue;
    const bindings = node.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const binding = bindings.elements.find(item => item.name.text === name);
    if (!binding) continue;
    const target = readModule(source.fileName, node.moduleSpecifier.text);
    if (!target) continue;
    const exported = binding.propertyName?.text ?? name;
    const found = exportingModule(target, exported, readModule) ?? { source: target, name: exported };
    return { source: found.source, specifier: node.moduleSpecifier.text, name: found.name };
  }
}

const exportedHere = (source: ts.SourceFile, name: string) => source.statements.some(statement =>
  ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)
    && statement.exportClause.elements.some(item => item.name.text === name)
  || ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
    && (ts.isVariableStatement(statement) ? statement.declarationList.declarations.some(item => nameOf(item.name) === name)
      : (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isTypeAliasDeclaration(statement)
        || ts.isInterfaceDeclaration(statement) || ts.isEnumDeclaration(statement)) && statement.name?.text === name));

/**
 * The module that exports `name` itself, followed through `export { a as name } from` and `export * from`: a package's entry
 * re-exports what its files define, and a word read through it is the defining file's.
 */
function exportingModule(source: ts.SourceFile, name: string, readModule: ReadModule, seen = new Set<string>()): { source: ts.SourceFile; name: string } | undefined {
  const key = source.fileName + ":" + name;
  if (seen.has(key)) return;
  seen.add(key);
  if (exportedHere(source, name)) return { source, name };
  const stars: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier || !ts.isStringLiteralLike(statement.moduleSpecifier)) continue;
    if (!statement.exportClause) { stars.push(statement.moduleSpecifier.text); continue; }
    if (!ts.isNamedExports(statement.exportClause)) continue;
    const item = statement.exportClause.elements.find(item => item.name.text === name);
    if (!item) continue;
    // A name re-exported from a module the scan cannot read is that module's, not a same-named export behind an `export *`.
    const from = readModule(source.fileName, statement.moduleSpecifier.text);
    return from ? exportingModule(from, item.propertyName?.text ?? name, readModule, seen) : undefined;
  }
  for (const specifier of stars) {
    const from = readModule(source.fileName, specifier);
    const found = from && exportingModule(from, name, readModule, seen);
    if (found) return found;
  }
}

// `a.b.c`, `this.t` or `L` as text; null for anything computed.
const calleeText = (expression: ts.Expression): string | null => {
  if (ts.isIdentifier(expression)) return expression.text;
  if (expression.kind === ts.SyntaxKind.ThisKeyword) return "this";
  if (ts.isPropertyAccessExpression(expression)) {
    const inner = calleeText(expression.expression);
    return inner === null ? null : `${inner}.${expression.name.text}`;
  }
  return null;
};

type Reference = (expression: ts.Expression) => string | null;

// Bind only this file, without loading the plugin's dependencies. A parameter or local function shadowing an
// SDK import (or a wrapper) has a different declaration, even when both are spelled the same way.
function pluginReference(source: ts.SourceFile): Reference {
  const options = { allowJs: true, noLib: true, noResolve: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = file => file === source.fileName ? source : undefined;
  host.fileExists = file => file === source.fileName;
  host.readFile = file => file === source.fileName ? source.text : undefined;
  host.directoryExists = () => false;
  let checker: ts.TypeChecker | undefined;
  function reference(node: ts.Expression): string | null {
    if (ts.isPropertyAccessExpression(node)) {
      const base = reference(node.expression);
      if (base) return `${base}.${node.name.text}`;
    }
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return null;
    checker ??= ts.createProgram([source.fileName], options, host).getTypeChecker();
    const symbol = ts.isIdentifier(node) && ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.[0];
    return declaration ? String(declaration.pos) : null;
  }
  return reference;
}

const NO_ARGUMENTS = Object.freeze([]);
const FIRST_ARGUMENT = Object.freeze([0]);
const argumentIndexes = (callee: string | null, wrappers: Wrappers, declared: Set<string>): readonly number[] => {
  if (!callee) return NO_ARGUMENTS;
  if (hasTranslator(callee, declared)) return FIRST_ARGUMENT;
  const indexes = wrappers.get(callee) ?? wrappers.get(callee.startsWith("this.") ? callee.slice(5) : callee);
  return indexes ? [...indexes].sort((a, b) => a - b) : NO_ARGUMENTS;
};
// A const alias of the actual SDK/typed translator keeps its first argument, including an alias inside a browser script.
function textAliases(tree: ts.SourceFile, names: Set<string>, reference: Reference) {
  const aliases: [string, string][] = [], declared = new Set(names);
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.parent.flags & ts.NodeFlags.Const && ts.isIdentifier(node.name) && node.initializer) {
      const value = reference(unwrap(node.initializer)), name = reference(node.name);
      if (value && name) aliases.push([name, value]);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  for (let last = -1; last !== declared.size;) {
    last = declared.size;
    for (const [alias, value] of aliases) if (hasTranslator(value, declared)) declared.add(alias);
  }
  return declared;
}

// Functions that hand parameters to a translator are translators within their file, by name (their callers carry the keys, so
// the forwarding call itself is not a dynamic call). Every forwarded parameter counts, not only the first: a function that
// translates a title and a hint has two keys at every call. `seed` is what the other files of the same browser program have
// already shown (linkPrograms). A few rounds settle chains (`button` -> `tx` -> `L`) and wrappers that gain a second parameter
// once the callee they forward to is known.
const discoverWrappers = (
  tree: ts.SourceFile,
  declared: Set<string>,
  reference: Reference,
  seed?: Wrappers,
  repository = true,
  sayAliases?: Set<string>,
) => {
  const binding = (node: ts.Node) => ts.isIdentifier(node) ? reference(node) : nameOf(node);
  const bindings: { name: string; fn: ts.FunctionLikeDeclaration }[] = [];
  const functionLike = (node: ts.Expression | undefined) => { const inner = unwrap(node); return inner && (ts.isArrowFunction(inner) || ts.isFunctionExpression(inner)) ? inner : null; };
  const visit = (node: ts.Node) => {
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name && node.body) {
      const name = binding(node.name);
      if (name) bindings.push({ name, fn: node });
    } else if (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) {
      const name = binding(node.name), fn = functionLike(node.initializer);
      if (name && fn) bindings.push({ name, fn });
    }
    if (repository && (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && !ts.isVariableDeclaration(node.parent) && !ts.isPropertyAssignment(node.parent)) {
      bindings.push({ name: "", fn: node });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  const localNames = new Set(bindings.map(binding => binding.name));
  const wrappers = new Map([...(seed ?? [])].filter(([name]) => !localNames.has(name)).map(([name, indexes]) => [name, new Set(indexes)])), forwards = new Set<ts.Expression>();
  for (;;) {
    let changed = false;
    for (const { name, fn } of bindings) {
      if (!fn.body) continue;
      const parameters = fn.parameters.map((parameter) => (ts.isIdentifier(parameter.name) ? reference(parameter.name) : null));
      const found = new Set<number>(), handed: ts.Identifier[] = [];
      const inspect = (node: ts.Node) => {
        const forward = (argument: ts.Expression | undefined) => {
          if (!argument || !ts.isIdentifier(argument)) return;
          const name = reference(argument);
          if (name && parameters.includes(name)) { handed.push(argument); found.add(parameters.indexOf(name)); }
        };
        if (ts.isCallExpression(node)) {
          for (const index of argumentIndexes(reference(node.expression), wrappers, declared)) forward(unwrap(node.arguments[index]));
        } else if (isTextKey(node, repository, sayAliases, reference)) {
          forward(ts.isPropertyAssignment(node) ? unwrap(node.initializer) : node.name);
        }
        ts.forEachChild(node, inspect);
      };
      inspect(fn.body);
      if (!found.size) continue;
      handed.forEach((argument) => forwards.add(argument));
      if (!name) continue;
      const known = wrappers.get(name) ?? new Set();
      if ([...found].some((index) => !known.has(index))) { wrappers.set(name, new Set([...known, ...found])); changed = true; }
    }
    if (!changed) break;
  }
  return { wrappers, forwards };
};

// Embedded browser programs can forward keys across nearby source files.
const resolveModule = (from: string, specifier: string, known: Set<string>) => {
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
  const stem = joined.replace(/\.m?js$/, "");
  return [`${stem}.ts`, `${stem}.mts`, `${joined}.ts`, `${stem}/index.ts`].find((candidate) => known.has(candidate)) ?? null;
};
const mergeInto = (into: Wrappers, from: Wrappers) => {
  let grew = false;
  for (const [name, indexes] of from) {
    const known = into.get(name) ?? new Set();
    for (const index of indexes) if (!known.has(index)) { known.add(index); grew = true; }
    into.set(name, known);
  }
  return grew;
};

/**
 * A browser program is often several files: `client.ts` defines `tx` and `button`, and joins the script constants of
 * `client-views.ts` and `client-flows.ts`, which call them without defining them. So the wrappers of the browser scripts of one
 * owner's files that import one another are shared among those files (by name, with every forwarded parameter), and a file
 * next to such a script (it imports one, or one imports it) is read with them too. A name that two scripts of one program
 * define differently is a translator for the parameters either one forwards, which is the safe side for a check that looks
 * for Chinese with no English.
 */
function linkPrograms(scans: Map<string, TranslationFileScan>, rescan: (file: string, shared: Wrappers) => TranslationFileScan) {
  const known = new Set(scans.keys());
  const near = new Map<string, Set<string>>();
  const link = (a: string, b: string) => near.set(a, (near.get(a) ?? new Set()).add(b));
  for (const [file, scan] of scans) {
    for (const specifier of scan.imports) {
      const target = resolveModule(file, specifier, known);
      if (target && target !== file && ownerOf(target) === ownerOf(file)) { link(file, target); link(target, file); }
    }
  }
  const scripted = new Set([...scans.values()].filter((scan) => scan.scripts > 0).map((scan) => scan.file));
  const seen = new Set<string>(), seeds = new Map<string, Wrappers>();
  for (const start of scripted) {
    if (seen.has(start)) continue;
    const members: string[] = [], queue = [start];
    for (seen.add(start); queue.length;) {
      const file = queue.pop()!;
      members.push(file);
      for (const next of near.get(file) ?? []) if (scripted.has(next) && !seen.has(next)) { seen.add(next); queue.push(next); }
    }
    const pool: Wrappers = new Map();
    for (const file of members) mergeInto(pool, scans.get(file)!.scriptWrappers);
    if (!pool.size) continue;
    // Several files: read each again with what the others define, until no file learns another wrapper (`section` in one
    // file calls `tx` in another, and `field` in a third calls `section`).
    for (let round = 0; members.length > 1 && round < 4; round++) {
      let grew = false;
      for (const file of members) {
        const scan = rescan(file, pool);
        scans.set(file, scan);
        grew = mergeInto(pool, scan.scriptWrappers) || grew;
      }
      if (!grew) break;
    }
    for (const file of members) for (const next of near.get(file) ?? []) {
      if (scripted.has(next)) continue;
      const shared = seeds.get(next) ?? new Map();
      mergeInto(shared, pool);
      seeds.set(next, shared);
    }
  }
  for (const [file, shared] of seeds) {
    const scan = rescan(file, shared);
    scans.set(file, scan);
  }
}

export const sourceOf = (file: string, text: string, js = false) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, js ? ts.ScriptKind.JS : undefined);
/** What a source file says, each comment blanked in its place: what stands in one is said to whoever reads the code, and is no part of what it does. */
export function withoutComments(file: string, text: string): string {
  const source = sourceOf(file, text), spans: [from: number, to: number][] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJSDoc(node)) { spans.push([node.pos, node.end]); return; }
    const parts = node.getChildren(source);
    // Whatever stands before a token and is no part of it is space or a comment.
    if (parts.length) parts.forEach(visit); else spans.push([node.getFullStart(), node.getStart(source)]);
  };
  visit(source);
  let said = "", at = 0;
  for (const [from, to] of spans.sort(([a], [b]) => a - b)) if (to > at) {
    said += text.slice(at, Math.max(at, from)) + text.slice(Math.max(at, from), to).replace(/[^\n]/gu, " ");
    at = to;
  }
  return said + text.slice(at);
}
const SDK = "@molis-ai/molis-work-plugin-sdk";
const PLATFORM_SCOPE = "@molis-ai/molis-work-";
const SDK_UI = SDK + "/ui";
// A CommonJS import must target the SDK itself and use the module loader, never a local function called require.
function requiresUi(node: ts.Expression | undefined, reference: Reference) {
  if (!node || !ts.isCallExpression(node) || node.arguments.length !== 1) return false;
  const [specifier] = node.arguments;
  return ts.isStringLiteral(specifier) && specifier.text === SDK_UI
    && ts.isIdentifier(node.expression) && node.expression.text === "require" && reference(node.expression) === null;
}
const sdkTranslators = (source: ts.SourceFile, reference: Reference, repository: boolean) => {
  const names = new Set<string>();
  const sayNames = new Set<string>();
  const addNamespace = (node: ts.Identifier) => {
    const target = reference(node);
    if (!target) return;
    names.add(`${target}.t`);
    names.add(`${target}.tryUiText`);
    sayNames.add(`${target}.say`);
  };
  const addNamed = (local: ts.Identifier, exported: string) => {
    const target = reference(local);
    if (!target) return;
    if (exported === "t" || exported === "tryUiText") names.add(target);
    else if (exported === "say") sayNames.add(target);
  };
  for (const statement of source.statements) {
    if (!repository && ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (!requiresUi(initializer, reference)) continue;
        if (ts.isIdentifier(name)) addNamespace(name);
        if (ts.isObjectBindingPattern(name)) for (const item of name.elements) {
          if (ts.isIdentifier(item.name)) addNamed(item.name, nameOf(item.propertyName ?? item.name) ?? "");
        }
      }
    }
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier)
      || statement.moduleSpecifier.text !== SDK_UI || (!repository && statement.importClause?.isTypeOnly)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) addNamespace(bindings.name);
    if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) {
      if (!repository && item.isTypeOnly) continue;
      addNamed(item.name, item.propertyName?.text ?? item.name.text);
    }
  }
  return { names, sayNames };
};
// Recognize the typed text port as well as SDK imports. Follow a named function type through local imports so
// an injected Say/TranslateText parameter is checked without a list of files or receiver names.
const typeText = (node?: ts.Node) => node?.getText().replace(/\s+/gu, "") ?? "";
function translatorShape(parameters: readonly ts.ParameterDeclaration[], returns?: ts.TypeNode) {
  const vars = typeText(parameters[1]?.type);
  return parameters.length >= 2 && typeText(parameters[0].type) === "string"
    && (/^(?:Readonly<)?Record<string,(?:string\|number|number\|string)>(?:>)?$/u.test(vars)
      || vars === "TextValues" || vars === "TextArgs" || vars === "Readonly<TextArgs>")
    && (!returns || typeText(returns) === "string");
}

function translatorType(type: ts.TypeNode | undefined, source: ts.SourceFile, readModule?: ReadModule, seen = new Set<string>()): boolean {
  if (!type) return false;
  if (ts.isFunctionTypeNode(type)) return translatorShape(type.parameters, type.type);
  if (ts.isParenthesizedTypeNode(type)) return translatorType(type.type, source, readModule, seen);
  if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return false;
  return translatorAlias(type.typeName.text, source, readModule, seen);
}

function translatorAlias(name: string, source: ts.SourceFile, readModule: ReadModule | undefined, seen: Set<string>): boolean {
  const key = source.fileName + ":" + name;
  if (seen.has(key)) return false;
  seen.add(key);
  const alias = source.statements.find((node): node is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(node) && node.name.text === name);
  if (alias) return translatorType(alias.type, source, readModule, seen);
  const imported = readModule && importedName(source, name, readModule);
  return !!imported && translatorAlias(imported.name, imported.source, readModule, seen);
}

function declaredTranslators(source: ts.SourceFile, readModule?: ReadModule) {
  const names = new Set<string>();
  // Top-level functions/consts that are NOT translators themselves (e.g. a multi-arg wrapper `export const t = (translate, key) => ...`)
  // must not be shadowed into file-level translators by an unrelated local parameter of the same name elsewhere in the file.
  const topLevelNonTranslators = new Set<string>();
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && !translatorShape(statement.parameters, statement.type)) {
      topLevelNonTranslators.add(statement.name.text);
    } else if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        const name = nameOf(decl.name);
        if (!name || translatorType(decl.type, source, readModule)) continue;
        const init = unwrap(decl.initializer);
        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && !translatorShape(init.parameters, init.type)) {
          topLevelNonTranslators.add(name);
        }
      }
    }
  }
  const visit = (node: ts.Node) => {
    if (ts.isParameter(node) || ts.isPropertySignature(node) || ts.isPropertyDeclaration(node) || ts.isVariableDeclaration(node) || ts.isMethodSignature(node)) {
      const name = nameOf(node.name);
      if (name && !(ts.isParameter(node) && topLevelNonTranslators.has(name))
        && (ts.isMethodSignature(node) ? translatorShape(node.parameters, node.type) : translatorType(node.type, source, readModule))) {
        names.add(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}
const SDK_TRANSLATORS = new Set(["t", "tryUiText"]);
/** Walk each intersection arm with the member being indexed. A Pick of icons says nothing about a local t. */
function sdkUiType(type: ts.TypeNode, member: string, readModule: ReadModule): boolean {
  type Query = "sdk" | "field" | "key";
  type Argument = { type: ts.TypeNode; scope: Scope; seen: ReadonlySet<ts.TypeNode> };
  type Scope = ReadonlyMap<string, Argument>;
  const anyMatch = (choices: (boolean | undefined)[]) => choices.includes(true) ? true : choices.includes(undefined) ? undefined : false;
  function hasField(members: ts.NodeArray<ts.TypeElement>) {
    return anyMatch(members.map(field => {
      if (ts.isIndexSignatureDeclaration(field)) return field.parameters[0]?.type?.kind === ts.SyntaxKind.StringKeyword ? true : undefined;
      if (!field.name) return false;
      const name = nameOf(field.name);
      return name === null ? undefined : name === member;
    }));
  }
  // A type argument (including an entire intersection) belongs to its caller. A default belongs to the alias.
  function visit(node: ts.TypeNode, query: Query, scope: Scope, seen: ReadonlySet<ts.TypeNode>, inPart = false): boolean | undefined {
    if (seen.has(node)) return;
    const next = new Set(seen).add(node);
    const check = (child: ts.TypeNode) => visit(child, query, scope, next, inPart);
    if (ts.isParenthesizedTypeNode(node)) return check(node.type);
    if (ts.isTypeReferenceNode(node) || ts.isExpressionWithTypeArguments(node)) {
      const name = ts.isTypeReferenceNode(node) ? node.typeName : node.expression;
      if (!ts.isIdentifier(name)) return;
      const argument = scope.get(name.text);
      if (argument) return visit(argument.type, query, argument.scope, argument.seen, inPart);
      const alias = declaration(name, readModule);
      if (alias && (ts.isTypeAliasDeclaration(alias) || ts.isInterfaceDeclaration(alias))) {
        const params = new Map<string, Argument>();
        alias.typeParameters?.forEach((param, i) => {
          const arg = node.typeArguments?.[i];
          if (arg) params.set(param.name.text, { type: arg, scope, seen: next });
          else if (param.default) params.set(param.name.text, { type: param.default, scope: new Map(params), seen: next });
        });
        if (ts.isTypeAliasDeclaration(alias)) return visit(alias.type, query, params, next, inPart);
        if (query !== "field") return;
        const bases = alias.heritageClauses?.flatMap(clause => clause.types.map(base => visit(base, "field", params, next))) ?? [];
        return anyMatch([hasField(alias.members), ...bases]);
      }
      if (alias || query === "key") return;
      const utility = name.text, [base, keys] = node.typeArguments ?? [];
      if (!base || !["Pick", "Omit", "Readonly", "Partial", "Required"].includes(utility)) return;
      // An indexed member of a single port must come from that port. Only a choice between sources needs proof of membership.
      if (keys && (inPart || query === "field")) {
        const chosen = visit(keys, "key", scope, next);
        if (chosen === undefined) return;
        if (chosen !== (utility === "Pick")) return false;
      }
      return check(base);
    }
    if (query === "key") {
      if (ts.isLiteralTypeNode(node)) return nameOf(node.literal) === member;
      if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.KeyOfKeyword) return visit(node.type, "field", scope, next);
      if (ts.isUnionTypeNode(node)) return anyMatch(node.types.map(check));
      return;
    }
    if (ts.isIntersectionTypeNode(node)) return anyMatch(node.types.map(part => visit(part, query, scope, next, true)));
    if (query === "field" && ts.isTypeLiteralNode(node)) return hasField(node.members);
    let specifier: string | undefined;
    if (ts.isImportTypeNode(node) && node.isTypeOf && !node.qualifier && ts.isLiteralTypeNode(node.argument)
      && ts.isStringLiteral(node.argument.literal)) specifier = node.argument.literal.text;
    if (ts.isTypeQueryNode(node) && ts.isIdentifier(node.exprName)) {
      for (const statement of node.getSourceFile().statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier)) continue;
        const binding = statement.importClause?.namedBindings;
        if (binding && ts.isNamespaceImport(binding) && binding.name.text === node.exprName.text) specifier = statement.moduleSpecifier.text;
      }
    }
    if (!specifier) return;
    if (specifier === SDK_UI) return true;
    if (query !== "field") return false;
    const source = readModule(node.getSourceFile().fileName, specifier);
    return source ? !!exportingModule(source, member, readModule) : undefined;
  }
  return visit(type, "sdk", new Map(), new Set()) === true;
}
/** Whether what a file exports under this name is the SDK's own translator: passed on as it came, or a variable typed as it (`Renderers["t"]`). */
const isSdkTranslator = (source: ts.SourceFile, name: string, readModule: ReadModule) => source.statements.some(node => {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    if (!node.moduleSpecifier || !ts.isStringLiteralLike(node.moduleSpecifier) || node.moduleSpecifier.text !== SDK_UI) return false;
    const names = ts.isExportDeclaration(node) ? node.exportClause : node.importClause?.namedBindings;
    return !!names && (ts.isNamedImports(names) || ts.isNamedExports(names))
      && [...names.elements].some(item => item.name.text === name && SDK_TRANSLATORS.has(item.propertyName?.text ?? item.name.text));
  }
  return ts.isVariableStatement(node) && node.declarationList.declarations.some(({ name: own, type }) => nameOf(own) === name && !!type
    && ts.isIndexedAccessTypeNode(type) && ts.isLiteralTypeNode(type.indexType) && ts.isStringLiteral(type.indexType.literal)
    && SDK_TRANSLATORS.has(type.indexType.literal.text) && sdkUiType(type.objectType, type.indexType.literal.text, readModule));
});
/** The names under which a file has the SDK's translator from a neighbour instead of from the SDK. */
function handedOnTranslators(source: ts.SourceFile, readModule?: ReadModule) {
  const names: string[] = [];
  if (!readModule) return names;
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteralLike(node.moduleSpecifier) || !node.moduleSpecifier.text.startsWith(".")) continue;
    const bindings = node.importClause?.namedBindings;
    for (const { name } of bindings && ts.isNamedImports(bindings) ? bindings.elements : []) {
      const from = importedName(source, name.text, readModule);
      if (from && isSdkTranslator(from.source, from.name, readModule)) names.push(name.text);
    }
  }
  return names;
}
export const title = (node: ts.Node, source: ts.SourceFile) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
const testCall = (name: string | null) => /^(?:globalThis\.)?(?:L|LF|LFor)$/u.test(name ?? "");
const escapeRegExp = (text: string) => text.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&");
const scriptPattern = (names?: Wrappers) => new RegExp(String.raw`(?:\bglobalThis\.(?:t|say)(?:\.text)?\b|(?:\bt(?:\.text)?|\bsay(?:\.text)?|\btryUiText|\buiText(?:\.text)?|\breadText|\bL(?:F|For)?${names?.size ? `|${[...names.keys()].map(escapeRegExp).join("|")}` : ""})\()`);

/** Statically inspects a direct `t`/`tryUiText`/`say` call's placeholder arguments without false positives on dynamic variables or spreads. */
function inspectCallArgs(raw: ts.Expression | undefined, kind: "record" | "text-ref-args"): TranslationCallArgs {
  const expr = unwrap(raw);
  if (!expr || (ts.isIdentifier(expr) && expr.text === "undefined")) return { kind: "none" };
  if (kind === "record") {
    if (!ts.isObjectLiteralExpression(expr)) return { kind: "dynamic" };
    const names: string[] = [];
    for (const prop of expr.properties) {
      if (ts.isSpreadAssignment(prop)) return { kind: "dynamic" };
      if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop) || ts.isMethodDeclaration(prop)) {
        const name = nameOf(prop.name);
        if (name === null) return { kind: "dynamic" };
        names.push(name);
      } else {
        return { kind: "dynamic" };
      }
    }
    return { kind: "known", names };
  }
  if (ts.isCallExpression(expr)) {
    const fn = calleeText(expr.expression);
    if (fn === "textArgs" || fn?.endsWith(".textArgs")) return inspectCallArgs(expr.arguments[0], "record");
    return { kind: "dynamic" };
  }
  if (ts.isArrayLiteralExpression(expr)) {
    const names: string[] = [];
    for (const item of expr.elements) {
      if (ts.isSpreadElement(item)) return { kind: "dynamic" };
      const obj = unwrap(item);
      if (!ts.isObjectLiteralExpression(obj)) return { kind: "dynamic" };
      const nameProp = obj.properties.find(
        (prop): prop is ts.PropertyAssignment | ts.ShorthandPropertyAssignment =>
          (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) && nameOf(prop.name) === "name",
      );
      if (!nameProp || ts.isShorthandPropertyAssignment(nameProp)) return { kind: "dynamic" };
      const value = literalText(nameProp.initializer);
      if (value === null) return { kind: "dynamic" };
      names.push(value);
    }
    return { kind: "known", names };
  }
  return { kind: "dynamic" };
}

/** Extracts call-site placeholder arguments for a `say({ owner, key, args })` / `say.text({ ... })` object literal when statically inspectable. */
function sayCallObjectArgs(node: ts.PropertyAssignment | ts.ShorthandPropertyAssignment, sayAliases: Set<string>, reference: (expr: ts.Expression) => string | null): TranslationCallArgs | undefined {
  const object = node.parent;
  if (!ts.isObjectLiteralExpression(object) || nameOf(node.name) !== "key") return undefined;
  let outer: ts.Node = object;
  while (outer.parent && (ts.isParenthesizedExpression(outer.parent) || ts.isAsExpression(outer.parent) || ts.isSatisfiesExpression(outer.parent) || ts.isNonNullExpression(outer.parent))) {
    outer = outer.parent;
  }
  if (!ts.isCallExpression(outer.parent) || outer.parent.arguments[0] !== outer) return undefined;
  const target = reference(outer.parent.expression);
  if (!target || !hasTranslator(target, sayAliases)) return undefined;
  if (object.properties.some(prop => ts.isSpreadAssignment(prop))) return { kind: "dynamic" };
  const argsProp = object.properties.find(
    (prop): prop is ts.PropertyAssignment | ts.ShorthandPropertyAssignment =>
      (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) && nameOf(prop.name) === "args",
  );
  if (!argsProp) return { kind: "none" };
  if (ts.isShorthandPropertyAssignment(argsProp)) return { kind: "dynamic" };
  return inspectCallArgs(argsProp.initializer, "text-ref-args");
}

type ReadDeclaration = (source: ts.SourceFile, node: ts.ObjectLiteralExpression) => void;

type ModuleLinks = { sdkTables?: SdkTables; imports: Wrappers; exports: Wrappers; bindings: { from: string; name: string; local: string }[] };

export function scanFile(file: string, text: string, shared?: Wrappers, readModule?: ReadModule, repository = true, readDeclaration?: ReadDeclaration, links?: ModuleLinks,
  raisers = raiserNames([text])) {
  const source = sourceOf(file, text);
  const reference = repository ? calleeText : pluginReference(source);
  const { names: imports, sayNames: sayImports } = sdkTranslators(source, reference, repository);
  if (repository) {
    imports.add("globalThis.t");
    sayImports.add("globalThis.say");
    // An imported or locally defined readText can also be a file reader. Follow its definition.
    const bindsReadText = source.statements.some(node => ts.isFunctionDeclaration(node) && node.name?.text === "readText"
      || ts.isVariableStatement(node) && node.declarationList.declarations.some(item => nameOf(item.name) === "readText")
      || ts.isImportDeclaration(node) && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)
        && node.importClause.namedBindings.elements.some(item => item.name.text === "readText"));
    if (!bindsReadText) imports.add("readText");
    for (const name of declaredTranslators(source, readModule)) imports.add(name);
    for (const name of handedOnTranslators(source, readModule)) imports.add(name);
  }
  const result: TranslationFileScan = { file, calls: [], dynamic: [], retired: [], mentions: new Set(), scripts: 0, scriptWrappers: new Map(),
    imports: source.statements.flatMap(node => (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier
      && ts.isStringLiteralLike(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith(".") ? [node.moduleSpecifier.text] : []) };
  function mention(node: ts.Node) {
    if (ts.isStringLiteralLike(node) && STABLE_KEY.test(node.text)) result.mentions.add(node.text);
  }
  if (!imports.size && !sayImports.size && !/\b(?:text_key|key)\b/.test(text)) {
    const visit = (node: ts.Node) => { mention(node); ts.forEachChild(node, visit); };
    visit(source);
    return result;
  }
  function inspect(tree: ts.SourceFile, first: number, embedded = false) {
    const declared = textAliases(tree, imports, reference);
    const sayAliases = textAliases(tree, sayImports, reference);
    const { wrappers, forwards } = discoverWrappers(tree, declared, reference, embedded ? shared : links?.imports, repository, sayAliases);
    const tables = tableReader(repository, repository ? readModule : undefined, links?.sdkTables);
    if (!embedded && links) {
      const publish = (name: string, exported = name) => {
        const indexes = wrappers.get(name) ?? (declared.has(name) ? FIRST_ARGUMENT : NO_ARGUMENTS);
        if ([...indexes].length) links.exports.set(exported, new Set(indexes));
      };
      for (const statement of tree.statements) {
        if (ts.isImportDeclaration(statement) && ts.isStringLiteralLike(statement.moduleSpecifier) && !statement.importClause?.isTypeOnly) {
          const bindings = statement.importClause?.namedBindings;
          if (bindings && ts.isNamedImports(bindings) && (statement.moduleSpecifier.text.startsWith(".") || statement.moduleSpecifier.text.startsWith(PLATFORM_SCOPE))) {
            for (const item of bindings.elements) if (!item.isTypeOnly) {
              links.bindings.push({ from: statement.moduleSpecifier.text, name: item.propertyName?.text ?? item.name.text, local: item.name.text });
            }
          }
        }
        if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
          for (const item of statement.exportClause.elements) publish(item.propertyName?.text ?? item.name.text, item.name.text);
        }
        if (!ts.canHaveModifiers(statement) || !ts.getModifiers(statement)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
        if (ts.isFunctionDeclaration(statement) && statement.name) publish(statement.name.text);
        if (ts.isVariableStatement(statement)) for (const item of statement.declarationList.declarations) if (ts.isIdentifier(item.name)) publish(item.name.text);
      }
    }
    if (embedded) {
      result.scripts++;
      for (const [name, indexes] of wrappers) result.scriptWrappers.set(name, new Set([...(result.scriptWrappers.get(name) ?? []), ...indexes]));
    }
    function visit(node: ts.Node) {
      const line = first + title(node, tree) - 1;
      if (ts.isCallExpression(node)) {
        const callee = calleeText(node.expression);
        if (repository && callee && (testCall(callee) || callee === "host.translate")) result.retired.push({ file, line, callee });
        const target = reference(node.expression);
        const indexes = callee ? argumentIndexes(target, wrappers, declared) : NO_ARGUMENTS;
        if (callee && indexes.length) {
          const direct = target !== null && hasTranslator(target, declared);
          for (const index of indexes) {
            if (!node.arguments[index]) continue;
            // An optional wrapper can use an empty label to omit the control's words. Direct SDK calls still require a key.
            const found = keysOf(node.arguments[index], tables, !direct);
            const args = direct && index === 0 && found.keys.length === 1 ? inspectCallArgs(node.arguments[1], "record") : undefined;
            for (const choice of found.keys) if (choice.key || direct) result.calls.push({ file, line, ...choice, callee, embedded, ...(args ? { args } : {}) });
            if (found.dynamic && !forwards.has(unwrap(node.arguments[index]))) result.dynamic.push({ file, line, callee, prefix: found.prefix, embedded });
          }
        } else if (callee && target && hasTranslator(target, sayAliases) && node.arguments[0]) {
          const direct = literalText(node.arguments[0]);
          if (direct !== null) result.calls.push({ file, line, key: direct, inferred: false, callee, embedded });
        }
      }
      if (isTextKey(node, repository, sayAliases, reference, raisers)) {
        const value = ts.isPropertyAssignment(node) ? unwrap(node.initializer) : node.name;
        if (!forwards.has(value)) {
          const found = keysOf(value, tables, false);
          const args = found.keys.length === 1 ? sayCallObjectArgs(node, sayAliases, reference) : undefined;
          for (const choice of found.keys) if (choice.key) result.calls.push({ file, line, ...choice, callee: nameOf(node.name)!, embedded, ...(args ? { args } : {}) });
          if (found.dynamic) result.dynamic.push({ file, line, callee: nameOf(node.name)!, prefix: found.prefix, embedded });
        }
      }
      mention(node);
      if (readDeclaration && !embedded && ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.parent)) {
        const name = nameOf(node.name);
        if (name === "skill_id" || name === "role_id") readDeclaration(source, node.parent);
      }
      if (repository && !embedded && (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node))) {
        const raw = ts.isTaggedTemplateExpression(node.parent) && node.parent.template === node && calleeText(node.parent.tag) === "String.raw";
        const part = (literal: ts.TemplateLiteralLikeNode) => raw ? literal.rawText ?? "" : literal.text;
        const body = ts.isNoSubstitutionTemplateLiteral(node) ? part(node)
          : part(node.head) + node.templateSpans.map((span, index) => `__SUB${index}__${part(span.literal)}`).join("");
        if (scriptPattern(shared).test(body)) inspect(sourceOf(file + "#script", body, true), line, true);
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  inspect(source, 1);
  return result;
}

/**
 * The source entry of each of the platform's own workspace packages, by package name, so a word read through a package import is
 * checked like one read through a relative import. The Plugin SDK keeps its own reading (`SDK`, `SDK_UI`); contracts subpaths
 * resolve above; plugins are not platform packages.
 */
function platformPackageEntries(snapshot: TranslationSnapshot, known: Set<string>) {
  const entries = new Map<string, string>();
  for (const file of snapshot.files) {
    const root = /^((?:apps|packages|modules|horizontal|tooling)\/[^/]+)\/package\.json$/u.exec(file)?.[1];
    if (!root || !known.has(`${root}/src/index.ts`)) continue;
    let name: unknown;
    try { name = (JSON.parse(snapshot.read(file) ?? "{}") as { name?: unknown }).name; } catch { continue; }
    if (typeof name === "string" && name.startsWith(PLATFORM_SCOPE) && name !== SDK) entries.set(name, `${root}/src/index.ts`);
  }
  return entries;
}

export function scanSources(snapshot: TranslationSnapshot, isSource: (file: string) => boolean, plugin: boolean, readDeclaration?: ReadDeclaration) {
  const scans = new Map<string, TranslationFileScan>(), known = new Set(snapshot.files), definitions = new Map<string, ts.SourceFile>();
  const raisers = raiserNames(snapshot.files.filter(isSource).map(file => snapshot.read(file) ?? ""));
  const definitionOf = (file: string) => {
    if (!definitions.has(file)) definitions.set(file, sourceOf(file, snapshot.read(file) ?? ""));
    return definitions.get(file)!;
  };
  const packages = platformPackageEntries(snapshot, known);
  const readModule: ReadModule = (from, specifier) => {
    const contracts = "@molis-ai/molis-work-contracts/";
    const file = specifier.startsWith(".") ? resolveModule(from, specifier, known)
      : specifier.startsWith(contracts) ? "packages/contracts/src/" + specifier.slice(contracts.length) + ".ts" : packages.get(specifier) ?? null;
    return file ? definitionOf(file) : null;
  };
  const modules = new Map<string, ModuleLinks>();
  const sdkTables: SdkTables = (name, index) => {
    const tables: ts.Expression[] = [];
    for (const [file, { bindings }] of modules) {
      const locals = bindings.filter(binding => binding.from === SDK && binding.name === name).map(binding => binding.local);
      if (!locals.length) continue;
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && locals.includes(node.expression.text) && node.arguments[index]) tables.push(node.arguments[index]);
        ts.forEachChild(node, visit);
      };
      visit(definitionOf(file));
    }
    return tables;
  };
  const rescan = (file: string, shared?: Wrappers) => {
    const links = modules.get(file);
    if (links) links.bindings.length = 0;
    return scanFile(file, snapshot.read(file)!, shared, readModule, !plugin, readDeclaration, links, raisers);
  };
  for (const file of snapshot.files.filter(isSource)) {
    const text = snapshot.read(file);
    if (text === null) continue;
    if (!plugin) modules.set(file, { imports: new Map(), exports: new Map(), bindings: [] });
    scans.set(file, scanFile(file, text, undefined, readModule, !plugin, readDeclaration, modules.get(file), raisers));
  }
  if (!plugin) {
    for (const [file, links] of modules) if (file.startsWith("packages/plugin-sdk/src/") && scans.get(file)?.dynamic.length) {
      links.sdkTables = sdkTables;
      scans.set(file, rescan(file));
    }
    // A newly linked wrapper can itself be exported under another name.
    for (;;) {
      let changed = false;
      for (const [file, links] of modules) {
        let grew = false;
        for (const { from, name, local } of links.bindings) {
          if (from === SDK) continue;
          const relative = from.startsWith(".");
          const entry = relative ? resolveModule(file, from, known) : packages.get(from);
          if (!entry || relative && ownerOf(entry) !== ownerOf(file)) continue;
          const found = relative ? { source: definitionOf(entry), name } : exportingModule(definitionOf(entry), name, readModule);
          const indexes = found && modules.get(found.source.fileName)?.exports.get(found.name);
          if (indexes) grew = mergeInto(links.imports, new Map([[local, indexes]])) || grew;
        }
        if (grew) { scans.set(file, rescan(file)); changed = true; }
      }
      if (!changed) break;
    }
    linkPrograms(scans, rescan);
  }
  return [...scans.values()];
}

// Plugin projects may ship JavaScript directly. The repository gate has its own narrower scope.
const ignoredDirectories = new Set(["test", "tests", "__tests__", "spec", "specs", "story", "stories", "fixtures", "dist", "node_modules"]);
export const isSourceDirectory = (name: string) => !name.startsWith(".") && !ignoredDirectories.has(name);
export const isSourceFile = (file: string) => /\.(?:[jt]sx?|[cm][jt]s)$/u.test(file) && !/\.d\.[cm]?ts$/u.test(file)
  && file.split("/").slice(0, -1).every(isSourceDirectory) && !/\.(?:test|spec|story|stories)\.[^/]+$/u.test(file);
