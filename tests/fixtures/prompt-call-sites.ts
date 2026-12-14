import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { GATEWAY_FEEDBACK } from "../../horizontal/agent-host/dist/gateway-feedback.js";

const ROOT = new URL("../..", import.meta.url).pathname;

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isNonNullExpression(current)) {
    current = current.expression;
  }
  return current;
}

function literalString(node: ts.Expression | undefined): string | undefined {
  if (!node) return undefined;
  const expr = unwrapExpression(node);
  return ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr) ? expr.text : undefined;
}

function objectProperty(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const property of object.properties) {
    if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text === name) {
      return property.initializer;
    }
  }
  return undefined;
}

/** An object naming a prompt and giving its data (`{ prompt_id, data }`): the only thing a text model port takes (`PromptCall`). */
function promptCallObject(node: ts.Node): ts.ObjectLiteralExpression | undefined {
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const names = node.properties.map(property => property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : "");
  return names.includes("prompt_id") && names.includes("data") ? node : undefined;
}

/** The ids one file's calls name as literals, each with where. */
export function namedPromptCalls(path: string, text: string): Array<{ where: string; prompt_id: string }> {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true), found: Array<{ where: string; prompt_id: string }> = [];
  const visit = (node: ts.Node) => {
    const call = promptCallObject(node), prompt_id = call && literalString(objectProperty(call, "prompt_id"));
    if (call && prompt_id) found.push({ where: `${path}:${source.getLineAndCharacterOfPosition(call.getStart(source)).line + 1}`, prompt_id });
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ["complete", "completeText", "completeJson"].includes(node.expression.name.text)) {
      const options = node.arguments[1] && unwrapExpression(node.arguments[1]);
      const system = options && ts.isObjectLiteralExpression(options) && objectProperty(options, "system");
      if (system) for (const part of ts.isArrayLiteralExpression(system) ? system.elements : [system]) {
        const id = literalString(part);
        if (id) found.push({ where: `${path}:${source.getLineAndCharacterOfPosition(part.getStart(source)).line + 1}`, prompt_id: id });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const DIRECT_MODEL_CALLS = new Set([
  "hostCompleteText",
  "hostTextGeneration",
  "hostTextForCommit",
  "resolvePrologueInference",
  "createPrologueNodeAdapter",
  "createPrologueTypeSafeProvider",
  "generateImages",
  "testConfiguredModel",
]);
const METHOD_MODEL_CALLS = new Set([
  "complete",
  "completeText",
  "completeJson",
  "completeTextResult",
  "evaluateTypeSafe",
  "generateImages",
  "startRun",
  "startAgentRun",
]);
const NON_MODEL_COMPLETE_RECEIVERS = new Set([
  "store",
  "journal",
  "delivery",
  "protocol",
  "driver",
  "request",
]);
const INSTRUCTIONS_RESOLVERS = new Set([
  "homePrompts",
  "preparePrompt",
  "platformPrompt",
  "materialPrompt",
]);
const INSTRUCTIONS_OWNER_MODULE = join(ROOT, "apps/local-host/src/agent-definitions/instructions.js");

interface ModelCallSite {
  kind: string;
  line: number;
  named?: boolean;
}

interface CallableUnit {
  id: string;
  exported: boolean;
  modelCalls: ModelCallSite[];
  callsRegistryResolver: boolean;
  calledLocalUnits: Set<string>;
}

function isExportedStatement(statement: ts.Statement): boolean {
  if (!ts.canHaveModifiers(statement)) return false;
  return Boolean(ts.getModifiers(statement)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword));
}

/** Ask TypeScript which binding a use denotes, including shorthand fields and destructuring.
 * Keep the program local to the inspected source. Only explicit relative helper imports are inspected separately. */
function localBindings(source: ts.SourceFile) {
  const options: ts.CompilerOptions = { noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = file => file === source.fileName ? source : undefined;
  host.fileExists = file => file === source.fileName;
  host.readFile = () => undefined;
  const checker = ts.createProgram([source.fileName], options, host).getTypeChecker();
  const binding = (id: ts.Identifier) => {
    const symbol = ts.isShorthandPropertyAssignment(id.parent)
      ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
    return symbol?.declarations?.length === 1 ? symbol.declarations[0] : undefined;
  };
  // Index assignments and changes to an array, including a const array. Scope by declaration so a UI label shadowing
  // the data in an inner block cannot make that data into an instruction.
  let writes: Map<ts.Declaration, ts.Expression[]> | undefined;
  function assignments(declaration: ts.Declaration) {
    if (!writes) {
      const index = new Map<ts.Declaration, ts.Expression[]>();
      const record = (id: ts.Identifier, values: readonly ts.Expression[]) => {
        const owner = binding(id);
        if (!owner) return;
        const list = index.get(owner) ?? [];
        list.push(...values);
        index.set(owner, list);
      };
      const visit = (node: ts.Node) => {
        if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
          && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
          if (ts.isIdentifier(node.left)) record(node.left, [node.right]);
          else if (ts.isElementAccessExpression(node.left) && ts.isIdentifier(node.left.expression)) {
            record(node.left.expression, [node.right]);
          }
        }
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
          const { expression, name } = node.expression;
          if (ts.isIdentifier(expression)) {
            if (name.text === "push" || name.text === "unshift") record(expression, node.arguments);
            if (name.text === "splice") record(expression, node.arguments.slice(2));
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      writes = index;
    }
    return writes.get(declaration) ?? [];
  }
  return Object.assign(binding, { assignments });
}

function allReturns(node: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction, valid: (value: ts.Expression) => boolean): boolean {
  if (!node.body) return false;
  if (!ts.isBlock(node.body)) return valid(node.body);
  const returns: ts.ReturnStatement[] = [];
  const collect = (child: ts.Node) => {
    if (ts.isFunctionLike(child)) return;
    if (ts.isReturnStatement(child)) returns.push(child);
    else ts.forEachChild(child, collect);
  };
  collect(node.body);
  return returns.length > 0 && returns.every(row => row.expression && valid(row.expression));
}

type ExportedHelper = ts.VariableDeclaration | ts.FunctionDeclaration;
function exportedHelper(path: string, name: string, check: (helper: ExportedHelper, source: ts.SourceFile) => boolean) {
  if (!path.startsWith(ROOT) || !/\.[mc]?[jt]sx?$/u.test(path) || !existsSync(path)) return false;
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.ES2022, true);
  return source.statements.filter(isExportedStatement).some(statement =>
    ts.isFunctionDeclaration(statement) ? statement.name?.text === name && check(statement, source)
      : ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration =>
        ts.isIdentifier(declaration.name) && declaration.name.text === name && check(declaration, source)));
}

const promptHelperCache = new Map<string, boolean>();
function exportsPromptHelper(filePath: string, exportName: string, member?: string): boolean {
  const cacheKey = JSON.stringify([filePath, exportName, member]), cached = promptHelperCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const found = exportedHelper(filePath, exportName, (helper, source) =>
    promptShape(localBindings(source), new Map())(helper, member));
  promptHelperCache.set(cacheKey, found);
  return found;
}

/** Follow only the field actually sent. Every possible return must supply a prompt, without a default or a later overwrite. */
function promptShape(binding: ReturnType<typeof localBindings>, imported: ReadonlyMap<string, { path: string; name: string }>) {
  const sends = (node: ts.Node | undefined, member?: string, seen = new Set<ts.Node>()): boolean => {
    if (!node || seen.has(node)) return false;
    const visit = (next: ts.Node | undefined, field = member) => sends(next, field, new Set(seen).add(node));
    if (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return allReturns(node, value => visit(value));
    if (ts.isVariableDeclaration(node)) return ts.isVariableDeclarationList(node.parent) && !!(node.parent.flags & ts.NodeFlags.Const) && visit(node.initializer);
    if (ts.isBindingElement(node)) {
      const field = node.propertyName ?? node.name;
      return !member && !node.dotDotDotToken && !node.initializer && ts.isObjectBindingPattern(node.parent)
        && (ts.isIdentifier(field) || ts.isStringLiteral(field)) && visit(node.parent.parent, field.text);
    }
    if (!ts.isExpression(node)) return false;
    const value = unwrapExpression(node);
    if (ts.isConditionalExpression(value)) return visit(value.whenTrue) && visit(value.whenFalse);
    if (ts.isIdentifier(value)) return visit(binding(value));
    if (!member && ts.isPropertyAccessExpression(value)) return visit(value.expression, value.name.text);
    if (ts.isObjectLiteralExpression(value)) {
      if (!member) {
        if (promptCallObject(value)) return value.properties.every(p => !ts.isSpreadAssignment(p) && !!p.name && !ts.isComputedPropertyName(p.name));
        const [origin, ...others] = value.properties;
        return !!origin && ts.isSpreadAssignment(origin) && visit(origin.expression)
          && others.every(p => !!p.name && ts.isIdentifier(p.name) && (p.name.text === "data" || p.name.text === "materials"));
      }
      for (const part of [...value.properties].reverse()) {
        if (ts.isSpreadAssignment(part) || !part.name || ts.isComputedPropertyName(part.name)) return false;
        if (!(ts.isIdentifier(part.name) || ts.isStringLiteral(part.name)) || part.name.text !== member) continue;
        const field = ts.isPropertyAssignment(part) ? part.initializer : ts.isShorthandPropertyAssignment(part) ? part.name : undefined;
        return sends(field, undefined, new Set(seen).add(node));
      }
      return false;
    }
    if (!ts.isCallExpression(value) || !ts.isIdentifier(value.expression)) return false;
    const declaration = binding(value.expression);
    if (!declaration || !ts.isImportSpecifier(declaration)) return visit(declaration);
    const ref = imported.get(value.expression.text);
    return !!ref && exportsPromptHelper(ref.path, ref.name, member);
  };
  return sends;
}

/** Follow a named relative import from a model input back to the function or constant supplying it. */
const fixedImports = new Map<string, boolean>();
function exportedFixedText(item: ts.ImportSpecifier, asData: boolean): boolean {
  const from = item.parent.parent.parent;
  if (!ts.isImportDeclaration(from) || !ts.isStringLiteral(from.moduleSpecifier) || !from.moduleSpecifier.text.startsWith(".")) return false;
  const path = resolve(ROOT, dirname(item.getSourceFile().fileName), from.moduleSpecifier.text.replace(/\.js$/u, ".ts"));
  const name = (item.propertyName ?? item.name).text;
  const key = JSON.stringify([path, name, asData]);
  if (fixedImports.has(key)) return fixedImports.get(key)!;
  fixedImports.set(key, false); // Do not recurse into an import cycle.
  const found = exportedHelper(path, name, (helper, source) => {
    const inspect = fixedText(localBindings(source), asData ? new Set() : undefined);
    const body = ts.isVariableDeclaration(helper) ? helper.initializer : helper;
    if (!body) return false;
    if (!(ts.isFunctionDeclaration(body) || ts.isArrowFunction(body) || ts.isFunctionExpression(body))) return inspect(body);
    let fixed = false;
    allReturns(body, value => { fixed ||= inspect(value); return true; });
    return fixed;
  });
  fixedImports.set(key, found);
  return found;
}

/** Identify fixed text flowing into a text channel, regardless of its language. Structured JSON fields
 * and typed references are data. Inspect values, not field names, comments or display strings elsewhere. */
function fixedText(binding: ReturnType<typeof localBindings>, materialIds?: ReadonlySet<ts.Declaration>) {
  // A JSON reference is data only when it names an actual on-demand source via the very same binding.
  const reference = (p: ts.PropertyAssignment) => {
    if (!materialIds || !ts.isIdentifier(p.name) || !(p.name.text === "material_id" || p.name.text.endsWith("_material_id"))) return false;
    const id = ts.isIdentifier(p.initializer) && binding(p.initializer);
    return !!id && materialIds.has(id);
  };
  const fixed = (input: ts.Expression | undefined, seen = new Set<ts.Node>()): boolean => {
    if (!input || seen.has(input)) return false;
    const node = unwrapExpression(input);
    const inspect = (item: ts.Expression | undefined) => fixed(item, new Set(seen).add(input));
    const literal = literalString(node);
    if (literal !== undefined) return !!literal.trim() && literal !== "{}" && literal !== "[]";
    if (ts.isTemplateExpression(node)) {
      // A separator between a registered clause and JSON is just formatting.
      const content = (fragment: string) => /[^\s:.,]/.test(fragment);
      return content(node.head.text) || node.templateSpans.some(span => content(span.literal.text) || inspect(span.expression));
    }
    if (ts.isIdentifier(node)) {
      const declaration = binding(node);
      if (declaration && ts.isImportSpecifier(declaration)) return exportedFixedText(declaration, !!materialIds);
      if (!declaration || !(ts.isVariableDeclaration(declaration) || ts.isParameter(declaration))) return false;
      const mutable = ts.isParameter(declaration) || !(declaration.parent.flags & ts.NodeFlags.Const)
        || !!declaration.initializer && ts.isArrayLiteralExpression(unwrapExpression(declaration.initializer));
      return inspect(declaration.initializer) || (mutable && binding.assignments(declaration).some(inspect));
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const owner = binding(node.expression);
      const value = owner && ts.isVariableDeclaration(owner) && owner.initializer && unwrapExpression(owner.initializer);
      return !!value && ts.isObjectLiteralExpression(value) && inspect(fieldValue(value, node.name.text));
    }
    if (ts.isBinaryExpression(node)) return inspect(node.left) || inspect(node.right);
    if (ts.isConditionalExpression(node)) return inspect(node.whenTrue) || inspect(node.whenFalse);
    if (ts.isSpreadElement(node)) return inspect(node.expression);
    if (ts.isArrayLiteralExpression(node)) return node.elements.some(inspect);
    if (ts.isObjectLiteralExpression(node)) {
      if (!materialIds) return ["text", "content", "body"].some(name => inspect(fieldValue(node, name)));
      return node.properties.some(p => ts.isPropertyAssignment(p) ? !reference(p) && inspect(p.initializer)
        : ts.isShorthandPropertyAssignment(p) ? inspect(p.name) : ts.isSpreadAssignment(p) && inspect(p.expression));
    }
    if (!ts.isCallExpression(node)) return false;
    if (ts.isPropertyAccessExpression(node.expression)) {
      const { expression, name } = node.expression;
      if (name.text === "stringify" && ts.isIdentifier(expression) && expression.text === "JSON") return inspect(node.arguments[0]);
      if (name.text === "text") return true;
      return ["join", "concat", "trim", "trimStart", "trimEnd", "replace", "replaceAll"].includes(name.text)
        && (inspect(expression) || node.arguments.some(inspect));
    }
    if (!ts.isIdentifier(node.expression)) return false;
    const fn = binding(node.expression);
    const name = fn && ts.isImportSpecifier(fn) ? (fn.propertyName ?? fn.name).text : node.expression.text;
    if (name === "fencedMaterials" || name === "promptCallData") return !!materialIds;
    if (fn && ts.isImportSpecifier(fn)) return exportedFixedText(fn, !!materialIds);
    const body = fn && ts.isVariableDeclaration(fn) ? fn.initializer : fn;
    if (!body || !(ts.isFunctionDeclaration(body) || ts.isFunctionExpression(body) || ts.isArrowFunction(body))) return false;
    let found = false;
    allReturns(body, value => { found ||= inspect(value); return true; });
    return found;
  };
  return (input: ts.Expression | undefined) => fixed(input);
}

function fieldValue(obj: ts.ObjectLiteralExpression, key: string) {
  return objectProperty(obj, key) ?? obj.properties.find((p): p is ts.ShorthandPropertyAssignment => ts.isShorthandPropertyAssignment(p) && p.name.text === key)?.name;
}

function textSite(path: string, value: ts.Node, kind: string) {
  let owner = value;
  while (owner.parent && !(ts.isFunctionDeclaration(owner) || ts.isVariableDeclaration(owner) || ts.isMethodDeclaration(owner))) owner = owner.parent;
  const name = ts.isVariableDeclaration(owner) || ts.isFunctionDeclaration(owner) || ts.isMethodDeclaration(owner) ? owner.name?.getText() : "<module>";
  return `${path} · ${name} · ${kind}`;
}

export function fixedPluginData(path: string, text: string): string[] {
  if (!text.includes("data") || (!text.includes("prompt_id") && !text.includes("complete"))) return [];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true);
  const binding = localBindings(source), materialIds = new Set<ts.Declaration>();
  const index = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node) && literalString(fieldValue(node, "delivery")) === "on-demand"
      && fieldValue(node, "text") && fieldValue(node, "title")) {
      const ref = fieldValue(node, "material_id");
      const id = ref && ts.isIdentifier(ref) && binding(ref);
      if (id && ts.isVariableDeclaration(id) && (id.parent.flags & ts.NodeFlags.Const)) materialIds.add(id);
    }
    ts.forEachChild(node, index);
  };
  index(source);
  const fixed = fixedText(binding, materialIds);
  const sites: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node) && (promptCallObject(node) || node.properties.some(ts.isSpreadAssignment))) {
      const data = fieldValue(node, "data");
      if (data && fixed(data)) {
        sites.push(textSite(path, node, literalString(objectProperty(node, "prompt_id")) ?? "data"));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return sites;
}

// Follow the schema handed to a tool, including separately declared fields and branches.
// Type tags, required keys, enums and limits carry protocol data, not model-facing hints.
function toolHints(binding: ReturnType<typeof localBindings>, schema: ts.Expression, check: (kind: string, value?: ts.Expression) => void) {
  const seen = new Set<ts.Expression>();
  const walk = (input?: ts.Expression) => {
    if (!input || seen.has(input)) return;
    seen.add(input);
    const item = unwrapExpression(input);
    if (ts.isIdentifier(item)) {
      const source = binding(item);
      if (source && ts.isVariableDeclaration(source)) walk(source.initializer);
      if (source && ts.isParameter(source)) {
        const fn = source.parent;
        const owner = ts.isFunctionDeclaration(fn) ? fn : ts.isVariableDeclaration(fn.parent) ? fn.parent : undefined;
        if (!owner) return;
        const index = fn.parameters.indexOf(source);
        const visit = (n: ts.Node) => {
          if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && binding(n.expression) === owner) walk(n.arguments[index]);
          ts.forEachChild(n, visit);
        };
        visit(item.getSourceFile());
      }
    } else if (ts.isConditionalExpression(item)) {
      walk(item.whenTrue);
      walk(item.whenFalse);
    } else if (ts.isArrayLiteralExpression(item)) item.elements.forEach(walk);
    else if (ts.isObjectLiteralExpression(item)) {
      for (const p of item.properties) {
        if (ts.isSpreadAssignment(p)) walk(p.expression);
        if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) continue;
        const name = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : "";
        const value = ts.isPropertyAssignment(p) ? p.initializer : p.name;
        if (["description", "examples", "example"].includes(name)) check("tool." + name, value);
        walk(value);
      }
    }
  };
  walk(schema);
}

/** These routes can carry host text without passing through model.complete. Check the instruction slot
 * at the destination, including local constants and helper returns, before considering transport exceptions. */
export function inlineInstructions(path: string, text: string, manifest?: PluginManifest) {
  if (!/\b(?:role_id|prompt|base_settings|project_prompts|round_instructions|steer|textResource|stageTextResource|childInstructions|role|source|system|composePrompt|joinMaterialText|platformPrompt|materialPrompt|preparePrompt|hostNote|instructions|compactor|ContextCompactor|effectKind|admit|why|createPrologueError|AgentDelivery|AgentDelegation|ToolRunner|GatewayToolRun|note|unchecked)\b/.test(text)) return [];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true);
  let bindings: ReturnType<typeof localBindings> | undefined, inspect: ReturnType<typeof fixedText> | undefined;
  const local = () => bindings ??= localBindings(source);
  const targetName = (target: ts.Expression, seen = new Set<ts.Node>()): string => {
    if (ts.isPropertyAccessExpression(target)) return target.name.text;
    if (ts.isElementAccessExpression(target)) return literalString(target.argumentExpression) ?? "";
    if (!ts.isIdentifier(target)) return "";
    const declaration = local()(target);
    if (declaration && ts.isImportSpecifier(declaration)) return (declaration.propertyName ?? declaration.name).text;
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer && !seen.has(declaration)) {
      return targetName(unwrapExpression(declaration.initializer), seen.add(declaration)) || target.text;
    }
    return target.text;
  };
  const found: string[] = [];
  const check = (name: string, value?: ts.Expression) => {
    if (!value) return;
    inspect ??= fixedText(local());
    if (inspect(value)) found.push(textSite(path, value, name));
  };
  // Errors escape from nested callbacks into tool results. Follow the enclosing
  // contract, including Record<string, ToolRunner> and optional delivery ports.
  const toolPort = (type?: ts.TypeNode, memory = false): boolean => {
    if (!type) return false;
    if (ts.isUnionTypeNode(type) || ts.isIntersectionTypeNode(type)) return type.types.some(part => toolPort(part, memory));
    if (ts.isIndexedAccessTypeNode(type)) return toolPort(type.objectType, memory);
    if (!ts.isTypeReferenceNode(type)) return false;
    const name = ts.isIdentifier(type.typeName) ? targetName(type.typeName) : type.typeName.right.text;
    const match = memory ? name === "AgentMemoryTools" : ["AgentDelivery", "AgentDelegation", "ToolRunner", "GatewayToolRun"].includes(name);
    return match || !!type.typeArguments?.some(part => toolPort(part, memory));
  };
  const inTool = (node: ts.Node, memory = false) => ts.findAncestor(node, current =>
    (ts.isFunctionLike(current) || ts.isVariableDeclaration(current)) && toolPort(current.type, memory));
  // A compactor may return prose for a later parent request, including through a local formatting helper.
  const compactors = new Set<ts.Node>();
  const checkCompactor = (expression: ts.Expression): boolean => {
    const value = unwrapExpression(expression);
    const fn = ts.isIdentifier(value) ? local()(value) : value;
    if (!fn || compactors.has(fn)) return true;
    compactors.add(fn);
    if (ts.isVariableDeclaration(fn) && fn.initializer) return checkCompactor(fn.initializer);
    if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn)) {
      allReturns(fn, part => { check("compactor", part); return true; });
    }
    return true;
  };
  const visit = (node: ts.Node) => {
    if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isVariableDeclaration(node))
        && node.type && ts.isTypeReferenceNode(node.type) && ts.isIdentifier(node.type.typeName)
        && targetName(node.type.typeName) === "ContextCompactor") {
      if (ts.isVariableDeclaration(node)) {
        if (node.initializer) checkCompactor(node.initializer);
      } else allReturns(node, checkCompactor);
    }
    if (ts.isThrowStatement(node) && inTool(node)) {
      const error = unwrapExpression(node.expression);
      if (ts.isNewExpression(error)) {
        const name = targetName(error.expression);
        if (name === "ActionError") check("tool.refusal", error.arguments?.[1]);
        if (name === "Error") check("tool.refusal", error.arguments?.[0]);
      }
      if (ts.isCallExpression(error) && ts.isPropertyAccessExpression(error.expression)
          && targetName(error.expression.expression) === "assistantErrors") check("tool.refusal", error.arguments[0]);
    }
    if (ts.isObjectLiteralExpression(node)) {
      // Memory errors are mapped by the gateway. Its success port carries registered outcome keys only.
      const note = fieldValue(node, "note");
      if (note && inTool(node, true) && !Object.hasOwn(GATEWAY_FEEDBACK, literalString(unwrapExpression(note)) ?? "")) {
        check("receipt.note", note);
      }
      const compact = fieldValue(node, "compactor");
      if (compact) checkCompactor(compact);
      if (literalString(objectProperty(node, "role")) === "system" || literalString(objectProperty(node, "source")) === "host") {
        for (const key of ["text", "content"]) check(key, fieldValue(node, key));
      }
      if (fieldValue(node, "prompt") || fieldValue(node, "messages") || fieldValue(node, "prepared")) check("system", fieldValue(node, "system"));
      if (fieldValue(node, "role_id")) {
        const task = fieldValue(node, "task");
        check(task && ts.isCallExpression(task) ? `task from ${task.expression.getText()}` : "task", task);
      }
      if (fieldValue(node, "path")) check("prompt", fieldValue(node, "prompt"));
      const instructions = fieldValue(node, "instructions");
      if (instructions) {
        const parent = node.parent, content = literalString(instructions);
        const property = ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name) ? parent.name.text : undefined;
        // Only declarations seen in this package's actual Manifest own these words. An anonymous lookalike never does.
        const scenario = property === "agent_scenario" && content && manifest?.actions?.some(({ action }) =>
          action.agent_scenario?.instructions === content && action.agent_scenario.id === literalString(fieldValue(node, "id")));
        const rule = property === "default_rule" && content && manifest?.action_scenes?.some(scene => scene.default_rule?.instructions === content);
        if (!scenario && !rule) check("instructions", instructions);
      }
      for (const name of ["childInstructions", "base_settings", "project_prompts", "round_instructions"]) check(name, fieldValue(node, name));
      if (literalString(fieldValue(node, "kind")) === "deny") check("deny", fieldValue(node, "why"));
      if (fieldValue(node, "admit")?.kind === ts.SyntaxKind.FalseKeyword) check("admit", fieldValue(node, "note"));
      const parameters = fieldValue(node, "parameters");
      if (parameters && fieldValue(node, "effectKind")) {
        const parent = node.parent;
        // SDK-only after-write executors are absent from every model's tool list.
        const privateCheck = ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name)
          && parent.name.text === "registration" && ts.isObjectLiteralExpression(parent.parent)
          && fieldValue(parent.parent, "afterWriteCheck")?.kind === ts.SyntaxKind.TrueKeyword;
        if (!privateCheck) {
          check("tool.description", fieldValue(node, "description"));
          toolHints(local(), parameters, check);
        }
      }
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "childInstructions") check(node.name.text, node.initializer);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left)
      && node.left.text === "childInstructions") check(node.left.text, node.right);
    if (ts.isCallExpression(node)) {
      const target = unwrapExpression(node.expression);
      const name = targetName(target);
      if (name === "platformPrompt" || name === "materialPrompt") check(name + ".data", node.arguments[2]);
      if (name === "preparePrompt" && node.arguments[1]) {
        const request = unwrapExpression(node.arguments[1]);
        if (ts.isObjectLiteralExpression(request)) check("preparePrompt.data", fieldValue(request, "data"));
      }
      const errorCode = name === "createPrologueError" && literalString(node.arguments[0]);
      if (errorCode && (errorCode.startsWith("TOOL_") || errorCode.startsWith("TASKBOARD_"))) check(name, node.arguments[1]);
      if (name === "stringify" && ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression)
        && target.expression.text === "JSON" && node.arguments[0]) {
        const receipt = unwrapExpression(node.arguments[0]);
        if (ts.isObjectLiteralExpression(receipt)) {
          for (const key of ["note", "unchecked"]) check("receipt." + key, fieldValue(receipt, key));
        }
      }
      if (name === "composePrompt" || name === "joinMaterialText") {
        node.arguments.forEach((part, index) => check(`${name}[${index}]`, part));
      }
      if (name === "stageTextResource") check(name, node.arguments[1]);
      if (name === "hostNote" || name === "textResource" || name === "steer" || name === "childInstructions") {
        for (const arg of node.arguments.slice(0, name === "steer" && node.arguments.length === 2 ? 2 : 1)) {
          const item = unwrapExpression(arg);
          check(name, ts.isObjectLiteralExpression(item) ? fieldValue(item, "text") : item);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function acceptsPromptCallback(path: string, name: string, index: number): boolean {
  if (!existsSync(path)) return false;
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.ES2022, true);
  return file.statements.some(row => {
    if (!ts.isFunctionDeclaration(row) || !isExportedStatement(row) || row.name?.text !== name) return false;
    const callback = row.parameters[index]?.type;
    const parameter = callback && ts.isFunctionTypeNode(callback) ? callback.parameters[0]?.type : undefined;
    return !!parameter && ts.isTypeReferenceNode(parameter) && parameter.typeName.getText(file) === "PromptCall";
  });
}

function isThinTypedModelForwarder(callNode: ts.CallExpression, imported: ReadonlyMap<string, { path: string; name: string }>): boolean {
  if (callNode.arguments.length === 0) return false;
  const firstArg = unwrapExpression(callNode.arguments[0]!);
  if (!ts.isIdentifier(firstArg)) return false;
  let current: ts.Node | undefined = callNode.parent;
  while (current) {
    if (ts.isArrowFunction(current) || ts.isFunctionExpression(current) || ts.isMethodDeclaration(current)) {
      const takesArg = current.parameters.some(param => ts.isIdentifier(param.name) && param.name.text === firstArg.text);
      if (takesArg) {
        const hostProp = ts.isMethodDeclaration(current)
          ? current.name
          : ts.isPropertyAssignment(current.parent) ? current.parent.name : undefined;
        const propName = hostProp && (ts.isIdentifier(hostProp) || ts.isStringLiteral(hostProp)) ? hostProp.text : "";
        const parent = current.parent;
        const argument = ts.isConditionalExpression(parent) ? parent : current;
        const call = argument.parent;
        if (ts.isCallExpression(call) && ts.isIdentifier(call.expression) && ts.isExpression(argument)) {
          const origin = imported.get(call.expression.text);
          if (origin && acceptsPromptCallback(origin.path, origin.name, call.arguments.indexOf(argument))) return true;
        }
        if (propName === "complete" || propName === "completeText" || propName === "completeJson") return true;
      }
    }
    current = current.parent;
  }
  return false;
}

/**
 * Inspect one TypeScript module with the TS AST and return all monitored model call sites together with those whose
 * enclosing callable unit (or every in-file caller of a non-exported private helper) is NOT bound to an imported
 * prompt-registry resolver. Comments, string literals, unimported fake helpers, and a second unregistered function
 * sharing a file with a registered caller can never bypass this check.
 */
export function inspectModelCallSites(filePath: string, sourceText: string): { calls: string[]; unregistered: string[] } {
  // Avoid walking the majority of modules twice. The filter includes the method names even on a renamed import.
  if (![...DIRECT_MODEL_CALLS, ...METHOD_MODEL_CALLS, "HostTextGeneration", "HostTextForCommit"].some(name => sourceText.includes(name))) return { calls: [], unregistered: [] };
  const source = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, true);
  const absFile = join(ROOT, filePath);
  const registryResolvers = new Set<string>();
  const direct = new Map([...DIRECT_MODEL_CALLS].map(name => [name, name]));
  const binding = localBindings(source);
  const imported = new Map<string, { path: string; name: string }>();

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.importClause?.isTypeOnly) continue;
    const named = statement.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    const spec = statement.moduleSpecifier.text;
    const resolved = spec.startsWith(".") ? join(dirname(absFile), spec) : spec;
    for (const element of named.elements) {
      if (element.isTypeOnly) continue;
      const importedName = (element.propertyName ?? element.name).text;
      const localName = element.name.text;
      if (DIRECT_MODEL_CALLS.has(importedName)) direct.set(localName, importedName);
      if (resolved === INSTRUCTIONS_OWNER_MODULE && INSTRUCTIONS_RESOLVERS.has(importedName)) {
        registryResolvers.add(localName);
      } else if (spec.startsWith(".")) {
        imported.set(localName, { path: resolved.replace(/\.js$/u, ".ts"), name: importedName });
      }
    }
  }

  const writerType = (type: ts.TypeNode): boolean => ts.isUnionTypeNode(type) ? type.types.some(writerType)
    : ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && ["HostTextForCommit", "HostTextGeneration"].includes(type.typeName.text);
  const factory = (expr: ts.Expression | undefined, seen = new Set<ts.Node>()): boolean => {
    if (!expr || seen.has(expr)) return false;
    const value = unwrapExpression(expr);
    const check = (input?: ts.Expression) => factory(input, new Set(seen).add(expr));
    if (ts.isConditionalExpression(value)) return check(value.whenTrue) || check(value.whenFalse);
    if (ts.isIdentifier(value)) {
      const declaration = binding(value);
      return !!declaration && (ts.isVariableDeclaration(declaration) || ts.isParameter(declaration))
        && ((!!declaration.type && writerType(declaration.type)) || check(declaration.initializer));
    }
    if (!ts.isCallExpression(value)) return false;
    const fn = unwrapExpression(value.expression);
    if (ts.isPropertyAccessExpression(fn) && fn.expression.kind === ts.SyntaxKind.ThisKeyword) {
      const cls = ts.findAncestor(fn, ts.isClassLike);
      return !!cls && ts.isClassLike(cls) && cls.members.some(member => ts.isMethodDeclaration(member)
        && member.name.getText() === fn.name.text && !!member.type && writerType(member.type));
    }
    if (!ts.isIdentifier(fn)) return false;
    if (direct.get(fn.text) === "hostTextGeneration" || direct.get(fn.text) === "hostTextForCommit") return true;
    const provider = binding(fn);
    const initializer = provider && (ts.isVariableDeclaration(provider) || ts.isParameter(provider)) && provider.initializer;
    return !!initializer && ts.isArrowFunction(initializer) && !ts.isBlock(initializer.body) && check(initializer.body);
  };
  const declaredHere = (id: ts.Identifier, exported: string) => {
    const symbol = binding(id);
    return !!symbol && ts.isImportSpecifier(symbol) && (symbol.propertyName ?? symbol.name).text === exported
      && (registryResolvers.has(id.text) || imported.get(id.text)?.path === INSTRUCTIONS_OWNER_MODULE.replace(/\.js$/u, ".ts"));
  };
  const actualRequest = (node: ts.CallExpression) => {
    const [data, request] = node.arguments;
    if (!data || !ts.isPropertyAccessExpression(data) || data.name.text !== "user" || !ts.isIdentifier(data.expression) || !request) return false;
    const prepared = binding(data.expression);
    if (!prepared || !ts.isVariableDeclaration(prepared) || !prepared.initializer || !ts.isCallExpression(prepared.initializer)) return false;
    const resolver = prepared.initializer.expression;
    if (!ts.isIdentifier(resolver) || ![...INSTRUCTIONS_RESOLVERS].some(name => declaredHere(resolver, name))) return false;
    const same = (expr?: ts.Expression) => !!expr && ts.isIdentifier(expr) && binding(expr) === prepared;
    if (ts.isCallExpression(request)) return ts.isIdentifier(request.expression) && declaredHere(request.expression, "promptRequest") && same(request.arguments[0]);
    if (!ts.isObjectLiteralExpression(request) || !same(fieldValue(request, "prepared"))) return false;
    const system = fieldValue(request, "system");
    return !!system && ts.isPropertyAccessExpression(system) && system.name.text === "system" && same(system.expression)
      && !request.properties.some(ts.isSpreadAssignment);
  };

  // A judgment evaluator only forwards the questions it received alongside the matching dispatch receipt.
  // Building different questions after resolving a prompt in the same function is a new, unregistered call.
  const forwardsQuestions = (input?: ts.Expression) => {
    if (!input || !ts.isObjectLiteralExpression(input) || input.properties.some(ts.isSpreadAssignment)) return false;
    const questions = fieldValue(input, "questions"), dispatch = fieldValue(input, "beforeDispatch");
    if (!questions || !ts.isIdentifier(questions) || !dispatch || !ts.isCallExpression(dispatch)) return false;
    const receipt = dispatch.arguments[1];
    if (!receipt || !ts.isIdentifier(receipt)) return false;
    const source = binding(questions), use = binding(receipt);
    return !!source && ts.isBindingElement(source) && ts.isParameter(source.parent.parent)
      && !!use && ts.isBindingElement(use) && use.parent === source.parent
      && !source.initializer && !use.initializer && (source.propertyName ?? source.name).getText() === "questions"
      && (use.propertyName ?? use.name).getText() === "recordUse";
  };

  const classMemberName = (member: ts.ClassElement): string | null => {
    if (ts.isConstructorDeclaration(member)) return "constructor";
    if (ts.isClassStaticBlockDeclaration(member)) return "<static>";
    if (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member) || ts.isPropertyDeclaration(member)) {
      const { name } = member;
      if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
      return "<computed>";
    }
    return null;
  };
  const isPrivateMember = (member: ts.ClassElement): boolean => {
    if (ts.canHaveModifiers(member) && ts.getModifiers(member)?.some(mod => mod.kind === ts.SyntaxKind.PrivateKeyword)) return true;
    return (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member) || ts.isPropertyDeclaration(member))
      && ts.isPrivateIdentifier(member.name);
  };

  const unitNodes: Array<{ id: string; exported: boolean; node: ts.Node; className?: string }> = [];
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      unitNodes.push({ id: statement.name.text, exported: isExportedStatement(statement), node: statement });
    } else if (ts.isClassDeclaration(statement)) {
      const className = statement.name?.text ?? "<anonymous-class>";
      const classExported = isExportedStatement(statement);
      for (const member of statement.members) {
        const memberName = classMemberName(member);
        if (!memberName) continue;
        unitNodes.push({ id: `${className}.${memberName}`, exported: classExported && !isPrivateMember(member), node: member, className });
      }
    } else if (ts.isVariableStatement(statement)) {
      const exported = isExportedStatement(statement);
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer) {
          unitNodes.push({ id: declaration.name.text, exported, node: declaration.initializer });
        }
      }
    } else if (!ts.isImportDeclaration(statement) && !ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) {
      unitNodes.push({ id: "<module>", exported: true, node: statement });
    }
  }

  const knownUnitIds = new Set(unitNodes.map(unit => unit.id).filter(id => id !== "<module>"));
  const units = new Map<string, CallableUnit>();
  const getUnit = (id: string, exported: boolean): CallableUnit => {
    let existing = units.get(id);
    if (!existing) {
      existing = { id, exported, modelCalls: [], callsRegistryResolver: false, calledLocalUnits: new Set() };
      units.set(id, existing);
    } else if (exported) {
      existing.exported = true;
    }
    return existing;
  };

  for (const entry of unitNodes) {
    const unit = getUnit(entry.id, entry.exported);
    const named = promptShape(binding, imported);
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const callee = unwrapExpression(node.expression);
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        if (factory(callee)) unit.modelCalls.push({ kind: "send", line, named: actualRequest(node) });
        if (ts.isIdentifier(callee)) {
          const name = callee.text;
          if (registryResolvers.has(name) && [...INSTRUCTIONS_RESOLVERS].some(key => declaredHere(callee, key))) {
            unit.callsRegistryResolver = true;
          }
          const kind = direct.get(name);
          if (kind) unit.modelCalls.push({ kind, line });
          if ((name === "complete" || name === "completeText" || name === "completeJson") && filePath.startsWith("plugins/")) {
            unit.modelCalls.push({ kind: name, line, named: named(node.arguments[0]) });
          }
          if (knownUnitIds.has(name) && name !== unit.id) {
            unit.calledLocalUnits.add(name);
          }
        } else if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
          const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : literalString(callee.argumentExpression) ?? "";
          const receiver = unwrapExpression(callee.expression);
          const receiverName = ts.isIdentifier(receiver) ? receiver.text : ts.isPropertyAccessExpression(receiver) ? receiver.name.text : "";
          const isModelComplete = method === "complete"
            && node.arguments.length > 0
            && receiver.kind !== ts.SyntaxKind.ThisKeyword
            && !NON_MODEL_COMPLETE_RECEIVERS.has(receiverName)
            && !isThinTypedModelForwarder(node, imported);
          if ((method === "complete" ? isModelComplete : METHOD_MODEL_CALLS.has(method)) && (method !== "completeText" || node.arguments.length > 0)) {
            const typed = method === "completeText" || method === "complete" || method === "completeJson";
            // The public client validates PromptCall before forwarding (uuid, call, options) to its Host port.
            const payload = filePath === "packages/plugin-runtime/src/model-service.ts" && receiverName === "port" ? 1 : 0;
            // Runtime primitives belong only to the exact adapters listed above. A sibling resolution cannot authorize one.
            const guarded = typed ? named(node.arguments[payload]) : method === "evaluateTypeSafe" && forwardsQuestions(node.arguments[0]) ? undefined : false;
            unit.modelCalls.push({ kind: `.${method}`, line, named: guarded });
          }
          if (entry.className) {
            if (receiver.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(receiver) && receiver.text === entry.className)) {
              const targetId = `${entry.className}.${method}`;
              if (knownUnitIds.has(targetId) && targetId !== unit.id) {
                unit.calledLocalUnits.add(targetId);
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(entry.node);
  }

  const reaches = (unitId: string, predicate: (unit: CallableUnit) => boolean, seen = new Set<string>()): boolean => {
    if (seen.has(unitId)) return false;
    seen.add(unitId);
    const unit = units.get(unitId);
    if (!unit) return false;
    if (predicate(unit)) return true;
    for (const childId of unit.calledLocalUnits) {
      if (reaches(childId, predicate, seen)) return true;
    }
    return false;
  };

  const callersOf = new Map<string, Set<string>>();
  for (const unit of units.values()) {
    for (const target of unit.calledLocalUnits) {
      let callers = callersOf.get(target);
      if (!callers) {
        callers = new Set<string>();
        callersOf.set(target, callers);
      }
      callers.add(unit.id);
    }
  }

  const unitBoundFor = (unitId: string, seen = new Set<string>()): boolean => {
    if (seen.has(unitId)) return false;
    seen.add(unitId);
    const unit = units.get(unitId);
    if (!unit) return false;
    if (reaches(unitId, item => item.callsRegistryResolver)) return true;
    if (unit.exported) return false;
    const callers = callersOf.get(unitId);
    if (!callers || callers.size === 0) return false;
    for (const callerId of callers) {
      if (!unitBoundFor(callerId, new Set(seen))) return false;
    }
    return true;
  };

  const calls: string[] = [];
  const unregistered: string[] = [];
  for (const unit of units.values()) {
    for (const call of unit.modelCalls) {
      const label = `${filePath}:${call.line} (${unit.id} -> ${call.kind})`;
      calls.push(label);
      if (!(call.named ?? unitBoundFor(unit.id))) {
        unregistered.push(label);
      }
    }
  }
  return { calls, unregistered };
}

/** Inventory the declarations independently from the Host's import list. A new builder shape
 * must be understood here before its output can disappear silently from the registration test. */
export function platformKeys(path: string, text: string): string[] {
  if (!text.includes("internalPrompt") && !text.includes("definePlatformPrompt")) return [];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true);
  const binding = localBindings(source), result: string[] = [], calls: ts.CallExpression[] = [];
  const collect = (node: ts.Node) => {
    if (ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, collect);
  };
  collect(source);
  const constant = (value?: ts.Expression) => {
    const variable = value && ts.isIdentifier(value) && binding(value);
    return literalString(variable && ts.isVariableDeclaration(variable) ? variable.initializer : value);
  };
  for (const call of calls) {
    const callee = unwrapExpression(call.expression);
    const origin = ts.isIdentifier(callee) && binding(callee);
    const name = origin && ts.isImportSpecifier(origin) ? (origin.propertyName ?? origin.name).text
      : ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
    if (name !== "definePlatformPrompt" && name !== "internalPrompt") continue;
    const first = call.arguments[0] && unwrapExpression(call.arguments[0]);
    const object = name === "definePlatformPrompt" && first && ts.isObjectLiteralExpression(first) && first;
    const owner = constant(object ? fieldValue(object, "owner_id") : first);
    const id = object ? fieldValue(object, "prompt_id") : call.arguments[1];
    const literal = constant(id);
    if (owner && literal) {
      result.push(`${owner}/${literal}`);
      continue;
    }
    // The contract's internalPrompt constructor delegates to definePlatformPrompt. Count its invocations, not its definition.
    const fn = ts.findAncestor(call, ts.isFunctionLike);
    if (fn && ts.isFunctionDeclaration(fn) && fn.name?.text === "internalPrompt" && name === "definePlatformPrompt") continue;
    if (owner && id && fn && ts.isArrowFunction(fn)) {
      // A local helper declaring a family with a literal prefix and one id per call (selection-side questions).
      if (ts.isTemplateExpression(id) && id.templateSpans.length === 1 && ts.isVariableDeclaration(fn.parent)) {
        const family = fn.parent, span = id.templateSpans[0]!;
        if (ts.isIdentifier(span.expression) && binding(span.expression) === fn.parameters[0]) {
          for (const usage of calls) if (ts.isIdentifier(usage.expression) && binding(usage.expression) === family) {
            const key = constant(usage.arguments[0]);
            result.push(key ? `${owner}/${id.head.text}${key}${span.literal.text}` : textSite(path, usage, "dynamic id"));
          }
          continue;
        }
      }
      // Resolve only the binding used as the id. A different identifier or non-literal row cannot hide a declaration.
      const map = ts.isCallExpression(fn.parent) && fn.parent.expression;
      if (map && ts.isPropertyAccessExpression(map) && map.name.text === "map" && ts.isIdentifier(id)) {
        const rows = unwrapExpression(map.expression), pattern = fn.parameters[0]?.name, slot = binding(id);
        if (ts.isArrayLiteralExpression(rows) && pattern && slot && ts.isBindingElement(slot) && slot.parent === pattern) {
          const field = slot.propertyName ?? slot.name;
          for (const row of rows.elements) {
            const item = unwrapExpression(row);
            const key = ts.isObjectBindingPattern(pattern) && ts.isIdentifier(field) && ts.isObjectLiteralExpression(item)
              ? constant(fieldValue(item, field.text))
              : ts.isArrayBindingPattern(pattern) && ts.isArrayLiteralExpression(item)
                ? constant(item.elements[pattern.elements.indexOf(slot)]) : undefined;
            result.push(key ? `${owner}/${key}` : textSite(path, row, "dynamic id"));
          }
          continue;
        }
      }
    }
    result.push(textSite(path, call, "unknown prompt declaration"));
  }
  return result;
}

/** Liveness only. A legacy pattern set is not an instruction, and grants no permission to send text. */
export function hasPatternSet(path: string, text: string, name: string) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true);
  return source.statements.some(statement => ts.isVariableStatement(statement) &&
    statement.declarationList.declarations.some(item => ts.isIdentifier(item.name) && item.name.text === name &&
      item.initializer && ts.isArrayLiteralExpression(item.initializer) && item.initializer.elements.some(ts.isRegularExpressionLiteral)));
}
