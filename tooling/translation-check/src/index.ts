import ts from "typescript";
import type { UiMessage } from "@molis-ai/molis-work-contracts/platform/ui";
import { declaresOnly } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  inspectLocaleSet, localeMessageArguments, pluginLocaleFilePath, pluginLocaleReader, SHARED_OWNER, STABLE_KEY,
  type LocaleSetProblem, type PluginLocaleManifest, type PluginLocaleReader,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { checkUndeclaredPacks, declarationReader, declaredOwners, mentionManifest, readMessages, type PackDefinition } from "./repository.js";
import { collectRaiserNames, isSourceFile, ownerOf, scanSources, sourceOf, unwrap } from "./scan.js";

export { scanFile, isSourceDirectory, isSourceFile, withoutComments } from "./scan.js";

export interface TranslationSnapshot { readonly files: readonly string[]; read(file: string): string | null }
/** Call-site placeholder arguments observed by the AST scanner for a resolved translation lookup. */
export type TranslationCallArgs =
  | { readonly kind: "none" }
  | { readonly kind: "known"; readonly names: readonly string[] }
  | { readonly kind: "dynamic" };
/** A `t` / `say` call whose key the scanner resolved. */
export interface TranslationCall {
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly inferred: boolean;
  readonly callee: string;
  readonly embedded: boolean;
  readonly args?: TranslationCallArgs;
}
/** A call whose key is chosen at run time; `prefix` is what the scanner could still read of it. */
export interface DynamicTranslationCall { readonly file: string; readonly line: number; readonly callee: string; readonly prefix?: string; readonly embedded: boolean }
export interface TranslationFileScan {
  readonly file: string;
  readonly calls: TranslationCall[];
  readonly dynamic: DynamicTranslationCall[];
  readonly retired: { file: string; line: number; callee: string }[];
  readonly mentions: Set<string>;
  scripts: number;
  readonly scriptWrappers: Map<string, Set<number>>;
  readonly imports: string[];
}
export interface TranslationScan {
  readonly files: TranslationFileScan[];
  readonly calls: TranslationCall[];
  readonly dynamicCalls: DynamicTranslationCall[];
  readonly problems: string[];
  readonly keys: number;
  readonly packs: number;
  readonly dead: string[];
}
export interface TranslationSummary { readonly keys: number; readonly packs: number; readonly calls: number; readonly dynamicCalls: number; readonly errors: string[]; readonly deadKeys: number }
export type TranslationIssue = LocaleSetProblem & { readonly line?: number; readonly prefix?: string };

const DECLARE_LOCALES = "Declare ui.locales in the Manifest first.";
const RAISE_MESSAGE = "a raise site's message is for developers: write it in English and name the words a person reads by key";
const AREAS = /^(apps|horizontal|modules|packages|plugins|server|tooling)\//u;
/** Code-generation template whose emitted `notes.*` locale files belong to scaffolded sample plugins, checked by `checkPluginTranslations`. */
const SCAFFOLD_TEMPLATE = "tooling/plugin-cli/src/sample-source.ts";
export const isProductSource = (file: string) => AREAS.test(file) && file !== SCAFFOLD_TEMPLATE && /\.(ts|mts|tsx|js|mjs|cjs)$/u.test(file) && !file.endsWith(".d.ts")
  && !/(^|\/)(tests?|dist|node_modules|fixtures)\//u.test(file) && !/(^|\/|\.)test\.(ts|mts|tsx|js|mjs|cjs)$/u.test(file);

export const summarise = (scan: TranslationScan): TranslationSummary => ({
  keys: scan.keys, packs: scan.packs, calls: scan.calls.length, dynamicCalls: scan.dynamicCalls.length,
  errors: scan.problems, deadKeys: scan.dead.length,
});

/** In a repository the registry supplies every owner, including the public words. */
export function scanTree(snapshot: TranslationSnapshot, isSource = isProductSource): TranslationScan {
  const include = (file: string) => file !== SCAFFOLD_TEMPLATE && isSource(file);
  const { scan, issues, problems } = check(snapshot, include);
  for (const { file, line, reason } of issues) problems.push(`${file}:${line}: ${reason}`);
  for (const { file, line, callee } of raiseMessagesInWords(snapshot, include)) problems.push(`${file}:${line}: ${RAISE_MESSAGE} (${callee})`);
  return { ...scan, problems: [...new Set(problems)] };
}

/**
 * What blocks the repository (decision 97 ⑤, once the stock was cleared): the scan's problems, a key built at runtime, and a word
 * nothing reads. Every read names its key, and a word goes with its last reference. A third-party plugin only gets these as notes.
 */
export const repositoryProblems = (scan: TranslationScan): string[] => [
  ...scan.problems,
  ...scan.dynamicCalls.map(({ file, line, callee }) => `${file}:${line}: the key read by ${callee} is built at runtime; write it in full or pick it from a table of full keys`),
  ...scan.dead.map(key => `${key}: no code or declaration reads this word; delete it in every language`),
];

/** A plugin supplies a parsed Manifest and only its own language files. No English pack is implied. */
export function checkPluginTranslations(snapshot: TranslationSnapshot, manifest: PluginLocaleManifest): readonly TranslationIssue[] {
  const reader = pluginLocaleReader(manifest, file => snapshot.read(file));
  const { scan, issues } = check(snapshot, isSourceFile, { manifest, reader });
  const locale = reader?.default ?? "";
  for (const key of scan.dead) issues.push({
    file: pluginLocaleFilePath(locale), locale, key, code: "ui.locale_unreferenced_key", blocking: false,
    reason: "No reference found.", fix: "Remove unused words in every language.",
  });
  for (const { file, line, callee } of raiseMessagesInWords(snapshot, isSourceFile)) issues.push({
    file, line, locale, key: null, code: "ui.raise_message_language", blocking: false,
    reason: `${RAISE_MESSAGE} (${callee})`, fix: "Write the message in English and pass the words as { key, args }.",
  });
  for (const { file, line, prefix } of scan.dynamicCalls) issues.push({
    file, line, locale, key: null, code: "ui.locale_dynamic_key", blocking: false,
    reason: "The key is chosen at runtime.", fix: reader ? "Use full keys or a lookup table." : DECLARE_LOCALES, prefix,
  });
  return issues;
}

type PluginScope = { manifest: PluginLocaleManifest; reader: PluginLocaleReader | null };

const CATALOG_ROOT = "plugins/official-integrations/catalog/";
/**
 * The person's own Assistant goes by the name they gave it (117-6, decision 157 ⑤), so a sentence about it has the platform fill the name in:
 * `{assistant}`. The sentences about AI assistants in general, a role's example or somebody else's are listed with why; nothing else says the word.
 */
export const ASSISTANT_GENERIC_WORDS_FILE = "tooling/gates/assistant-generic-words.json";
const ASSISTANT_WORD = /助理|アシスタント|\bassistants?\b/iu;
function unnamedAssistants(snapshot: TranslationSnapshot, packs: readonly { file: string; messages: Readonly<Record<string, UiMessage>> }[]): string[] {
  const generic = JSON.parse(snapshot.read(ASSISTANT_GENERIC_WORDS_FILE) ?? "{}") as Record<string, string>, said = new Set<string>(), problems: string[] = [];
  for (const { file, messages } of packs) for (const [key, message] of Object.entries(messages)) {
    if (!(typeof message === "string" ? [message] : Object.values(message.forms)).some(text => ASSISTANT_WORD.test(text.replace(/\{[^{}]*\}/gu, "")))) continue;
    said.add(key);
    if (!generic[key]) problems.push(`${file}: ${key}: the person's own Assistant goes by the name they gave it: write {assistant}, or list the key in ${ASSISTANT_GENERIC_WORDS_FILE} with whom else it means`);
  }
  for (const key of Object.keys(generic)) if (!said.has(key)) problems.push(`${ASSISTANT_GENERIC_WORDS_FILE}: ${key} says no such word any more; delete it`);
  return problems;
}

export const TRANSLATION_CROSS_OWNER_FILE = "tooling/gates/translation-cross-owner.json";
// Generic SDK helpers whose key comes from a caller's const generic table, never a hardcoded foreign key.
const GENERIC_SDK_HELPERS = new Set([
  "packages/plugin-sdk/src/manifest-text.ts",
  "packages/plugin-sdk/src/sync-errors.ts",
]);

/**
 * The text prefixes a repository source file may read (besides `common.*`), per coordinator rulings #220 & #228.
 * Returns `null` for generic SDK helpers whose key comes from a caller's const generic.
 */
function allowedPrefixesOf(
  file: string,
  prefixes: Map<string, string>,
  catalogPrefixes: ReadonlySet<string>,
): ReadonlySet<string> | null {
  if (GENERIC_SDK_HELPERS.has(file)) return null;
  if (file.startsWith("plugins/native/")) {
    const root = file.split("/", 3).join("/");
    return new Set([prefixes.get(root) ?? ownerOf(file)]);
  }
  if (file.startsWith("plugins/content/")) {
    const root = file.split("/", 3).join("/");
    const prefix = prefixes.get(root);
    return prefix ? new Set([prefix]) : null;
  }
  const service = /^plugins\/official-integrations\/catalog\/src\/services\/([^/]+)\//u.exec(file)?.[1];
  if (service) return new Set([service, "catalog"]);
  if (file.startsWith(CATALOG_ROOT)) return catalogPrefixes;
  const mod = /^modules\/([^/]+)\//u.exec(file)?.[1];
  if (mod) {
    if (mod === "shelf") return new Set(["shelf", "workbench"]);
    if (file.startsWith(`modules/${mod}/src/surface/`)) {
      const prefix = prefixes.get(`modules/${mod}`);
      if (prefix) return new Set([prefix]);
    }
    return new Set(["workbench"]);
  }
  const hor = /^horizontal\/([^/]+)\//u.exec(file)?.[1];
  if (hor) {
    const prefix = prefixes.get(`horizontal/${hor}`);
    if (prefix) {
      if (/^horizontal\/plugin-studio\/src\/(?:actions|build|drafts)\.ts$/u.test(file)) return new Set(["workbench"]);
      return new Set([prefix]);
    }
    return new Set(["workbench"]);
  }
  if (/^(?:apps|packages|server|tooling)\//u.test(file)) return new Set(["workbench"]);
  return null;
}

/** Strict bidirectional exact-count tracker check for pre-existing cross-owner reads. */
function applyCrossOwnerTracker(snapshot: TranslationSnapshot, issues: TranslationIssue[], problems: string[]): TranslationIssue[] {
  const text = snapshot.read(TRANSLATION_CROSS_OWNER_FILE);
  let places: Record<string, { count?: unknown; remove_by?: unknown }> = {};
  if (text !== null) {
    try {
      const parsed = JSON.parse(text) as { places?: Record<string, { count?: unknown; remove_by?: unknown }> };
      places = parsed.places ?? {};
    } catch {
      problems.push(`${TRANSLATION_CROSS_OWNER_FILE} is not valid JSON`);
      return issues;
    }
  }
  for (const [file, entry] of Object.entries(places)) {
    if (!Number.isInteger(entry?.count) || (entry.count as number) < 1 || typeof entry?.remove_by !== "string" || !entry.remove_by.trim()) {
      problems.push(`${TRANSLATION_CROSS_OWNER_FILE}: ${file} needs a positive "count" and "remove_by"`);
    }
  }
  const ownerCounts = new Map<string, number>();
  for (const issue of issues) {
    if (issue.code === "ui.locale_key_owner") ownerCounts.set(issue.file, (ownerCounts.get(issue.file) ?? 0) + 1);
  }
  const kept: TranslationIssue[] = [];
  for (const issue of issues) {
    if (issue.code !== "ui.locale_key_owner") { kept.push(issue); continue; }
    const listed = Number.isInteger(places[issue.file]?.count) ? places[issue.file]!.count as number : 0;
    if ((ownerCounts.get(issue.file) ?? 0) > listed) kept.push(issue);
  }
  for (const [file, entry] of Object.entries(places)) {
    const count = ownerCounts.get(file) ?? 0;
    if (Number.isInteger(entry?.count) && count < (entry.count as number)) {
      problems.push(`${TRANSLATION_CROSS_OWNER_FILE}: ${file} now has ${count} cross-owner read${count === 1 ? "" : "s"}, not ${entry.count}; ${count ? "lower" : "delete"} its line`);
    }
  }
  return kept;
}

function checkCall(
  call: TranslationCall,
  words: Map<string, string>,
  wordArgs: Map<string, readonly string[]>,
  prefixes: Map<string, string>,
  catalogPrefixes: ReadonlySet<string>,
  plugin?: PluginScope,
): TranslationIssue | undefined {
  const { key, callee, file, line } = call;
  const issue = (code: string, reason: string, fix: string) =>
    ({ file, line, locale: plugin?.reader?.default ?? "", key, code, reason, fix, blocking: !plugin || code === "ui.locale_missing_key" && !call.inferred });
  if (!STABLE_KEY.test(key)) return issue("ui.locale_key", `expected a stable text key at ${callee}: ${JSON.stringify(key)}`,
    plugin && !plugin.reader ? DECLARE_LOCALES : "Use a full key.");

  const shared = key.startsWith(SHARED_OWNER + ".");
  if (plugin && shared) return;
  if (plugin && !plugin.reader) return issue("ui.locale_missing_key", `No language files declared for ${key}.`, DECLARE_LOCALES);
  const owner = plugin ? key.split(".")[0] : words.get(key);
  if (!shared && owner) {
    if (plugin) {
      const caller = plugin.reader?.textOwner.prefix;
      if (caller && owner !== caller) return issue("ui.locale_key_owner", `${key} belongs to another producer`, "Use your own prefix or common.*.");
    } else {
      const allowed = allowedPrefixesOf(file, prefixes, catalogPrefixes);
      if (allowed && !allowed.has(owner)) return issue("ui.locale_key_owner", `${key} belongs to another producer`, "Use your own prefix or common.*.");
    }
  }
  if (!words.has(key)) return issue("ui.locale_missing_key", `no registered default word for ${key}`, "Add the word in each declared language.");
  const required = wordArgs.get(key);
  if (required?.length && call.args && call.args.kind !== "dynamic") {
    const present = call.args.kind === "known" ? new Set(call.args.names) : new Set<string>();
    const missing = required.filter(name => !present.has(name));
    if (missing.length) {
      return issue(
        "ui.locale_missing_args",
        `${callee}("${key}") omits required placeholder argument${missing.length === 1 ? "" : "s"}: ${missing.map(name => `{${name}}`).join(", ")}`,
        `Pass ${missing.join(", ")} in the arguments object instead of interpolating the returned string.`,
      );
    }
  }
}

function check(snapshot: TranslationSnapshot, isSource: (file: string) => boolean, plugin?: PluginScope) {
  const problems: string[] = [];
  const reader = plugin?.reader;
  const mentions = new Set<string>();
  const owners = plugin ? new Map<string, PackDefinition>() : declaredOwners(snapshot, problems, mentions);
  if (plugin && reader) owners.set(reader.owner, {
    directory: "locales", prefix: reader.textOwner.prefix, languages: reader.available, default: reader.default,
    contentPack: declaresOnly(plugin.manifest),
  });
  const words = new Map<string, string>(), wordArgs = new Map<string, readonly string[]>(), packFiles = new Set<string>(), shown: { file: string; messages: Readonly<Record<string, UiMessage>> }[] = [];
  const issues: TranslationIssue[] = [];
  for (const [name, definition] of owners) {
    const packs = definition.languages.flatMap(tag => {
      packFiles.add(`${definition.directory}/${tag}.json`);
      return (reader ? reader.pack(tag) : readMessages(snapshot, definition, tag, problems)) ?? [];
    });
    // A malformed plugin file cannot supply a baseline. Report its actual problems without cascading missing keys.
    if (reader) issues.push(...reader.problems());
    if (issues.length) break;
    for (const issue of inspectLocaleSet(packs, definition)) {
      const blocking = issue.blocking || issue.code === "ui.locale_missing_key";
      if (plugin) issues.push({ ...issue, blocking });
      else if (blocking) problems.push(`${issue.file}: ${issue.code}${issue.key ? " " + issue.key : ""}: ${issue.reason}`);
    }
    if (!plugin && !packs.some(pack => pack.locale === "en")) problems.push(`${definition.directory}/en.json: no declared English pack`);
    // The component board is for whoever builds the product, and shows it as it is before anybody has met their Assistant.
    if (!definition.directory.endsWith("/catalog")) shown.push(...packs.map(pack => ({ file: `${definition.directory}/${pack.locale}.json`, messages: pack.messages })));
    const baseline = packs.find(pack => pack.locale === definition.default);
    for (const [key, message] of Object.entries(baseline?.messages ?? {})) {
      if (name === "workbench" && /^workbench\.catalog[.-]/u.test(key)) problems.push(`${definition.directory}: component board key ${key} belongs in locales/catalog`);
      if (words.has(key)) problems.push(`${definition.directory}: duplicate owner of ${key}`);
      words.set(key, definition.prefix);
      const required = localeMessageArguments(message);
      if (required.length) wordArgs.set(key, required);
    }
  }

  if (!plugin) problems.push(...unnamedAssistants(snapshot, shown));

  const files = scanSources(snapshot, isSource, !!plugin, plugin ? undefined : declarationReader(snapshot, owners, mentions));
  const calls = files.flatMap(file => file.calls), dynamicCalls = files.flatMap(file => file.dynamic);
  for (const file of files) for (const key of file.mentions) mentions.add(key);
  if (plugin) {
    if (reader) mentionManifest(plugin.manifest, reader.textOwner.prefix, mentions);
    for (const call of calls) mentions.add(call.key);
  } else {
    checkUndeclaredPacks(snapshot, packFiles, problems);
    for (const { file, line, callee } of files.flatMap(file => file.retired)) problems.push(`${file}:${line}: retired translator ${callee}; read an owned key with t or say`);
  }
  // By the folder that holds each owner's `locales/`.
  const prefixes = new Map([...owners.values()].map(definition => [definition.directory.replace(/\/locales$/u, ""), definition.prefix]));
  const catalogPrefixes = new Set<string>(["catalog"]);
  for (const definition of owners.values()) {
    if (definition.directory.startsWith(CATALOG_ROOT)) catalogPrefixes.add(definition.prefix);
  }
  if (!reader?.problems().length) for (const call of calls) {
    const issue = checkCall(call, words, wordArgs, prefixes, catalogPrefixes, plugin);
    if (issue) issues.push(issue);
  }
  const finalIssues = plugin ? issues : applyCrossOwnerTracker(snapshot, issues, problems);
  // The desktop build checks references to native shell words outside TypeScript.
  const dead = [...words.keys()].filter(key => !mentions.has(key) && (plugin || !key.startsWith("workbench.native-")));
  return { scan: { files, calls, dynamicCalls, keys: words.size, packs: packFiles.size, dead }, issues: finalIssues, problems };
}

/** A raise site whose message carries words in a person's language. */
interface RaisedInWords { readonly file: string; readonly line: number; readonly callee: string }

// The one approved gate of batch 104-2 (decision 97): a raise site's message is a diagnostic for developers, in English. What a
// person reads is named by key. CJK ideographs and Japanese kana in the message are the floor this checks; it reads code the
// repository wrote, never a person's text, and decides nothing at run time.
const PERSON_WORDS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const ERROR_CLASSES = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "URIError", "ReferenceError", "EvalError"]);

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

/**
 * Every raise site in `isSource` files whose message is written in a person's words: `new ActionError(code, message)`, a raiser of
 * `defineErrorCodes` (`errors.reason(message, …)` or `errors[reason](message, …)`, by the name it is bound to anywhere in the
 * snapshot, including typed declarations and renamed imports), and `new Error(message)` / `Error(message)` and its plain kin.
 */
function raiseMessagesInWords(snapshot: TranslationSnapshot, isSource: (file: string) => boolean): RaisedInWords[] {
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
