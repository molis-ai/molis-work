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
export const isProductSource = (file: string) => AREAS.test(file) && file !== SCAFFOLD_TEMPLATE && /\.(ts|mts)$/u.test(file) && !file.endsWith(".d.ts")
  && !/(^|\/)(tests?|dist|node_modules|fixtures)\//u.test(file) && !/\.test\.(ts|mts)$/u.test(file);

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

function checkCall(call: TranslationCall, words: Map<string, string>, prefixes: Map<string, string>, plugin?: PluginScope): TranslationIssue | undefined {
  const { key, callee, file, line } = call;
  const issue = (code: string, reason: string, fix: string) =>
    ({ file, line, locale: plugin?.reader?.default ?? "", key, code, reason, fix, blocking: !plugin || code === "ui.locale_missing_key" && !call.inferred });
  if (!STABLE_KEY.test(key)) return issue("ui.locale_key", `expected a stable text key at ${callee}: ${JSON.stringify(key)}`,
    plugin && !plugin.reader ? DECLARE_LOCALES : "Use a full key.");

  const shared = key.startsWith(SHARED_OWNER + ".");
  if (plugin && shared) return;
  if (plugin && !plugin.reader) return issue("ui.locale_missing_key", `No language files declared for ${key}.`, DECLARE_LOCALES);
  // A built-in plugin reads under the `text_prefix` it declares, which need not be its folder's name; a folder that
  // declares none is still held to its own name.
  const caller = plugin ? plugin.reader?.textOwner.prefix
    : file.startsWith("plugins/native/") ? prefixes.get(file.split("/", 3).join("/")) ?? ownerOf(file) : undefined;
  const owner = plugin ? key.split(".")[0] : words.get(key);
  if (!shared && caller && owner && owner !== caller) return issue("ui.locale_key_owner", `${key} belongs to another producer`, "Use your own prefix or common.*.");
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
  if (!reader?.problems().length) for (const call of calls) {
    const issue = checkCall(call, words, prefixes, plugin);
    if (issue) issues.push(issue);
  }
  // The desktop build checks references to native shell words outside TypeScript.
  const dead = [...words.keys()].filter(key => !mentions.has(key) && (plugin || !key.startsWith("workbench.native-")));
  return { scan: { files, calls, dynamicCalls, keys: words.size, packs: packFiles.size, dead }, issues, problems };
}
