import type { JsonSchema } from "./json.js";

// A piece of interface text as data (specs/font-and-skin-system/a-section-contract.md §2), published through the `platform/ui`
// subpath. `plugin-manifest.ts` and the other contracts that only name the shape import these types from this file.

export const TEXT_NUMBER_STYLES = ["decimal", "percent", "compact"] as const;
export const TEXT_DATE_STYLES = ["date", "time", "datetime", "datetime-numeric", "time-with-seconds", "datetime-with-seconds", "relative", "weekday", "weekday-narrow", "month-day", "month-day-time", "weekday-month-day", "year-month"] as const;

export type TextNumberStyle = (typeof TEXT_NUMBER_STYLES)[number];
export type TextDateStyle = (typeof TEXT_DATE_STYLES)[number];
/** Format the same instant in its original zone. A date without a time keeps its calendar day. */
export interface TextDateOptions { readonly time_zone?: string }

/** One argument. It keeps the raw value, never formatted text: a change of language formats it again. */
export type TextArg =
  | { readonly name: string; readonly kind: "text"; readonly text: string }
  | { readonly name: string; readonly kind: "number"; readonly number: number; readonly style?: TextNumberStyle }
  | ({ readonly name: string; readonly kind: "date"; readonly at: string; readonly style: TextDateStyle } & TextDateOptions)
  | { readonly name: string; readonly kind: "list"; readonly items: readonly string[] };

/** What a declaration, an action output or a content pack writes. It has no owner: a trusted identity is never read from input. */
export type TextRef =
  | { readonly key: string; readonly args?: readonly TextArg[]; readonly fallback?: string }
  | { readonly literal: string };

/** The shape once the platform has bound the owner from its trusted catalog: what composed surfaces, stored summaries and pages hold. */
export type OwnedTextRef =
  | { readonly owner: string; readonly key: string; readonly args?: readonly TextArg[]; readonly fallback?: string }
  | { readonly literal: string };


/** A language tag. The Manifest's and the language pack's parsers both take it from here. */
export const LOCALE_TAG = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$/;

/** A selected platform language is verified against the registered language catalog at its entry point. */
export type UiLanguageTag = string;

/** The languages a plugin has words in. Each has the package's `locales/<language>.json`. */
export interface PluginLocalesDeclaration {
  readonly default: string;
  readonly available: readonly string[];
  /**
   * The first segment of the plugin's keys (`notes` for `notes.page.title`), declared here only: language files do not repeat it, and every
   * reader takes it from the Manifest through `pluginTextOwner`. Left out, the keys start with the `plugin_uuid` itself (batch 113 W1-c/W1-c2).
   */
  readonly text_prefix?: string;
}

const TEXT_ARG_SCHEMA = {
  type: "object", required: ["name", "kind"], additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1 },
    kind: { type: "string", enum: ["text", "number", "date", "list"] },
    text: { type: "string" },
    items: { type: "array", items: { type: "string" } },
    number: { type: "number" },
    at: { type: "string" },
    time_zone: { type: "string", minLength: 1 },
    style: { type: "string", enum: [...TEXT_NUMBER_STYLES, ...TEXT_DATE_STYLES] },
  },
} as const satisfies JsonSchema;

/**
 * Flat fields, because `JsonSchema` has no union, no map and no least property count: which fields go together is checked in code.
 * An output that names its own `owner` is refused where the platform binds it (`tryOwnedTextRef`). A sandboxed plugin's action output can use it too.
 */
export const TEXT_REF_SCHEMA = {
  type: "object", required: [], additionalProperties: false,
  properties: {
    key: { type: "string", minLength: 3 },
    args: { type: "array", items: TEXT_ARG_SCHEMA },
    fallback: { type: "string" },
    literal: { type: "string" },
  },
} as const satisfies JsonSchema;

/** `owner` is optional because a bound `literal` has none. */
export const OWNED_TEXT_REF_SCHEMA = {
  ...TEXT_REF_SCHEMA,
  properties: { ...TEXT_REF_SCHEMA.properties, owner: { type: "string", minLength: 1 } },
} as const satisfies JsonSchema;

/** What business code writes as one argument. Spelled out by branch: `Omit<TextArg, "name">` flattens the union, and `{ kind: "number" }` without a value would pass. */
export type TextArgValue =
  | string
  | number // a plain number, not grouped
  | { readonly kind: "number"; readonly number: number; readonly style?: TextNumberStyle }
  | ({ readonly kind: "date"; readonly at: string; readonly style: TextDateStyle } & TextDateOptions)
  | { readonly kind: "list"; readonly items: readonly string[] };
export type TextArgs = Readonly<Record<string, TextArgValue>>;

/** The arguments a failure or reference carried across a boundary, keeping each value `TextArgs` allows; a malformed one is dropped, so its placeholder stays unfilled. */
export function readTextArgs(raw: unknown): TextArgs | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const kept = Object.entries(raw).filter(([, value]) => isTextArgValue(value));
  return kept.length ? Object.fromEntries(kept) as TextArgs : undefined;
}

function isTextArgValue(value: unknown): value is TextArgValue {
  if (typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const arg = value as Record<string, unknown>;
  if (arg.kind === "list") return Array.isArray(arg.items) && arg.items.every(item => typeof item === "string");
  if (arg.kind === "number") return typeof arg.number === "number" && Number.isFinite(arg.number) && (arg.style === undefined || (TEXT_NUMBER_STYLES as readonly unknown[]).includes(arg.style));
  if (arg.kind === "date") return typeof arg.at === "string" && (TEXT_DATE_STYLES as readonly unknown[]).includes(arg.style);
  return false;
}

export interface UiTextTool {
  /** The result can go straight into HTML text and attributes. */
  (key: string, args?: TextArgs): string;
  /** The same sentence with string arguments not escaped: for `textContent`, `new Option` and widgets that escape for themselves. */
  text(key: string, args?: TextArgs): string;
}

export interface UiSayOptions {
  /** Arguments the page adds to a stored reference, such as the title of "the same thing". */
  readonly extra?: readonly TextArg[];
  /** Platform services only: an explicit language, where `null` asks for the owner's default. Business code does not write it. */
  readonly locale?: string | null;
}
export interface UiSayTool {
  (ref: OwnedTextRef, options?: UiSayOptions): string;
  text(ref: OwnedTextRef, options?: UiSayOptions): string;
}

export interface UiFormatTool {
  date(at: string, style: TextDateStyle, options?: TextDateOptions): string;
  /** No style means `decimal`, which groups digits. */
  number(value: number, style?: TextNumberStyle): string;
  /** A list joined the way the language joins one ("A、B、C", "A, B, C"); `.text` joins without escaping, for plain text or parts that are already HTML. */
  list: { (items: readonly string[]): string; text(items: readonly string[]): string };
}

/** One entry of a language pack. A plural has a sentence per form; `other` is required because every language can fall back to it. */
export type UiMessage =
  | string
  | { readonly plural_arg: string; readonly forms: Readonly<Partial<Record<Intl.LDMLPluralRule, string>>> & { readonly other: string } };

/** The context the platform installs. The SDK itself holds no language and no translation. */
export interface UiTextProvider {
  /** The current language; `null` where there is no page and the platform entry gave none. */
  locale(): string | null;
  /** The registered platform's Intl locale for a language tag, if it differs from that tag. */
  intlLocale?(tag: string): string | undefined;
  /** What to do when the language is `null`: production uses `"default"`, because throwing could take the whole Host down; development paths and tests use `"throw"`. */
  noContext(): "default" | "throw";
  /** For `t`: the full owner behind the first segment of a key. */
  ownerOfPrefix(prefix: string): string | null;
  /** `owner` is always the full owner: a plugin_id or a platform owner's name. */
  message(owner: string, key: string, locale: string): UiMessage | null;
  /** The owner's default language, for `locale: null` and for production with no language. */
  defaultLocale(owner: string): string | null;
  /** Records a word not found, a missing language or a bad date. */
  problem?(problem: { readonly code: string; readonly owner?: string; readonly key?: string; readonly locale?: string }): void;
}
