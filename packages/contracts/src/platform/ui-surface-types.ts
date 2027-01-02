import type { StateRingState } from "./ui-core-types.js";
import type { JsonSchema } from "./json.js";
import type { PluginRefreshPolicy } from "./refresh.js";
import type { UiSettingsOverview, UiSettingsAddressParamsDeclaration, UiSettingsDataDeclaration, UiStageDataDeclaration, UiHomeViewHeight, UiViewGroup, UiViewRail, UiViewSlot } from "./ui.js";

// ── ui-interaction.ts ──

/** A card's public data. Only the browser renderer chooses elements, hooks and attributes. */
export type InteractionTone = "waiting" | "progress" | "done" | "failed" | "quiet";
export interface InteractionBadge { label: string; tone: InteractionTone; /** null for descriptions that do not express a state (such as an effect). */ state?: StateRingState | null }
/** A button or an internal destination. The caller identifies a control by its id or presses the named result. */
export interface InteractionAction {
  id: string;
  label: string;
  variant?: "primary" | "secondary" | "ghost";
  type?: "button" | "submit";
  disabled?: boolean;
  /** An internal destination; navigation does not dispatch an interaction action. */
  href?: string;
  press?: string;
  return_setup?: string;
}
export interface InteractionOption { value: string; label: string; description?: string; recommended?: boolean; selected?: boolean; disabled?: boolean }
/** An object a reference field holds or offers: `value` is the caller's own name for it, read back as the answer. */
export interface InteractionReference { value: string; label: string; meta?: string }
/** What the person reads around a reference search; each has a default. `found` takes `{n}`, `remove` is followed by the label. */
export interface InteractionReferenceLabels { remove?: string; empty?: string; failed?: string; full?: string; found?: string }
/** Months the date control's calendar may show, rendered with the design system's own calendar. */
export interface InteractionCalendar { months: Array<{ year: number; month: number }>; today?: string; label?: string }
export type InteractionControl =
  | { kind: "choice"; options: InteractionOption[]; multiple?: boolean; recommendedLabel?: string;
      /** A free "other" answer beside the options (the SDK's `allowOther`). Its text is the person's, never an option. */
      other?: { label: string; value: string; placeholder?: string } }
  | { kind: "text"; value: string; multiline?: boolean; placeholder?: string }
  | { kind: "number"; value: string; unit?: string; step?: number; min?: number; max?: number; integer?: boolean; placeholder?: string; stepLabels?: [string, string] }
  | { kind: "date"; value: string; weekday?: string; placeholder?: string; calendar?: InteractionCalendar; calendarLabel?: string }
  | { kind: "datetime"; date: string; time: string; zone: string; weekday?: string; calendar?: InteractionCalendar; calendarLabel?: string; dateLabel?: string; timeLabel?: string }
  /** Objects found by name as the person types: the shared client asks the host's `references(source, query)`, so the card never
   * lists candidates of its own. `source` is the caller's, handed back untouched; `max` caps a multiple pick. */
  | { kind: "reference"; source: string; picked: InteractionReference[]; multiple?: boolean; max?: number; placeholder?: string; labels?: InteractionReferenceLabels };
export interface InteractionField {
  /** The question's stable name; ids and hooks derive from it. */
  id: string;
  label: string;
  control: InteractionControl;
  /** Fields are required unless they say otherwise; an optional one is marked with `optionalLabel`. */
  optional?: boolean;
  hint?: string;
  error?: string;
  /** Shown beside the label when a background update changed an untouched value. */
  refreshed?: string;
  /** A question the field raises before it changes, e.g. a duration stated in the notes. */
  notice?: { text: string; actions: InteractionAction[] };
}
/** Where a card's facts come from, for a person who wants to check: rows the caller derives from its own records
 * (a request key, the earlier input a pending question is about, a call number). Shown folded under the card. */
export interface InteractionEvidence { label: string; rows: Array<[string, string]> }
export interface InteractionQuestionView {
  /** Scopes element ids; unique on the page. */
  id: string;
  kicker: string;
  state?: StateRingState;
  title: string;
  badge?: InteractionBadge;
  /** The earlier input this question is about, in the caller's words. */
  about?: string;
  /** The object and version the question was prepared against; `changed` marks a version that moved since. */
  target?: { prefix: string; label: string; version?: string; changed?: boolean };
  evidence?: InteractionEvidence;
  collapse?: InteractionAction;
  banner?: { text: string; tone: InteractionTone; actions: InteractionAction[] };
  intro?: string;
  fields: InteractionField[];
  /**
   * `answers`: every question comes with an answer, so each is one line, the question and what it is answered with now.
   * Pressing an answer opens its control in place. Absent, every control shows.
   */
  layout?: "answers";
  /** When present the answer was received: the summary shows and the form stays in the page, hidden, so a live
   * client can reopen it with the draft intact. */
  answered?: { rows: Array<[string, string]>; actions?: InteractionAction[] };
  footer: { note: string; error?: boolean; keys?: string; actions: InteractionAction[] };
  optionalLabel?: string;
  /** The button that empties an optional single choice; it shows only while one is picked. */
  clearLabel?: string;
}
export interface InteractionOperationView {
  id: string;
  kicker: string;
  state?: StateRingState;
  title: string;
  badge?: InteractionBadge;
  target: { prefix: string; label: string; version?: string; changed?: boolean };
  about?: string;
  evidence?: InteractionEvidence;
  impact?: string;
  /** Values the person may still change before it runs (the card's own client reads them like a questionnaire's). */
  fields?: InteractionField[];
  optionalLabel?: string;
  clearLabel?: string;
  actions?: InteractionAction[];
  preview?: { title: string; rows: Array<[string, string]>; note?: string; actions?: InteractionAction[] };
  status?: { text: string; tone?: "failed" | "waiting"; busy?: boolean };
  recovery?: InteractionAction[];
  /** `note`: one sentence the platform adds about the result itself, such as an answer cut short at the model's output limit. */
  result?: { title: string; body: string; note?: string; actions?: InteractionAction[]; details?: { title: string; body: string } };
}

/**
 * One step beside a composer: a view of an existing record, never an execution by itself (§15.6). `waiting` marks a step
 * that waits on the person (an amber dot); `waitingLabel` is what a screen reader hears for it, in the caller's words.
 */
export interface InteractionNextStep { id: string; label: string; source: string; primary?: boolean; busy?: boolean; disabled?: boolean; waiting?: boolean; waitingLabel?: string }

export interface InteractionStepRow {
  label: string;
  steps: InteractionNextStep[];
}

// ── ui-letter.ts ──

/** A plain letter to one person or more: what the platform's letter card starts from, and what it sent. */
export interface UiLetterDraft {
  /** Email addresses, separated by commas. */
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}
/** `sent` only when the mail service took the letter. A letter that was not sent, or whose fate is unknown, stays in the card for the person. */
export interface UiLetterOutcome { readonly status: "sent"; readonly letter: UiLetterDraft }
/** The letter card on a page (S-plugin-letter-card). */
export interface UiLetterCard {
  /** Puts words in until the person has written in the card; from then on the letter is theirs and this changes nothing. Whom it goes to is said once, at the start. */
  update(draft: Pick<UiLetterDraft, "subject" | "text">): void;
  /**
   * Settles once the letter is sent. Rejects with an `AbortError` when the card goes away before the person pressed Send. When it goes away while
   * the letter is on its way, this still settles: sent, or rejected with an ordinary error when nobody confirmed it.
   */
  readonly sent: Promise<UiLetterOutcome>;
}
export interface UiLetterOptions {
  readonly signal?: AbortSignal;
  /**
   * What the person has on the letter after each change of theirs, for the page to keep when the card goes away. `written` once the subject or the
   * text is theirs; while they have only corrected whom it goes to, those words are still the page's own and may be older than its last update.
   */
  onEdit?(draft: UiLetterDraft, written: boolean): void;
  /** `true` when the person pressed Send and the letter is on its way, `false` when it did not go out or nobody confirmed it. */
  onSending?(sending: boolean): void;
}

// ── ui-returns.ts ──

// The return trip a plugin page may ask for (`UiPluginClientHost.returns`, specs/archive/draft-and-return/spec.md §2.4), published through
// the `platform/ui` subpath. Where the person came from, where they go back to and what the settings had to make true are written
// and read by the trusted shell alone; the page gives only the need and names of its own.

/**
 * Browser-local unsent drafts, namespaced by the Host to this installation. Keys are at most 256 characters; values at most 16 MiB of UTF-8.
 * Calls from one mounted page for the same key finish in call order, including reads and deletions; a failed call does not block later calls.
 * Submit writes when editing, without a private debounce/queue: account preparation waits for calls already handed to this service.
 */
export interface UiPageDrafts {
  /** A team replica recovers only edits relative to the values initially shown. */
  readonly teamRecovery?: true;
  /** Only on authorized team room pages. Read outstanding operations, or atomically append/ack one. */
  room?(key: string, change?: import("./realtime.js").RealtimeDraftChange): Promise<import("./realtime.js").RealtimeDraft[]>;
  read(key: string): Promise<string | null>;
  write(key: string, value: string | null): Promise<void>;
  /** Atomically replace only the exact previous value, across this installation’s pages. False leaves the current value untouched. */
  compareAndSwap(key: string, expected: string | null, value: string | null): Promise<boolean>;
}

/**
 * The detail of `molis-work:draft-flush` (platform/dom-events): the page is about to reload or switch accounts. A listener writes what
 * it holds now and hands the write to `waitUntil` during the dispatch; calls after the dispatch has returned are ignored. The page waits
 * for every handed promise to settle before it decides which typed text is not kept. A write that fails is not an error of the flush:
 * its owner stops marking the field `data-draft-kept`, so the text counts as unsaved. Only the top page sets the one deadline (10
 * seconds); a promise still pending then counts as unsaved: a reload, an account switch and a sign-out each ask the person once
 * before going on without it, and cancelling keeps the page and the account as they are. A later result is ignored. A
 * listener sets no timer of its own. In a plugin frame `host.drafts` stays open until the frame answers the flush: writes started in
 * the listener, and those the page starts once a draft call settles (a read it writes back, a write it redoes), are waited for; after
 * the answer writes are refused. A write that waits on a timer or a request of its own is not seen: hand it to `waitUntil`. Before
 * answering, the frame reads back each key it last wrote; another view's text there counts as not kept. This stays a heuristic. A
 * failed `host.drafts` write, or a `compareAndSwap` that found another view's text, stops the switch and says so, ready to try again:
 * an account switch or sign-out as a draft that could not be saved, a language switch as a language that could not change.
 */
export interface UiDraftFlushDetail {
  /** Desktop quit also waits for writes already sent. A rejected save cancels this quit. */
  readonly quitting?: boolean;
  waitUntil(promise: Promise<unknown>): void;
}

/** What the settings have to make true. The first version has a text model only; a connection is asked in place (`connectionNeed`). */
export type UiReturnNeed = { readonly kind: "model" };

/**
 * Names the page wants back, never content: a key of its own `host.drafts`, the one step to do on return, what was selected. Every
 * value given is non-empty text with no control characters; lengths count characters as code points (`UI_RETURN_CARRY_LIMITS`).
 */
export interface UiReturnCarry {
  /** A key of this page's own `host.drafts`, at most 256 characters. */
  readonly draft_key?: string;
  /** The one step to do on return, at most 128 characters of `[A-Za-z0-9._:-]`. */
  readonly step?: string;
  /** What was selected: `kind` at most 64 characters, `id` at most 256. */
  readonly object?: { readonly kind: string; readonly id: string };
}

export interface UiReturnOutcome {
  /** `ready` only after the platform read the need back from its owner; `not_ready` when the person came back without it. */
  readonly status: "ready" | "not_ready";
  readonly carry: UiReturnCarry;
}

export interface UiPageReturns {
  /**
   * Opens the settings for `need` over the workbench, remembering this page as where the person came from. Resolves when the
   * person is back here. Rejects at once, with one fixed message whatever the reason, when the page is not visible, the carry is
   * refused or returns are unavailable (no settings to open, or no trips in this window). Rejects with an `AbortError` when the page aborts `signal` or this mount ends: the trip
   * then ends as `not_ready`, and a setting finished after that stays with its owner. Whether a later mount of this page gets the
   * outcome is decided by the platform from the workbench layout, never by the page (see `arrived`).
   */
  go(need: UiReturnNeed, carry?: UiReturnCarry, options?: { signal?: AbortSignal }): Promise<UiReturnOutcome>;
  /**
   * Once per mount. When a trip opened by `go` (never one the platform opened for its own cards) on an earlier mount of this page, in the same place, was kept because the page
   * was rebuilt without the person leaving it (a reload), this waits until that trip
   * settles and resolves with its outcome, or resolves `null` when it ends without one or this mount ends first. With no such
   * trip it resolves `null` at once. Show the outcome with the platform's resume prompt; never redo the step unasked.
   */
  arrived(): Promise<UiReturnOutcome | null>;
}

/** The limits a carry is checked against (§2.1); a carry over any of them is refused whole. */
export const UI_RETURN_CARRY_LIMITS = { draft_key: 256, step: 128, object_id: 256, object_kind: 64 } as const;

// ── ui-text.ts ──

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
  /**
   * The name the person gave the Assistant, empty before they gave one: a sentence then has the platform's own word (`common.assistant.name`).
   * It fills `{assistant}` in every owner's sentences (117-6); whoever writes the sentence leaves the slot in it and passes nothing.
   */
  assistantName?(): string;
  /** Records a word not found, a missing language or a bad date. */
  problem?(problem: { readonly code: string; readonly owner?: string; readonly key?: string; readonly locale?: string }): void;
}

// ── ui-views.ts ──

/**
 * Icon declared on a plugin (`ui.icon`) or view (`ui.views[].icon`) (S11):
 * either a platform icon name from `PLUGIN_ICON_NAMES`, or a packaged SVG file relative to the plugin package root
 * (validated inside package root per `C-03`, strictly sanitized per `C-05`, and rendered only via `<img src="data:image/svg+xml;charset=utf-8,...">`).
 */
export type UiIconDeclaration = string | { readonly svg_path: string };

/**
 * One shell-rendered button in a plugin view's header toolbar (`ui.views[].toolbar_actions`, S11).
 * Clicking invokes the plugin's declared `action_id` through the trusted Host action gateway and/or delivers a bounded
 * `toolbar-action` event to the plugin's `srcdoc` frame via the `plugin-frame` bridge.
 */
export interface UiViewToolbarActionDeclaration {
  readonly id: string;
  /** Button label: plain single-line text or a localized `TextRef` resolved from the plugin's own language files. */
  readonly label_text: string | TextRef;
  /** Optional icon name from `PLUGIN_ICON_NAMES` or a packaged SVG (`{ svg_path }`). */
  readonly icon?: UiIconDeclaration;
  /** Optional `capability_id` of one of this Manifest's own actions to invoke when clicked. */
  readonly action_id?: string;
  /** Optional event name delivered to the plugin page via `host.onToolbarAction` when clicked. */
  readonly event?: string;
}

/**
 * A kind of thing a person can make new from a Goal, as the Host places it on the plugin's first navigator or island view: read from a
 * station's blank intake (`<station>.create`, contract-design §2.3), never declared on a view.
 */
export interface UiViewCreateEntry {
  /** The `id` of the `workflow_content` station whose `create` carries the intake; `placement.create` calls it. */
  readonly station: string;
  /** The kind's name, the intake's original. */
  readonly title: string;
  /** The name in the person's language. */
  readonly label?: string;
}

/** What the Host adds to a placed view from the plugin's intakes. */
export interface UiViewIntakeEntries {
  readonly creates?: UiViewCreateEntry;
}

/** Where the view opens and which data it can request. */
export interface UiViewDeclaration {
  readonly view_id: string;
  readonly refresh?: PluginRefreshPolicy;
  /** Prefer retaining this view while hidden, within the shell's frame budget. */
  readonly keep_alive?: boolean;
  /** Other deep-link names that open this view. */
  readonly deep_link_aliases?: readonly string[];
  /**
   * Record kinds this view opens in place: when the shell opens one of them (a search hit, a restored tab, a link) it opens this view
   * and sends it `open-record`, which the page answers through `onOpenRecord`. Omitted, the shell opens such a record as an item tab.
   * Only the plugin that provides the record (its `plugin_uuid`) is matched: another plugin declaring the same kind never receives it.
   */
  readonly record_kinds?: readonly string[];
  /** Another plugin or host surface may embed this view in its own isolated `srcdoc` frame. Omitted means it cannot. */
  readonly embeddable?: true;
  /** `side` views only: the chord (`Mod+Shift+<letter>`) that opens this view from any partition; the Host assigns it and settles clashes. */
  readonly keys?: string;
  readonly slot: UiViewSlot;
  readonly title: string;
  /** The view's own title, never filled from the Manifest name. Without usable words, show `title`. */
  readonly title_text?: TextRef;
  /** Contribution for this view. Defaults to `<plugin_uuid>.<view_id>`. */
  readonly contribution_id?: string;
  /**
   * Icon name from the platform's icon set (`PLUGIN_ICON_NAMES`), or a packaged SVG (`{ svg_path }`, S11).
   * Packaged SVGs are validated inside the package root (`C-03`), strictly sanitized (`C-05`), and rendered
   * exclusively via `<img src="data:image/svg+xml;charset=utf-8,...">`.
   */
  readonly icon?: UiIconDeclaration;
  /** Optional header toolbar action buttons rendered by the workbench shell and dispatched via the `plugin-frame` bridge (S11). */
  readonly toolbar_actions?: readonly UiViewToolbarActionDeclaration[];
  /** The view can host bounded objects opened from elsewhere. */
  readonly accepts_objects?: boolean;
  /** A side view follows the focused stage object of its own plugin. Omitted means a persistent tool. */
  readonly context_binding?: "focused-object";
  /**
   * `side` views only: what the view shows is read and worked on beside the page, so the column gives it half the window until the person
   * sets a width, and keeps that width for this view alone. Omitted, it shares the column's own width with the other views.
   */
  readonly side_width?: "half";
  /**
   * `side` views only: the object kinds this cell of the right panel shows, so what is picked up there is a known object.
   * Each kind needs an object reader (`subject.read`) in the same Manifest (context-program §4).
   */
  readonly objects?: readonly string[];
  /**
   * `side` views only, at most one per plugin: an open that names one of this plugin's items (`openItem`, an `openPlugin` link
   * with `openItem`) lands in this side view first, even when the plugin also has a work-area surface. Opens from the plugin's
   * own frames, opens without an item and `openBeside` keep their place (context-program §21.6).
   */
  readonly opens_items?: boolean;
  /** `home` views only: how tall it stands. Omitted means `medium`. */
  readonly home_height?: UiHomeViewHeight;
  /** Lower sorts earlier inside its slot. Ties fall back to view_id order. */
  readonly order?: number;
  /** `navigator` and `island` views only: the rail group the plugin is listed in. Omitted means 更多. */
  readonly group?: UiViewGroup;
  /** `navigator` views only: the plugin is part of the rail's backbone (`core`) or a way to extend the workbench (`extend`). Omitted means an ordinary tool. */
  readonly rail?: UiViewRail;
  /** `navigator` views only: the Dock keeps this plugin until the person chooses others. Their choice, once made, replaces it. */
  readonly pinned_default?: true;
  /** `settings` views only: the read action that gives the page its data. The Host calls it as the person and hands the answer to the page. */
  readonly settings_data?: UiSettingsDataDeclaration;
  /** `settings` views only: request the Host's Agent Runtime list in `SettingsPageContext.runtimes`. Omission skips the query. */
  readonly settings_runtimes?: true;
  /** A settings page can show these rows and a project chooser with no executable page or grant. */
  readonly settings_overview?: UiSettingsOverview<TextRef>;
  /** Request the public names of available MCP connections in a project's settings. */
  readonly settings_mcp_connections?: true;
  /**
   * `settings` views only: the platform puts the person's checks and hooks of the project's folders on this page (115-3). It draws and keeps them
   * itself; the plugin's own page neither reads nor changes them, and they run for whichever AI works in the folder, this plugin enabled or not.
   */
  readonly settings_checks?: true;
  /** `settings` views only: the extra address parameters this page reads (BL-543). Omitted means the defaults only. */
  readonly settings_address?: UiSettingsAddressParamsDeclaration;
  /**
   * The view that opens the plugin's stage only (its `stage` view, else its `navigator` view): the read action that gives the stage its
   * data. The Host calls it as the person and hands the answer to the stage, on the page and when the stage is redrawn in place.
   */
  readonly stage_data?: UiStageDataDeclaration;
  /** The main surfaces mounted with the stage, in order. Defaults to `["workbench"]`; must include it exactly once. */
  readonly stage_surfaces?: readonly string[];
}

// ── ui-send-card.ts ──

/** One send of the page's plugin that waits for the person: the plugin's own command that sends (`trusted_send`) and the request it answers for. */
export interface UiSendCardTarget { readonly action: string; readonly request_id: string;
  /** Leaving this one is for good: it does not wait any longer, and the card's other button says so. */
  readonly drops?: true }
/**
 * `decided`: the person pressed Send and the command ran; what came of it, a send nobody confirmed included, is the plugin's own record to read.
 * `declined`: the person does not want it sent now, and nothing was.
 */
export interface UiSendCardOutcome { readonly status: "decided" | "declined" }
/** Work of the page's plugin the person may let run with nobody there: the plugin's own command (`trusted_grant`) and the request it answers for. */
export type UiGrantCardTarget = Omit<UiSendCardTarget, "drops">;
/** `decided`: the person turned it on and the command ran; the plugin reads what stands from its own record. `declined`: not now, and nothing changed. */
export type UiGrantCardOutcome = UiSendCardOutcome;
/** A round of a conversation of the page's plugin, by the runtime's own ids: the platform reads what it waits for, or did without. */
export interface UiSurfaceCardTarget { readonly session_id: string; readonly run_id: string }
/** `none`: there is nothing to press. `back`: the person gave the page or the computer back, and the round goes on by itself. `on`: nothing keeps the browser from the conversation any more, and they asked that its AI look now: the page asks it to. */
export interface UiSurfaceCardOutcome { readonly status: "none" | "back" | "on" }
/** A round of a conversation of the page's plugin, by the runtime's own ids: the platform reads which folder it worked in, and what waits there. */
export interface UiChecksCardTarget { readonly session_id: string; readonly run_id: string }
/**
 * `none`: nothing of that folder's checks waits for the person. `on`: they turned some on, and what the round had changed has been checked since.
 * `off`: they left them off. `go-on`: a step a check held back can go on now, because the person had the check run again or turned it off.
 */
export interface UiChecksCardOutcome { readonly status: "none" | "on" | "off" | "go-on" }
