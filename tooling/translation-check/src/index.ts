import { declaresOnly } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  inspectLocaleSet, pluginLocaleFilePath, pluginLocaleReader, SHARED_OWNER, STABLE_KEY,
  type LocaleSetProblem, type PluginLocaleManifest, type PluginLocaleReader,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { checkUndeclaredPacks, declarationReader, declaredOwners, mentionManifest, readMessages, type PackDefinition } from "./repository.js";
import { raiseMessagesInWords } from "./raise-messages.js";
import { isSourceFile, ownerOf, scanSources } from "./scan.js";
import type { TranslationCall, TranslationScan, TranslationSnapshot, TranslationSummary } from "./types.js";

export { scanFile, isSourceDirectory, isSourceFile } from "./scan.js";
export type * from "./types.js";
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
  const words = new Map<string, string>(), packFiles = new Set<string>();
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
    const baseline = packs.find(pack => pack.locale === definition.default);
    for (const key of Object.keys(baseline?.messages ?? {})) {
      if (name === "workbench" && /^workbench\.catalog[.-]/u.test(key)) problems.push(`${definition.directory}: component board key ${key} belongs in locales/catalog`);
      if (words.has(key)) problems.push(`${definition.directory}: duplicate owner of ${key}`);
      words.set(key, definition.prefix);
    }
  }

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
    const issue = checkCall(call, words, prefixes, catalogPrefixes, plugin);
    if (issue) issues.push(issue);
  }
  const finalIssues = plugin ? issues : applyCrossOwnerTracker(snapshot, issues, problems);
  // The desktop build checks references to native shell words outside TypeScript.
  const dead = [...words.keys()].filter(key => !mentions.has(key) && (plugin || !key.startsWith("workbench.native-")));
  return { scan: { files, calls, dynamicCalls, keys: words.size, packs: packFiles.size, dead }, issues: finalIssues, problems };
}
