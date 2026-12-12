import path from "node:path";
import ts from "typescript";
import { STABLE_KEY } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { TranslationFileScan, TranslationSnapshot } from "./types.js";

type Wrappers = Map<string, Set<number>>;
type ReadModule = (from: string, specifier: string) => ts.SourceFile | null;
type KeyChoices = { keys: string[]; dynamic: boolean; prefix?: string };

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
// The literals an argument can be and whether part of it is not static. `prefix` is the literal head of a built key, which
// stable keys use to name a family (`jelly.status.${state}`).
const keysOf = (argument: ts.Expression, tables: Map<string, Set<string>>, reference: Reference): KeyChoices => {
  const node = unwrap(argument);
  const direct = literalText(node);
  if (direct !== null) return { keys: [direct], dynamic: false };
  // A constant table of the same file: `L(LABEL[state])`, `L(LABEL.ready)`, or a constant string read through its name.
  const table = ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node) ? reference(node.expression) : ts.isIdentifier(node) ? reference(node) : null;
  if (table !== null && tables.has(table)) return { keys: [...tables.get(table)!], dynamic: false };
  // A key carried by a text reference (a refusal's `text_key`, a `TextRef`'s `key`) was written in full where the reference was
  // made; the call only passes it on. Where it was made, the word counts as referenced or is reported unreferenced.
  if (ts.isPropertyAccessExpression(node) && (node.name.text === "text_key" || node.name.text === "key")) return { keys: [], dynamic: false };
  if (ts.isConditionalExpression(node)) {
    const a = keysOf(node.whenTrue, tables, reference), b = keysOf(node.whenFalse, tables, reference);
    return { keys: [...a.keys, ...b.keys], dynamic: a.dynamic || b.dynamic, prefix: a.prefix ?? b.prefix };
  }
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    if (operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken) {
      const a = keysOf(node.left, tables, reference), b = keysOf(node.right, tables, reference);
      return { keys: [...a.keys, ...b.keys], dynamic: true, prefix: a.prefix ?? b.prefix };
    }
    if (operator === ts.SyntaxKind.PlusToken) return { keys: [], dynamic: true, prefix: literalText(node.left) ?? undefined };
  }
  if (ts.isTemplateExpression(node)) return { keys: [], dynamic: true, prefix: node.head.text };
  return { keys: [], dynamic: true };
};
// Collect stable keys from constant tables. Only repository tables also retain Han literals.
const discoverTables = (tree: ts.SourceFile, reference: Reference, repository: boolean) => {
  const tables = new Map<string, Set<string>>();
  const collect = (node: ts.Expression | undefined, into: Set<string>) => {
    node = unwrap(node);
    if (!node) return;
    if (ts.isStringLiteralLike(node)) { if (STABLE_KEY.test(node.text) || (repository && HAN.test(node.text))) into.add(node.text); }
    else if (ts.isObjectLiteralExpression(node)) node.properties.forEach((property) => { if (ts.isPropertyAssignment(property)) collect(property.initializer, into); });
    else if (ts.isArrayLiteralExpression(node)) node.elements.forEach((element) => collect(element, into));
    else if (ts.isCallExpression(node) && calleeText(node.expression) === "Object.freeze") collect(node.arguments[0], into);
  };
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const into = new Set<string>();
      collect(node.initializer, into);
      const name = reference(node.name);
      if (name && into.size) tables.set(name, new Set([...(tables.get(name) ?? []), ...into]));
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return tables;
};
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
    const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0];
    return declaration ? String(declaration.pos) : null;
  }
  return reference;
}

const NO_ARGUMENTS = Object.freeze([]);
const FIRST_ARGUMENT = Object.freeze([0]);
const argumentIndexes = (callee: string | null, wrappers: Wrappers, declared: Set<string>): readonly number[] => {
  if (!callee) return NO_ARGUMENTS;
  const name = callee.endsWith(".text") ? callee.slice(0, -5) : callee;
  if (declared.has(name) || name.startsWith("this.") && declared.has(name.slice(5))) return FIRST_ARGUMENT;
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
    for (const [alias, value] of aliases) if (argumentIndexes(value, new Map(), declared).length) declared.add(alias);
  }
  return declared;
}

// Functions that hand parameters to a translator are translators within their file, by name (their callers carry the keys, so
// the forwarding call itself is not a dynamic call). Every forwarded parameter counts, not only the first: a function that
// translates a title and a hint has two keys at every call. `seed` is what the other files of the same browser program have
// already shown (linkPrograms). A few rounds settle chains (`button` -> `tx` -> `L`) and wrappers that gain a second parameter
// once the callee they forward to is known.
const discoverWrappers = (tree: ts.SourceFile, declared: Set<string>, reference: Reference, seed?: Wrappers) => {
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
    ts.forEachChild(node, visit);
  };
  visit(tree);
  const localNames = new Set(bindings.map(binding => binding.name));
  const wrappers = new Map([...(seed ?? [])].filter(([name]) => !localNames.has(name)).map(([name, indexes]) => [name, new Set(indexes)])), forwards = new Set<ts.Expression>();
  for (let round = 0; round < 4; round++) {
    let changed = false;
    for (const { name, fn } of bindings) {
      if (!fn.body) continue;
      const parameters = fn.parameters.map((parameter) => (ts.isIdentifier(parameter.name) ? reference(parameter.name) : null));
      const found = new Set<number>(), handed: ts.Identifier[] = [];
      const inspect = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
          for (const index of argumentIndexes(reference(node.expression), wrappers, declared)) {
            const argument = unwrap(node.arguments[index]);
            if (!argument || !ts.isIdentifier(argument)) continue;
            const name = reference(argument);
            if (name && parameters.includes(name)) { handed.push(argument); found.add(parameters.indexOf(name)); }
          }
        }
        ts.forEachChild(node, inspect);
      };
      inspect(fn.body);
      if (!found.size) continue;
      handed.forEach((argument) => forwards.add(argument));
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
function linkPrograms(scans: Map<string, TranslationFileScan>, read: TranslationSnapshot["read"], readModule: ReadModule) {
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
        const scan = scanFile(file, read(file)!, pool, readModule);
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
    const scan = scanFile(file, read(file)!, shared, readModule);
    scans.set(file, scan);
  }
}

export const sourceOf = (file: string, text: string, js = false) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, js ? ts.ScriptKind.JS : undefined);
const SDK_UI = "@molis-ai/molis-work-plugin-sdk/ui";
// A CommonJS import must target the SDK itself and use the module loader, never a local function called require.
function requiresUi(node: ts.Expression | undefined, reference: Reference) {
  if (!node || !ts.isCallExpression(node) || node.arguments.length !== 1) return false;
  const [specifier] = node.arguments;
  return ts.isStringLiteral(specifier) && specifier.text === SDK_UI
    && ts.isIdentifier(node.expression) && node.expression.text === "require" && reference(node.expression) === null;
}
const sdkTranslators = (source: ts.SourceFile, reference: Reference, repository: boolean) => {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (!repository && ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (!requiresUi(initializer, reference)) continue;
        if (ts.isIdentifier(name)) names.add(`${reference(name)}.t`);
        if (ts.isObjectBindingPattern(name)) for (const item of name.elements) {
          if (nameOf(item.propertyName ?? item.name) === "t" && ts.isIdentifier(item.name)) names.add(reference(item.name)!);
        }
      }
    }
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier)
      || statement.moduleSpecifier.text !== SDK_UI || (!repository && statement.importClause?.isTypeOnly)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) names.add(`${reference(bindings.name)}.t`);
    if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements)
      if ((repository || !item.isTypeOnly) && (item.propertyName?.text ?? item.name.text) === "t") names.add(reference(item.name)!);
  }
  return names;
};
// Recognize the typed text port as well as SDK imports. Follow a named function type through local imports so
// an injected Say/TranslateText parameter is checked without a list of files or receiver names.
const typeText = (node?: ts.Node) => node?.getText().replace(/\s+/gu, "") ?? "";
function translatorShape(parameters: readonly ts.ParameterDeclaration[], returns?: ts.TypeNode) {
  const vars = typeText(parameters[1]?.type);
  return parameters.length >= 2 && typeText(parameters[0].type) === "string"
    && (/^(?:Readonly<)?Record<string,(?:string\|number|number\|string)>(?:>)?$/u.test(vars) || vars === "TextValues")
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
  for (const node of source.statements) {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === name) return translatorType(node.type, source, readModule, seen);
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteralLike(node.moduleSpecifier)) continue;
    const bindings = node.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const binding = bindings.elements.find(item => item.name.text === name);
    if (!binding) continue;
    const definition = readModule?.(source.fileName, node.moduleSpecifier.text);
    if (definition && translatorAlias(binding.propertyName?.text ?? name, definition, readModule, seen)) return true;
  }
  return false;
}

function declaredTranslators(source: ts.SourceFile, readModule?: ReadModule) {
  const names = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isParameter(node) || ts.isPropertySignature(node) || ts.isPropertyDeclaration(node) || ts.isVariableDeclaration(node) || ts.isMethodSignature(node)) {
      const name = nameOf(node.name);
      if (name && (ts.isMethodSignature(node) ? translatorShape(node.parameters, node.type) : translatorType(node.type, source, readModule))) names.add(name);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}
export const title = (node: ts.Node, source: ts.SourceFile) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
const testCall = (name: string | null) => /^(?:globalThis\.)?(?:L|LF|LFor)$/u.test(name ?? "");
const escapeRegExp = (text: string) => text.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&");
const scriptPattern = (names?: Wrappers) => new RegExp(String.raw`(?:\bglobalThis\.t(?:\.text)?\b|(?:\bt(?:\.text)?|\buiText(?:\.text)?|\breadText|\bL(?:F|For)?${names?.size ? `|${[...names.keys()].map(escapeRegExp).join("|")}` : ""})\()`);

type ReadDeclaration = (source: ts.SourceFile, node: ts.ObjectLiteralExpression) => void;

export function scanFile(file: string, text: string, shared?: Wrappers, readModule?: ReadModule, repository = true, readDeclaration?: ReadDeclaration) {
  const source = sourceOf(file, text);
  const reference = repository ? calleeText : pluginReference(source);
  const imports = sdkTranslators(source, reference, repository);
  if (repository) {
    imports.add("globalThis.t");
    imports.add("readText");
    for (const name of declaredTranslators(source, readModule)) imports.add(name);
  }
  const result: TranslationFileScan = { file, calls: [], dynamic: [], retired: [], mentions: new Set(), scripts: 0, scriptWrappers: new Map(),
    imports: source.statements.flatMap(node => (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier
      && ts.isStringLiteralLike(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith(".") ? [node.moduleSpecifier.text] : []) };
  function mention(node: ts.Node) {
    if (ts.isStringLiteralLike(node) && STABLE_KEY.test(node.text)) result.mentions.add(node.text);
  }
  if (!imports.size) {
    const visit = (node: ts.Node) => { mention(node); ts.forEachChild(node, visit); };
    visit(source);
    return result;
  }
  function inspect(tree: ts.SourceFile, first: number, embedded = false) {
    const declared = textAliases(tree, imports, reference);
    const { wrappers, forwards } = discoverWrappers(tree, declared, reference, embedded ? shared : undefined);
    const tables = discoverTables(tree, reference, repository);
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
        if (callee) for (const index of argumentIndexes(target, wrappers, declared)) {
          if (!node.arguments[index]) continue;
          const found = keysOf(node.arguments[index], tables, reference);
          // An optional wrapper can use an empty label to omit the control's words. Direct SDK calls still require a key.
          const direct = argumentIndexes(target, new Map(), declared).length > 0;
          for (const key of found.keys) if (key || direct) result.calls.push({ file, line, key, callee, embedded });
          if (found.dynamic && !forwards.has(unwrap(node.arguments[index]))) result.dynamic.push({ file, line, callee, prefix: found.prefix, embedded });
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

export function scanSources(snapshot: TranslationSnapshot, isSource: (file: string) => boolean, plugin: boolean, readDeclaration?: ReadDeclaration) {
  const scans = new Map<string, TranslationFileScan>(), known = new Set(snapshot.files), definitions = new Map<string, ts.SourceFile>();
  const readModule: ReadModule = (from, specifier) => {
    const file = specifier.startsWith(".") ? resolveModule(from, specifier, known) : null;
    if (!file) return null;
    if (!definitions.has(file)) definitions.set(file, sourceOf(file, snapshot.read(file) ?? ""));
    return definitions.get(file)!;
  };
  for (const file of snapshot.files.filter(isSource)) {
    const text = snapshot.read(file);
    if (text !== null) scans.set(file, scanFile(file, text, undefined, readModule, !plugin, readDeclaration));
  }
  if (!plugin) linkPrograms(scans, file => snapshot.read(file), readModule);
  return [...scans.values()];
}

// Plugin projects may ship JavaScript directly. The repository gate has its own narrower scope.
const ignoredDirectories = new Set(["test", "tests", "__tests__", "spec", "specs", "story", "stories", "fixtures", "dist", "node_modules"]);
export const isSourceDirectory = (name: string) => !name.startsWith(".") && !ignoredDirectories.has(name);
export const isSourceFile = (file: string) => /\.(?:[jt]sx?|[cm][jt]s)$/u.test(file) && !/\.d\.[cm]?ts$/u.test(file)
  && file.split("/").slice(0, -1).every(isSourceDirectory) && !/\.(?:test|spec|story|stories)\.[^/]+$/u.test(file);
