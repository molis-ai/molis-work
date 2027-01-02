import { renderAssistantShown } from "./assistant-shown.js";
import { jsonForScriptText } from "@molis-ai/molis-work-contracts/platform/json";
import { sha256Hex } from "@molis-ai/molis-work-plugin-sdk/digest";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { lazyClientScript } from "./client-script.js";
import { BASELINE_REGISTRY } from "@molis-ai/molis-work-design-system";
import { inspectLocaleSet, parseLocalePack, parseUiLanguageCatalog, platformTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiFileResult, UiLanguageTag, UiLocalePack, UiMessage } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { workbenchLanguageAssetTag } from "./language-asset.js";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const row = BASELINE_REGISTRY.resources.find(row => row.kind === "locale" && row.owner === "workbench");
if (row?.package !== "@molis-ai/molis-work-app-workbench") throw new Error("Workbench locale resource registration is missing");

function registeredPath(base: string, ...parts: string[]): string {
  const target = realpathSync(join(base, ...parts)), inside = relative(base, target);
  if (inside === ".." || inside.startsWith("../")) throw new Error("Language resource is outside its registered package");
  return target;
}

function mustRead<T>(result: UiFileResult<T>): T {
  if (result.ok) return result.value;
  const issue = result.problems[0];
  throw new Error(issue ? `${issue.file}: ${issue.path}: ${issue.reason}` : "Language resource is invalid");
}

const directory = registeredPath(root, row.path);
const descriptor = registeredPath(root, dirname(row.path), "languages.json");
export const WORKBENCH_LANGUAGES = mustRead(parseUiLanguageCatalog(readFileSync(descriptor, "utf8"), descriptor));
const { owner } = row, textOwner = platformTextOwner(owner);

function readPacks(dir: string, files: readonly string[]) {
  const packs = files.map(name => {
    const file = registeredPath(dir, name);
    const pack = mustRead(parseLocalePack(readFileSync(file, "utf8"), { owner: textOwner, file }));
    if (name !== pack.locale + ".json" || !WORKBENCH_LANGUAGES.languages.some(({ tag }) => tag === pack.locale)) {
      throw new Error(file + ": wrong language or owner");
    }
    return pack;
  });
  const problem = inspectLocaleSet(packs, { default: WORKBENCH_LANGUAGES.default, directory: dir })
    .find(issue => issue.blocking || issue.code === "ui.locale_missing_key");
  if (problem) throw new Error(`${problem.file}: ${problem.key ?? problem.code}: ${problem.reason}`);
  return packs;
}

const packs = readPacks(directory, WORKBENCH_LANGUAGES.languages.map(({ tag }) => tag + ".json"));
export const workbenchPlatformText: PluginTextReader = {
  owner, textOwner, default: WORKBENCH_LANGUAGES.default,
  pack: tag => packs.find(pack => pack.locale === tag) ?? null,
};

/**
 * One sub-pack of the Workbench language resource (`resources/locales/<name>/`), read and checked like the main packs. Only a caller that needs it
 * reads it (the component board's `catalog`), so production start-up never opens board-only files.
 */
export function readWorkbenchSubPacks(name: string): UiLocalePack[] {
  const target = registeredPath(directory, name);
  return readPacks(target, readdirSync(target).filter(file => file.endsWith(".json")).sort());
}

interface LanguageAsset { readonly href: string; readonly body: string; readonly etag: string }
const built = new Map<UiLanguageTag, LanguageAsset>();
const languageClient = lazyClientScript("./language-client.js", import.meta.url);

const KEY_FRAGMENT = /[a-z0-9]{3,}/gu;
// These are outside stable keys, exclude the separator, and need no JSON escaping.
const KEY_FRAGMENT_MARKERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ!#$%&()*+,/:;=>?@^{}~";

function sharedStringIndices(messages: UiLocalePack["messages"]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of Object.values(messages)) {
    if (typeof value === "string") counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const indices = new Map<string, number>();
  for (const [value, count] of counts) {
    if (count < 2) continue;
    const bytes = Buffer.byteLength(jsonForScriptText(value), "utf8");
    const index = indices.size;
    // Charge a separator even for the first table entry.
    if ((count - 1) * bytes > 1 + count * String(index).length) indices.set(value, index);
  }
  return indices;
}

function keyFragmentMarkers(suffixGroups: readonly string[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const suffixes of suffixGroups) {
    for (const [fragment] of suffixes.matchAll(KEY_FRAGMENT)) counts.set(fragment, (counts.get(fragment) ?? 0) + 1);
  }
  // A dictionary entry costs the fragment plus quotes, marker, colon, and a comma.
  const candidates = Array.from(counts, ([fragment, count]) => ({ fragment, bytes: count * (fragment.length - 1) - (fragment.length + 7) }))
    .filter(({ bytes }) => bytes > 0).sort((left, right) => right.bytes - left.bytes);
  return new Map(candidates.slice(0, KEY_FRAGMENT_MARKERS.length).map(({ fragment }, index) => [fragment, KEY_FRAGMENT_MARKERS.charAt(index)]));
}

function languagePackScript(pack: UiLocalePack): string {
  const { messages, ...metadata } = pack;
  const shared = sharedStringIndices(messages);
  const groups = new Map<string, { suffixes: string[]; values: (UiMessage | number)[] }>();
  for (const [key, message] of Object.entries(messages)) {
    // Two-segment keys have no region prefix to remove.
    const prefixEnd = key.indexOf(".", key.indexOf(".") + 1) + 1;
    const prefix = key.slice(0, prefixEnd);
    let group = groups.get(prefix);
    if (!group) groups.set(prefix, group = { suffixes: [], values: [] });
    group.suffixes.push(key.slice(prefixEnd));
    group.values.push(typeof message === "string" ? shared.get(message) ?? message : message);
  }
  // The locale pack validator excludes "|" from every stable key.
  const rows = Array.from(groups, ([prefix, { suffixes, values }]) => [prefix, suffixes.join("|"), values] as const);
  const markers = keyFragmentMarkers(rows.map(([, suffixes]) => suffixes));
  const fragments = Object.fromEntries(Array.from(markers, ([fragment, marker]) => [marker, fragment]));
  const payload = jsonForScriptText({
    catalog: WORKBENCH_LANGUAGES, pack: metadata, strings: [...shared.keys()], fragments,
    groups: rows.map(([prefix, suffixes, values]) => [prefix, suffixes.replace(KEY_FRAGMENT, fragment => markers.get(fragment) ?? fragment), values]),
  });
  const install = readFileSync(new URL("../dist/language-pack-client.js", import.meta.url), "utf8").trim();
  return `;${install}(${payload});`;
}

/** The same registered Workbench words the server uses, with only the selected language in a cacheable resource. */
function languageAsset(tag: UiLanguageTag): LanguageAsset | null {
  const prior = built.get(tag);
  if (prior) return prior;
  const pack = workbenchPlatformText.pack(tag);
  if (!pack) return null;
  const body = languageClient() + languagePackScript(pack);
  const digest = sha256Hex(body).slice(0, 24);
  const asset = { href: `/assets/locale/workbench.${tag}.${digest}.js`, body, etag: '"' + digest + '"' };
  built.set(tag, asset);
  return asset;
}

export function renderLanguageHead(htmlLang: string): string {
  const language = WORKBENCH_LANGUAGES.languages.find(row => row.html_lang === htmlLang || row.tag === htmlLang);
  const asset = language && languageAsset(language.tag);
  return asset ? `${renderAssistantShown()}<script data-ui-language-resource src="${asset.href}"></script>` : "";
}

export interface InlinePageText { readonly slot: string; readonly producer: string; readonly packs: readonly UiLocalePack[] }

export function renderInlinePageText(pages: readonly InlinePageText[]): string {
  return pages.length ? '<script type="application/json" data-ui-page-text>' + jsonForScriptText(pages) + '</script>' : "";
}

/** Only the exact version named by the document can be served; there is no route for an arbitrary owner, language or disk path. */
export function workbenchLanguageResource(pathname: string): LanguageAsset | null {
  const tag = workbenchLanguageAssetTag(pathname), asset = tag ? languageAsset(tag) : null;
  return asset?.href === pathname ? asset : null;
}
