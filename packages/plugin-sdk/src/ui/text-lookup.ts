import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { type UiLocalePack, type UiProjectedLocalePack, TEXT_DATE_STYLES, TEXT_NUMBER_STYLES, type OwnedTextRef, type TextArg, type TextArgs, type TextArgValue, type TextDateOptions, type TextDateStyle, type TextNumberStyle, type TextRef, type UiMessage, type UiSayOptions, type UiTextProvider, type UiSayTool } from "@molis-ai/molis-work-contracts/platform/ui";
import { isRecord } from "../json-value.js";
import { isTimeZone } from "../local-date.js";
import { formatMessage } from "./message-format.js";
import { escapeHtml } from "./html.js";

/** The failures of the text tools. Only a binding, a wrong installation and a development path raise them: reading words in production never throws. */
export const uiTextErrors = /* @__PURE__ */ defineErrorCodes("ui", {
  text_ref_invalid: "invalid",
  text_no_context: "internal",
  text_owner_conflict: "conflict",
  text_provider_conflict: "conflict",
});

/** `owner.area.name`: lower-case segments, 2 to 5 of them. */
export const STABLE_KEY = /^[a-z0-9][a-z0-9-]*(?:\.[a-z][a-z0-9_-]*){1,4}$/u;

/** One key segment, the first: what a `text_prefix` may be. */
const KEY_PREFIX = /^[a-z0-9][a-z0-9-]*$/u;

/** The owner segment shared words use (`common.save`); no Plugin takes it. */
export const SHARED_OWNER = "common";

/** The platform's own owner of words: `common.*` is bound to it, so a shared word has one owner and a reference to it says so. */
export const PLATFORM_TEXT_OWNER = "workbench";

/** A name an owner of words can have. Internal to the SDK, as the two below are: `ui.ts` exports none of them. */
export const isOwnerName = (owner: unknown): owner is string => typeof owner === "string" && owner !== "";

/**
 * Refuses, with what to pass, a value that is not a `TextOwner` where one is needed (`parseLocalePack`, `ownedTextRef`, `tryOwnedTextRef`): an author
 * without type checks who passes a plugin id, or nothing, learns it here rather than from a property of undefined.
 */
export function assertTextOwner(value: unknown, where: string): asserts value is TextOwner {
  const fields = typeof value === "object" && value !== null ? value as { owner?: unknown; prefix?: unknown } : null;
  if (fields === null || !isOwnerName(fields.owner) || typeof fields.prefix !== "string" || fields.prefix === "") {
    throw new TypeError(`${where} needs a TextOwner, whose words these are: pass pluginTextOwner(manifest) for a plugin's own Manifest, or platformTextOwner(name)`);
  }
}

/** Whether a key is one of `owner`'s own words: its first segment is the owner's prefix, or the owner is the platform's and it is `common`. */
export function keyBelongsTo(key: string, { owner, prefix }: TextOwner): boolean {
  const first = key.split(".")[0];
  return first === prefix || (first === SHARED_OWNER && owner === PLATFORM_TEXT_OWNER);
}

/** Why `prefix` cannot start an owner's keys, or `null` when it can. */
export function textPrefixProblem(prefix: unknown): string | null {
  if (typeof prefix !== "string" || !KEY_PREFIX.test(prefix)) {
    return `text_prefix must start with a lowercase letter or digit and contain only lowercase letters, digits and hyphens`;
  }
  return prefix === SHARED_OWNER ? `text_prefix cannot be ${SHARED_OWNER}, which is kept for shared words` : null;
}

/**
 * Why no key can ever be written for this owner, or `null` when one can. A Manifest only promises that the owner's prefix can start a key,
 * not that it leaves room for the rest of it, so a language pack and a binding both say so here rather than refusing every key one by one.
 */
export function keyOwnerProblem({ owner, prefix }: TextOwner): string | null {
  if (prefix === SHARED_OWNER) return `The key prefix of owner ${owner.slice(0, 80)} is ${SHARED_OWNER}, but ${SHARED_OWNER} is kept for shared words; write another name in ui.locales.text_prefix`;
  if (!STABLE_KEY.test(`${prefix}.x`)) return `The key prefix ${prefix.slice(0, 40)} of owner ${owner.slice(0, 80)} cannot be the first segment of a key: it must start with a lowercase letter or digit and contain only lowercase letters, digits and hyphens; write one in ui.locales.text_prefix`;
  return null;
}

// Whose words a key names (batch 113 W1-c2). One value, `TextOwner`, carries an owner with the first segment its keys take, and every binding,
// checking and finding of keys reads the prefix from it: nothing is recorded in a table, and nothing is overlaid while a check runs. A plugin that
// is running, stopped, not installed or only previewed is read the same way, from the value its caller made from its Manifest.

declare const TEXT_OWNER: unique symbol;

/**
 * An owner of words and the first segment of its keys. Made by `pluginTextOwner` (from a Manifest) and `platformTextOwner` (a platform owner's
 * name); a page or a worker, which has no Manifest, reads back the ones the Host sent (`sentTextOwner`, `projectedTextOwner`).
 */
export interface TextOwner {
  readonly owner: string;
  readonly prefix: string;
  readonly [TEXT_OWNER]: true;
}

const made = (owner: string, prefix: string): TextOwner => Object.freeze({ owner, prefix }) as TextOwner;

/** What `pluginTextOwner` reads of a Manifest: an installed one, a package's, or one still being read (its `ui` not checked yet). */
export interface TextOwnerManifest {
  readonly plugin_uuid: string;
  readonly ui?: unknown;
}

const declaredPrefix = (ui: unknown): unknown => {
  const locales = typeof ui === "object" && ui !== null ? (ui as { locales?: unknown }).locales : undefined;
  return typeof locales === "object" && locales !== null ? (locales as { text_prefix?: unknown }).text_prefix : undefined;
};

/**
 * A plugin's words, from its own Manifest: owned by its `plugin_uuid`, keyed by the `ui.locales.text_prefix` it declares. A Manifest that declares
 * `ui.locales` must declare `text_prefix`, and one no key can start with is refused, both by the Manifest's own check. A Manifest that declares
 * no words, or one still being read before that check, is keyed by its UUID itself.
 */
export function pluginTextOwner(manifest: TextOwnerManifest): TextOwner {
  if (!isOwnerName(manifest.plugin_uuid)) throw new TypeError("pluginTextOwner needs the Manifest's plugin_uuid");
  const declared = declaredPrefix(manifest.ui);
  return made(manifest.plugin_uuid, typeof declared === "string" && textPrefixProblem(declared) === null ? declared : manifest.plugin_uuid);
}

/** `pluginTextOwner` of a Manifest still being read: `null` while it has no `plugin_uuid` to own words by. */
export const draftTextOwner = (manifest: { readonly plugin_uuid?: unknown; readonly ui?: unknown }): TextOwner | null =>
  typeof manifest.plugin_uuid === "string" && isOwnerName(manifest.plugin_uuid) ? pluginTextOwner(manifest as TextOwnerManifest) : null;

/** One of the platform's own owners of words (`workbench`, `system.shelf`): its keys start with the last segment of its name. */
export function platformTextOwner(name: string): TextOwner {
  if (!isOwnerName(name)) throw new TypeError("platformTextOwner needs the owner's name");
  return made(name, name.slice(name.lastIndexOf(".") + 1));
}

/** The platform's own words, and the owner every `common.*` key is bound to. */
export const WORKBENCH_TEXT_OWNER: TextOwner = /* @__PURE__ */ platformTextOwner(PLATFORM_TEXT_OWNER);

/** Owners found by the first segment of a key (`t`): prefix → owner. Platform prefixes stay owned by the platform. */
export interface TextOwnerIndex {
  readonly prefixes: ReadonlyMap<string, string>;
}

const isPlatformOwner = (owner: string): boolean => owner === PLATFORM_TEXT_OWNER || owner.startsWith("system.");

/** The index of the owners in hand. Platform prefixes stay protected; non-platform plugins may coexist without conflict (A-22). */
export function textOwnerIndex(owners: Iterable<TextOwner>): TextOwnerIndex {
  const byOwner = new Map<string, TextOwner>();
  for (const owner of owners) byOwner.set(owner.owner, owner);
  const prefixes = new Map<string, string>();
  for (const owner of byOwner.values()) {
    const existing = prefixes.get(owner.prefix);
    if (existing !== undefined && existing !== owner.owner && (isPlatformOwner(existing) || isPlatformOwner(owner.owner))) {
      throw uiTextErrors.text_owner_conflict(`Owners ${existing} and ${owner.owner} both claim platform prefix ${owner.prefix}`, { key: "common.error.conflict" });
    }
    prefixes.set(owner.prefix, owner.owner);
  }
  return { prefixes };
}

/** A pack as the Host projects it to a page or a worker: the owner's prefix comes from the Host's `TextOwner`, never from the file. */
export const projectedLocalePack = (pack: UiLocalePack, owner: TextOwner): UiProjectedLocalePack => {
  if (pack.owner !== owner.owner) throw new TypeError(`projectedLocalePack: the pack is ${pack.owner}'s, not ${owner.owner}'s`);
  return { ...pack, prefix: owner.prefix };
};

/**
 * Reads back an owner a trusted side made and sent along with the words it holds (a projected pack, a presentation object): `null` when the
 * prefix is not one a key can start with, so nothing of it binds rather than binding as another owner's.
 */
export function sentTextOwner(owner: unknown, prefix: unknown): TextOwner | null {
  return isOwnerName(owner) && textPrefixProblem(prefix) === null ? made(owner, prefix as string) : null;
}

/** A plugin provider's words from its directory entry, which the Plugin Runtime stamped from its Manifest; `null` for any other provider. */
export const providerTextOwner = (provider: { readonly kind: string; readonly plugin_id?: string; readonly text_prefix?: string }): TextOwner | null =>
  provider.kind === "plugin" ? sentTextOwner(provider.plugin_id, provider.text_prefix) : null;

/**
 * The owner of one pack the Host projected (`projectedLocalePack`), for a page or a worker, which has no Manifest of its own to read. A prefix no
 * key can start with is refused: the projection is broken, and no word of it is shown as another owner's.
 */
export function projectedTextOwner({ owner, prefix }: UiProjectedLocalePack): TextOwner {
  const sent = sentTextOwner(owner, prefix);
  if (sent === null) throw uiTextErrors.text_ref_invalid(`Invalid locale prefix for ${String(owner).slice(0, 80)}`, { key: "common.error.invalid" });
  return sent;
}

// A piece of text as data (specs/font-and-skin-system/a-section-contract.md §2). `TEXT_REF_SCHEMA` cannot say which fields go together, so
// `textRefProblems` is what refuses a bad reference, and `ownedTextRef` is the one place an owner is written into one.

/** The shape of a placeholder, the same as the locale file parser holds messages to. */
const ARG_NAME = /^[A-Za-z_]\w*$/u;

const REF_FIELDS = /* @__PURE__ */ new Set(["key", "args", "fallback", "literal"]);

const ARG_VALUE_FIELDS = { text: ["text"], number: ["number", "style"], date: ["at", "style", "time_zone"], list: ["items"] } as const;

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** The value of a date. Stored as it is and formatted when it is shown. */
export const dateArg = (at: string, style: TextDateStyle, options?: TextDateOptions): TextArgValue => ({
  kind: "date", at, style, ...(options?.time_zone === undefined ? {} : { time_zone: options.time_zone }),
});

/** A number with a style. A plain number needs none of this: `t(key, { count: 3 })`, shown without grouping. */
export const numberArg = (number: number, style?: TextNumberStyle): TextArgValue => ({ kind: "number", number, ...(style === undefined ? {} : { style }) });

/** A list of names or phrases, joined in the language it is shown in. The items stay as written. */
export const listArg = (items: readonly string[]): TextArgValue => ({ kind: "list", items: [...items] });

/** What business code writes, as a reference stores it. */
export function textArgs(args: TextArgs): TextArg[] {
  return Object.entries(args).map(([name, value]): TextArg => {
    if (typeof value === "number") return { name, kind: "number", number: value };
    return typeof value === "object" && value !== null ? { name, ...value } : { name, kind: "text", text: String(value ?? "") };
  });
}

function argValueProblem(arg: Record<string, unknown>, kind: keyof typeof ARG_VALUE_FIELDS, at: string): string | null {
  if (kind === "text") return typeof arg.text === "string" ? null : `${at}: text must be a string`;
  if (kind === "list") return Array.isArray(arg.items) && arg.items.every((item) => typeof item === "string") ? null : `${at}: items must be an array of strings`;
  if (kind === "number") {
    if (typeof arg.number !== "number" || !Number.isFinite(arg.number)) return `${at}: number must be a finite number`;
    return arg.style === undefined || (TEXT_NUMBER_STYLES as readonly unknown[]).includes(arg.style) ? null : `${at} is a number, so style must be one of ${TEXT_NUMBER_STYLES.join(", ")}`;
  }
  if (!isText(arg.at)) return `${at}: at must be a non-empty date`;
  if (arg.time_zone !== undefined && !isTimeZone(arg.time_zone)) return `${at}: time_zone must be a supported time zone`;
  return (TEXT_DATE_STYLES as readonly unknown[]).includes(arg.style) ? null : `${at} is a date, so style must be one of ${TEXT_DATE_STYLES.join(", ")}`;
}

function argProblems(arg: unknown, at: string): string[] {
  if (!isRecord(arg)) return [`${at} must be an object`];
  const kind = arg.kind;
  if (kind !== "text" && kind !== "number" && kind !== "date" && kind !== "list") return [`${at}: kind must be one of text, number, date, list`];
  const allowed = new Set<string>(["name", "kind", ...ARG_VALUE_FIELDS[kind]]);
  const problems = Object.keys(arg).filter((field) => !allowed.has(field)).map((field) => `${at} is ${kind} and cannot have ${field.slice(0, 40)}`);
  if (typeof arg.name !== "string" || !ARG_NAME.test(arg.name)) problems.push(`${at}: name must start with an English letter or underscore`);
  const value = argValueProblem(arg, kind, at);
  return value === null ? problems : [...problems, value];
}

function argsProblems(args: unknown): string[] {
  if (args === undefined) return [];
  if (!Array.isArray(args)) return ["args must be an array"];
  const names = args.map((arg: unknown) => (isRecord(arg) ? arg.name : undefined));
  const named = names.filter(name => name !== undefined);
  const repeated = new Set(named).size !== named.length;
  return [...args.flatMap((arg: unknown, index) => argProblems(arg, `args[${index}]`)), ...(repeated ? ["args has a repeated name"] : [])];
}

function keyRefProblems(ref: Record<string, unknown>, owned: boolean): string[] {
  const problems: string[] = [];
  if (typeof ref.key !== "string" || !STABLE_KEY.test(ref.key)) problems.push(`key must be <owner>.<area>.<name> (lowercase, 2-5 segments)`);
  if (ref.fallback !== undefined && !isText(ref.fallback)) problems.push(`fallback must be a non-empty string`);
  if (owned && !isText(ref.owner)) problems.push(`A reference bound to an owner must have a non-empty string owner`);
  return [...problems, ...argsProblems(ref.args)];
}

function literalRefProblems(ref: Record<string, unknown>): string[] {
  const problems = isText(ref.literal) ? [] : [`literal must be a non-empty string`];
  const beside = ["args", "fallback", "owner"].filter((field) => ref[field] !== undefined);
  return beside.length === 0 ? problems : [...problems, `literal is not translated and cannot be given together with ${beside.join(", ")}`];
}

export interface TextRefCheck {
  /** `false`: this position takes no `literal`, so a word cannot be written in to get around translation. */
  readonly literal?: boolean;
  /** `false`: this position has no owner, as in a draft, so it takes no key. */
  readonly key?: boolean;
  /** `true`: this position holds a bound reference, so a key needs its `owner`. By default it is a declaration, where an `owner` is refused. */
  readonly owned?: boolean;
}

/** What is wrong with a reference; empty when it is sound. The schema lets through `{}`, `{ key, literal }`, an argument without its value and a style of the wrong kind: all of them stop here. */
export function textRefProblems(value: unknown, check: TextRefCheck = {}): readonly string[] {
  if (!isRecord(value)) return ["A text reference must be an object"];
  const owned = check.owned === true;
  const stray = Object.keys(value).filter((field) => !REF_FIELDS.has(field) && !(owned && field === "owner"));
  const problems = stray.map((field) => (field === "owner" ? "A declaration cannot write owner: the platform fills in the owner from the trusted directory" : `Unknown text reference field ${field.slice(0, 40)}`));
  const hasKey = value.key !== undefined;
  const hasLiteral = value.literal !== undefined;
  if (hasKey === hasLiteral) return [...problems, hasKey ? "Only one of key and literal can be written" : "One of key and literal must be written"];
  if (hasLiteral && check.literal === false) return [...problems, "This position does not take literal: write a key and put the words in the locale files"];
  if (hasKey && check.key === false) return [...problems, "This position has no owner and does not take a key: write literal"];
  return [...problems, ...(hasKey ? keyRefProblems(value, owned) : literalRefProblems(value))];
}

function bindingProblems(ref: unknown, owner: TextOwner, where: string): readonly string[] {
  assertTextOwner(owner, where);
  const problems = textRefProblems(ref);
  if (problems.length > 0 || !isRecord(ref) || ref.literal !== undefined) return problems;
  const ownerProblem = keyOwnerProblem(owner);
  if (ownerProblem !== null) return [ownerProblem];
  const prefix = String(ref.key).split(".")[0];
  return prefix === SHARED_OWNER || prefix === owner.prefix ? [] : [`Key ${String(ref.key)} must start with the owner's name ${owner.prefix}, and shared words start with ${SHARED_OWNER}`];
}

function bound(ref: TextRef, { owner }: TextOwner): OwnedTextRef {
  if ("literal" in ref && ref.literal !== undefined) return { literal: ref.literal };
  // A `literal` written as undefined beside a key is not one, and is not carried along.
  const { key, args, fallback } = ref as Extract<TextRef, { key: string }>;
  return { key, ...(args === undefined ? {} : { args }), ...(fallback === undefined ? {} : { fallback }), owner: key.startsWith(`${SHARED_OWNER}.`) ? PLATFORM_TEXT_OWNER : owner };
}

/**
 * Binds a declared reference to the owner from the trusted catalog: the only gate of a value an action returned. `common.*` goes to the platform's
 * owner; any other key has to start with the owner's own prefix (`TextOwner`), so a plugin cannot show its words as another's.
 */
export function ownedTextRef(ref: TextRef, owner: TextOwner): OwnedTextRef {
  const problems = bindingProblems(ref, owner, "ownedTextRef");
  if (problems.length > 0) throw uiTextErrors.text_ref_invalid(`Invalid text reference for prefix ${owner.prefix}`, { key: "common.error.invalid" });
  return bound(ref, owner);
}

/**
 * A stored reference, bound earlier by `ownedTextRef`, read back for `owner` (a plugin id): sound, and either a literal, `owner`'s own word, or a
 * shared `common.*` one. Its key was checked against the owner's prefix when it was bound, so reading it back needs only the owner's name.
 */
export function storedTextRefOf(value: unknown, owner: string): OwnedTextRef | null {
  if (textRefProblems(value, { owned: true }).length > 0) return null;
  const ref = value as OwnedTextRef;
  if ("literal" in ref && ref.literal !== undefined) return ref;
  const keyed = ref as Extract<OwnedTextRef, { key: string }>;
  return keyed.owner === (keyed.key.startsWith(`${SHARED_OWNER}.`) ? PLATFORM_TEXT_OWNER : owner) ? keyed : null;
}

/** The same check for a page reading a value: a bad reference gives `null`, and the page shows the unavailable text rather than failing. */
export function tryOwnedTextRef(ref: unknown, owner: TextOwner): OwnedTextRef | null {
  return bindingProblems(ref, owner, "tryOwnedTextRef").length === 0 ? bound(ref as TextRef, owner) : null;
}

/** Reads a plugin's own keyed word in the language asked for, from that plugin's language files; `original` when it has none. */
export type ManifestTextResolver = (reference: Extract<OwnedTextRef, { key: string }>, original: string) => string;

/**
 * A Manifest's optional localized `TextRef` (`name_text`, `reason_text`, a view's `title_text`…) in the active language, falling back to
 * `original`. The one reading shared by the platform and the shell (a plugin is read the same way whether it is running, stopped or only
 * listed). `owner` is that Manifest's `pluginTextOwner`; `null` when no owner of words is known, and then only a `literal`, which belongs to
 * no one's language files, is shown.
 */
export function resolveManifestText(owner: TextOwner | null, original: string, ref: TextRef | undefined, resolve?: ManifestTextResolver): string {
  if (ref === undefined) return original;
  if (owner === null) return "literal" in ref && ref.literal !== undefined && textRefProblems(ref).length === 0 ? ref.literal : original;
  const word = tryOwnedTextRef(ref, owner);
  if (word === null) return original;
  return "literal" in word ? word.literal : resolve?.(word, original) ?? original;
}

// Finding a word (specs/font-and-skin-system/a-section-contract.md §2.3, §5.2). Not published: `t` and `say` read a provider from the global context,
// `createTextReader` builds one from language packs, and both come here. Everything answers in plain text; a caller escapes once, on the whole text.

/** The last words the SDK has of its own: an author with only the two public packages has no workbench language pack to find the platform's sentence in. */
export const UI_TEXT_UNAVAILABLE = "…";

const UNAVAILABLE_KEY = "common.text.unavailable";

type TextProblem = Parameters<NonNullable<UiTextProvider["problem"]>>[0];

/** Whatever watches for problems cannot fail the sentence it is being told about. */
export function report(provider: UiTextProvider, problem: TextProblem): void {
  try {
    provider.problem?.(problem);
  } catch {
    // The sentence still shows. A sink that fails is the sink's own problem to surface.
  }
}

/**
 * In production a failure in here must not take the Host down, or replace the error a sentence was describing (design §5.2): it gives `last`. In a
 * development path and a test, where the mistake can be fixed, it is thrown.
 */
export function guarded(provider: UiTextProvider, work: () => string, last: string): string {
  try {
    return work();
  } catch (error) {
    if (provider.noContext() === "throw") throw error;
    report(provider, { code: "ui.text_read_failed" });
    return last;
  }
}

/** The language to answer in: the context's, or the owner's default in production, where a missing one is reported rather than thrown. */
export function languageFor(provider: UiTextProvider, owner: string | null, what: string): string | null {
  const locale = provider.locale();
  if (locale !== null) return locale;
  if (provider.noContext() === "throw") throw uiTextErrors.text_no_context(`${what} requires a locale outside a page. Store a TextRef for later display`, { key: "common.error.internal" });
  report(provider, { code: "ui.text_no_context", ...(owner === null ? {} : { owner }), key: what });
  return provider.defaultLocale(owner ?? PLATFORM_TEXT_OWNER);
}

/** The tag and the languages it falls back through inside its own language: zh-Hans-CN, zh-Hans, zh. */
export function localeChain(tag: string): string[] {
  const parts = tag.split("-");
  return parts.map((_, index) => parts.slice(0, parts.length - index).join("-"));
}

interface Found { readonly message: UiMessage; readonly locale: string }

/** The chosen language and its base keep the chosen tag, whose `Intl` is more exact; the owner's default language formats in that language, so a sentence reads as one. */
export function findMessage(provider: UiTextProvider, owner: string, key: string, locale: string): Found | null {
  for (const tag of localeChain(locale)) {
    const message = provider.message(owner, key, tag);
    if (message !== null) return { message, locale };
  }
  const fallback = provider.defaultLocale(owner);
  const message = fallback === null ? null : provider.message(owner, key, fallback);
  return message === null || fallback === null ? null : { message, locale: fallback };
}

/** The platform's sentence for "this cannot be read". Never a bare key, never blank. */
function unavailableText(provider: UiTextProvider, locale: string | null): string {
  const language = locale ?? provider.locale() ?? provider.defaultLocale(PLATFORM_TEXT_OWNER);
  const found = language === null ? null : findMessage(provider, PLATFORM_TEXT_OWNER, UNAVAILABLE_KEY, language);
  return typeof found?.message === "string" ? found.message : UI_TEXT_UNAVAILABLE;
}

/** Carries a version: an external plugin bundles the SDK of the day it was published, so a change of the provider's shape installs under a new key. */
export const CONTEXT_KEY = "molis.work.ui-text.v1";

export function installedProvider(): UiTextProvider | null {
  const provider: unknown = Reflect.get(globalThis, Symbol.for(CONTEXT_KEY));
  return (provider as UiTextProvider | undefined) ?? null;
}

/** The slot the platform fills by itself, in any owner's sentence: what the person calls the Assistant. */
export const ASSISTANT_SLOT = "assistant";
const hasAssistantSlot = (message: UiMessage) => (typeof message === "string" ? [message] : Object.values(message.forms)).some(text => text.includes(`{${ASSISTANT_SLOT}}`));

/** The name the person gave it; before that, the platform's word for it in this language. A reader over packs in hand asks the installed context too. */
function assistantWord(provider: UiTextProvider | null, locale: string): string {
  const installed = installedProvider(), name = (provider?.assistantName ? provider : installed)?.assistantName?.();
  if (name) return name;
  for (const from of [provider, installed]) {
    const found = from && findMessage(from, PLATFORM_TEXT_OWNER, "common.assistant.name", locale);
    if (typeof found?.message === "string") return found.message;
  }
  return "Assistant";
}

/** A sentence's arguments, with the Assistant's name among them when the sentence has a place for it. */
export function withAssistantName(provider: UiTextProvider, message: UiMessage, args: readonly TextArg[] | undefined, locale: string): readonly TextArg[] | undefined {
  if (!hasAssistantSlot(message)) return args;
  return [...(args ?? []).filter(arg => arg.name !== ASSISTANT_SLOT), { name: ASSISTANT_SLOT, kind: "text", text: assistantWord(provider, locale) }];
}

/** The same for a sentence that takes nothing else and is read outside a lookup. */
export const fillAssistantName = (text: string, locale: string): string =>
  text.replaceAll(`{${ASSISTANT_SLOT}}`, () => assistantWord(null, locale));

export interface Word {
  readonly owner: string | null;
  readonly key: string;
  readonly args?: readonly TextArg[];
  readonly fallback?: string;
}

/** Chosen language, its base, the owner's default, the reference's own fallback, then the platform's sentence. */
export function wordText(provider: UiTextProvider, word: Word, locale: string | null): string {
  const about = { ...(word.owner === null ? {} : { owner: word.owner }), key: word.key, ...(locale === null ? {} : { locale }) };
  const problem = (code: string) => report(provider, { code, ...about });
  const found = word.owner === null || locale === null ? null : findMessage(provider, word.owner, word.key, locale);
  if (found !== null) return formatMessage(found.message, withAssistantName(provider, found.message, word.args, found.locale), provider.intlLocale?.(found.locale) ?? found.locale, { problem });
  problem("ui.text_missing");
  return word.fallback === undefined ? unavailableText(provider, locale) : formatMessage(word.fallback, word.args, locale === null ? undefined : provider.intlLocale?.(locale) ?? locale, { problem });
}

/** `say`, in plain text. A reference that cannot be read is reported and shows the platform's sentence: a page does not break over one sentence. */
export function sayText(provider: UiTextProvider, ref: OwnedTextRef, options: UiSayOptions = {}): string {
  const extra = options.extra ?? [];
  const merged = extra.length > 0 && "key" in ref
    ? { ...ref, args: [...(ref.args ?? []).filter(arg => !extra.some(added => added.name === arg.name)), ...extra] }
    : ref;
  if (textRefProblems(merged, { owned: true }).length > 0) {
    report(provider, { code: "ui.text_ref_invalid" });
    return guarded(provider, () => unavailableText(provider, options.locale ?? null), UI_TEXT_UNAVAILABLE);
  }
  if ("literal" in merged && merged.literal !== undefined) return merged.literal;
  // A `literal` written as undefined beside a key is not one (`textRefProblems` reads it the same way): this is the key.
  const keyed = merged as Extract<OwnedTextRef, { key: string }>;
  return guarded(provider, () => {
    const locale = options.locale === undefined ? languageFor(provider, keyed.owner, `say("${keyed.key}")`) : options.locale ?? provider.defaultLocale(keyed.owner);
    return wordText(provider, keyed, locale);
  }, keyed.fallback ?? UI_TEXT_UNAVAILABLE);
}

export interface PacksProviderInput {
  readonly packs: readonly UiLocalePack[];
  readonly locale: string | null;
  readonly intlLocale?: UiTextProvider["intlLocale"];
  readonly noContext: "default" | "throw";
  /** For `t`: the first segment of a key to its owner (`TextOwnerIndex.prefixes`). Left out, `t` finds only `common.*`. */
  readonly prefixes?: ReadonlyMap<string, string>;
  readonly problem?: UiTextProvider["problem"];
  readonly assistantName?: UiTextProvider["assistantName"];
}

/** A provider over language packs in hand. The first pack of an owner is its default language. */
export function packsProvider(input: PacksProviderInput): UiTextProvider {
  const byOwner = new Map<string, Map<string, UiLocalePack>>();
  for (const pack of input.packs) byOwner.set(pack.owner, (byOwner.get(pack.owner) ?? new Map<string, UiLocalePack>()).set(pack.locale, pack));
  return {
    locale: () => input.locale,
    intlLocale: input.intlLocale,
    noContext: () => input.noContext,
    ownerOfPrefix: (prefix) => input.prefixes?.get(prefix) ?? null,
    message(owner, key, locale) {
      const messages = byOwner.get(owner)?.get(locale)?.messages;
      return messages !== undefined && Object.hasOwn(messages, key) ? messages[key]! : null;
    },
    defaultLocale: (owner) => byOwner.get(owner)?.keys().next().value ?? null,
    ...(input.problem === undefined ? {} : { problem: input.problem }),
    ...(input.assistantName === undefined ? {} : { assistantName: input.assistantName }),
  };
}

export interface TextReaderInput {
  /** The first pack of an owner is its default language. */
  readonly packs: readonly UiLocalePack[];
  /** `null` reads each owner's default language. */
  readonly locale: string | null;
  readonly intlLocale?: UiTextProvider["intlLocale"];
  readonly problem?: UiTextProvider["problem"];
}

/**
 * Words from language packs in hand, for what is not installed: a package's preview, `plugins.bundled.list@1`. Reads like `say`: the call itself
 * gives text for HTML with the whole of it escaped, because a content pack's words may hold markup characters, and `.text` gives plain text, which in
 * HTML is an injection. It takes bound references: bind a declared one with `tryOwnedTextRef` and the package's plugin_id.
 */
export function createTextReader(input: TextReaderInput): UiSayTool {
  const provider = packsProvider({ ...input, noContext: "default" });
  const plain = (ref: OwnedTextRef, options?: UiSayOptions) => sayText(provider, ref, input.locale === null && options?.locale === undefined ? { ...options, locale: null } : options);
  return Object.assign((ref: OwnedTextRef, options?: UiSayOptions) => escapeHtml(plain(ref, options)), { text: plain });
}
