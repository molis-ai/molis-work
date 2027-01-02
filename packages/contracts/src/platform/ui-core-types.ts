import type { JsonSchema } from "./json.js";
import { type TextRef, type UiMessage, TEXT_REF_SCHEMA } from "./ui-surface-types.js";
import { inputSchemaFor } from "./action-types-meta.js";
import type { ActionDefinition } from "./actions.js";
import type { FormKind } from "./presentation.js";

// ── setting-entry.ts ──

/** One setting as its owner declares it; reading and writing it is `platform/settings`. */
export const SETTINGS_LAYERS = ["project", "personal"] as const;
export const SETTINGS_CONSEQUENCES = ["reach", "cost", "external", "schedule"] as const;
export type SettingLayer = (typeof SETTINGS_LAYERS)[number];
export type SettingConsequence = (typeof SETTINGS_CONSEQUENCES)[number];

export interface SettingEntryDeclaration {
  /** A stable name. The declaring installation or system provider owns it. */
  key: string;
  title: TextRef;
  summary?: TextRef;
  layers: SettingLayer[];
  schema: JsonSchema;
  consequence?: SettingConsequence[];
  device_only?: true;
}

// ── ui-connections.ts ──

// What a plugin page may ask about the person's accounts (`UiPluginClientHost.connectionSlot` and `connectionNeed`), published
// through the `platform/ui` subpath. The account directory, credentials and every write stay with the trusted shell and Host.

/** Only the current or explicitly chosen account; the account directory stays in the trusted Host. */
export interface UiConnectionSlotChoice {
  readonly connection_id: string;
  readonly label: string;
  readonly auth_method: string;
  readonly state: string;
}

export type UiConnectionSlotRequest<Element = unknown> = {
  readonly slot_id: string;
  readonly record_key: string;
  readonly signal?: AbortSignal;
} & ({ readonly mode: "read" } | { readonly mode: "choose"; readonly anchor: Element });

/**
 * Where a page needs an account (specs/assistant-service-connections/spec.md §13.5): one of this installation's Manifest
 * `connections.slots`, granted `connections:use`; a `per_record` slot names its record (`isPluginConnectionRecordKey`), an
 * installation slot names none. The service, installation, project and every word on the card come from the Manifest, the page's
 * authority and the shell, never from the page.
 */
export interface UiConnectionNeedTarget { readonly kind: "slot"; readonly slot_id: string; readonly record_key?: string }

/**
 * What the page learns: the account's display name once an account is connected to the target and usable (never which connection,
 * its state or a credential), or that the person cancelled.
 */
export type UiConnectionNeedOutcome =
  | { readonly status: "connected"; readonly account: { readonly label: string } }
  | { readonly status: "cancelled" };

// ── ui-environment.ts ──

// What is on show for one page (specs/font-and-skin-system/a-section-contract.md §4), published through the `platform/ui` subpath.
//
// Precedence is a fixed chain of four layers, and the SDK's resolver is what applies it: the common spec (`locked`, `follows`), then the chosen
// skin, then the chosen or recommended font, then the entry's light or dark, density, language and hard accessibility rules. One value of a
// skin resolves from its own value, then the role `follows` points at, then the baseline skin. Language changes only text and glyph
// fallback, never which skin or font is chosen.

export interface UiDevicePreferences {
  readonly theme: "light" | "dark" | "system";
  readonly resolved_theme: "light" | "dark";
  readonly density: "standard" | "compact";
  readonly terminal_theme: "auto" | "light" | "dark";
  readonly resolved_terminal_theme: "light" | "dark";
  readonly reduced_motion: boolean;
}

export interface UiEnvironmentProblem { readonly code: string; readonly subject: string; readonly detail?: string }

/**
 * Identities and problems only, never token values or translations: this goes into the first-screen HTML and the iframe configuration,
 * where bytes would move the CSS and the dictionaries to a place nothing measures.
 */
export interface UiEnvironmentSnapshot {
  /** Built from the references below and not from `device`: the same choices give the same value. */
  readonly revision: string;
  readonly spec: UiDefinitionRef;
  readonly skin: UiDefinitionRef;
  readonly font: { readonly scheme: UiDefinitionRef; readonly policy: "follow-skin" | "pinned"; readonly mono: UiDefinitionRef };
  readonly locale: {
    readonly tag: string;
    readonly direction: UiTextDirection;
    readonly source: "explicit" | "system" | "default";
    /** The full tag for `Intl`: en-US, zh-CN. */
    readonly formatting: string;
  };
  /** A server cannot read it: `null` until the browser merges it in. */
  readonly device: UiDevicePreferences | null;
  readonly problems: readonly UiEnvironmentProblem[];
}

// ── ui-files.ts ──

// The files behind skins, font schemes and language packs, and the registry of what ships with the product
// (specs/font-and-skin-system/a-section-contract.md §3), published through the `platform/ui` subpath. These types say what a parser
// hands back; the parsers themselves, and every refusal, are the plugin SDK's. No value here is CSS text: the fields hold structure,
// and text positions hold names and translations that are only ever output as text.

/** The current format of each file, written by generators. Parsers accept files regardless of `format_version` (decision 70). */
export const UI_FORMAT_VERSIONS = {
  spec: 1,
  skin: 1,
  font: 1,
  locale: 1,
  languages: 1,
  registry: 1,
} as const;

/** Selected language metadata, as validated from the platform's registered resource. */
export interface UiLanguageDescriptor {
  readonly tag: string;
  readonly html_lang: string;
  readonly direction: "ltr" | "rtl";
  readonly intl: string;
  readonly name: string;
}

export interface UiLanguageCatalog {
  readonly format_version?: number;
  readonly default: string;
  readonly languages: readonly UiLanguageDescriptor[];
}

/** The metadata a granted frame needs; the platform's whole language catalog stays in the parent. */
export type UiFrameLanguage = Pick<UiLanguageDescriptor, "tag" | "html_lang" | "intl" | "direction">;

/** Deepest JSON nesting allowed when parsing UI files (L5-07 DoS floor). No artificial per-file byte caps (decision 70). */
export const UI_FILE_LIMITS = { depth: 12 } as const;

/**
 * The shapes of the strings that end up inside generated CSS, and the only place a parser takes them from. Each lists what it allows rather than what it
 * refuses: none lets through anything that leaves a CSS string or declaration (`;`, brackets, quotes, a line break, a backslash). A shape is all they
 * say: what a regular expression cannot (`inherit` as a font name, a code point past the end) and what never reaches CSS (`sha256`, a package path) are the SDK's parsers'.
 */
export const UI_FILE_PATTERNS = {
  definition_id: /^[a-z][a-z0-9-]{0,63}$/,
  /** `--name` in the output. */
  role_name: /^[a-z][a-z0-9-]*$/,
  /** Keeps a file's own letter case: a skin writes back byte for byte what it replaced. */
  color: /^(?:#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?|transparent)$/,
  /** `UiFontFamily.system`, `UiFontFamily.face` and `UiFontFace.family`. Unquoted in CSS without a space, so it has to read as an identifier. */
  font_name: /^-?[A-Za-z](?:[A-Za-z0-9 -]*[A-Za-z0-9])?$/,
  /** One entry of `UiFontFace.unicode_range`: a code point or a range, the way `@font-face` is written today. */
  unicode_range: /^U\+[0-9A-Fa-f]{1,6}(?:-[0-9A-Fa-f]{1,6})?$/,
  /** `UiResourceFields.id` and `UiFontFace.resource`, such as `font.inter-latin-variable`. */
  resource_id: /^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)*$/,
  /** `UiResourceFields.route`, which goes into `src: url(…)`: only below `/assets/`, so never another host, and no `..` segment. */
  route: /^\/assets(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)+$/,
} as const;

export const UI_ROLE_TYPES = ["color", "shadow", "length", "duration", "easing", "stroke", "number"] as const;
export const UI_ROLE_VARIES_BY = ["theme", "none", "terminal"] as const;
export const UI_FONT_ROLE_NAMES = ["body", "control", "title", "display", "reading", "note", "code"] as const;
export const UI_FONT_METRICS = { size_px: [10, 64], line_height: [1, 3] } as const;
export const UI_COMPONENT_VALUES = {
  groups: ["版面", "展示", "录入", "操作", "浮层", "反馈"],
  uses: ["part", "inside", "catalog"],
  intents: ["heading", "description", "input", "action", "collection", "reading", "conversation", "evidence", "schedule", "feedback"],
  data: ["none", "value", "array"],
} as const;
/** Only files with a path inside a package that ship with the product: first-screen styles and scripts have their own list. */
export const UI_RESOURCE_KINDS = ["spec", "skin", "font-scheme", "locale", "font", "asset"] as const;
export const UI_RESOURCE_LOADS = [
  "startup", // read once when the process starts, never sent to a browser
  "first-screen", // sent with the first screen of every page
  "fallback", // downloaded when a glyph is missing (a fallback font with a unicode-range)
  "on-open", // sent when a surface opens (a plugin's words)
  "on-select", // sent when this scheme is chosen
  "tool", // only for a development tool page
] as const;

/** The exact reference to a definition. `format_version` is the file's shape; this pair is which definition it holds. */
export interface UiDefinitionRef { readonly id: string; readonly revision: number }

/** One thing wrong with a file. Author tools and the platform show the same one, so `fix` says what to do next. */
export interface UiFileProblem {
  readonly file: string;
  readonly path: string;
  readonly code: string;
  readonly reason: string;
  readonly fix: string;
  readonly line?: number;
  readonly column?: number;
}
export type UiFileResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problems: readonly UiFileProblem[] };

export type UiRgba = readonly [red: number, green: number, blue: number, alpha: number];

export interface UiShadowLayer {
  readonly x: number;
  readonly y: number;
  readonly blur: number;
  readonly spread?: number;
  readonly color: string | { readonly rgba: UiRgba } | { readonly role: string };
}

export type UiTokenValue =
  | string // `UI_FILE_PATTERNS.color`
  | { readonly rgba: UiRgba } // rgba(255, 255, 255, .05)
  | { readonly role: string; readonly fallback?: string } // var(--accent), var(--hue-green-fill, #4cb782)
  | { readonly mix: { readonly role: string; readonly percent: number; readonly with: "transparent" } } // color-mix(in srgb, var(--ink) 7%, transparent)
  | { readonly shadow: readonly UiShadowLayer[] }
  | { readonly px: number }
  | { readonly ms: number }
  | { readonly number: number }
  | { readonly bezier: readonly [number, number, number, number] }
  | { readonly stroke: { readonly width_px: number; readonly style: "solid"; readonly role: string } };

export type UiTokenMap = Readonly<Record<string, UiTokenValue>>;

export interface UiRoleSpec {
  /** Without `--`: `--name` is the public token name. */
  readonly name: string;
  readonly type: (typeof UI_ROLE_TYPES)[number];
  readonly varies_by: (typeof UI_ROLE_VARIES_BY)[number];
  /** The role a skin follows when it leaves this one out. */
  readonly follows?: string;
  /** A later style layer binds this role to that one, so only the baseline skin may write it: elsewhere the value would silently do nothing. */
  readonly alias_of?: string;
  /** Present means no skin may set this role. */
  readonly locked?: UiTokenValue;
}
export interface UiTokenGroup { readonly group: string; readonly roles: readonly UiRoleSpec[] }

export type UiFontRoleName = (typeof UI_FONT_ROLE_NAMES)[number];
export interface UiFontRoleSpec {
  readonly name: UiFontRoleName;
  readonly tokens: { readonly family?: string; readonly weight?: string; readonly tracking?: string; readonly size?: string; readonly line_height?: string };
}

export type UiComponentIntent = (typeof UI_COMPONENT_VALUES.intents)[number];

/** Catalog metadata. The design system binds each kind to the component it actually implements. */
export interface UiComponentSpec {
  readonly kind: string;
  readonly catalog: string;
  readonly name: TextRef;
  readonly description: TextRef;
  readonly group: (typeof UI_COMPONENT_VALUES.groups)[number];
  readonly use: (typeof UI_COMPONENT_VALUES.uses)[number];
  readonly intents: readonly UiComponentIntent[];
  readonly data: (typeof UI_COMPONENT_VALUES.data)[number];
  readonly icon: string;
}

/** `resources/ui-spec.json`: every role, its type and what may vary. */
export interface UiSpecFile {
  readonly format_version?: number;
  readonly id: string;
  readonly revision: number;
  /** A left-out role fills from this one baseline: there is no chain of skins inheriting from skins. */
  readonly baseline_skin: UiDefinitionRef;
  readonly baseline_font: UiDefinitionRef;
  /** The order here is the output order. */
  readonly groups: readonly UiTokenGroup[];
  readonly font_roles: readonly UiFontRoleSpec[];
  readonly components: readonly UiComponentSpec[];
}

export interface UiSkinFile {
  readonly format_version?: number;
  readonly id: string;
  readonly revision: number;
  readonly spec: UiDefinitionRef;
  /** Built-in skins write a key, a skin a person named writes a literal. */
  readonly name: TextRef;
  readonly recommended_font: UiDefinitionRef;
  readonly light: UiTokenMap;
  readonly dark: UiTokenMap;
  readonly shared: UiTokenMap;
  /** The third axis: `unset` is `:root` with no terminal theme chosen, the other two follow `data-resolved-terminal-theme`. */
  readonly terminal: { readonly unset?: UiTokenMap; readonly light?: UiTokenMap; readonly dark?: UiTokenMap };
}

/** Both are `UI_FILE_PATTERNS.font_name`; `face` names a `UiFontFace.family`. */
export type UiFontFamily = { readonly system: string } | { readonly face: string };
export interface UiFontRole {
  readonly families?: readonly UiFontFamily[];
  readonly weight?: number;
  readonly tracking_em?: number;
  readonly size_px?: number;
  readonly line_height?: number;
}
export interface UiFontFace {
  readonly family: string;
  readonly weight: number | readonly [number, number];
  readonly unicode_range: readonly string[];
  /** The id of a registry row, never a path. */
  readonly resource: string;
}
export interface UiFontSchemeFile {
  readonly format_version?: number;
  readonly id: string;
  readonly revision: number;
  readonly name: TextRef;
  readonly roles: Readonly<Record<UiFontRoleName, UiFontRole>>;
  readonly faces: readonly UiFontFace[];
}

export type UiTextDirection = "ltr" | "rtl";

/** One owner's words in one language. */
export interface UiLocalePack {
  readonly format_version?: number;
  /** The file's own statement, only compared with the owner from the trusted catalog and used for import and export. It grants no identity. */
  readonly owner: string;
  /** `LOCALE_TAG`. */
  readonly locale: string;
  /** Left out means `ltr`. */
  readonly direction?: UiTextDirection;
  /** Not written in a file that ships in a package: only a managed copy in a Home increments it. */
  readonly revision?: number;
  readonly messages: Readonly<Record<string, UiMessage>>;
}

/**
 * A pack as the Host projects it to a page or a worker (batch 113 W1-c2): `prefix` is the first segment of the owner's keys, from the Host's
 * `TextOwner` (the plugin's Manifest, or the platform owner's name). A language file never carries it, so the page finds a key's owner by what
 * the Host says, not by what a file says of itself.
 */
export interface UiProjectedLocalePack extends UiLocalePack {
  readonly prefix: string;
}

export type UiResourceKind = (typeof UI_RESOURCE_KINDS)[number];
export type UiResourceLoad = (typeof UI_RESOURCE_LOADS)[number];

interface UiResourceFields {
  /** What font schemes and the budget refer to, such as `font.inter-latin-variable`. */
  readonly id: string;
  readonly owner: string;
  readonly package: string;
  /** Relative to the package; the language directory for a `locale`. */
  readonly path: string;
  readonly load: UiResourceLoad;
  /** The path of a file served as is. `fontFaceRules` writes its `src: url(…)` from this. */
  readonly route?: string;
}
export interface UiResourceLicense { readonly spdx: string; readonly source: string; readonly notice_path?: string }
/**
 * Holds no byte count, and no digest of our own JSON: those are second copies of a fact of the file, and every pull request that changes a
 * word would collide on the same row. A third party's binary is the exception, where a replaced file has to show.
 */
export type UiResourceRow =
  | (UiResourceFields & { readonly kind: Exclude<UiResourceKind, "font" | "asset"> })
  | (UiResourceFields & { readonly kind: "font" | "asset"; readonly sha256: string; readonly license: UiResourceLicense });
export interface UiResourceRegistry {
  readonly format_version?: number;
  readonly resources: readonly UiResourceRow[];
}

// ── ui-help.ts ──

/** One section inside an on-demand help topic (e.g. "这是什么", "例子", "高级"). */
export interface UiHelpSectionDeclaration {
  readonly id: string;
  readonly heading: TextRef;
  readonly body?: TextRef;
  readonly items?: readonly TextRef[];
  /** Collapsed by default under a disclosure summary (e.g. "高级" / "Advanced"). */
  readonly collapsible?: boolean;
  /** Optional summary text when `collapsible: true`; defaults to `heading`. */
  readonly summary?: TextRef;
}

/** One help topic opened by a page-level "帮助" button or field-level "了解此项" link. */
export interface UiHelpTopicDeclaration {
  readonly id: string;
  readonly title: TextRef;
  /** Optional non-blocking first-visit tip shown once until the user skips it. */
  readonly first_visit_tip?: TextRef;
  readonly sections: readonly UiHelpSectionDeclaration[];
}

/**
 * Plugin-declared on-demand help (Batch 03 Scheme A; Batch 40 VUX-55).
 * Every plugin owns its own help content through its `ui.locales` language files;
 * the workbench renders the same Scheme A card and right-side reading view for all plugins.
 */
export interface UiHelpDeclaration {
  /** Topic id opened by the page-level "帮助" trigger; defaults to "page" or the first topic. */
  readonly default_topic?: string;
  readonly topics: readonly UiHelpTopicDeclaration[];
}

// ── ui-installs.ts ──

/**
 * What a page may show inside itself: an object of the current project on its own surface, or without `itemId` the page a plugin of the
 * project opens with; or a plugin that is still being made, running in its sandbox. `sandbox` is the signed address the Studio's actions answered with (`preview_url`, `view_url`); the shell opens no other.
 */
export type UiEmbedTarget = { readonly surface: string; readonly itemId?: string; readonly title?: string } | { readonly sandbox: string; readonly title?: string };
/** How the person shows something on an embedded view: they press the part they mean, or draw over it. */
export type UiEmbedMarkWay = "part" | "drawing";
/**
 * What the person showed on an embedded view. A part goes by what it is called there, where its element stands in that page, and the words in it, and by which kind of element it is (`element`) and which of those in view (`nth`, from 1);
 * a drawing is a picture of the view as it looked, with what they drew on it.
 */
export type UiEmbedMark = { readonly kind: "part"; readonly name: string; readonly path: string; readonly words: string; readonly element: string; readonly nth: number } | { readonly kind: "drawing"; readonly picture: Blob };

// What a plugin page may ask about installing a package (`UiPluginClientHost.packageInstall`), published through the
// `platform/ui` subpath. The preview, the person's choices, the keys they type and every write stay with the trusted shell and Host.

/**
 * A package the page holds and offers to install here (specs/plugin-builder-upgrade/spec.md §7.0): the bundle
 * whole. The Host checks it as it checks a package the person imports in the settings, and what installing means comes
 * from the package itself, never from the page.
 */
export type UiPackageInstallTarget = UiPackageOffer | {
  /** The plugin on trial the person may keep for good (batch 114-2), by its UUID: the same sheet asks, and only their press there does it. */
  readonly keep: string;
} | {
  /** An installed plugin, by its UUID: the shell shows what is kept of the version before it, where the person goes back to it or clears it (batch 114-4). */
  readonly earlier: string;
};
export interface UiPackageOffer {
  readonly bundle: unknown;
  /**
   * The page's plugin made it and the person is to try it first (batch 114-2): it is installed in the personal space, marked as on trial, and
   * `ref` is the plugin's own name for this piece of work, so its Host part can later put a better version in place. Whose work it is, the Host proves.
   */
  readonly trial?: { readonly ref: string };
}

/**
 * What the page learns: which plugin is installed now, that they went back or cleared the version before, that the person put it off, or that it could not be installed
 * (with the refusal's code; the sheet has already said why). Never which permissions the person chose, or a key.
 */
export type UiPackageInstallOutcome =
  | { readonly status: "installed"; readonly plugin_id: string }
  | { /** The person went back to the version before, or cleared what was kept of it. */ readonly status: "went_back" | "cleared"; readonly plugin_id: string }
  | { readonly status: "cancelled" }
  | { readonly status: "failed"; readonly code: string };

// ── ui-request-errors.ts ──

/** Failures created by the common browser request helper; owner/server failures may carry other codes. */
export const UI_HOST_CLIENT_CODES = {
  crossOrigin: "ui_host.cross_origin", unreachable: "ui_host.unreachable", outcomeUnknown: "ui_host.outcome_unknown",
  invalidResponse: "ui_host.invalid_response", uncoded: "ui_host.uncoded",
} as const;

// ── ui-selection.ts ──

export const APPEARANCE_PROVIDER_ID = "system.appearance";
export const APPEARANCE_READ_PERMISSION = "appearance:read";
export const APPEARANCE_WRITE_PERMISSION = "appearance:write";

/** Home-wide choices. A null mono override uses the effective scheme's code role. */
export interface UiAppearanceSelection {
  readonly skin: UiDefinitionRef;
  readonly font: { readonly policy: "follow-skin" } | { readonly policy: "pinned"; readonly scheme: UiDefinitionRef };
  readonly mono: UiDefinitionRef | null;
}

export type UiAppearanceChoice =
  | { readonly kind: "selection"; readonly selection: UiAppearanceSelection }
  | { readonly kind: "restore" };

export interface UiAppearanceApplyInput { readonly choice: UiAppearanceChoice }
/** What the Home now uses; setting a value is idempotent and the last one written wins. */
export interface UiAppearanceApplied { readonly selection: UiAppearanceSelection }

export interface UiAppearanceBuiltin {
  readonly ref: UiDefinitionRef;
  readonly name: TextRef;
}
export interface UiAppearanceSkin extends UiAppearanceBuiltin { readonly recommended_font: UiDefinitionRef }

export interface UiAppearanceView {
  /** Null when none was chosen or the saved choice cannot be read; the baseline is then used. */
  readonly selection: UiAppearanceSelection | null;
  /** May fall back when a saved choice no longer resolves. This does not rewrite that choice. */
  readonly effective_selection: UiAppearanceSelection;
  readonly builtins: { readonly skins: readonly UiAppearanceSkin[]; readonly fonts: readonly UiAppearanceBuiltin[] };
  readonly problems: readonly UiEnvironmentProblem[];
}

const positiveRevision = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;
export const appearanceSelectionActions = /* @__PURE__ */ (() => {
  const ref = { type: "object", properties: {
    id: { type: "string", pattern: UI_FILE_PATTERNS.definition_id.source }, revision: positiveRevision,
  }, required: ["id", "revision"] } as const;
  const nullableRef = { anyOf: [ref, { type: "null" }] } as const;
  const selection = { type: "object", properties: {
    skin: ref,
    font: { oneOf: [
      { type: "object", properties: { policy: { const: "follow-skin" } }, required: ["policy"] },
      { type: "object", properties: { policy: { const: "pinned" }, scheme: ref }, required: ["policy", "scheme"] },
    ] },
    mono: nullableRef,
  }, required: ["skin", "font", "mono"] } as const;
  const choice = { oneOf: [
    { type: "object", properties: { kind: { const: "selection" }, selection }, required: ["kind", "selection"] },
    { type: "object", properties: { kind: { const: "restore" } }, required: ["kind"] },
  ] } as const;
  const applied = { type: "object", properties: { selection }, required: ["selection"] } as const;
  const builtin = { type: "object", properties: { ref, name: TEXT_REF_SCHEMA }, required: ["ref", "name"] } as const;
  const builtinSkin = { ...builtin, properties: { ...builtin.properties, recommended_font: ref }, required: [...builtin.required, "recommended_font"] } as const;
  const view = { type: "object", properties: {
    selection: { anyOf: [selection, { type: "null" }] },
    effective_selection: selection,
    builtins: { type: "object", properties: {
      skins: { type: "array", items: builtinSkin }, fonts: { type: "array", items: builtin },
    }, required: ["skins", "fonts"] },
    problems: { type: "array", items: { type: "object", properties: {
      code: { type: "string" }, subject: { type: "string" }, detail: { type: "string" },
    }, required: ["code", "subject"] } },
  }, required: ["selection", "effective_selection", "builtins", "problems"] } as const;

  const person = { scope: "home", audiences: ["user"], subject_kinds: [] } as const;
  const writes = { ...person, kind: "operation", effect: "local_write", permissions: [APPEARANCE_WRITE_PERMISSION] } as const;
  const get: ActionDefinition<Record<string, never>, UiAppearanceView> = {
    capability_id: "appearance.selection.get", operation: "query",
    action: { ...person, kind: "query", effect: "read", permissions: [APPEARANCE_READ_PERMISSION],
      title: "View appearance", description: "Read the appearance of this Home and the built-in options.",
      input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }),
      output_schema: view },
  };
  const apply: ActionDefinition<UiAppearanceApplyInput, UiAppearanceApplied> = {
    capability_id: "appearance.selection.apply", operation: "command",
    action: { ...writes, title: "Apply appearance", description: "Apply the exact versions of a skin and fonts or restore the built-in appearance.",
      input_schema: inputSchemaFor<UiAppearanceApplyInput>()({ type: "object", properties: { choice }, required: ["choice"] }),
      output_schema: applied },
  };

  return { get, apply } as const;
})();

// ── ui-slots.ts ──

/** How many object cells one page may keep mounted at once. The risk page can hold twenty links; other pages keep within this too. */

// The places a contribution opens for other plugins' content, published through the `platform/ui` subpath like `ui-text.ts`. A
// contribution lists them in `UiContributionDeclaration.slots`; the composition service reads what a slot takes (specs/surface-composition).

/**
 * A place a contribution opens for other plugins' content. Two kinds of content may come in: an embedded plugin's surface, drawn by that
 * plugin (`accepts`, its formats), and other plugins' objects, drawn by the platform in their presentation forms (`accepts_forms`). The
 * second is what specs/shared-sources-and-surfaces §5 called a mount: a mount is a slot with `accepts_forms`, never a second declaration
 * (`mounts` merged into `slots`, 统筹 2026-11-08). A slot without `accepts_forms` gets nothing from the platform (IUI-13).
 */
export interface UiSlotDescriptor {
  readonly slot_id: string;
  /** Surface formats (`declarative-html`) an embedded plugin's surface needs to be drawn here. */
  readonly accepts: readonly string[];
  /** The presentation forms the platform may draw other plugins' objects in here, simplest first as `PRESENTATION_FORM_KINDS`. */
  readonly accepts_forms?: readonly FormKind[];
  /** At most this many objects the platform puts here; left out, only the platform's own limits apply. With `accepts_forms` only. */
  readonly max?: number;
  /** Object kinds the platform never puts here, even when they are asked for. With `accepts_forms` only. */
  readonly refuse_kinds?: readonly string[];
}

// ── ui-state-rings.ts ──

// The state ring's values (DESIGN.md「状态环」), published through the `platform/ui` subpath like `ui-text.ts`. A contract that names a
// state (the presentation declaration's `status.map`, specs/shared-sources-and-surfaces §5) imports it from here, because the contracts
// never import the SDK. What a ring looks like (geometry, paths, icons and the words under it) stays in the SDK's `/ui`.

/** Each family is one look; its `states` are the names a caller may write for it, the family's own key among them. Visual aliases only: callers retain their business state and label. */
export const STATE_RING_FAMILIES = [
  {"key": "idle", "label": "Not started", "states": ["idle"]},
  {"key": "connected", "label": "Ready", "states": ["ready", "connected"]},
  {"key": "running", "label": "Running", "states": ["doing", "starting", "running", "generating", "saving", "indexing"]},
  {"key": "done", "label": "Done / Saved", "states": ["done", "saved", "round-ended", "staged"]},
  {"key": "waiting", "label": "Queued / Waiting", "states": ["queued", "waiting"]},
  {"key": "answer", "label": "Needs you", "states": ["answer", "approval", "reauth"]},
  {"key": "paused", "label": "Paused / Stopped", "states": ["paused", "stopped", "cancelled", "disabled"]},
  {"key": "blocked", "label": "Blocked", "states": ["blocked", "unavailable", "quarantined"]},
  {"key": "syncing", "label": "Syncing", "states": ["syncing"]},
  {"key": "retrying", "label": "Retrying", "states": ["retrying"]},
  {"key": "failed", "label": "Failed", "states": ["failed"]},
  {"key": "partial", "label": "Partially done", "states": ["partial"]},
  {"key": "interrupted", "label": "Interrupted", "states": ["interrupted"]},
  {"key": "verify", "label": "Needs check", "states": ["verify", "conflict"]},
  {"key": "stale", "label": "Outdated", "states": ["stale"]},
  {"key": "disconnected", "label": "Disconnected", "states": ["disconnected"]},
  {"key": "unsaved", "label": "Unsaved / Draft", "states": ["unsaved", "draft", "unstaged", "untracked"]},
  {"key": "unread", "label": "Unread", "states": ["unread"]},
  {"key": "read", "label": "Read", "states": ["read"]},
  {"key": "archived", "label": "Archived", "states": ["archived", "material"]},
  {"key": "trashed", "label": "Trash", "states": ["trashed"]},
] as const;

export type StateRingFamily = typeof STATE_RING_FAMILIES[number]["key"];
export type StateRingState = typeof STATE_RING_FAMILIES[number]["states"][number];

// ── ui-workspaces.ts ──

/** Current-project directories only: a page may ask to add a folder, set one of the project's folders read-write, or turn on reading its
 * instruction files (`projects.directories.set_instructions@1`); the trusted Host confirms each with the person first. Which folder a page shows
 * is that page's own state (specs/shared-sources-and-surfaces §3); the project keeps no browsing choice to select. `setReadWrite` and
 * `readInstructions` commit from the folders the dialog was built from: changed elsewhere before the person confirmed, they reject with status
 * 409 and a sentence saying so, nothing is changed, and asking again shows the folders as they are now. */
export interface UiPageWorkspaces {
  /** The Host opens the system's folder window and confirms the folder chosen there; the page never names a path. Null when the person closed either. */
  add(): Promise<{ workspace_id: string } | null>;
  /** For the 「改成可读写」 beside a refusal that the folder is read-only (`projects.directory_read_only`); the Host's dialog names it as the Host reads it. */
  setReadWrite(workspaceId: string): Promise<void>;
  /** For the rules menu's 「读取这个文件夹的说明文件」: turns reading on and confirms the current default directory, after the Host's dialog; a "no" there rejects without a status, a refusal with one. Answers the project's instructions as they are now. */
  readInstructions(): Promise<UiPageInstructionSettings>;
}

/** The project's instruction-file setting, as a page reads it after turning reading on (`ProjectDirectories.instructions`). */
export interface UiPageInstructionSettings {
  readonly off: boolean;
  readonly trusted: boolean;
  readonly why_not?: "default_output" | "off" | "not_chosen";
}
