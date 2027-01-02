import type { JsonValue } from "./json.js";
import type { InvalidateTarget, RefreshEvent } from "./refresh.js";
import type { ActionAvailability, ActionRecovery, ActionReference, ActionSubject } from "./actions.js";
import type { AgentRuntimeDescriptor, AgentStepBoard } from "../services/agent-host.js";
import type { AgentInputQuestion, AgentTurnSteer } from "../services/agent-inputs.js";
import type { UiConnectionNeedOutcome, UiConnectionNeedTarget, UiConnectionSlotChoice, UiConnectionSlotRequest, UiEmbedMark, UiEmbedMarkWay, UiEmbedTarget, UiPackageInstallOutcome, UiPackageInstallTarget, UiSlotDescriptor } from "./ui-core-types.js";
import type { UiChecksCardOutcome, UiChecksCardTarget, UiLetterCard, UiLetterDraft, UiLetterOptions, UiPageDrafts, UiPageReturns, UiGrantCardOutcome, UiGrantCardTarget, UiSendCardOutcome, UiSendCardTarget, UiSurfaceCardOutcome, UiSurfaceCardTarget } from "./ui-surface-types.js";
import type { UiPageTransfer } from "./ui-transfer.js";

export type { UiSurfaceCardOutcome, UiSurfaceCardTarget } from "./ui-surface-types.js";
export type { UiChecksCardOutcome, UiChecksCardTarget, UiLetterCard, UiLetterDraft, UiLetterOptions, UiLetterOutcome } from "./ui-surface-types.js";
export type { UiConnectionNeedOutcome, UiConnectionNeedTarget, UiConnectionSlotChoice, UiConnectionSlotRequest } from "./ui-core-types.js";
export type { UiEmbedMark, UiEmbedMarkWay, UiEmbedTarget, UiPackageInstallOutcome, UiPackageInstallTarget } from "./ui-core-types.js";
export { UI_RETURN_CARRY_LIMITS, type UiDraftFlushDetail, type UiPageDrafts, type UiPageReturns, type UiReturnCarry, type UiReturnNeed, type UiReturnOutcome } from "./ui-surface-types.js";
export type { UiDevicePreferences, UiEnvironmentProblem, UiEnvironmentSnapshot } from "./ui-core-types.js";
export { APPEARANCE_PROVIDER_ID, APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION, appearanceSelectionActions, type UiAppearanceApplied, type UiAppearanceApplyInput, type UiAppearanceBuiltin, type UiAppearanceChoice, type UiAppearanceSelection, type UiAppearanceSkin, type UiAppearanceView } from "./ui-core-types.js";
export { UI_COMPONENT_VALUES, UI_FILE_LIMITS, UI_FILE_PATTERNS, UI_FONT_METRICS, UI_FONT_ROLE_NAMES, UI_FORMAT_VERSIONS, UI_RESOURCE_KINDS, UI_RESOURCE_LOADS, UI_ROLE_TYPES, UI_ROLE_VARIES_BY, type UiComponentIntent, type UiComponentSpec, type UiDefinitionRef, type UiFileProblem, type UiFileResult, type UiFontFace, type UiFontFamily, type UiFontRole, type UiFontRoleName, type UiFontRoleSpec, type UiFontSchemeFile, type UiFrameLanguage, type UiLanguageCatalog, type UiLanguageDescriptor, type UiLocalePack, type UiProjectedLocalePack, type UiResourceKind, type UiResourceLicense, type UiResourceLoad, type UiResourceRegistry, type UiResourceRow, type UiRgba, type UiRoleSpec, type UiShadowLayer, type UiSkinFile, type UiSpecFile, type UiTextDirection, type UiTokenGroup, type UiTokenMap, type UiTokenValue } from "./ui-core-types.js";
export { LOCALE_TAG, OWNED_TEXT_REF_SCHEMA, type OwnedTextRef, type PluginLocalesDeclaration, readTextArgs, TEXT_DATE_STYLES, TEXT_NUMBER_STYLES, TEXT_REF_SCHEMA, type TextArg, type TextArgs, type TextArgValue, type TextDateOptions, type TextDateStyle, type TextNumberStyle, type TextRef, type UiFormatTool, type UiLanguageTag, type UiMessage, type UiSayOptions, type UiSayTool, type UiTextProvider, type UiTextTool } from "./ui-surface-types.js";
export { STATE_RING_FAMILIES, type StateRingFamily, type StateRingState } from "./ui-core-types.js";
export type { InteractionAction, InteractionBadge, InteractionCalendar, InteractionControl, InteractionEvidence, InteractionField, InteractionNextStep, InteractionOperationView, InteractionOption, InteractionQuestionView, InteractionReference, InteractionReferenceLabels, InteractionStepRow, InteractionTone, UiGrantCardOutcome, UiGrantCardTarget, UiSendCardOutcome, UiSendCardTarget } from "./ui-surface-types.js";
export type { UiIconDeclaration, UiViewCreateEntry, UiViewDeclaration, UiViewIntakeEntries, UiViewToolbarActionDeclaration } from "./ui-surface-types.js";
export type { UiSlotDescriptor } from "./ui-core-types.js";
export type { UiHelpDeclaration, UiHelpSectionDeclaration, UiHelpTopicDeclaration } from "./ui-core-types.js";
export type { ReviewOwner, ReviewReference, ReviewDecisionSource, ReviewDecisionAvailability, ReviewDecisionRecord, ReviewDecisionReference, TrustedReviewDecisionRecord, ReviewTarget, ReviewEvidence, ReviewRequirement, ReviewRequest } from "./placement-review-types.js";
export type { UiPageInstructionSettings, UiPageWorkspaces } from "./ui-core-types.js";
export { UI_HOST_CLIENT_CODES } from "./ui-core-types.js";

/** The platform's own receiver of 「放到…」 on the work line, first in every list: the Shelf, by its identity as a platform part. No plugin's
 * station may take it. It lives here, not in services/mainline, so that the page drawing the line does not load the mainline action table. */
export const PLATFORM_RECEIVE_STATION = "system.shelf";

/**
 * A row on a plugin's page that a search hit, placement jump, or record tab opens,
 * identified by its CSS selector and the camelCase dataset key holding its record id.
 */
export interface UiRecordRowDeclaration {
  readonly selector: string;
  readonly id_dataset: string;
}

/** R8, directory data: named shared feature stylesheets a framed plugin may opt into via `manifest.ui.style_features` (PEQ, 102-1, 113-B1). */
export const PLUGIN_FRAME_STYLE_FEATURES = [
  "artifact-embed",
  "charts",
  "command-and-review",
  "companion-panels",
  "composer",
  "composition",
  "context-toolbar",
  "conversation-reading",
  "detail-reading",
  "document-dialogs",
  "focus-sections",
  "input-receipts",
  "interaction",
  "keep-edits",
  "list-stage",
  "notices",
  "presentation-form",
  "resting-state",
  "settings-document",
  "source-ladder",
  "subtask-conversation",
  "task-board",
  "tree-document",
] as const;

export type PluginFrameStyleFeature = (typeof PLUGIN_FRAME_STYLE_FEATURES)[number];

const MAX_ROW_SELECTOR_LENGTH = 160;
const ROW_SELECTOR_PATTERN = /^(?:[a-z][a-z0-9-]*)?(?:\.[a-zA-Z_][a-zA-Z0-9_-]*)*(?:\[[a-z][a-z0-9-]*(?:=(?:"[a-zA-Z0-9_.:/-]*"|[a-zA-Z0-9_-]+))?\])+$/u;
const ROW_DATA_ATTRIBUTE = /\[data-[a-z0-9-]+(?:=|\])/u;
const ROW_DATASET_KEY = /^[A-Za-z][A-Za-z0-9]{0,63}$/u;
const STYLE_FEATURE_SET = /* @__PURE__ */ new Set<string>(PLUGIN_FRAME_STYLE_FEATURES);

/**
 * Validates and normalizes a manifest-declared `search_row` / `record_row` against a strict, always-valid single
 * compound row-selector grammar requiring at least one `[data-...]` attribute selector (C-05: prevents untrusted
 * manifests from throwing DOMException or matching arbitrary outer shell nodes). Returns `undefined` gently on invalid input.
 */
export function sanitizeUiRecordRow(value: unknown): UiRecordRowDeclaration | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as { selector?: unknown; id_dataset?: unknown };
  const selector = typeof row.selector === "string" ? row.selector.trim() : "";
  const id_dataset = typeof row.id_dataset === "string" ? row.id_dataset.trim() : "";
  if (
    !selector
    || selector.length > MAX_ROW_SELECTOR_LENGTH
    || !ROW_SELECTOR_PATTERN.test(selector)
    || !ROW_DATA_ATTRIBUTE.test(selector)
    || !ROW_DATASET_KEY.test(id_dataset)
  ) {
    return undefined;
  }
  return { selector, id_dataset };
}

/** Filters and deduplicates manifest-declared `style_features` against `PLUGIN_FRAME_STYLE_FEATURES`. */
export function sanitizePluginFrameStyleFeatures(value: unknown): readonly PluginFrameStyleFeature[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<PluginFrameStyleFeature>();
  for (const item of value) {
    if (typeof item === "string" && STYLE_FEATURE_SET.has(item)) seen.add(item as PluginFrameStyleFeature);
  }
  return seen.size > 0 ? [...seen] : undefined;
}

type AgentStepState = AgentStepBoard["nodes"][number]["state"];

/** Project facts for pages declaring the corresponding stage context. */
export interface UiStageContext {
  readonly artifacts?: UiStageArtifactContext;
  readonly demo: boolean;
  readonly creatable_kinds: readonly { readonly station: string; readonly title: string; readonly label?: string; readonly plugin_id: string }[];
}

/** A pinned version's display data. No raw file, storage path or private metadata. */
export interface UiStageArtifact {
  readonly version_uuid: string;
  readonly selected?: {
    readonly artifact_id: string;
    readonly title: string;
    readonly version: number;
    readonly type_title: string;
    readonly created_at: string;
    readonly notice: string;
    readonly unavailable_reason?: string;
    readonly document?: {
      readonly content: string;
      readonly source_url?: string;
      readonly warnings: readonly string[];
    };
  };
}

/** A version linked to the object, as one row of a list shows it. */
export interface UiStageArtifactLink {
  readonly version_uuid: string;
  /** Someone else linked it and the person has yet to confirm it. */
  readonly proposed: boolean;
  readonly version: number | null;
  readonly title: string | null;
  readonly state: "available" | "unavailable" | "archived" | "missing";
  readonly reason: string | null;
}

export interface UiStageArtifactContext {
  readonly subject_id: string;
  /** How many versions are handed in; `items` draws them. Neither holds one that is only proposed. */
  readonly outputs: number;
  /** Versions someone else proposed to hand in, which the person has yet to confirm. */
  readonly proposed_outputs: readonly UiStageArtifactLink[];
  readonly inputs: readonly UiStageArtifactLink[];
  readonly items: readonly UiStageArtifact[];
  readonly unavailable?: string;
}

/** Only this view's declared query result and inputs. No Host rendering functions or enclosing page. */
export interface UiPageData<Data = JsonValue> {
  readonly context?: UiStageContext;
  /** Only for settings. No methods or markup cross the frame boundary. */
  readonly settings?: SettingsPageContext;
  readonly data?: Data;
  readonly request?: Readonly<Record<string, string>>;
  readonly object?: { readonly id: string; readonly surface: string };
}

/** The frame selects a declared read of its own page, never a Host URL. */
export interface UiPageQuery {
  readonly object?: UiPageData["object"];
  readonly input?: UiPageData["request"];
  readonly signal?: AbortSignal;
}

export interface UiPageView<Element = unknown> {
  /** Initial data delivered to the authorized frame before its client mounts. */
  readonly initial: UiPageData;
  /** Re-read this stage or a declared object with its current page grant. A request failure carries the
   * message, code, status, callId and recovery of UiRequestFailure. The HTTP body stays outside the frame. */
  readData(query?: UiPageQuery): Promise<UiPageData>;
  /** Open this same authorized contribution in the existing task float. Input only locates content; it grants no access.
   * Closing restores the opening control's focus. Give that control a stable DOM id if rendering may replace it. */
  openTask(input: Readonly<Record<string, string>>): Promise<void>;
  /** Present only in a shell-created task projection. Its composer stays separate from the main input. */
  readonly task?: {
    /** Read the current selection here on mount. The subscription reports subsequent opens. */
    readonly input: Readonly<Record<string, string>>;
    subscribe(listener: (input: Readonly<Record<string, string>>) => void): () => void;
    close(): void;
  };
  /** Replace the current own-action cleanup; null cancels it. The Host runs it before revoking this page. */
  onClosing(action: { reference: ActionReference; input: unknown } | null): void;
  /**
   * The shell displays another current-project object inside this slot; its DOM and authority stay outside this page.
   * `mark`, asked for by the person's press here, lets them hand over a look at it: the shell lays its own layer over the view, says who gets
   * what they show, and answers once they have pressed a part or finished a drawing; null when they leave it.
   */
  embed(element: Element, target: UiEmbedTarget): { ready: Promise<void>; dispose(): void; mark(way: UiEmbedMarkWay, signal?: AbortSignal): Promise<UiEmbedMark | null> };
  /** Reserve this contribution's declared position. The trusted shell reads and draws the objects outside the plugin page. */
  surfaceSlot(element: Element, options: { slot_id: string; subjects: readonly ActionSubject[] }): { ready: Promise<void>; dispose(): void };
}

/** The isolated page calls only its installation's own or declared consumed actions. Identity and grants stay with the Host. */
export interface UiPageActions {
  /**
   * An own action whose declared effect is `read` is sent as a read: with no answer the person is told that it can be tried again. Any
   * other call may have done something, so its lost answer is an unknown outcome. The page does not hold another provider's declaration:
   * say `readOnly` when what is called there only reads. It changes what a lost answer means, never what is allowed.
   * `pressed`: the person has just pressed for this. The workbench checks that they did; only then are words of theirs in it known as theirs.
   */
  invokeAction<Output = unknown>(reference: ActionReference, input: unknown, options?: Pick<UiRequestInit, "readOnly"> & { readonly pressed?: boolean }): Promise<Output>;
  /** Metadata under this page's actual caller, grants and provider; no action is executed. */
  actionAvailability(reference: ActionReference): Promise<ActionAvailability>;
}

/** The surface selected by the trusted shell; pack identity is independent of this mount. */
export interface UiClientMount {
  readonly contribution_id: string;
  readonly surface: string;
  readonly target_slot_id: string;
}

/**
 * Public object reference on an owner's `data-frame-asset` row (`data-frame-subject-kind` and `data-frame-asset-id`).
 * The shell gets display fields from the provider's authorized `UiStageProjection.frame_assets` query result.
 * A reference or row box grants no write access. Adding an item requires the person's picker selection or native drop.
 */
export interface UiFrameAssetReference {
  readonly kind: string;
  readonly id: string;
}

/** A finite same-owner navigation intent; the Host chooses the pane and installation. */
export interface UiViewSelection {
  readonly surface: string;
  readonly id?: string;
  readonly panel?: string;
  readonly intent?: "open" | "select";
}

/** A Host-owned review surface. The page supplies filters and a slot, never a decision or review contents. */
export interface UiPageReviewQuery {
  readonly runIds: readonly string[];
  readonly sessionId?: string | null;
  readonly workspaceId?: string | null;
  readonly runSession?: string;
  /** What this plugin's own work for another one waits for the person's yes on (`services.agents`), as it comes and goes; nothing else is looked for. */
  readonly handing?: true;
  /** At most this many that are settled, the newest first, beside every one that still waits; `0`: only what waits. */
  readonly limit?: number;
}
/** Completion only; detailed review contents and receipts remain in the trusted Host. */
export type UiPageReviewOutcome = "unavailable" | "uncertain" | "rejected" | "reconciled" | "failed" | "settled" | "pending";
export interface UiPageReviews<Element = unknown> {
  show(element: Element, query: UiPageReviewQuery, options?: { signal?: AbortSignal; onDecision?: (outcome: UiPageReviewOutcome) => void }): Promise<void>;
}

/**
 * The platform's network menu beside an AI conversation of the page (115-2): `element` is an empty place the page keeps for its button. The
 * shell draws the button and the menu, reads the person's switches and takes their changes; the page learns none of it. Called again when the
 * page shows another conversation, `null` while the one shown has not started.
 */
export interface UiPageNetwork<Element = unknown> {
  show(element: Element, session: import("../services/agent-host.js").AgentSessionRef | null): void;
}

/** Which conversation of the page's plugin, by its scene (`memory_scene`), and since when: when the round began that the person last spoke in. */
export interface UiKeptMemoryAbout { readonly session_id: string; readonly scene: string; readonly since: string }
/** Which of the memories the conversation's AI was given an answer rests on, by the ids its run names. */
export interface UiLookedMemoryAbout { readonly session_id: string; readonly scene: string; readonly memory_ids: readonly string[] }
/** Something of the page's whose name the person is changing, as its naming call named it (`PromptNamed`), and what it is called now. */
export interface UiNamedMemoryAbout { readonly kind: string; readonly id: string; readonly name: string }
/**
 * What the platform kept in the person's memory from an AI conversation of the page (116-4): `element` is an empty place the page keeps right under
 * its latest answer once that is over. The shell reads what was kept, says it there in one folded line and answers its buttons; the page learns
 * none of it. Called again whenever that answer is drawn; `null` gives the place back.
 *
 * With `memory_ids`, `element` is an empty place behind the page's own line 「已查看 n 条记忆」, given while that line is open: the shell names
 * them there, each to be reworded, forgotten, given every time or kept out of this conversation.
 *
 * With `name`, `element` is an empty place under the field a name is changed in: where an AI gave that name by a naming habit of the person's, the
 * shell says so there and leads to the habit; else nothing is there.
 */
export interface UiPageMemory<Element = unknown> {
  show(element: Element, about: UiKeptMemoryAbout | UiLookedMemoryAbout | UiNamedMemoryAbout | null): void;
}

/** Structured confirmation dialog options (Decision 60 / UXP-05): separates title, body, and destructive tone. */
export interface UiConfirmOptions {
  readonly title: string;
  readonly body?: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly tone?: "default" | "danger";
}

/** Modal page interactions work without native browser dialogs in an isolated view. Closing the view cancels them. */
export interface UiPageDialogs {
  confirm(message: string | UiConfirmOptions): Promise<boolean>;
  prompt(message: string, initial?: string): Promise<string | null>;
}

/** L5-16: bytes in one buffered /pty WebSocket message, including JSON framing. A paste can span messages. */
export const PTY_MESSAGE_MAX_BYTES = 1024 * 1024;

/** Page commands only address a terminal already created by this installation in the current project. */
export type UiTerminalCommand = { type: "attach"; panelId: string; cols?: number; rows?: number }
  | { type: "write"; panelId: string; data: string } | { type: "resize"; panelId: string; cols: number; rows: number }
  | { type: "kill"; panelId: string };
export type UiTerminalEvent = { type: "disconnected" }
  | { type: "spawned"; panelId: string; attached: boolean; started: boolean; replay: string }
  | { type: "data"; panelId: string; data: string } | { type: "exit"; panelId: string; exitCode: number; signal: number }
  | { type: "error"; panelId?: string; message: string };
export interface UiTerminalView {
  focus(): void;
  fit(): void;
  /** Release the view. The accepted server process continues. */
  dispose(): void;
}
export interface UiTerminalMountOptions {
  readonly panelId: string;
  readonly onEvent?: (event: UiTerminalEvent) => void;
}
export interface UiPageTerminal<Element = unknown> {
  /** The Host supplies rendering, keyboard input, replay, theme and resize handling. */
  mount(element: Element, options: UiTerminalMountOptions): Promise<UiTerminalView>;
  /** Resolves after handing the command to the transport; terminal events confirm its effect. */
  send(command: UiTerminalCommand): Promise<void>;
  listen(receive: (event: UiTerminalEvent) => void): () => void;
}

/** Presentation messages between one plugin's stage and contextual side view, routed by the shell. */
export interface UiPageMessage {
  type: "molis:side-open" | "molis:side-ready" | "molis:side-context" | "molis:side-shown" | "molis:side-context-command" | "molis:side-context-result";
  [key: string]: unknown;
}
export interface UiPageMessages {
  send(message: UiPageMessage): void;
  listen(receive: (message: UiPageMessage) => void): () => void;
}
/** A file a page made, under the name it is saved as. */
export interface UiPageFile { readonly blob: Blob; readonly filename: string }
/** Export content created by this page, or load media through its installation-bound request channel. */
export interface UiPageFiles<Element = unknown> {
  /** Desktop handoff of files inside this installation's declared owner directory. Paths must be relative. */
  readonly nativeFiles?: {
    copy(paths: readonly string[]): Promise<void>;
    drag(paths: readonly string[], itemIds?: readonly string[]): Promise<void>;
    open(path: string): Promise<void>;
    /** Search in the trusted desktop picker. Only files the person selects there are returned; paths never enter this page. */
    pick(query: string): Promise<readonly File[]>;
  };
  /** Write text after a user interaction; no clipboard read permission is granted. */
  copyText(text: string): Promise<void>;
  /** Text the person enters into the trusted workbench paste field. */
  pickMaterialText?(): Promise<string | null>;
  /**
   * Saves a file for the press that asked for it. A press lasts five seconds: when making the file took longer, the workbench keeps the
   * file and asks for one more press on its own card, and this waits for that. `true` once the browser has the file, `false` when the
   * person closed the card, so say a file was exported only after `true`. Rejects when no press in this page asked for it.
   */
  download(blob: Blob, filename: string): Promise<boolean>;
  /** Several files for one press, as `download` saves one. */
  downloadAll(files: readonly UiPageFile[]): Promise<boolean>;
  /** Opens the browser's print dialog for the press that asked for it; waits, answers and rejects as `download` does. */
  printDocument(html: string): Promise<boolean>;
  loadMedia(element: Element, path: string): void;
}

export type UiContributionKind = "primary-page" | "embedded" | "overlay" | "settings-page";

/**
 * Where a Plugin view is placed. The Host owns the shell; a view declares the
 * region it belongs to and never positions itself.
 *
 * These are exactly the regions the Workbench has today: the directory column,
 * the tabbed work area, the global settings directory, the personal island
 * above the project card, and the side panel beside the work (specs/archive/side-panel),
 * where a `side` view becomes one tab, and the person's home, where a `home` view is a block they may put there
 * (decision 132). A new region is a shell change first and a
 * slot second, never a slot a Plugin can target before anywhere exists to put it.
 */
export const UI_VIEW_SLOTS = ["navigator", "stage", "settings", "island", "side", "home"] as const;

/** How tall a `home` view stands: the person sets how wide, and the page around it scrolls. */
export const UI_HOME_VIEW_HEIGHTS = ["short", "medium", "tall"] as const;
export type UiHomeViewHeight = (typeof UI_HOME_VIEW_HEIGHTS)[number];

export type UiViewSlot = (typeof UI_VIEW_SLOTS)[number];

/**
 * The rail lists functional groups in this order. The Host supplies their labels. Views for planning and organizing
 * can declare `personal` in any partition. A view that omits its group is listed under 更多.
 */
export const UI_VIEW_GROUPS = ["advance", "make", "personal", "code"] as const;

export type UiViewGroup = (typeof UI_VIEW_GROUPS)[number];

/**
 * Where a `navigator` view's plugin sits in the rail apart from its `group` (W5-02 PR-D, PG-074). `core` marks a default
 * initial pinned entry for a brand-new Home (under the first heading in the views' `order`, freely unpinnable/reorderable
 * once the person customizes navigation pins); `extend` is a way to extend the workbench, offered from the switcher's head
 * instead of the list of tools. Built-in and installed plugins declare and use both equally.
 */
export const UI_VIEW_RAILS = ["core", "extend"] as const;

export type UiViewRail = (typeof UI_VIEW_RAILS)[number];

/**
 * The colours a plugin may take for its group on the tab strip (W5-02 PR-D, PG-075): the design system's hue names. The Host owns
 * the colours, a view names one, and the plugin ships no colour value of its own. The same names as the design system's `MwHueId`;
 * `tests/plugin-hue-declaration.test.ts` (RAC-701) holds the two lists together.
 */
export const UI_VIEW_HUES = ["gray", "brown", "orange", "yellow", "green", "mint", "cyan", "blue", "indigo", "purple", "pink", "red", "steel", "slate"] as const;

export type UiViewHue = (typeof UI_VIEW_HUES)[number];

/**
 * Where a settings page gets what it shows (W5-02 PR-D, PG-072). `action` is the `capability_id` of one of the same Manifest's own
 * actions: a query for the person (audience `user`) that only reads, with one version. The Host calls it with no input, in the Home,
 * and the page receives the answer as `host.view.initial.data`; a page that needs nothing of its own declares none.
 */
export interface UiSettingsDataDeclaration {
  readonly action: string;
}

/**
 * The address parameters a plugin's settings page reads (BL-543, S-47). A plugin page may name a settings address
 * (`molis-work:open-settings-path`); the shell keeps only what the page being opened reads, and every settings page is rendered with the
 * defaults (`project`, `desktop`). A page that reads more lists those names explicitly — never a wildcard. Query names are
 * `[A-Za-z0-9_-]{1,32}` (at most 8; `project`, `desktop`, `settings`, `settingsPath` and `embed` are the shell's own and cannot be named);
 * fragments are written with their leading `#` (`#[A-Za-z0-9][A-Za-z0-9._~-]{0,31}`, at most 8).
 */
export interface UiSettingsAddressParamsDeclaration {
  /** Query parameter names this page reads, besides the defaults. */
  readonly query?: readonly string[];
  /** Fragments this page reads, each with its leading `#`. */
  readonly hash?: readonly string[];
}

/**
 * Where a plugin's stage gets what it shows (T-133, PG-060): the same rule as `settings_data`. `action` is the `capability_id` of one of
 * the same Manifest's own actions, a query for the person (audience `user`) that only reads, with one version. The Host calls it with no
 * input (or with the request parameters `input` names), as the person in the project and with only that action's own permissions, and the stage receives the answer as
 * `UiPageData.data`; the Host knows no plugin by name for it. A stage that needs nothing of its own declares none.
 */
export interface UiStageDataDeclaration {
  readonly action: string;
  /** Additional parameters for readData, never forwarded from a URL opened by a person. */
  readonly read_input?: readonly string[];
  /** The main stage provides picker entries without mounting the page. */
  readonly frame_assets?: Readonly<Record<string, string>>;
  /** Optional project facts. An artifact subject still requires the page's existing read permission. */
  readonly context?: readonly ("creatable_kinds" | "artifacts")[];
  /** The same owner's read-only query for one object, with a path-bound `object_id` and only the additional inputs explicitly requested. */
  readonly object_action?: string;
  /**
   * The request parameters the stage reads (T-116, PG-060): names of parameters the same Manifest's `page_routes` declare, in a path
   * (`:name`) or in a query. When the page was opened by one of those routes, the Host takes exactly these parameters from the request,
   * each as a string of at most {@link UI_PAGE_ROUTE_PARAM_LIMIT} characters, calls `action` with them as its input (`{ name: value }`,
   * the ones the request carries) and hands them to the stage as `UiPageData.request`. A parameter the Manifest does not name
   * is never given, whatever the request carried, and nor is the path, the query string, the project's trusted identity or a one-time
   * key. Omitted means the stage reads nothing from the request.
   */
  readonly input?: readonly string[];
}

/**
 * The longest a parameter of a declared page route may be, in characters (Unicode code points). The Host refuses a longer one with the
 * route's own rejection and never cuts it: a cut identifier would name another object.
 */
export const UI_PAGE_ROUTE_PARAM_LIMIT = 256;

/** Maximum length of an optional tab label in openItem and openBeside, in UTF-16 code units. */
export const UI_ITEM_TITLE_LIMIT = 1000;

/** R8, C-10: only content rendered by the declared route owner can be returned to its frame. */
export const PLUGIN_ROUTE_OWNER_HEADER = "x-molis-route-owner";

/** Header naming the URL field of an authenticated workbench paste. It carries no caller identity. */
export const MATERIAL_PASTED_FIELD_HEADER = "x-molis-work-pasted-field";
/** A plugin's page says of its own request that the person has just pressed for it. It is only a claim: the frame takes it off and sends the press's credential to the shell instead. */
export const PAGE_PRESS_HEADER = "x-molis-work-press";
/** The shell's word to the Host that it checked that credential: the person pressed inside this very page. No frame can set it. */
export const PLUGIN_PAGE_PRESS_HEADER = "x-molis-plugin-page-press";

/**
 * A page the plugin answers at a GET path of the project (T-116, PG-060), declared as data so that the Host matches it with one matcher
 * and knows no plugin by name for it. `path` is "/" or segments joined by "/", each a lowercase literal or `:name` (one non-empty,
 * once-decoded segment, `name` in lowercase letters, digits and underscores); the Host takes the project's scope off first. `query`
 * names the query parameters the route reads. The route's parameters are exactly the names in `path` and `query`; no other part of
 * the request reaches the plugin through it. Two routes of one Manifest never answer the same path.
 */
export interface UiPageRouteDeclaration {
  /** The route's name in this Manifest: lowercase letters, digits and hyphens. The plugin tells its routes apart by it. */
  readonly route_id: string;
  readonly path: string;
  readonly query?: readonly string[];
  /** Bounded declaration constants, disjoint from path/query names; the request cannot override them. */
  readonly params?: Readonly<Record<string, string>>;
}

/** The finite page presentation a matched route owner may include in its data. */
export interface StagePagePresentation {
  readonly title?: string;
  /** Scope of the directory width preference on this route. */
  readonly collection?: "current" | "archive" | "trash";
  readonly open_stage?: boolean;
  /** An item directly addressed by this matched page route (e.g. `/goals/:id`), opened in its owner's tab on initial load. */
  readonly address_item?: { readonly item_id: string; readonly title?: string; readonly view?: string };
}

/** Read-only information a settings view can show even before the person chooses a project.
 * The Manifest supplies TextRefs. The frame receives translated strings, never plugin code or actions. */
export interface UiSettingsOverview<Word = string> {
  readonly description: Word;
  readonly sections: readonly {
    readonly title: Word;
    readonly label?: Word;
    readonly note?: Word;
    readonly rows: readonly { readonly name: Word; readonly hint: Word }[];
  }[];
  readonly projects?: { readonly title: Word; readonly hint: Word };
}

/** The platform facts the Host gives every plugin's settings page, in this one shape, whatever the plugin is. */
export interface SettingsPageContext {
  readonly overview?: UiSettingsOverview & { readonly title: string; readonly section_id: string };
  /** The projects the person has, for a page that offers to open something in one. */
  readonly projects: ReadonlyArray<{ readonly project_id: string; readonly name: string }>;
  /** The project the settings were opened from (`?project=`), and the address of its workbench; null when opened from none. */
  readonly project: { readonly project_id: string; readonly name: string; readonly href: string } | null;
  /** The registered Agent Runtimes, requested by `settings_runtimes`; empty when the view does not request them. Query failure is an error, not an empty list. */
  readonly runtimes: readonly AgentRuntimeDescriptor[];
}

/** What the Host writes text and markup with on a settings page. */
export interface SettingsPagePrimitives {
  escape(value: unknown): string;
  text(value: string, values?: Record<string, string | number>): string;
}

/** Input to the platform's own settings surfaces. Plugin views receive UiPageData in the browser. */
export interface SettingsPageModel<Data = unknown> {
  readonly context: SettingsPageContext;
  /** The `settings_data` action's answer; absent when the view declares none. */
  readonly data?: Data;
  readonly primitives: SettingsPagePrimitives;
}

/** Focused stage metadata delivered by the shell to a declared contextual side view. Never grants object access. */
export interface UiSideContext {
  readonly plugin_id: string;
  readonly pane_id: string;
  readonly tab_id: string;
  readonly view_id: string;
  readonly object_ref: { readonly kind: string; readonly id: string; readonly title?: string; readonly version?: string | number };
  readonly revision: string | number | null;
  readonly unsaved: boolean;
}

export interface UiSurfaceDescriptor {
  readonly surface_id: string;
  readonly target_slot_id: string;
  readonly format: string;
}

/**
 * What a plugin writes for one contribution. Whose it is, is not here: the platform knows the owner from the Manifest it trusts and
 * adds it when the contribution is registered (`ownedContribution`), so a plugin cannot name itself as someone else.
 */
export interface UiContributionDeclaration {
  readonly contribution_id: string;
  readonly kind: UiContributionKind;
  readonly navigation_id?: string;
  readonly label: string;
  /** Surfaces this contribution can mount into Workbench-owned slots. */
  readonly surfaces?: readonly UiSurfaceDescriptor[];
  /** Slots this contribution opens for nested content from other Plugins. */
  readonly slots: readonly UiSlotDescriptor[];
}

/** A declaration as the platform holds it once registered: with the owning plugin it filled in. */
export interface UiContributionDescriptor extends UiContributionDeclaration {
  readonly plugin_id: string;
}

/** Whether a declaration names an owner of its own, which a plugin is never allowed to (the platform fills `plugin_id`). Every registration refuses it. */
export function declaresOwner(declaration: object): boolean {
  return "plugin_id" in declaration;
}

export interface UiRenderRequest<TModel = unknown> {
  readonly contribution_id: string;
  readonly surface: string;
  readonly model: TModel;
}

export interface UiMountRequest<TModel = unknown> {
  readonly slot: UiSlotDescriptor;
  readonly contribution: UiRenderRequest<TModel>;
}

export interface UiMountResult {
  readonly slot_id: string;
  readonly contribution_id: string;
  readonly surface: string;
  readonly html: string;
}

/** A plugin page returns its descriptor. Its browser client draws into host.root. */
export interface UiPageContribution {
  readonly descriptor: UiContributionDeclaration;
}

/** Only the platform's own surfaces can be drawn by the workbench. */
export interface UiContribution<TModel = unknown> extends UiPageContribution {
  render(request: UiRenderRequest<TModel>): string;
}

/** A contribution in the platform's registry: the plugin's, with the owner the platform filled in. */
export interface OwnedUiContribution<TModel = unknown> {
  readonly descriptor: UiContributionDescriptor;
  render?(request: UiRenderRequest<TModel>): string;
}

/** The registration the platform makes for `pluginId`, the plugin its trusted Manifest names. Callers refuse a declaration that names an owner (`declaresOwner`) first. */
export function ownedContribution<TModel>(contribution: UiContribution<TModel>, pluginId: string): OwnedUiContribution<TModel> {
  return { descriptor: { ...contribution.descriptor, plugin_id: pluginId }, render: contribution.render };
}

export interface UiHostApi {
  register<TModel>(contribution: OwnedUiContribution<TModel>): void;
  unregister(contributionId: string): void;
  list(): readonly UiContributionDescriptor[];
  render<TModel>(request: UiRenderRequest<TModel>): string;
  mount<TModel>(request: UiMountRequest<TModel>): UiMountResult;
}

export interface WorkbenchDocumentRenderRequest {
  readonly lang: string;
  readonly title: string;
  readonly preamble_html?: string;
  readonly head_before_title_html?: string;
  readonly head_html?: string;
  readonly body_attributes?: Readonly<Record<string, string | boolean | null | undefined>>;
  readonly body_html: string;
}

/**
 * The view's lifetime as a request sees it: the browser Host's mount scope (`UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT`). Its
 * `fetch` is cancelled when the view is removed or the page is left, and `assertCurrent` throws an `AbortError` once the
 * view is gone, so a request that finishes late never writes into a page that has moved on.
 */
export interface UiRequestScope {
  readonly fetch: (input: string, init: object) => Promise<Response>;
  assertCurrent(signal?: AbortSignal): void;
}

export type UiClientTranslate = (key: string, values?: Record<string, string | number>) => string;

/** The current mounted client only. Removing its view cancels reads and releases owned work. */
export interface UiClientScope extends UiRequestScope {
  readonly alive: boolean;
  readonly visible: boolean;
  readonly signal: AbortSignal;
  own(cleanup: () => void): () => void;
  dispose(): void;
  frame(callback: () => void): number;
  whenVisible(start: (signal: AbortSignal) => (() => void) | void): () => void;
}

/** The shared question card operations consumed by plugin pages. */
export interface UiPageInteraction {
  read(): Record<string, unknown>;
  showErrors(errors: Record<string, string>, options?: { focus?: boolean }): void;
  focusField(fieldId: string): void;
  destroy(): void;
}

/**
 * Event delivered from the workbench shell into a plugin's `srcdoc` frame when the user clicks a declared
 * `ui.views[].toolbar_actions[]` button (S11).
 */
export interface ToolbarActionEvent {
  readonly id: string;
  readonly event?: string;
  readonly action_id?: string;
}

/**
 * What the shell asks a plugin page to show (replaces the registration's `searchRow`, `recordRow` and the shell's DOM search highlight).
 * The shell never reads the page's document: the page finds the record and, given `text`, marks it itself.
 */
export interface OpenRecordRequest {
  /** The record's kind, one of the view's `record_kinds`; omitted when the link names only an id. Sent only to a view of the plugin that provides the record. */
  readonly kind?: string;
  readonly id?: string;
  /** Plain text to find and mark inside the record (a search hit). Never markup. */
  readonly text?: string;
  /** Why the shell asks. A page may ignore `restore` (reopening the record last shown before a reload). */
  readonly reason: "search" | "restore" | "link";
}

/** Optional display records returned by a stage read. Identity, grants and drag handles are supplied by the shell. */
export interface UiStageProjection {
  /** Read only on the matched route. The shell supplies the owner and escapes titles as text. */
  readonly presentation?: StagePagePresentation;
  readonly frame_assets?: {
    readonly items: readonly Omit<UiSerializedFrameAsset, "sourceId">[];
    readonly next_input?: Readonly<Record<string, string>>;
  };
  readonly connection_slots?: readonly { readonly slot_id: string; readonly record_key: string }[];
}

/** A provider's read-only excerpt. Only this field of an object result may cross into a different page. */
export interface UiFrameReading {
  readonly body: string;
  readonly source: string;
  readonly time: string;
  readonly empty: string;
  readonly original?: { readonly href: string; readonly label: string };
}

/** A serialized asset returned across the frame boundary for container frames (no DOM elements cross the port). */
export interface UiSerializedFrameAsset {
  readonly kind: string;
  readonly id: string;
  readonly title: string;
  readonly caption: string;
  readonly readingSurface: string;
  readonly readingObject: string;
  readonly reading: { readonly reason: string; readonly relation: string; readonly next: string; readonly status: string };
  readonly reference: UiFrameAssetReference;
  /** Parent-side opaque producer token used with `resolve()`. */
  readonly sourceId?: string;
}

export type UiFrameBlock =
  | { readonly kind: "stage"; readonly reading: UiFrameReading }
  | { readonly kind: "artifact"; readonly version: UiStageArtifact };

export type UiFrameBlockTarget =
  | { readonly kind: "stage"; readonly surface: string; readonly objectId: string }
  | { readonly kind: "artifact"; readonly version_uuid: string };

/** Cross-plugin frame-asset discovery and inert block reading mediated by the trusted Host shell. */
export interface UiFrameAssetConsumer {
  list(signal?: AbortSignal): Promise<UiSerializedFrameAsset[]>;
  resolve(asset: UiSerializedFrameAsset, signal?: AbortSignal): Promise<UiSerializedFrameAsset | undefined>;
  drag(value: unknown, signal?: AbortSignal): Promise<UiSerializedFrameAsset | undefined>;
  readBlock(target: UiFrameBlockTarget, signal?: AbortSignal): Promise<UiFrameBlock>;
}

/** A request or decision on a project review through the frame's own port. */
export interface UiProjectReviewResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly text: string;
  readonly body: unknown;
}

/** Trusted Host mediation for this plugin's own project-approval review actions (`C-08`). */
export interface UiProjectReviewPort {
  request(input: { readonly action: { readonly capability_id: string; readonly provider_id: string }; readonly request_id: string; readonly draft: Record<string, unknown> }, signal?: AbortSignal): Promise<UiProjectReviewResponse>;
  decide(input: { readonly reference_token: string; readonly choice_id: string; readonly request_key: string }, signal?: AbortSignal): Promise<UiProjectReviewResponse>;
}

/** The public client factory input. DOM types are supplied by browser consumers, never imported by this package. */
export interface UiPluginClientHost<Element = unknown, Dialog = Element, Media = Element> extends UiPageFiles<Media>, UiPageDialogs, UiPageActions {
  readonly root: Element;
  readonly scope: UiClientScope;
  readonly mount: UiClientMount | null;
  /** Where this view sits in the workspace, as an opaque key: the same after a reload while the view stays there, different for two
   *  copies open side by side. Key the view's own preferences, drafts and selection by it. It grants nothing. */
  readonly placeKey: string;
  /** Public navigation parameters of the enclosing workbench; they grant no action or record access. */
  readonly search?: string;
  readonly view: UiPageView<Element>;
  readonly messages: UiPageMessages;
  /** True for a page in the workbench side panel. Placement confers no access. */
  readonly side: boolean;
  openView(selection: UiViewSelection): void;
  /** Opt into the workbench's full title directory in this page. Use the page's own directory.list action. */
  bindDirectoryPage?(options: { capability_id: string; title: string; nativeList?: boolean }): void;
  /** Views declaring refresh register their handler at mount and release the subscription with the view. */
  onRefresh(handler: (event: RefreshEvent) => void | Promise<void>): () => void;
  /** Invalidate this plugin's own views or aggregate slices, skipping the originating page. */
  invalidate?(target?: InvalidateTarget): void;
  /**
   * Answer the shell's `open-record` for a kind this view lists in `record_kinds`. Resolve `true` once the record is shown; `false`,
   * a throw or no handler makes the shell say so in one quiet line. One handler per page; a later one replaces it. Returns the unsubscribe.
   */
  onOpenRecord?(handler: (request: OpenRecordRequest, signal: AbortSignal) => boolean | Promise<boolean>): () => void;
  /**
   * Answer a click on one of this view's shell-rendered `toolbar_actions` buttons (`S11`). Returns the unsubscribe.
   */
  onToolbarAction?(handler: (event: ToolbarActionEvent, signal: AbortSignal) => void | Promise<void>): () => void;
  connectionSlot(request: UiConnectionSlotRequest<Element>): Promise<UiConnectionSlotChoice | null>;
  /**
   * The platform's connection card at `place`, an empty element the page leaves where the account is missing. The shell draws it
   * outside the page and keeps the account list, the key field and every write, each one the person's own click in the trusted
   * card; asking writes nothing. Resolves `connected` (at once when the target already has a usable account) or `cancelled`; while
   * the person is still connecting it waits, and `signal` is the page's only way out. Rejects with an `AbortError` when `signal`
   * aborts, the view changes or the page closes, and with one fixed message when unavailable, whatever the reason.
   */
  connectionNeed(place: Element, target: UiConnectionNeedTarget, options?: { signal?: AbortSignal }): Promise<UiConnectionNeedOutcome>;
  /**
   * A letter the person may send from here, in the platform's own card over `place` (S-plugin-letter-card). The platform draws it, the person
   * edits it there and presses Send there: the page can only hand words in. It says which mailbox it goes out from, offers to connect one when
   * there is none, and to copy the letter instead. Give `place` its own room in the page; the card sets its height.
   */
  letter(place: Element, draft: UiLetterDraft, options?: UiLetterOptions): UiLetterCard;
  /**
   * The platform's card for one send of this plugin that waits for the person, at `place`, an empty element the page leaves for it
   * (S-plugin-send-card). The platform reads what would go out from the command itself, draws every word of it with the account it leaves
   * from, and lets the person change it there; only their press on that card sends. The page cannot say what the card shows, press it, or hear
   * what was typed. Rejects with an `AbortError` when `signal` aborts, the view changes or the page closes, and with one fixed message when unavailable.
   */
  sendCard(place: Element, target: UiSendCardTarget, options?: { signal?: AbortSignal }): Promise<UiSendCardOutcome>;
  /**
   * The platform's card for work of this plugin that may run with nobody there, at `place` (S-unattended-work). The platform lists what the work
   * reads, changes and stops for, each action as its owner declares it, and writes the grant when the person turns it on there. The page cannot
   * say what the card shows, or press it. One card at a time on a page, this one or `sendCard`'s. Rejects as `sendCard` does.
   */
  grantCard(place: Element, target: UiGrantCardTarget, options?: { signal?: AbortSignal }): Promise<UiGrantCardOutcome>;
  /**
   * The platform's card about the checks and hooks of the folder a round worked in, at `place` (S-42): the repository's checks the person has not
   * looked at yet, or the one that held a step back because it could not run. The platform reads and draws all of it, and turns on or off only what
   * the person presses there. With nothing to ask it answers `none` and draws nothing. One card at a time on a page. Rejects as `sendCard` does.
   */
  checksCard(place: Element, target: UiChecksCardTarget, options?: { signal?: AbortSignal }): Promise<UiChecksCardOutcome>;
  /**
   * The platform's card about the page or the computer of a round, at `place` (115-4): the person gives back what they took while the round waits for it
   * (`AgentRunView.surface_wait`), or turns on what kept the browser from a round that has ended (`AgentRunView.no_browser`). The platform reads which it
   * is, draws it and takes the press. With nothing to press it answers `none` and draws nothing. One card at a time on a page. Rejects as `sendCard` does.
   */
  surfaceCard(place: Element, target: UiSurfaceCardTarget, options?: { signal?: AbortSignal }): Promise<UiSurfaceCardOutcome>;
  /**
   * The platform's install sheet at `place`, an empty element the page leaves where a package it holds is to be installed
   * or upgraded. The shell draws the sheet outside the page: what the package may do, the switches for what is optional, the keys
   * it needs and the button that installs are the person's own in the trusted sheet; asking installs nothing. Resolves once the
   * person is done: `installed`, `cancelled`, or `failed` when they leave a refused install. `signal` is the page's only way out.
   * Rejects with an `AbortError` when `signal` aborts, the view changes or the page closes, and with one fixed message when
   * unavailable, whatever the reason.
   */
  packageInstall(place: Element, target: UiPackageInstallTarget, options?: { signal?: AbortSignal }): Promise<UiPackageInstallOutcome>;
  openItem(surface: string, itemId: string, title?: string, view?: string): void;
  openBeside(surface: string, itemId: string, title?: string): void;
  openPlugin(surface: string, view?: string, panel?: string): void;
  /**
   * Show something of this page going elsewhere (`send`) or arriving here (`pull`), drawn by the shell above every page
   * (spatial transfer, specs/archive/spatial-transfer). Presentation only: it grants, records and changes nothing, and is skipped when
   * motion is reduced or the page is hidden. Platform actions this page starts through the host (placing, opening beside or
   * behind, handing to the Assistant, the Shelf) show one by themselves, from what the person pressed; mark the whole card with
   * `data-mw-transfer-source` for the picture to be the card. Call it for a move of the page's own (a card to another column).
   */
  readonly transfer: UiPageTransfer<Element>;
  recordGone?(itemId: string): void;
  /**
   * Closes this page's own tab, on the item it shows; asked with any other item it does nothing. What was in front before comes back, or `show`,
   * another of the plugin's items, wherever that stands. `said` tells the person so, and the toast's 撤销 opens the same item beside again: a new
   * page, so what it is to bring back it has kept itself.
   */
  closeItem?(itemId: string, after?: { readonly said?: string; readonly show?: { readonly itemId: string; readonly title: string } }): void;
  recordSelected?(itemId: string, title: string): void;
  setTitle?(title: string): void;
  pluginTitle?(surface: string): string | undefined;
  navigateOwn?(path: string, options?: { readonly replace?: boolean }): void;
  replaceOwnUrl?(path: string, options?: { readonly push?: boolean }): void;
  ownPathname?(): string;
  ownHash?(): string;
  onOwnUrlChange?(handler: (change: { readonly pathname: string; readonly hash: string }) => void): () => void;
  readonly frameAssets?: UiFrameAssetConsumer;
  readonly projectReview?: UiProjectReviewPort;
  hideDirectory(): void;
  showToast(message: string, failureOrOptions?: boolean | UiShowToastOptions): void;
  /** From the owning Manifest; presentation only, never accepted as authority by the parent. */
  readonly pluginId: string;
  projectId(): string;
  projectTitle(): string;
  /** A platform path in the current project (or Home). */
  route(path: string): string;
  /** A relative path under this plugin's Manifest identity and current project (or Home). */
  pluginRoute(path: string): string;
  /**
   * The surface that opens objects of this kind, as the plugins declare it (their search sources), or `null` when no surface
   * does or several do. A page links an object it holds only by `kind` and `id` through it, and shows plain text when it is `null`.
   * A conversation of a plugin that takes work (`agent.conversation.takes_work`) opens on that plugin's own page.
   */
  surfaceFor(kind: string): string | null;
  /** Every kind `surfaceFor` names a surface for, in no particular order: what a page may offer to find and cite by kind. */
  subjectKinds(): readonly string[];
  readRefusal(status: number, code: unknown): string;
  confirmBox(dialog: Dialog, ok: Element, run?: () => Promise<unknown>): Promise<boolean>;
  interaction(card: Element, options: { onSubmit?: () => void }): UiPageInteraction;
  readonly realtime?: import("./realtime.js").RealtimeBridge;
  /** Follow a round of this plugin's own Agent session as it changes (91-2). */
  readonly runs: UiRunFollower;
  /** Follow the task board of one of this plugin's own conversations as it changes (91-2T). */
  readonly boards: UiBoardFollower;
  /** The platform's approval cards, drawn over a place the page keeps: what a round of the plugin's wants to do, and work it hands to another plugin. */
  readonly reviews: UiPageReviews<Element>;
  readonly drafts: UiPageDrafts;
  /** Settings for what a step needs, and the way back to this page with the step named (specs/draft-and-return §2.4). */
  readonly returns: UiPageReturns;
}

/**
 * A page follows a round of its own plugin's Agent session: `receive` gets the round's whole view each time it changes, at most as fast
 * as the page takes it. `done(true)` follows the round's end; `done(false)` a stream that was cut (access withdrawn, account switched,
 * connection lost) or refused, after which the page reads the round again if it still needs it. Subscribers to the same round on
 * one page share immutable views and one stream. The returned function stops only this subscription.
 */
export interface UiRunFollower {
  follow(session: { readonly runtime_id: string; readonly session_id: string }, run: { readonly session_id: string; readonly run_id: string },
    receive: (view: import("../services/agent-host-run-view.js").AgentRunView) => void, done?: (ended: boolean) => void): () => void;
}

/**
 * A page follows the task board of its own plugin's conversation (91-2T): `receive` gets the whole board each time it changes, the
 * newest version only. `unreadable()` says the board could not be read just now (the work goes on); `done()` that the stream was cut
 * or refused, after which the page shows the board as offline and follows again when it still needs it. The returned function stops.
 */
export interface UiBoardFollower {
  follow(session: { readonly runtime_id: string; readonly session_id: string },
    receive: (view: import("../services/agent-host-runtime.js").AgentConversationBoardView) => void,
    unreadable?: () => void, done?: () => void): () => void;
}

/** A page's HTTP request to the Host (W3-10). The helper uses `cache: "no-store"` and leaves retries to the caller. */
export interface UiRequestInit {
  /** Include the page control token on a protected same-origin GET; no one-time write key is added. */
  readonly control?: boolean;
  /** Default: `POST` when there is a `body`, otherwise `GET`. */
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** A query carried by POST has no business effect. A lost reply is a read failure. HTTP credentials still follow the verb. */
  readonly readOnly?: boolean;
  /** Set false for a relay whose caller tracks the save or a background task with its own exit policy. */
  readonly waitOnQuit?: boolean;
  /** Sent as JSON. A `GET` carries none. */
  readonly body?: unknown;
  /**
   * A file sent as the raw body, in place of `body`, with its own type (`application/octet-stream` when it has none): an upload of
   * any size that is never read into a string. Its name goes in a header the route names.
   */
  readonly file?: Blob;
  /** How an answer is read: `json` (default; an empty answer is `null`), `text`, or the untouched `response` for any status. */
  readonly as?: "json" | "text" | "response";
  /** Statuses outside 2xx that still are an answer to read (a 404 that carries a result fragment, say). */
  readonly accept?: readonly number[];
  /** The one-time key. Give the same key when the same intent is sent again; without one every request gets a new key. */
  readonly key?: string;
  /** Extra request headers. They cannot add or replace the control token, the one-time key or the content type. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  /** Allow the browser to finish a small request while the document closes. Authority is still checked by the Host. */
  readonly keepalive?: boolean;
  /** The view's lifetime: leaving the page cancels the request, and an answer that arrives after that is dropped. */
  readonly scope?: UiRequestScope;
  /** Shown when the answer carries no explanation of its own. */
  readonly fallback?: string;
}

/** A POST to a declared NDJSON route. Progress is a preview; only its final result confirms completion. */
export interface UiStreamRequestInit extends Omit<UiRequestInit, "method" | "as" | "accept"> {
  readonly onProgress?: (event: import("./actions.js").ActionProgressEvent) => void;
}

/**
 * A failed request: a plain `Error` carrying these fields, never a subclass of `Error`. The server's `code` is kept as it
 * is. The ones the browser decides itself start with `ui_host.`: `cross_origin` (the address is not this page's origin; no
 * request was made), `unreachable` (a read got no answer), `outcome_unknown` (a write got no answer, so it may or may not
 * have been done), `invalid_response` (a success answer that is not JSON) and `uncoded` (an error answer without a code).
 */
export interface UiRequestFailure extends Error {
  readonly code: string;
  /** The HTTP status; 0 when there was no answer. */
  readonly status: number;
  /** The `call_id` of the error body, which the Host writes only when the call can be looked up in the diagnostics. */
  readonly callId: string | null;
  /** The parsed JSON of the answer; the text when it is not JSON; `null` when there is no body. */
  readonly body: unknown;
  /**
   * The next step the failure offers (the error body's `recovery`). The browser names its own: `retry` for a read that got no answer,
   * `check_result` for a write that got none. `null` when there is none: the page offers no step it was not given.
   */
  readonly recovery: ActionRecovery | null;
}

/** The request half: what `createUiRequest` returns. */
export interface UiRequestCall {
  /** Wait for this page's current writes without resubmitting them. Reject on the first failure. */
  waitForWrites(): Promise<void>;
  <T = unknown>(url: string, init?: UiRequestInit): Promise<T>;
  /** Uses the same origin/control headers and refuses an incomplete or malformed stream. */
  stream<T = unknown>(url: string, init?: UiStreamRequestInit): Promise<T>;
  /** The headers of a change (control token, one-time key, JSON type), for callers that build their own request. */
  headers(key?: string): Record<string, string>;
  /** This page's control token, read from the page; for authenticating a socket. */
  token(): string;
}

/** Where a failure is written: an element-like target (this package has no DOM types). */
export interface UiFailureTarget {
  textContent: string | null;
  append(node: unknown): void;
}

/**
 * A toast: the Workbench's `.toast` element. `is-visible` shows it and `is-error` colours it; while a diagnostic ID is on
 * it, it takes the pointer (the stylesheet's `pointer-events: none` would make the button unreachable).
 */
export interface UiToastTarget extends UiFailureTarget {
  readonly classList: { add(name: string): void; remove(name: string): void };
  readonly style: { pointerEvents: string };
  addEventListener(type: string, listener: () => void): void;
}

/** Structured options for `UiPluginClientHost.showToast` (Decision 60 / UXP-02). */
export interface UiShowToastOptions {
  readonly tone?: "default" | "success" | "warning" | "error";
  readonly duration?: "short" | "normal" | "long" | number;
  /**
   * Puts 「撤销」 on the toast, run when the person presses it (Decision 60: a deletion is undone from the toast, not confirmed first).
   * A page in a frame keeps the function on its side; the frame hands the press back to it.
   */
  readonly undo?: () => void;
}

export interface UiToastOptions {
  /** How long a toast without a diagnostic ID or a step stays, in milliseconds. One with either stays about eight seconds. */
  readonly ms?: number;
  /** The steps this page carries out itself (`UiFailureSteps`). */
  readonly steps?: UiFailureSteps;
}

/**
 * The next steps a page carries out itself for a failure it shows. A step is offered only when the failure names it (`recovery`)
 * and the page gives it here, so nothing is offered the failure did not say is safe; only `read_again` needs no naming. The model settings (`open_model_settings`)
 * and the service connections (`reconnect`) are the platform's: the view links to them by itself.
 */
export interface UiFailureSteps {
  /** Run the same request again: the failure said nothing it was to do was done. The page sends what the person had, unchanged. */
  readonly retry?: () => void;
  /** Read it again. Reading changes nothing, so it is offered as 「重试」 also when the failure names no step; one that names another shows that alone. */
  readonly read_again?: () => void;
  /** Save the answer that is kept, without asking the model again. */
  readonly retry_save?: () => void;
  /** Look at the result before doing anything again: whether the write was done is not known. */
  readonly check_result?: () => void;
  /** Go back to what is sent (the materials) to make it smaller. */
  readonly adjust_materials?: () => void;
}

/** The display half: what `createUiFailureView` returns. */
export interface UiFailureView {
  /** What to show for a failure: a request failure's message, a page's own `Error`'s message, otherwise the fallback. */
  text(error: unknown, fallback?: string): string;
  /**
   * Writes the text into `target`, with a "diagnostic ID" button that copies the whole ID when the failure has one, and the next
   * step the failure names: a link to the model settings or the service connections, or one of the page's own `steps`.
   */
  show(target: UiFailureTarget, error: unknown, fallback?: string, steps?: UiFailureSteps): void;
  /** `show` as an error toast: held while pointed at or focused when it carries an ID, otherwise gone after `ms`. */
  toast(target: UiToastTarget, error: unknown, fallback?: string, options?: UiToastOptions): void;
}

/** The shared request helper installed once per page. */
export type UiRequest = UiRequestCall & UiFailureView;

export type ReceiptWords = {
  FACT: Record<AgentTurnSteer["state"], string>; QUESTION: Record<AgentInputQuestion["state"], string>;
  STEP: Record<AgentStepState, string>;
};
