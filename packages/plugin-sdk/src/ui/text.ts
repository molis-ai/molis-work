import type { OwnedTextRef, TextArgs, TextDateOptions, TextDateStyle, TextNumberStyle, UiFormatTool, UiLocalePack, UiProjectedLocalePack, UiSayOptions, UiSayTool, UiTextProvider, UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";
import { keyBelongsTo, PLATFORM_TEXT_OWNER, SHARED_OWNER } from "./text-lookup.js";
import { escapeHtml } from "./html.js";
import { formatDate, formatList, formatMessage, formatNumber } from "./message-format.js";
import { uiTextErrors } from "./text-lookup.js";
import { findMessage, guarded, languageFor, localeChain, packsProvider, report, sayText, UI_TEXT_UNAVAILABLE, wordText } from "./text-lookup.js";
import { platformTextOwner, projectedTextOwner, textOwnerIndex, type TextOwner } from "./text-lookup.js";
import { textArgs, textRefProblems } from "./text-lookup.js";

export { UI_TEXT_UNAVAILABLE };

// What business code writes: `t` and `format`, with no language, no owner and no extra parameter (specs/font-and-skin-system/a-section-contract.md §5).
// Language and words come from a context the platform installs. It lives on the global, read on every call, and never in a variable of this module: a
// built-in plugin's release bundles its own copy of this SDK, and every copy in a realm has to see the one provider.

/** Carries a version: an external plugin bundles the SDK of the day it was published, so a change of the provider's shape installs under a new key. */
const CONTEXT_KEY = "molis.work.ui-text.v1";

function installedProvider(): UiTextProvider | null {
  const provider: unknown = Reflect.get(globalThis, Symbol.for(CONTEXT_KEY));
  return (provider as UiTextProvider | undefined) ?? null;
}

const noProvider = (what: string) => uiTextErrors.text_no_context(`${what} requires a text context. Use installTextForTest in tests or store a TextRef for later display`, { key: "common.error.internal" });

/**
 * No provider at all is a wiring mistake, treated like a development path with no language. A Host installs its provider as it starts, so the mistake
 * shows on the first run: it does not wait in production for a timer to hit it.
 */
function requireProvider(what: string): UiTextProvider {
  const provider = installedProvider();
  if (provider === null) throw noProvider(what);
  return provider;
}

function keyText(key: string, args?: TextArgs): string {
  const what = `t("${key}")`;
  const provider = requireProvider(what);
  return guarded(provider, () => {
    const prefix = key.slice(0, Math.max(0, key.indexOf(".")));
    const owner = prefix === SHARED_OWNER ? PLATFORM_TEXT_OWNER : provider.ownerOfPrefix(prefix);
    const locale = languageFor(provider, owner, what);
    const list = args === undefined ? {} : { args: textArgs(args) };
    return wordText(provider, { owner, key, ...list }, locale);
  }, UI_TEXT_UNAVAILABLE);
}

function sayPlain(ref: OwnedTextRef, options?: UiSayOptions): string {
  const provider = installedProvider();
  if (provider !== null) return sayText(provider, ref, options);
  if (textRefProblems(ref, { owned: true }).length > 0) return UI_TEXT_UNAVAILABLE;
  if ("literal" in ref && ref.literal !== undefined) return ref.literal;
  throw noProvider(`say("${(ref as Extract<OwnedTextRef, { key: string }>).key}")`);
}

/** Active UI language tag from the installed text context, or `null` when no context or language is mounted. */
export function activeUiLocale(): string | null {
  return installedProvider()?.locale() ?? null;
}

/** Active `Intl` locale tag from the installed text context, or `undefined` when no context or language is mounted. */
export function activeUiIntlLocale(): string | undefined {
  const provider = installedProvider();
  const tag = provider?.locale() ?? null;
  return tag ? provider?.intlLocale?.(tag) ?? tag : undefined;
}

/** Safe lookup of a `common.*` or registered owner key when a text context and active locale are present; returns `undefined` otherwise without logging or throwing. */
export function tryUiText(key: string, args?: TextArgs): string | undefined {
  const provider = installedProvider();
  if (provider === null) return undefined;
  const locale = provider.locale();
  if (locale === null) return undefined;
  const dot = key.indexOf(".");
  if (dot <= 0) return undefined;
  const prefix = key.slice(0, dot);
  const owner = prefix === SHARED_OWNER ? PLATFORM_TEXT_OWNER : provider.ownerOfPrefix(prefix);
  if (owner === null) return undefined;
  try {
    const found = findMessage(provider, owner, key, locale);
    if (found === null) return undefined;
    const list = args === undefined ? undefined : textArgs(args);
    const text = formatMessage(found.message, list, provider.intlLocale?.(found.locale) ?? found.locale);
    return text || undefined;
  } catch {
    return undefined;
  }
}

/** Internal lookup of a shared `common.*` word when a UI text provider and active locale are present; returns `undefined` otherwise without logging or throwing. */
export function trySharedUiText(key: string): string | undefined {
  const provider = installedProvider();
  if (provider === null) return undefined;
  const locale = provider.locale();
  if (locale === null) return undefined;
  for (const tag of localeChain(locale)) {
    const message = provider.message(PLATFORM_TEXT_OWNER, key, tag);
    if (typeof message === "string") return message;
  }
  const fallback = provider.defaultLocale(PLATFORM_TEXT_OWNER);
  const message = fallback === null ? null : provider.message(PLATFORM_TEXT_OWNER, key, fallback);
  return typeof message === "string" ? message : undefined;
}

/**
 * One sentence by key. The result goes straight into HTML text and attributes: the whole resolved text is escaped once. `.text` gives the same sentence unescaped, for `textContent`, `new Option` and
 * widgets that escape for themselves; in HTML it is an injection.
 */
export const t: UiTextTool = /* @__PURE__ */ Object.assign((key: string, args?: TextArgs) => escapeHtml(keyText(key, args)), { text: keyText });

/**
 * A stored reference. The result goes into HTML with the whole text escaped once, always: a content pack's words and a literal may hold markup. So
 * `textContent = say(ref)` shows `R&amp;D`, and `esc(say(ref))` escapes twice. For those write `.text`; in HTML `.text` is an injection.
 */
export const say: UiSayTool = /* @__PURE__ */ Object.assign((ref: OwnedTextRef, options?: UiSayOptions) => escapeHtml(sayPlain(ref, options)), { text: sayPlain });

function formattedText(what: string, last: string, write: (locale: string | undefined, problem: (code: string) => void) => string): string {
  const provider = requireProvider(what);
  return guarded(provider, () => {
    const locale = languageFor(provider, null, what);
    return write(locale === null ? undefined : provider.intlLocale?.(locale) ?? locale, (code) => report(provider, { code, key: what }));
  }, last);
}

/** `format` goes into HTML, and a bad date shows as it was written, so it escapes the way `t` does; only `format.list.text` does not. */
const formatted = (what: string, last: string, write: (locale: string | undefined, problem: (code: string) => void) => string): string =>
  escapeHtml(formattedText(what, last, write));

/** Explicit display locale, falling back to the named owner's default in the same text environment. */
export function ownerFormatLocale(owner: string, locale: string | null): string | null {
  return locale ?? requireProvider("renderPresentationForm").defaultLocale(owner);
}

/** Dates, numbers and lists in the current language. The result goes into HTML like `t`'s; `format.list.text` is the plain list. */
export const format: UiFormatTool = {
  date: (at: string, style: TextDateStyle, options?: TextDateOptions) => formatted(`format.date("${at.slice(0, 40)}")`, at, (locale, problem) => formatDate(at, style, locale, { ...options, problem })),
  number: (value: number, style?: TextNumberStyle) => formatted("format.number", String(value), (locale) => formatNumber(value, locale, style)),
  list: /* @__PURE__ */ Object.assign((items: readonly string[]) => formatted("format.list", items.join(" "), (locale) => formatList(items, locale)),
    { text: (items: readonly string[]) => formattedText("format.list", items.join(" "), (locale) => formatList(items, locale)) }),
};

/**
 * Installs the context for this process and returns how to take it back. A process often runs several Hosts, so the same provider again changes
 * nothing, and what that returns does nothing; another provider has to wait for the first to be taken back.
 */
export function installUiText(provider: UiTextProvider): () => void {
  const slot = Symbol.for(CONTEXT_KEY);
  const current = installedProvider();
  if (current === provider) return () => undefined;
  if (current !== null) throw uiTextErrors.text_provider_conflict("Uninstall the current text provider before installing another", { key: "common.error.conflict" });
  Reflect.set(globalThis, slot, provider);
  return () => {
    if (installedProvider() === provider) Reflect.deleteProperty(globalThis, slot);
  };
}

export interface TextForTest {
  /** The first pack of an owner is its default language. A pack the Host projected (`projectedLocalePack`) keys its words by the prefix it carries. */
  readonly packs: readonly (UiLocalePack | UiProjectedLocalePack)[];
  /** `null` is what code outside a page sees: `t`, `format` and `say` without a `locale` throw `ui.text_no_context`. */
  readonly locale: string | null;
  readonly problem?: UiTextProvider["problem"];
  /**
   * Whose keys `t` finds, with their prefixes: a plugin's `pluginTextOwner(manifest)`. A pack's owner left out here keys its words by its own
   * name, as a platform owner and a plugin with no `text_prefix` do.
   */
  readonly owners?: readonly TextOwner[];
}

/**
 * A pack read from a file carries no prefix, so one left out of `owners` is keyed by its owner's own name. A key that does not start with that
 * name would never be found, and `t` would show the unavailable text: say instead that the owner is missing, and what to pass.
 */
function refuseUnnamedPack(pack: UiLocalePack, owner: TextOwner): void {
  const stray = Object.keys(pack.messages).find((key) => !keyBelongsTo(key, owner));
  if (stray !== undefined) {
    throw new TypeError(`installTextForTest needs owners for the words of ${pack.owner.slice(0, 80)}: its key ${stray.slice(0, 80)} does not start with ${owner.prefix.slice(0, 80)}; pass owners: [pluginTextOwner(manifest)] for a plugin's own Manifest`);
  }
}

/** For an author's tests and the two-package sample: words and a language in hand. Returns how to take them back. */
export function installTextForTest(input: TextForTest): () => void {
  const given = new Set((input.owners ?? []).map(({ owner }) => owner));
  const named = new Map<string, TextOwner>();
  for (const pack of input.packs) {
    if (given.has(pack.owner) || named.has(pack.owner)) continue;
    const owner = "prefix" in pack ? projectedTextOwner(pack) : platformTextOwner(pack.owner);
    if (!("prefix" in pack)) refuseUnnamedPack(pack, owner);
    named.set(pack.owner, owner);
  }
  return installUiText(packsProvider({ ...input, noContext: "throw", prefixes: textOwnerIndex([...(input.owners ?? []), ...named.values()]).prefixes }));
}

/** Run a `t.text(...)` lookup with a static fallback only when rendered outside any UI text context. */
export function uiTextOrFallback(fallback: string, read: () => string): string {
  try {
    return read();
  } catch (error) {
    if (typeof error === "object" && error && "code" in error && error.code === "ui.text_no_context") return fallback;
    throw error;
  }
}
