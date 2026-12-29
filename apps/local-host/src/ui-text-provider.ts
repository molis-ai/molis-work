import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OwnedTextRef, TextArg, TextRef, UiProjectedLocalePack, UiResourceRow, UiTextProvider } from "@molis-ai/molis-work-contracts/platform/ui";
import { ActionError, type ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import { isReviewDocumentReadable } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentReviewRequest, AgentReviewWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MODEL_FAILURE_TEXT_KEYS, modelFailureRecovery, type ModelProviderCheckReason } from "@molis-ai/molis-work-contracts/services/models";
import { BASELINE_REGISTRY } from "@molis-ai/molis-work-design-system";
import { pluginLocaleReader, pluginManifestDigest, readPluginRuntimeRecords, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { scopedMolisWorkHome } from "@molis-ai/molis-work-storage";
import { withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { hasPackage } from "./installed-release.js";
import { installedDeclaration } from "./plugin-package-store.js";
import type { PluginDeclaration } from "./effective-plugin-manifests.js";
import { createTextReader, installUiText, localeMessageArguments, type ManifestTextResolver, platformTextOwner, pluginTextOwner, projectedLocalePack, providerTextOwner, resolveManifestText, say, SHARED_OWNER, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installCatalogTextScope, WORKBENCH_LANGUAGES, workbenchPlatformText, type MolisWorkSettingsView } from "@molis-ai/molis-work-app-workbench";
import { providePlatformText, hostLog, activeLocale, readErrorWord, runWithRegisteredText, textScope } from "@molis-ai/molis-work-host-base";
import { pluginNameWords, pluginTextForOwner, pluginTextOwnerOfPrefix, pluginTextReader, registerPlatformText, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import type { ShelfPart } from "./shelf-part.js";
import { webLanguage, DEFAULT_WEB_LOCALE } from "./web-locale.js";
import { PREINSTALLED_PACKAGES, preinstalledRow, registeredPackageDirectory, registeredPluginLocaleFiles } from "./preinstalled-packages.js";
import { HOST_SURFACE_REGISTRATIONS } from "./platform-sync-catalog.js";

export { workbenchPlatformText };

const modelFailureReason = (reason: string): ModelProviderCheckReason | undefined =>
  Object.hasOwn(MODEL_FAILURE_TEXT_KEYS, reason) ? reason as ModelProviderCheckReason : undefined;

// What sits below the Host's services (error wording, the request's language) reads the Workbench's words and languages through this.
providePlatformText({
  languages: WORKBENCH_LANGUAGES,
  words: workbenchPlatformText,
  hostTextInstalled: hasHostUiText,
  modelFailureText: (reason, localeOverride) => {
    const known = modelFailureReason(reason);
    return known ? readErrorWord(MODEL_FAILURE_TEXT_KEYS[known], localeOverride) : undefined;
  },
  modelFailureRecovery: reason => {
    const known = modelFailureReason(reason);
    return known ? modelFailureRecovery(known) : undefined;
  },
});
export type AgentDisplayModel = NonNullable<MolisWorkSettingsView["agent_display_model"]>;

// The text context of this process (specs/font-and-skin-system/a-section-contract.md §5.2, §8.3): what `t`, `say` and `format` find on the global. The
// language is the scope's (`request-locale.ts` in `@molis-ai/molis-work-host-base`), which ends with the request or the run that opened it; plugin words come only from the exact activation. It does
// not depend on one Host: a process often opens several, and installing the same provider again changes nothing.

type TextProblem = Parameters<NonNullable<UiTextProvider["problem"]>>[0];

/** The problems kept for whoever looks (`hostTextProblems`), newest last, every one of them. The first of each kind is also a line of the Host's log. */
const PROBLEM_LIMIT = 200;
const problems: TextProblem[] = [];
/**
 * What the log already has, by code, owner and key: a word missing on a page, or a timer's `t` with no language, comes back on every render or round,
 * and is written once (as the Host log's `repeatingFailure` does). Bounded: past the limit it starts again, so a line may come back, never grow without end.
 */
const LOGGED_LIMIT = 1000;
const logged = new Set<string>();

const readerFor = (owner: string) => {
  const { activation, registered } = textScope();
  return registered?.owner === owner ? registered : pluginTextForOwner(owner, activation);
};

const provider: UiTextProvider = {
  locale: () => textScope().locale,
  intlLocale: tag => webLanguage(tag)?.intl,
  noContext: () => textScope().noContext,
  ownerOfPrefix(prefix) {
    const { activation, registered } = textScope();
    return registered && registered.textOwner.prefix === prefix ? registered.owner : pluginTextOwnerOfPrefix(prefix, activation);
  },
  message(owner, key, locale) {
    const messages = readerFor(owner)?.pack(locale)?.messages;
    return messages && Object.hasOwn(messages, key) ? messages[key]! : null;
  },
  defaultLocale: owner => readerFor(owner)?.default ?? null,
  problem(problem) {
    problems.push(problem);
    if (problems.length > PROBLEM_LIMIT) problems.splice(0, problems.length - PROBLEM_LIMIT);
    const seen = JSON.stringify([problem.code, problem.owner ?? null, problem.key ?? null]);
    if (logged.has(seen)) return;
    if (logged.size >= LOGGED_LIMIT) logged.clear();
    logged.add(seen);
    // The key goes to the log, never to the page: it is how an author finds which sentence showed the platform's "cannot be shown".
    hostLog.warn("ui-text", problem.code.replace(/^ui\./u, "").replaceAll("_", "-"), undefined, { ...(problem.owner === undefined ? {} : { owner: problem.owner }), ...(problem.key === undefined ? {} : { key: problem.key }), ...(problem.locale === undefined ? {} : { locale: problem.locale }) });
  },
};

/** The text problems this process met, newest last, at most 200: a word not found, a sentence with no language in production. */
export function hostTextProblems(): readonly TextProblem[] {
  return [...problems];
}

/**
 * The key prefixes of the platform's own words, each with its owner (batch 113 X-1a): the shared words (`common`) and the locale rows of the
 * resource registry (`workbench`) are the platform's (`null`), each Host surface's (Shelf, the plugin studio) is that surface's
 * `plugin_uuid`. `t()` finds the platform's words by these prefixes, so an install keying its words with one it does not own is refused
 * before any plugin is activated (`assertOwnedNames`).
 */
export const PLATFORM_TEXT_PREFIX_OWNERS: ReadonlyMap<string, string | null> = new Map<string, string | null>([[SHARED_OWNER, null],
  ...BASELINE_REGISTRY.resources.filter(row => row.kind === "locale").map(row => [platformTextOwner(row.owner).prefix, null] as const),
  ...HOST_SURFACE_REGISTRATIONS.map(({ manifest }) => [pluginTextOwner(manifest).prefix, manifest.plugin_uuid] as const)]);

/** A platform owner has no Manifest: the first web language is its default, the one a page with no choice shows. */
const PLATFORM_DEFAULT_LOCALE = DEFAULT_WEB_LOCALE;

/**
 * A platform owner's language directory, a `locale` row of the resource registry (§1.2): adding an owner is a row, adding a language a file. Nothing is read
 * until a word of it is asked for; then each language's file once, through the rules a plugin's files go through (`pluginLocaleReader`).
 */
function platformLocaleReader(row: UiResourceRow): PluginTextReader {
  const textOwner = platformTextOwner(row.owner);
  let reader: PluginLocaleReader | null = null;
  const open = (): PluginLocaleReader => {
    if (reader !== null) return reader;
    const directory = join(registeredPackageDirectory(row.package), row.path);
    const available = readdirSync(directory).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length)).sort();
    const read = (path: string) => { const file = join(directory, basename(path)); return existsSync(file) ? readFileSync(file, "utf8") : null; };
    reader = pluginLocaleReader({ plugin_uuid: row.owner, ui: { locales: { default: PLATFORM_DEFAULT_LOCALE, available } } }, read, textOwner)!;
    return reader;
  };
  return {
    owner: row.owner,
    textOwner,
    default: PLATFORM_DEFAULT_LOCALE,
    pack(locale) {
      const opened = open(), seen = opened.problems().length;
      const pack = opened.pack(locale);
      // A broken file of the product's own is a build defect (`tests/ui-resources.test.ts` parses them); here it shows the default's word, and says so once.
      for (const problem of opened.problems().slice(seen)) provider.problem?.({ code: problem.code, owner: row.owner, locale: problem.locale });
      return pack;
    },
  };
}

let platformText: readonly PluginTextReader[] | null = null;
const surfaceWords = new WeakMap<PluginManifest, PluginLocaleReader | null>();

/** Whether the Host's UI text provider has been installed in this process. */
export function hasHostUiText(): boolean {
  return platformText !== null;
}

/**
 * A platform part's own words (Shelf, the plugin studio): a part is not a plugin and has no installation, so its words are its own
 * package's language files. A Manifest that merely claims a part's id is not the part's. Each language is read when first used.
 */
export function platformSurfaceText(manifest: PluginManifest): PluginLocaleReader | null {
  if (surfaceWords.has(manifest)) return surfaceWords.get(manifest)!;
  const surface = HOST_SURFACE_REGISTRATIONS.find(item => item.manifest === manifest);
  if (!surface) return null;
  const reader = pluginLocaleReader(manifest, registeredPluginLocaleFiles(surface.package_name, manifest));
  surfaceWords.set(manifest, reader);
  return reader;
}

type PackagedRow = Pick<PluginInstanceRecord, "plugin_id" | "package_digest" | "manifest_digest" | "package_source">;

const surfaceOf = (pluginId: string) => HOST_SURFACE_REGISTRATIONS.find(surface => surface.manifest.plugin_uuid === pluginId);

/**
 * An installation's words (129-6 ③), the same for every plugin, preinstalled or installed by a person: the language files of the package
 * its row runs (`installedDeclaration`), from the application's folder for a package the release lists and from the Home's store for any
 * other, while that package still declares the row's Manifest. None for a row with no package, or one whose package cannot be read.
 */
export function installationText(record: PackagedRow, home = scopedMolisWorkHome()): PluginLocaleReader | null {
  return hasPackage(record) ? installedDeclaration(record, { home })?.localePacks ?? null : null;
}

/** The Home's install rows as last read, by the store's data stamp: a page reads many plugins' words, and the rows only once until they change. */
const rowSnapshots = new WeakMap<object, { readonly stamp: string; readonly rows: ReadonlyMap<string, PluginInstanceRecord> }>();

/**
 * C-10/C-11, S-75 (S-running-plugin-text): only the installation of this very UUID that is still installed names an owner's words, and
 * never a package a person installed under a UUID the release lists.
 */
const ownsWords = (row: PluginInstanceRecord, pluginId: string): boolean =>
  row.install_id === pluginId && row.plugin_id === pluginId && row.state !== "uninstalled"
  && (row.package_source === "release" || !PREINSTALLED_PACKAGES.has(pluginId));

/** A Home reads only its own installation. A standalone tool without a Home reads the release. */
function wordsRow(pluginId: string, home: string | undefined): PackagedRow | undefined {
  const row = home ? withReadOnlyHomePluginStore(home, (db, stamp) => {
    let kept = rowSnapshots.get(db);
    if (kept?.stamp !== stamp) rowSnapshots.set(db, kept = { stamp, rows: new Map(readPluginRuntimeRecords(db).map(item => [item.install_id, item])) });
    return kept.rows.get(pluginId);
  }) : undefined;
  if (!row) return home ? undefined : preinstalledRow(pluginId);
  return ownsWords(row, pluginId) ? row : undefined;
}

/** The row's installation has this very Manifest (its digest; the Runtime keeps the digest of a frozen listed Manifest). */
const declares = (row: PackagedRow, manifest: PluginManifest | undefined): manifest is PluginManifest =>
  !!manifest && row.plugin_id === manifest.plugin_uuid && row.manifest_digest === pluginManifestDigest(manifest);

/** A declaration's words (`PluginDeclaration`): a platform part's own, a plugin's from its installation's package (`installationText`). */
export function declarationText(entry: Pick<PluginDeclaration, "plugin_id" | "manifest" | "record" | "source">, home = scopedMolisWorkHome()): PluginLocaleReader | null {
  if (!entry.manifest) return null;
  if (entry.source === "platform") return platformSurfaceText(entry.manifest);
  if (entry.record) return installationText(entry.record, home);
  const row = wordsRow(entry.plugin_id, home);
  return row && declares(row, entry.manifest) ? installationText(row, home) : null;
}

/**
 * A plugin's words by its Manifest, the same for every plugin: a platform part's own, a plugin's from the package of the installation
 * whose Manifest this is (`installationText`). A Manifest that merely claims an installed id is not that installation's, and has none.
 */
export function pluginPackageText(manifest: PluginManifest, home = scopedMolisWorkHome()): PluginLocaleReader | null {
  if (surfaceOf(manifest.plugin_uuid)) return platformSurfaceText(manifest);
  const row = wordsRow(manifest.plugin_uuid, home);
  return row && declares(row, manifest) ? installationText(row, home) : null;
}

/**
 * A plugin's installed Manifest and its words by its UUID alone, without starting it: the package its installation runs, for as long as
 * that package can be read, the same for every plugin (user decision 2026-12-18). None for a platform part, an uninstalled plugin, or a
 * plugin no installation names.
 */
export function installedPluginWords(pluginId: string, home = scopedMolisWorkHome()): { readonly manifest: PluginManifest; readonly reader: PluginLocaleReader | null } | null {
  if (surfaceOf(pluginId)) return null;
  const row = wordsRow(pluginId, home), declared = row && hasPackage(row) ? installedDeclaration(row, { home }) : undefined;
  return declared ? { manifest: declared.manifest, reader: declared.localePacks } : null;
}

/** A plugin's words by its UUID alone (an action provider's owner): a platform part's own, or the package its installation runs. */
export function pluginIdText(pluginId: string, home = scopedMolisWorkHome()): PluginLocaleReader | null {
  const surface = surfaceOf(pluginId);
  if (surface) return platformSurfaceText(surface.manifest);
  const row = wordsRow(pluginId, home);
  return row ? installationText(row, home) : null;
}

/**
 * Draws a card about a plugin's action with that plugin's dictionary in hand, beside the platform's: the page it is drawn in is not that
 * plugin's, so its words are read from the package its installation runs.
 */
export function drawWithPluginWords<T>(pluginId: string | undefined, draw: () => T): T {
  const reader = pluginId === undefined ? null : pluginIdText(pluginId);
  return reader ? runWithRegisteredText(reader, draw) : draw();
}

/**
 * Draws a review of an action with the dictionary of the one plugin that names it, its fields and their choices (`actionToolReview`) in hand
 * (`drawWithPluginWords`).
 */
export function drawReviewWords<T>(words: readonly AgentReviewWords[], draw: () => T): T {
  const named = words.flat().find(word => typeof word === "object" && "key" in word && word.owner !== workbenchPlatformText.owner);
  return drawWithPluginWords(typeof named === "object" && "owner" in named ? named.owner : undefined, draw);
}

/** `drawReviewWords` for a review as it is kept. */
export function drawReviewDocument<T>(document: AgentReviewRequest["document"], draw: () => T): T {
  if (document.kind !== "tool-operation" || !isReviewDocumentReadable(document)) return draw();
  return drawReviewWords([document.summary_text, ...document.fields.flatMap(field => [field.label_text, field.value_text ?? []])], draw);
}

/** Read the Workbench's own selected display words from its registered language files. */
export function workbenchDisplayReader(locale = workbenchPlatformText.default) {
  const { default: fallback } = workbenchPlatformText;
  const packs = [...new Set([locale, fallback])].flatMap(tag => workbenchPlatformText.pack(tag) ?? []);
  return createTextReader({ locale, packs });
}

/** Look up the current release first, then the package the owner's installation runs. An owner with no words keeps its own fallback title. */
export function actionProviderReaders(
  projectReader: (owner: string) => PluginTextReader | null | undefined, shelf?: ShelfPart, home = shelf?.homeDirectory ?? scopedMolisWorkHome(),
): (owner: string) => PluginTextReader | null {
  const readers = new Map<string, PluginTextReader | null>();
  return owner => {
    const cached = readers.get(owner);
    if (cached !== undefined) return cached;
    let reader = projectReader(owner);
    if (reader === undefined) {
      const source = shelf?.lifecycle.activeInstance?.(owner)?.source?.();
      reader = (source && pluginTextReader(source.activation)) ?? pluginIdText(owner, home);
    }
    readers.set(owner, reader);
    return reader;
  };
}

/** A word of a provider's declaration as a person reads it: a plugin's from its own package (`readers`), the platform's from the Workbench's. */
export function providerWord(readers: (owner: string) => PluginTextReader | null, provider: ActionProvider, original: string, ref: TextRef | undefined): string {
  const system = provider.kind === "system", reader = system ? workbenchPlatformText : readers(provider.plugin_id ?? provider.provider_id);
  return resolveManifestText(system ? WORKBENCH_TEXT_OWNER : reader?.textOwner ?? providerTextOwner(provider), original, ref, manifestWordResolver(reader));
}

/**
 * Resolves an action provider's localized display title (`title_text`, plus optional `title_args` whose own
 * `OwnedTextRef` values come from each argument's owner — e.g. a plugin's `name_text` for `{plugin}`), falling back
 * to `provider.title`. Shared by the capabilities library and AI kit gathering so plugin and system providers resolve identically.
 */
export function resolveActionProviderTitle(
  provider: ActionProvider,
  options: {
    readonly locale?: string | null;
    readonly readerForOwner?: (owner: string) => PluginTextReader | null;
  } = {},
): string {
  const ref = provider.title_text;
  if (!ref) return provider.title;
  const locale = options.locale ?? activeLocale() ?? textScope().locale ?? DEFAULT_WEB_LOCALE;
  const packs = (source: PluginTextReader) => {
    const def = source.pack(source.default);
    const sel = locale !== source.default ? source.pack(locale) : null;
    return [...(def ? [def] : []), ...(sel && sel !== def ? [sel] : [])];
  };
  const resolveRef = (target: OwnedTextRef, fallback: string): string => {
    if ("literal" in target) return target.literal;
    const reader = target.owner === workbenchPlatformText.owner
      ? workbenchPlatformText
      : options.readerForOwner?.(target.owner) ?? null;
    if (!reader && !target.key.startsWith(`${SHARED_OWNER}.`)) return target.fallback ?? fallback;
    const combined = !reader || reader.owner === workbenchPlatformText.owner
      ? packs(workbenchPlatformText)
      : [...packs(reader), ...packs(workbenchPlatformText)];
    return createTextReader({ locale, packs: combined }).text({ ...target, fallback: target.fallback ?? fallback });
  };
  const titleArgs = provider.title_args;
  if ("literal" in ref || !titleArgs) return resolveRef(ref, provider.title);
  const args: TextArg[] = (ref.args ?? []).filter(arg => !Object.hasOwn(titleArgs, arg.name));
  for (const [name, argument] of Object.entries(titleArgs)) {
    args.push({ name, kind: "text", text: resolveRef(argument, "") });
  }
  return resolveRef({ ...ref, args }, provider.title);
}

/** A directory may draw an exact live owner, or use the same field's raw original if it no longer has that source. */
export function directoryWordResolver(reader: PluginTextReader | null, requested?: string): ManifestTextResolver {
  return (ref, original) => {
    const locale = requested ?? textScope().locale ?? DEFAULT_WEB_LOCALE;
    const options = requested === undefined ? undefined : { locale: requested };
    // Optional descriptions can have no original. An empty fallback would invalidate even a translated reference.
    const word = original.trim() ? { ...ref, fallback: original } : ref;
    if (ref.key.startsWith("common.")) {
      const common = workbenchPlatformText;
      const value = common.pack(locale)?.messages[ref.key] ?? common.pack(common.default)?.messages[ref.key];
      if (value !== undefined && localeMessageArguments(value).length) {
        provider.problem?.({ code: "ui.text_missing", owner: common.owner, key: ref.key, locale });
        return original;
      }
      return say.text(word, options);
    }
    if (reader?.owner !== ref.owner) {
      provider.problem?.({ code: "ui.text_missing", owner: ref.owner, key: ref.key, locale });
      return original;
    }
    return runWithRegisteredText(reader, () => say.text(word, options));
  };
}

/** Draws a Manifest's words inside its own text scope (the workbench catalog's text scope): the words `pluginPackageText` reads. */
export function drawPluginText<T>(manifest: PluginManifest, draw: (resolve?: ManifestTextResolver) => T): T {
  const reader = pluginPackageText(manifest);
  const resolve = directoryWordResolver(reader);
  return reader ? runWithRegisteredText(reader, () => draw(resolve)) : draw(resolve);
}

/**
 * A plugin's name in the language of the scope under way (its `name_text`), preinstalled, installed or made in the studio alike: the
 * running release's own words (`running`, `effectiveManifestText`), else its installation's package's (`pluginPackageText`). The
 * Manifest's `name` where no language is active or the plugin gave no word for it. Display only.
 */
export function pluginDisplayName(manifest: PluginManifest, running: PluginTextReader | null): string {
  return pluginNameWords(manifest, manifestWordResolver(running ?? pluginPackageText(manifest))).name;
}

/** Safe resolver for optional Manifest `*_text` fields when the Host text provider and a display locale are active. */
export function manifestWordResolver(reader: PluginTextReader | null, requested?: string | null): ManifestTextResolver | undefined {
  if (!hasHostUiText()) return undefined;
  const locale = requested ?? activeLocale();
  if (locale === null) return undefined;
  const resolve = directoryWordResolver(reader, locale);
  if (reader !== null) return resolve;
  return (ref, original) => ref.key.startsWith("common.") ? resolve(ref, original) : original;
}

/**
 * Installs the context, once a process: an application Host as it starts, the developer door before it runs a plugin. The platform's own owners are
 * registered the first time. A process that already has another context (a test's `installTextForTest`) keeps it, and this throws.
 */
export function installHostUiText(): void {
  if (platformText === null) {
    platformText = BASELINE_REGISTRY.resources.filter(row => row.kind === "locale").map(row => row.owner === workbenchPlatformText.owner ? workbenchPlatformText : platformLocaleReader(row));
    platformText.forEach(registerPlatformText);
    installCatalogTextScope(drawPluginText);
  }
  installUiText(provider);
}

/**
 * Each pack keeps its own grammar. Supply the selected words plus only the default words that fill missing keys. Each carries the owner's
 * prefix from the reader's `TextOwner`, so the page or worker finds a key's owner by what the Host says.
 */
export function projectTextPacks(reader: PluginTextReader, locale: string, declared: boolean, sharedOnly = false): UiProjectedLocalePack[] {
  const project = (pack: ReturnType<PluginTextReader["pack"]>) => pack && projectedLocalePack(pack, reader.textOwner);
  const requested = project(reader.pack(locale)), baseline = locale === reader.default ? requested : project(reader.pack(reader.default));
  if (!baseline || (declared && !requested)) throw new ActionError("actions.unavailable", "UI language pack unavailable", { text_key: "workbench.language.error.pack-unavailable" });
  const messages = (pack: UiProjectedLocalePack, excluding?: UiProjectedLocalePack) => Object.fromEntries(Object.entries(pack.messages)
    .filter(([key]) => (!sharedOnly || key.startsWith("common.")) && (!excluding || !Object.hasOwn(excluding.messages, key))));
  if (!requested || baseline === requested) return [{ ...baseline, messages: messages(baseline) }];
  const fallback = messages(baseline, requested);
  return [...(Object.keys(fallback).length ? [{ ...baseline, messages: fallback }] : []), { ...requested, messages: messages(requested) }];
}
