import { isThenable } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import { AsyncLocalStorage } from "node:async_hooks";
import { ActionError, type ActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiLanguageCatalog, UiLanguageTag } from "@molis-ai/molis-work-contracts/platform/ui";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { currentPluginTextCall, pluginActivationOpen, type PluginInstance } from "@molis-ai/molis-work-plugin-runtime";

/**
 * The platform's own words and languages. The Workbench owns both; the Host provides them once a process loads its text tools (`ui-text-provider.ts`),
 * so what is below the Host's services (error wording, the request's language) reads them without depending on the Workbench or service contracts.
 */
export interface PlatformText {
  readonly languages: UiLanguageCatalog;
  readonly words: PluginTextReader;
  /** Whether the Host's text tools are installed in this process: a sentence is then said through them. */
  readonly hostTextInstalled: () => boolean;
  /** Resolves `model_provider.<reason>` to its localized wording, supplied by the Host so `host-base` stays below services. */
  readonly modelFailureText: (reason: string, localeOverride?: string | null) => string | undefined;
  /** Maps `model_provider.<reason>` to its typed recovery action, supplied by the Host alongside `modelFailureText`. */
  readonly modelFailureRecovery: (reason: string) => ActionRecovery | undefined;
  /** A plugin's words by its UUID alone: the package its installation runs. Null where there is none. */
  readonly pluginWords: (pluginId: string) => PluginTextReader | null;
}

let provided: { readonly text: PlatformText; readonly locales: readonly UiLanguageTag[] } | undefined;

export function providePlatformText(text: PlatformText): void {
  const { languages } = text;
  // The platform's languages, its default first, worked out once: `activeLocale` checks against them on every read.
  const locales = Object.freeze([languages.default, ...languages.languages.map(language => language.tag).filter(tag => tag !== languages.default)]);
  provided = { text, locales };
}

function currentPlatformText() {
  if (!provided) throw new Error("Platform text is not provided: the Host provides it when its text tools load (ui-text-provider)");
  return provided;
}

export function platformText(): PlatformText {
  return currentPlatformText().text;
}

/** The platform's languages, its default first (package-internal for `ui-error-words.ts`). */
export const platformLocales = (): readonly UiLanguageTag[] => currentPlatformText().locales;
export const defaultPlatformLocale = (): UiLanguageTag => currentPlatformText().text.languages.default;
export const platformLanguage = (tag: UiLanguageTag) => currentPlatformText().text.languages.languages.find(language => language.tag === tag);
const isPlatformLocale = (value: unknown): value is UiLanguageTag => currentPlatformText().locales.some(tag => tag === value);

/** The language a request was read in, and where it came from: the person's choice, the system's, or the platform default. */
export interface RequestLocale { readonly tag: UiLanguageTag; readonly source: "explicit" | "system" | "default" }
const localeStore = new AsyncLocalStorage<RequestLocale>();

/**
 * One language scope, ended when the function that opened it is done (`activeLocale`, `textScope`). `noContext` is how the text tools answer a sentence
 * with no language (specs/font-and-skin-system/a-section-contract.md §5.2): it outlives the scope, so a timer a developer's run left behind still throws.
 */
interface LocaleScope {
  readonly locale: string | null;
  readonly noContext: "default" | "throw";
  readonly activation?: PluginInstance;
  readonly registered?: PluginTextReader;
  readonly call?: object;
  readonly preview?: boolean;
  ended: boolean;
}
const scopeStore = new AsyncLocalStorage<LocaleScope>();

function inLocaleScope<T>(locale: string | null, fn: () => T, options?: Partial<Pick<LocaleScope, "activation" | "registered" | "noContext" | "preview">>): T {
  const scope: LocaleScope = { locale, noContext: options?.noContext ?? scopeStore.getStore()?.noContext ?? "default",
    activation: options?.activation, registered: options?.registered, call: currentPluginTextCall()?.token, preview: options?.preview ?? scopeStore.getStore()?.preview, ended: false };
  const end = () => { scope.ended = true; };
  let result: T;
  try { result = scopeStore.run(scope, fn); } catch (error) { end(); throw error; }
  if (isThenable(result)) void result.then(end, end);
  else end();
  return result;
}

export function runWithLocale<T>(locale: UiLanguageTag, fn: () => T, source: RequestLocale["source"] = "explicit", preview?: boolean): T {
  return localeStore.run({ tag: locale, source }, () => inLocaleScope(locale, fn, { preview }));
}

/** Only the authenticated shell GET sets this. Even its late continuations cannot prepare more state. */
export const inLanguagePreview = () => scopeStore.getStore()?.preview === true;
export const languagePreviewUnavailable = () => new ActionError("actions.unavailable", "Project unavailable for language preview", { text_key: "workbench.language.project-closed" });

/**
 * Work no page started (a timed round, a continuation, a periodic look) in a language scope of its own. The caller reads the language
 * when this run starts (`lastUsedLocale`), so a change reaches the next run. `pageLocale` and `readText` do not see it.
 */
export function runBackgroundWork<T>(locale: UiLanguageTag, fn: () => T): T {
  return inLocaleScope(locale, fn, { preview: false });
}

/**
 * A developer's run (`molis-work plugin dev`, `runPluginDevelopment`): its language is any the plugin declares, or `null` for the work around the page.
 * Inside it, and in what it leaves running, a sentence with no language throws `ui.text_no_context` instead of falling back to a default.
 */
export function runDevelopmentText<T>(locale: string | null, fn: () => T): T {
  return inLocaleScope(locale, fn, { noContext: "throw" });
}

/** The Host enters the exact activation when starting it or drawing one of its contributions. */
export function runWithPluginText<T>(activation: PluginInstance, fn: () => T): T {
  const { locale, noContext } = textScope();
  return inLocaleScope(locale, fn, { activation, noContext });
}

/** A static catalog contribution uses its exact shipped package, independently of a running installation with the same id. */
export function runWithRegisteredText<T>(registered: PluginTextReader, fn: () => T): T {
  const { locale, noContext } = textScope();
  return inLocaleScope(locale, fn, { registered, noContext });
}

/**
 * Draws a card about a plugin's action with that plugin's dictionary in hand, beside the platform's: the page it is drawn in is not that
 * plugin's, so its words are read from the package its installation runs.
 */
export function drawWithPluginWords<T>(pluginId: string | undefined, draw: () => T): T {
  const reader = pluginId === undefined ? null : platformText().pluginWords(pluginId);
  return reader ? runWithRegisteredText(reader, draw) : draw();
}

/** The language of the scope still under way here: `null` once it ended, so a timer started in a request does not keep that page's language. */
export function activeLocale(): UiLanguageTag | null {
  const { locale } = textScope();
  return isPlatformLocale(locale) ? locale : null;
}

/** What the text tools read (`ui-text-provider.ts`): the language of the scope under way, `null` once it ended; and how a missing one is answered. */
export function textScope(): Pick<LocaleScope, "locale" | "noContext" | "activation" | "registered"> {
  const scope = scopeStore.getStore(), call = currentPluginTextCall();
  const insideCall = call && scope?.call === call.token;
  const activation = !call || insideCall ? scope?.activation ?? call?.activation : call.activation;
  const scopedLocale = scope && !scope.ended ? scope.locale : null;
  return {
    locale: call ? !call.live ? null : insideCall ? scopedLocale : call.locale ?? scopedLocale : scopedLocale,
    noContext: scope?.noContext ?? "default",
    registered: scope && !scope.ended && (!call || insideCall && call.live) ? scope.registered : undefined,
    activation: call?.available !== false && activation && pluginActivationOpen(activation) ? activation : undefined,
  };
}

/**
 * The language of the page whose request began this async chain. A timer or a lazily opened object started there inherits it and keeps
 * it after the request ended, so it says which page began the chain, not that a page is still asking.
 */
export const pageLocale = (): UiLanguageTag | undefined => localeStore.getStore()?.tag;
export const appearanceLocale = (): RequestLocale => localeStore.getStore() ?? { tag: defaultPlatformLocale(), source: "default" };

/** A plain word for platform renderers that escape it at the HTML boundary. */
export const readText = t.text;

/**
 * The `Intl` locale dates, times and collation of a request are written in: the language given, otherwise the page's, otherwise the platform
 * default; a language the platform does not list falls back to the default's.
 */
export function requestDateTimeLocale(locale: UiLanguageTag = pageLocale() ?? defaultPlatformLocale()): string {
  return (platformLanguage(locale) ?? platformLanguage(defaultPlatformLocale())!).intl;
}
