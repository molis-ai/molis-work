import type { PageRefreshScope } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { DirectoryViewToolbarAction } from "@molis-ai/molis-work-ui-host";
import type { InvalidateTarget, RefreshTrigger } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { PlacedObject, PlacementDescription } from "@molis-ai/molis-work-contracts/services/placement";
import type { SkillPickConsumer } from "@molis-ai/molis-work-contracts/services/skills";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { UiRequest, UiRequestFailure, UiClientScope, UiClientTranslate, UiPluginClientHost, UiPageView, UiPageReviewQuery, UiPageReviewOutcome, UiPageMessage, UiPageTerminal, UiTerminalCommand, UiTerminalEvent, UiPageInstructionSettings, UiShowToastOptions, UiSerializedFrameAsset, UiFrameBlockTarget, UiProjectReviewResponse } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ContextUp, ContextDown } from "./navigation.js";
import type { PresentationMessage } from "./messaging.js";
import type { UiFrameBlock, OpenRecordRequest, UiClientMount, UiViewSelection, UiConnectionSlotChoice, UiFrameAssetReference } from "@molis-ai/molis-work-contracts/platform/ui";
import type { frameAssets } from "./frame-assets.js";
import type { AppearanceProjection } from "../appearance-view.js";
import type { FrameLanguage } from "./appearance.js";
import type { ComposerDown, ComposerUp } from "./composer-bridge.js";
import type { VoiceDown, VoiceUp } from "./voice.js";
import type { OpenRecordAsk } from "./view.js";

export type Translate = UiClientTranslate;
export interface FrameScope extends UiClientScope {
  listen(target: EventTarget, name: string, callback: EventListener): () => void;
  observe(observer: MutationObserver, target: Node, options: MutationObserverInit): MutationObserver;
}
export interface FrameSurfaceBridge {
  /** Global property name exposed inside the child frame (only installed when declared by the host). */
  readonly globalName?: string;
  /** Allowlisted RPC handlers exposed on `globalThis[globalName]`, run only in the parent. */
  readonly methods?: Readonly<Record<string, (...args: unknown[]) => unknown | Promise<unknown>>>;
  /** Parent `window` CustomEvent names relayed to the child frame `window` once ready. */
  readonly events?: readonly string[];
}
export interface FrameSurfaceBridgeConfig {
  readonly globalName?: string;
  readonly methods?: readonly string[];
  readonly events?: readonly string[];
}
export interface FrameHost {
  root?: HTMLElement;
  scope?: FrameScope;
  mountPluginClient(root: HTMLElement): FrameScope | null;
  /** Workbench only. The target gets its own grant and port. No source frame or plugin host crosses over. */
  mountObject?(container: HTMLElement, target: {
    plugin: string; surface: string; itemId?: string | null; view?: string; placeKey: string;
    reason: "initial" | "open" | "restore";
    record?: Omit<OpenRecordAsk, "root" | "surface">;
  }): { root: HTMLElement; ready: Promise<boolean>; setVisible(shown: boolean): void; dispose(): void };
  route?(path: string): string;
  projectId?(): string;
  projectTitle?(): string;
  page?(): unknown;
  side?: boolean;
  openBehind?(...args: unknown[]): void;
  openItem?(...args: unknown[]): void;
  openBeside?(...args: unknown[]): void;
  closeItem?(...args: unknown[]): void;
  openPlugin?(...args: unknown[]): void;
  focusPane?(paneId: string): void;
  hideDirectory?(): void;
  showToast?(message: string, failureOrOptions?: boolean | UiShowToastOptions): void;
  readRefusal?(status: number, code: unknown): string;
  status?(...args: unknown[]): void;
  openView?(root: HTMLElement, selection: UiViewSelection): void;
  positionNavigationFrom?(root: HTMLElement): (result: unknown) => boolean;
  positionChanged?(): void;
  /** Optional host-injected surface bridge (RPC methods + parent window event relay). */
  surfaceBridge?: FrameSurfaceBridge;
}
export interface FramePack { id: string; plugin_id: string; view_id?: string; bundle: string;
  /** A page served in its own document already knows its place. */
  placeKey?: string;
  /** Read-only opaque frame with no plugin JS bundle or runtime grant (e.g. project-scoped settings before a project is selected). */
  static?: boolean;
  /** Server-trusted manifest `ui.page_routes` paths for own-route navigation validation. */
  pageRoutes?: readonly string[];
  recordRow?: { selector: string; idDataset: string };
  searchRow?: { selector: string; idDataset: string };
  /** Specialized platform feature stylesheets opted into via `manifest.ui.style_features` (installed & studio plugins). */
  styleFeatures?: readonly string[];
  /** Projected view header toolbar buttons declared in `manifest.ui.views[].toolbar_actions` (S11). */
  toolbarActions?: readonly DirectoryViewToolbarAction[];
  projection?: string;
  authorization?: { page_id: string; storage_scope: string; read_actions?: readonly string[]; team_drafts?: true; realtime?: true; refresh?: PageRefreshScope;
    /** A version took the installed one's place, and something about it may still be open in this space (`versionNotice`). */
    version_notice?: true } }
export interface FrameConfig {
  settingsForm?: import("../../settings-view.js").SettingsEditor["form"];
  initial?: UiPageView["initial"];
  static?: boolean;
  /** The plugin's own actions that only read, from its Manifest: a lost answer to one is a failed read, never an unknown write. */
  readActions?: readonly string[];
  teamDrafts?: boolean;
  realtime?: boolean;
  task?: Readonly<Record<string, string>>;
  mount: UiClientMount | null;
  placeKey: string;
  appearance?: AppearanceProjection;
  text: FrameLanguage;
  searchRow?: FramePack["searchRow"];
  recordRow?: FramePack["recordRow"];
  itemTab: { tabId: string; itemId: string } | null;
  surface: string;
  pluginId: string;
  nativeFiles: boolean;
  /** Object kind → the one surface that opens it, from what the plugins declare; a kind that is not unique is left out. */
  subjectSurfaces: Readonly<Record<string, string>>;
  /** Surface id → localized display title, from the shell's plugin catalog. */
  pluginTitles: Readonly<Record<string, string>>;
  shortcuts: string[];
  search?: string;
  /** The page is in a workbench pane under the bar: its AI composer is a receiver of the bar's one input (composer-bridge.ts). */
  bar: boolean;
  /** True when the enclosing shell offers the right-side help tab ("在右栏继续看"). */
  sideHelp?: boolean;
  /** A code package's `client.mjs`: imported as an ES module, its default export mounts the page (instead of the bundle's factory). */
  module?: string;
  /** Per-frame bootstrap secret closed over inside `startChild` before plugin scripts load (BLIND-22, C-05/C-08). */
  interactionClaimSecret?: string;
  /** Optional serializable capability descriptor for a host-injected surface bridge. */
  bridge?: FrameSurfaceBridgeConfig;
  origin: string; bundle: string; projectId: string; projectTitle: string; routePrefix: string; side: boolean; ownPathname?: string; ownHash?: string; page: unknown;
  storage: Record<"localStorage" | "sessionStorage", Record<string, string>>;
}
export interface FrameFetch {
  type: "fetch"; id: number; url: string; method: string; headers: [string, string][]; body: ArrayBuffer | null;
  /** For a request the page says a press was for (`PAGE_PRESS_HEADER`): the shell checks it and says so to the Host itself. */
  credential?: string;
}
export type FrameRequest = FrameFetch | { type: "abort" | "pull"; id: number };
export type FrameAnswer = { type: "response"; id: number; status: number; statusText: string; headers: [string, string][] }
  | { type: "chunk"; id: number; bytes: ArrayBuffer } | { type: "end"; id: number } | { type: "fetch-error"; id: number; message: string };
/**
 * A box the page reports for an empty element of its own, in its frame's CSS pixels; `null` while it cannot be shown. `room`: the
 * tallest the element could be and still be scrolled wholly into view in the page (its window and every clipping box above it).
 * A framed slot outside the viewport reports `inView: false` so it can still reserve its height.
 */
export type FrameBox = { x: number; y: number; width: number; height: number; room?: number; inView?: boolean };
export type SurfaceSlotUp = { type: "surface-slot-open"; id: number; slot_id: string; subjects: unknown }
  | { type: "surface-slot-layout"; id: number; box: FrameBox | null } | { type: "surface-slot-close"; id: number };
export type SurfaceSlotDown = { type: "surface-slot-ready"; id: number; error?: "unavailable" }
  | { type: "surface-slot-size"; id: number; height: number };
/**
 * The connection card on a place the page keeps for it (connection-need.ts, specs/assistant-service-connections/spec.md §13.5).
 * Up: a target, a place and closing; nothing that names an account, a service or words. Down: the element's height (two steps by
 * width, one line once folded, or 0 when too narrow), the service's name for the element's spoken note, a request to scroll the
 * element into view, and the outcome: an account's display name, a cancel, or the one fixed error.
 */
/** The platform's network menu on a place the page keeps beside a conversation (agent-network.ts, 115-2). */
export type AgentNetworkUp = { type: "agent-network-show"; id: number; session: import("@molis-ai/molis-work-contracts/services/agent-host").AgentSessionRef | null }
  | { type: "agent-network-layout"; id: number; box: FrameBox | null } | { type: "agent-network-close"; id: number };
export type AgentNetworkDown = { type: "agent-network-size"; id: number; width: number; height: number };
/** What the platform kept in the person's memory, on a place the page keeps under its latest answer (memory-kept.ts, 116-4). */
export type MemoryKeptUp = { type: "memory-kept-show"; id: number; about: import("@molis-ai/molis-work-contracts/platform/ui").UiKeptMemoryAbout | import("@molis-ai/molis-work-contracts/platform/ui").UiLookedMemoryAbout | import("@molis-ai/molis-work-contracts/platform/ui").UiNamedMemoryAbout }
  | { type: "memory-kept-layout"; id: number; box: (FrameBox & { clip?: { left: number; top: number; right: number; bottom: number } }) | null } | { type: "memory-kept-close"; id: number };
export type MemoryKeptDown = { type: "memory-kept-size"; id: number; height: number; /** The person has just opened it: all of it is brought into view. */ opened?: true };
export type ConnectionNeedUp = { type: "connection-need-open"; id: number; target: unknown }
  | { type: "connection-need-layout"; id: number; box: FrameBox | null } | { type: "connection-need-close"; id: number };
export type ConnectionNeedDown = { type: "connection-need-size"; id: number; height: number }
  | { type: "connection-need-shown"; id: number; service: string }
  | { type: "connection-need-reveal"; id: number }
  | { type: "connection-need-done"; id: number; outcome?: import("@molis-ai/molis-work-contracts/platform/ui").UiConnectionNeedOutcome; error?: string };
/**
 * The letter card on a place the page keeps for it (letter.ts, S-plugin-letter-card). Up: the words of a letter, a place and closing; nothing
 * that names a mailbox or presses a button. Down: the element's height, the place's name for a screen reader, what the person has written, and the outcome once it was sent.
 */
export type LetterUp = { type: "letter-open"; id: number; draft: unknown } | { type: "letter-update"; id: number; draft: unknown }
  | { type: "letter-layout"; id: number; box: FrameBox | null } | { type: "letter-close"; id: number };
export type LetterDown = { type: "letter-size"; id: number; height: number } | { type: "letter-shown"; id: number; label: string } | { type: "letter-reveal"; id: number } | { type: "letter-sending"; id: number; on: boolean }
  | { type: "letter-edit"; id: number; draft: import("@molis-ai/molis-work-contracts/platform/ui").UiLetterDraft; written: boolean }
  | { type: "letter-done"; id: number; outcome?: import("@molis-ai/molis-work-contracts/platform/ui").UiLetterOutcome; error?: string };
/**
 * The send card on a place the page keeps for it (send-card.ts, S-plugin-send-card). Up: which pending send, a place and closing; no word of what is
 * sent. Down: the element's height, the place's name for a screen reader, a request to scroll it into view, and whether the person decided; nothing of what they read or typed.
 */
export type SendCardUp = { type: "send-card-open"; id: number; target: unknown; grants?: true; drops?: true } | { type: "send-card-layout"; id: number; box: FrameBox | null } | { type: "send-card-close"; id: number };
export type SendCardDown = { type: "send-card-size"; id: number; height: number } | { type: "send-card-shown"; id: number; label: string } | { type: "send-card-reveal"; id: number }
  | { type: "send-card-done"; id: number; outcome?: import("@molis-ai/molis-work-contracts/platform/ui").UiSendCardOutcome; error?: string };
/** The checks card on a place the page keeps for it (checks-card.ts, S-42). Up: which round it is about, a place and closing. Down: its height, the place's name for a screen reader and what the person decided; never a command, a check or a result. */
export type ChecksCardUp = { type: "checks-card-open"; id: number; target: unknown } | { type: "checks-card-layout"; id: number; box: FrameBox | null } | { type: "checks-card-close"; id: number };
export type ChecksCardDown = { type: "checks-card-size"; id: number; height: number } | { type: "checks-card-shown"; id: number; label: string } | { type: "checks-card-reveal"; id: number }
  | { type: "checks-card-done"; id: number; outcome?: import("@molis-ai/molis-work-contracts/platform/ui").UiChecksCardOutcome; error?: string };
/** The card about the page or the computer of a round, on a place the page keeps for it (surface-card.ts, 115-4). Up: which round, a place and closing. Down: its height, the place's name for a screen reader and what came of it; not what the person had to turn on. */
export type SurfaceCardUp = { type: "surface-card-open"; id: number; target: unknown } | { type: "surface-card-layout"; id: number; box: FrameBox | null } | { type: "surface-card-close"; id: number };
export type SurfaceCardDown = { type: "surface-card-size"; id: number; height: number } | { type: "surface-card-shown"; id: number; label: string } | { type: "surface-card-reveal"; id: number }
  | { type: "surface-card-done"; id: number; outcome?: import("@molis-ai/molis-work-contracts/platform/ui").UiSurfaceCardOutcome; error?: string };
/**
 * The install sheet on a place the page keeps for it (package-install.ts, specs/plugin-builder-upgrade/spec.md §7.0). Up: the
 * package as the page holds it, a place and closing. Down: the element's height (what the package asks adds up to, or 0 when too
 * narrow), that the sheet is shown, a request to scroll the element into view, and the outcome: the installed plugin and version, that
 * the person put it off, a refusal's code, or the one fixed error. Never a permission the person chose, or a key.
 */
export type PackageInstallUp = { type: "package-install-open"; id: number; target: unknown }
  | { type: "package-install-layout"; id: number; box: FrameBox | null } | { type: "package-install-close"; id: number };
export type PackageInstallDown = { type: "package-install-size"; id: number; height: number } | { type: "package-install-shown"; id: number }
  | { type: "package-install-reveal"; id: number }
  | { type: "package-install-done"; id: number; outcome?: import("@molis-ai/molis-work-contracts/platform/ui").UiPackageInstallOutcome; error?: string };
/**
 * A page's return trip (returns.ts, specs/draft-and-return §2.4). Up: the need and the carry only, an abort, and the one claim of a
 * later mount; nothing that names where the page is. Down: the outcome (or none), or the one fixed refusal.
 */
export type ReturnUp = { type: "return-go"; id: number; need: unknown; carry?: unknown } | { type: "return-arrived"; id: number } | { type: "return-abort"; id: number };
export type ReturnDown = { type: "return-result"; id: number; outcome?: import("@molis-ai/molis-work-contracts/platform/ui").UiReturnOutcome | null; error?: string };
export type PlacementMaterialSpec = {
  id: number;
  kind: string;
  objectId: string;
  targetKind: string;
  targetId: string;
  bindingId?: string;
  digest?: string;
  reviewAction?: string;
  reviewDraft?: string;
};
export type PlacementSnapshotSpec = { id: number; snapshot: string };
export type PlacementMaterialAction = { name: "open" | "remove" | "source-review"; label: string };
export type PlacementUp =
  | { type: "placement-slots"; slots: Array<{ id: number; target: boolean; saved: boolean; box: {x: number; y: number; width: number; height: number} | null }> }
  | { type: "placement-open"; id: number; part?: string; credential?: string }
  | { type: "placement-materials-sync"; materials: PlacementMaterialSpec[]; snapshots: PlacementSnapshotSpec[] }
  | { type: "placement-material-act"; act: "add"; targetKind: string; targetId: string; credential?: string }
  | { type: "placement-material-act"; act: "create"; station: string; title: string; targetKind?: string; targetId?: string; credential?: string }
  | { type: "placement-material-act"; act: "open" | "remove" | "source-review"; id: number; credential?: string };
export type PlacementDown =
  | { type: "placement-label"; id: number; html: string }
  | { type: "placement-material-update"; id: number; kind: "material" | "snapshot"; stateHtml?: string; gone: boolean; filled: boolean; removed?: boolean; digest?: string; pendingReview?: boolean; actions?: PlacementMaterialAction[] }
  | { type: "placement-material-created"; targetKind: string; targetId: string; kind: string; id: string; title: string };

export type FrameUp =
  | { type: "page-column-ready"; id: number }
  | VoiceUp
  | { type: "refresh-subscribe"; active: boolean } | { type: "invalidate"; target?: InvalidateTarget }
  | { type: "task-open"; id: number; input: Readonly<Record<string, string>> }
  | { type: "task-close" }
  /** The page ended a reading it handed the side panel (its `origin.signal` aborted): the panel drops what it shows of it. */
  | { type: "side-reading-end"; reading: number }
  | { type: "frame-asset-layout"; handle: string; slots: Array<{ reference: UiFrameAssetReference; box: { x: number; y: number; width: number; height: number } | null }> }
  | { type: "connection-slot-cancel"; id: number }
  | { type: "view-open"; selection: UiViewSelection }
  | { type: "automation-suggestions" }
  | { type: "connection-slot"; id: number; slot_id: string; record_key: string; mode: "read" | "choose"; box?: { x: number; y: number; width: number; height: number } }
  | { type: "on-closing"; action: Parameters<UiPageView["onClosing"]>[0] }
  | PlacementUp
  | { type: "open-behind"; itemId: string; title: string }
  | AgentNetworkUp
  | MemoryKeptUp
  /** `nonce` counts this slot's shows; the Host answers `review-shown` with the nonce of the query it actually showed (BL-1016). */
  | { type: "review-show"; id: number; nonce: number; query: UiPageReviewQuery }
  | { type: "review-layout"; id: number; box: {x: number; y: number; width: number; height: number} | null }
  | { type: "review-close"; id: number }
  | { type: "workspace"; id: number; operation: "add" | "set_read_write" | "read_instructions"; value: string; credential?: string }
  | { type: "embed-open"; id: number; target: import("@molis-ai/molis-work-contracts/platform/ui").UiEmbedTarget }
  | { type: "embed-layout"; id: number; box: {x: number; y: number; width: number; height: number} | null }
  | { type: "embed-close"; id: number }
  | { type: "embed-mark"; id: number; mark: number; way: import("@molis-ai/molis-work-contracts/platform/ui").UiEmbedMarkWay; credential?: string }
  | { type: "embed-mark-end"; id: number; mark: number }
  | { type: "open-record-result"; id: number; shown: boolean }
  | { type: "locate-text-result"; id: number; found: boolean }
  | ConnectionNeedUp | LetterUp | SendCardUp | ChecksCardUp | SurfaceCardUp | PackageInstallUp | ReturnUp | ComposerUp | SurfaceSlotUp
  | FrameRequest | ContextUp | PresentationMessage | { type: "ready" } | { type: "failed"; message: string }
  | { type: "interaction"; at?: number } | { type: "interaction-claim"; secret: string; claimId?: string } | { type: "modal"; open: boolean } | { type: "read-page-data"; id: number; object?: { id: string; surface: string }; input?: Readonly<Record<string, string>> }
  | { type: "page-data-cancel"; id: number }
  | { type: "context-receipt-shown"; intake_id: string; id: string }
  | { type: "context-intake"; receipt?: "create" | "open"; intake_id: string; id: string; title: string; text: string; credential?: string }
  | { type: "context-new"; id: number; intake_id: string; text: string; rect: { left: number; top: number; bottom: number }; credential?: string }
  | { type: "copy"; id: number; text: string; credential?: string }
  | { type: "announce"; text: string; urgent?: boolean }
  | { type: "draft"; room?: true; id: number; key: string; value?: string | null; expected?: string | null; typedBase?: string; typedJson?: true; typedFields?: {name:string; base:string}[] }
  | { type: "draft-flushed"; id: number; error?: string; edited?: boolean }
  | { type: "shortcut"; keys: string } | { type: "close-side" }
  | { type: "native-files"; id: number; operation: "copy" | "drag" | "open"; paths: readonly string[]; itemIds?: readonly string[]; credential?: string }
  | { type: "material-paste"; id: number }
  | { type: "native-file-pick"; id: number; query: string; credential?: string }
  | { type: "skill-pick"; reply: string; consumer: SkillPickConsumer; picks: import("@molis-ai/molis-work-contracts/services/skills").SkillPick[]; index: number | null; box: { x: number; y: number; width: number; height: number }; credential?: string }
  | { type: "knowledge-pick"; request_id: string; selected: Array<{ ref: MaterialRef; title: string }>; max?: number; credential?: string }
  | { type: "terminal"; id: number; command: UiTerminalCommand }
  | { type: "download"; id: number; files: readonly { filename: string; mime: string; bytes: ArrayBuffer }[]; credential?: string }
  | { type: "print"; id: number; html: string; credential?: string }
  | { type: "page-message"; message: UiPageMessage }
  | { type: "ui"; name: "openItem" | "openBeside" | "openPlugin" | "closeItem" | "recordGone" | "recordSelected" | "setTitle" | "hideDirectory" | "showToast" | "status"; args: unknown[]; itemTabId?: string; credential?: string }
  | { type: "navigate-own"; path: string; replace?: boolean }
  | { type: "replace-own-url"; path: string; push?: boolean }
  | { type: "frame-assets-list"; id: number }
  | { type: "frame-assets-resolve"; id: number; sourceId: string; reference: UiFrameAssetReference }
  | { type: "frame-assets-drag"; id: number; value: unknown }
  | { type: "frame-assets-read-block"; id: number; target: UiFrameBlockTarget }
  | { type: "frame-assets-cancel"; id: number }
  | { type: "project-review-request"; id: number; action: { capability_id: string; provider_id: string }; request_id: string; draft: Record<string, unknown>; credential?: string }
  | { type: "project-review-decide"; id: number; reference_token: string; choice_id: string; request_key: string; credential?: string }
  | { type: "link"; url: string; download: boolean; credential?: string } | { type: "context"; value: string | null; expanded: string | null }
  | { type: "setting-submit"; key: string; value: unknown; revision: string; credential?: string }
  | { type: "bridge"; id: number; method: string; args: readonly unknown[] }
  | { type: "storage"; area: "localStorage" | "sessionStorage"; key: string; value: string | null }
  // Spatial transfer (transfer-child.ts / transfer.ts): what the page sends is a description the shell checks, never markup.
  | { type: "transfer-send"; snapshot: unknown; to: unknown; count?: unknown; coalesceKey?: unknown; tone?: unknown }
  | { type: "transfer-pull"; id: number; from: unknown; look: unknown; thumbnail?: ImageBitmap; to: unknown; count?: unknown }
  | { type: "transfer-source-result"; id: number; snapshot: unknown }
  | { type: "transfer-anchor-result"; id: number; box: unknown } | { type: "transfer-pressed" } | { type: "transfer-anchor-set"; anchor: string; on: boolean };
export type FrameReadError = { message: string } & Partial<Pick<UiRequestFailure, "code" | "status" | "callId" | "recovery">>;

export type FrameDown =
  | VoiceDown
  | { type: "refresh"; trigger: RefreshTrigger; target?: InvalidateTarget } | { type: "refresh-revoke" }
  | { type: "task-opened"; id: number; error?: string }
  /** What the page's 「说一句就建」 control asked for was made. */
  | { type: "context-made"; id: number }
  | { type: "context-receipts"; rows: { intake: string; source: string }[] }
  /** The person pressed 「撤销」 on a toast this page showed; `token` names the `undo` the page kept. */
  | { type: "toast-undo"; token: string }
  /** The side panel's reading this page handed it came back (返回 or closing it): the page runs the `back` it kept for it. */
  | { type: "side-reading-back"; reading: number }
  | { type: "task-input"; input: Readonly<Record<string, string>> }
  | { type: "task-return-focus"; id: number }
  | { type: "frame-asset-source"; handle: string }
  | { type: "connection-slot"; id: number; value?: UiConnectionSlotChoice | null; error?: string; need?: true }
  | PlacementDown
  | AgentNetworkDown
  | MemoryKeptDown
  | { type: "review-size"; id: number; height: number }
  | { type: "review-shown"; id: number; nonce: number; error?: string }
  | { type: "review-decided"; id: number; outcome: UiPageReviewOutcome }
  | { type: "workspace-result"; id: number; workspace?: { workspace_id: string }; instructions?: UiPageInstructionSettings; error?: string; status?: number }
  | { type: "embedded"; id: number; error?: string }
  | { type: "embed-marked"; mark: number; shown?: import("@molis-ai/molis-work-contracts/platform/ui").UiEmbedMark | null; error?: string }
  /** What became of a `download` or `print`: `done` is false when the person closed the card that asked for one more press. */
  | { type: "output-done"; id: number; done: boolean; error?: string }
  | ConnectionNeedDown | LetterDown | SendCardDown | ChecksCardDown | SurfaceCardDown | PackageInstallDown | ReturnDown | ComposerDown | SurfaceSlotDown
  | { type: "focus" } | FrameAnswer | ContextDown | { type: "state"; visible: boolean; directoryBeside: boolean; theme: Record<string, string> }
  | { type: "page-column-edge"; id: number; end: number }
  | { type: "page-column"; center: number | null; width: number; gap: number; frame: number; side?: boolean }
  | { type: "environment"; snapshot: AppearanceProjection["snapshot"]; skin_href: string | null }
  | { type: "page-data"; id: number; page?: UiPageView["initial"]; error?: FrameReadError }
  | { type: "copied"; id: number; error?: string }
  | { type: "draft-result"; id: number; value?: string | null; swapped?: boolean; error?: string }
  | { type: "draft-flush"; id: number; quitting?: boolean }
  | { type: "draft-resume" }
  | { type: "native-files-done"; id: number; error?: string }
  | { type: "material-pasted"; id: number; text: string | null }
  | { type: "native-file-picked"; id: number; file?: { name: string; bytes_base64: string }; error?: string }
  | { type: "skill-redo"; reply: string; named: Array<{ ref: import("@molis-ai/molis-work-contracts/services/agent-definitions").SkillSelection; name: string }> }
  | { type: "knowledge-picked"; request_id: string; outcome: "confirmed" | "cancelled" | "unavailable"; items: Array<{ ref: MaterialRef; title: string; hint?: string }> }
  | { type: "model-ready" }
  | { type: "own-url-changed"; pathname: string; hash: string }
  | { type: "frame-assets-result"; id: number; assets?: UiSerializedFrameAsset[]; asset?: UiSerializedFrameAsset | null; block?: UiFrameBlock; error?: string }
  | { type: "project-review-result"; id: number; result?: UiProjectReviewResponse; error?: string; text_key?: string; status?: number }
  | { type: "bridge-event"; name: string; detail: unknown }
  | { type: "setting-saved"; key: string; result: { value: unknown; revision: string; source: import("@molis-ai/molis-work-contracts/platform/settings").SettingSource } | ({ error: string } & Partial<Pick<UiRequestFailure, "callId" | "recovery">>) }
  | { type: "bridge-result"; id: number; value: unknown }
  | { type: "terminal-event"; event: UiTerminalEvent } | { type: "terminal-sent"; id: number; error?: string }
  | { type: "page-message"; message: UiPageMessage }
  /** `focus`: the shell handed this frame the focus with the selection; `focus-left`: that focus went elsewhere before it arrived. */
  | { type: "select"; detail: unknown; itemTab: FrameConfig["itemTab"]; placeKey: string; focus?: true } | { type: "focus-left" }
  | { type: "transfer-source"; id: number } | { type: "transfer-anchor"; id: number; anchor: string } | { type: "transfer-arrived"; id: number }
  | { type: "transfer-landed"; anchor: string }
  | { type: "open-record"; id: number; request: OpenRecordRequest }
  | { type: "open-record-cancel"; id: number }
  | { type: "locate-text"; id: number; text: string }
  | { type: "interaction-credential"; token: string; expiresAt: number; claimId?: string }
  | { type: "interaction-credential-clear" }
  | { type: "storage-sync"; area: "localStorage" | "sessionStorage"; key: string; newValue: string | null }
  /** A `context` or `storage` message the page sent was not taken (P1-10); `code` is prefixed `workbench.`. A storage refusal carries the value actually kept. */
  | { type: "frame-refused"; of: "context"; code: string; message: string }
  | { type: "frame-refused"; of: "storage"; code: string; message: string; area: "localStorage" | "sessionStorage"; key: string; current: string | null }
  | { type: "toolbar-action"; id: string; event?: string; action_id?: string }
  | { type: "collapse" } | { type: "dispose" };

declare global {
  interface Window { molisPluginFrames: typeof globalThis.molisPluginFrames }
  /** The bar's receivers (bar-receivers.ts): the page in front that takes words, framed or the platform's own. */
  var molisBarReceivers: import("./bar-receivers.js").BarReceivers | undefined;
  /** Set by the bar (the one input's composer): told when the receiver in front may have changed. */
  var molisBarReceiverChanged: (() => void) | undefined;
  var molisPlacement: {
    describe(subject: PlacedObject, fresh: boolean): Promise<PlacementDescription>;
    paintBar(slot: HTMLElement): Promise<void>;
    paintTargets(root: HTMLElement): void;
    paintMaterials?(container?: ParentNode): void;
    addTargetInput?(targetId: string, targetKind: string): Promise<void>;
    /** The workbench's card over the page; `stay` keeps it until the person answers it. */
    card?(title: string, detail: unknown, actions: { label: string; primary?: boolean; run(): void }[], tone?: string, onDismiss?: () => void): HTMLElement;
    createAttached?(station: string, kind: string, attachTo: { kind: string; id: string } | null): Promise<{ kind: string; id: string; title: string; targetKind: string; targetId: string } | null>;
  } | undefined;
  var molisPageTerminal: UiPageTerminal;
  var molisWorkControlHeaders: UiRequest["headers"];
  var molisWorkbenchPluginFactories: Record<string, (host: UiPluginClientHost<HTMLElement, HTMLDialogElement, HTMLImageElement | HTMLIFrameElement>) => void>;
  /** `child` is the frame end for a document the Host connects itself (Plugin Studio's sandbox preview). */
  var molisPluginFrames: { assets: typeof frameAssets; child(port: MessagePort, config: FrameConfig): Promise<void>; mount(root: HTMLElement, host: FrameHost, pack: FramePack, options?: { scope: FrameScope }): Promise<{ frame: HTMLIFrameElement; scope: FrameScope }> };
  var molisFrameUi: () => {
    mountPluginClient(root: HTMLElement): FrameScope | null;
    interaction: typeof import("@molis-ai/molis-work-design-system").createInteractionClient;
    receipts: unknown;
    toolbar: import("../contextual/view.js").MakeToolbar;
    surfaceFocus(host: { surfaceOnly: true }): void;
  };
}
