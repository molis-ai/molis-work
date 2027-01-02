import type { ComposerMaterial, ComposerPickItem } from "@molis-ai/molis-work-contracts/platform/composer";
import type { ComposerAttachmentState, ComposerCommonOptions, ComposerDelivery, ComposerExcerpt, ComposerFileFact, ComposerHeldMessage, ComposerMentionPick, ComposerSubmission } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { ActionRecovery, ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * One input (specs/unified-input-voice/spec.md §10.3, O2): a framed page's AI composer is not drawn in the page. The page's
 * `window.molisComposer(root, { kind: "ai", … })` registers it as a receiver of the bar's one input instead; while that page is in
 * front, the bar mounts the platform's composer on it. What crosses the frame is plain data:
 *
 * - Up, the page's state as it stands (`ComposerSnapshot`): its words, who the next send goes to, deliveries, pause, the controls
 *   and commands without their functions, what is missing, running and held. The page's own text box stays in its document,
 *   hidden, as a copy of the bar's text, so a page that writes into it (a prefill, a receipt clearing it) keeps working.
 * - Down, only what the person did in the bar: a control changed, a command or button chosen, stop or pause, a send, a `@` query
 *   and the row of its answer chosen (`mention-take`), a file to read, a passage let go over the box for the page to keep (`excerpt`), and the draft's read and writes (with its displaced messages') through the page's own adapter.
 *   The page never reads another receiver's text or strip, and a pick reaches it only as the `MaterialRef` the person put on its strip.
 *   Up, a `@` answer crosses as its rows' words only; the pick a row's `take` gives is checked here (`assertMaterialRef`) before the
 *   bar puts it on the strip.
 */

/** One row of the page's `@` answer as it crosses: its words; choosing it comes back as `mention-take`, by the answer's `list` and its `index`. */
export interface BridgedMention { title: string; hint?: string }

export type BridgedControl =
  | { kind: "select"; id: string; label: string; options: { value: string; label: string; disabled?: boolean }[]; value: string; disabled?: boolean }
  | { kind: "toggle"; id: string; label: string; icon?: import("@molis-ai/molis-work-plugin-sdk/ui").PluginIconName; on: boolean; disabled?: boolean }
  | { kind: "button"; id: string; label: string; icon?: import("@molis-ai/molis-work-plugin-sdk/ui").PluginIconName; title?: string; disabled?: boolean };
export interface BridgedCommand { slash: string; label: string; hint?: string; keywords?: string[]; icon?: string; add?: false; group?: string; warning?: string }

export interface ComposerSnapshot {
  entry: string;
  /** The page's words for its composer; the bar fills any it left out with its own, and the composer escapes every one it draws. */
  labels: Partial<import("@molis-ai/molis-work-plugin-sdk/ui").MwComposerAiLabels>;
  placeholder: string;
  /** Who the next send goes to, what it is, and the page's other receivers 「发给」 lists (ids are the page's own). */
  receiver: { label: string; icon?: string; detail?: string; others?: { id: string; label: string; detail?: string }[] } | null;
  delivery: ComposerDelivery | null;
  pause: { label: string; title: string; busy?: boolean } | null;
  stop: boolean;
  controls: BridgedControl[];
  commands: BridgedCommand[];
  /** How the `/` menu groups them, and its closing line. */
  commandMenu: { groups: { label: string; empty?: string }[]; note?: string } | null;
  /** The command chip, without its function: its × comes back as `composer-act` `chip`. */
  chip: { name: string; source: string; remove: { label: string }; prompt?: { label: string; text: string } } | null;
  /** What the person could say, sent with one press as if they had written it. */
  suggestions: string[];
  mentions: boolean;
  newDraftOnSend?: ComposerCommonOptions["newDraftOnSend"];
  attachments: { accept?: string; release?: boolean; pictures?: { label: string; open: string; close: string } } | null;
  sources: boolean;
  /** The page keeps passages let go over the box (`excerpts`). */
  excerpts: boolean;
  /** The page's own object; its owner is always the frame's plugin, whatever the page says. */
  near: ActionSubject | null;
  required: string | { text: string; label: string } | null;
  /** The page's line above the box, without its function: its button is pressed with `composer-act` `notice`. */
  notice: { text: string; tone: "readonly" | "info"; icon?: string; action: { label: string } | null; also?: { label: string } | null } | null;
  submitKeys: boolean;
  /** false has no draft, true uses composer ordering, owner orders its own writes. */
  draft: boolean | "owner";
  /** The draft's owner keeps displaced messages (`ComposerDraftAdapter.held`). */
  held?: true;
  running: boolean;
  hold: string | null;
}

/** An outcome as it crosses: `unknown` names the page's check by a number the parent asks with. */
export type BridgedOutcome =
  | { state: "sent"; receipt?: unknown }
  | { state: "failed"; message: string; feedback?: "page"; unreadable?: { index: number; reason: string }[]; recovery?: ActionRecovery; call_id?: string }
  | { state: "unknown"; check: number };

export type ComposerCalls = {
  "draft-read": [undefined, string];
  "draft-write": [string, undefined];
  "draft-sent": [undefined, undefined];
  "held-read": [undefined, readonly ComposerHeldMessage[]];
  "held-keep": [ComposerHeldMessage, undefined];
  "held-drop": [string, undefined];
  submit: [ComposerSubmission, BridgedOutcome];
  check: [number, "sent" | "not-sent" | "unknown"];
  stop: [undefined, undefined];
  pause: [undefined, undefined];
  mentions: [string, { list: number; rows: BridgedMention[] }];
  "mention-take": [{ list: number; index: number }, ComposerMentionPick];
  upload: [File, ComposerAttachmentState];
  excerpt: [ComposerExcerpt, ComposerPickItem];
};
export type ComposerOp = keyof ComposerCalls;

export interface ComposerSourcePickItem {
  readonly title: string;
  readonly from: string;
  readonly material: ComposerMaterial;
}
export type ComposerSourcePickerUp =
  | {
      type: "composer-picker-open";
      call: number;
      mode: "sources" | "mention";
      layer: "ai" | "plain";
      query?: string;
      near?: { readonly kind: string; readonly id: string } | null;
      anchor?: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
      labels?: { readonly searching?: string; readonly nothing?: string; readonly unavailable?: string; readonly title?: string };
      credential?: string;
    }
  | { type: "composer-picker-close"; call: number };
export type ComposerSourcePickerDown =
  | { type: "composer-picker-done"; call: number; picked: ComposerSourcePickItem | null };

export type ComposerUp =
  | ComposerSourcePickerUp
  | { type: "composer-ready"; id: number; call: number }
  | { type: "composer-state"; id: number; snapshot: ComposerSnapshot }
  | { type: "composer-text"; id: number; text: string }
  | { type: "composer-focus"; id: number }
  | { type: "composer-insert"; id: number; text: string }
  | { type: "composer-attach"; id: number; files: File[]; replacing?: ComposerFileFact[] }
  /** The page pressed its own send (a way back from settings finishing the send the person began): the bar's send, if it is front. */
  | { type: "composer-send"; id: number }
  /** The page's own read settled an in-doubt send: ask the bar to run the draft's check now. */
  | { type: "composer-check"; id: number }
  /** The target's late receipt for one earlier submit call; grants no send or access to another selection. */
  | { type: "composer-acknowledge"; id: number; call: number }
  /** `keep`: the page switched away from a draft-backed mount; drop the bar receiver without discarding the retained draft slot. */
  | { type: "composer-destroy"; id: number; keep?: true }
  | { type: "composer-answer"; id: number; call: number; value?: unknown; error?: string };
export type ComposerDown =
  | ComposerSourcePickerDown
  | { type: "composer-ready"; id: number; call: number; ready: boolean }
  | { type: "composer-call"; id: number; call: number; op: ComposerOp; arg?: unknown }
  | { type: "composer-abort"; id: number; call: number }
  /** A control changed, a command chosen, (`receiver`) another of the page's receivers picked in 「发给」 by the id the page gave, (`notice`) the button of the line above the box, or (`chip`) the command chip's ×. */
  | { type: "composer-act"; id: number; act: "control" | "command" | "receiver" | "notice" | "required" | "chip" | "release"; key: string; value?: string }
  | { type: "composer-text"; id: number; text: string }
  | { type: "composer-materials"; id: number; materials: ComposerMaterial[]; files?: ComposerFileFact[] }
  /** How wide and where the bar's input stands, so the page's conversation column aligns with it (`--mw-bar-column` / `--mw-bar-left`), and how far it has grown over the page's foot, so what stands there is lifted clear (`--mw-bar-over`). */
  | { type: "composer-column"; id: number; width: number; left?: number; over?: number };

/** A receiver the bar can take: the framed page in front, as the bar's registry (`molisBarReceivers`) lists it. */
export interface BarReceiver {
  /** Changes when the page mounts again or its shape changes (stop, `@`, files appear): the bar mounts anew. */
  readonly key: string;
  /** The workspace object tab persists across frame remounts and application restarts. */
  itemTabId(): string | null;
  readonly root: HTMLElement;
  readonly placeholder: string;
  visible(): boolean;
  readonly options: import("@molis-ai/molis-work-plugin-sdk/page-globals").ComposerOptions;
  /**
   * The input mounted on it now, for what the person lets go over the box (`contextual/carry.ts`); null while it is not in front. `alive`
   * tells afterwards whether the draft it was mounted for is still there. Absent: the page takes nothing that way.
   */
  box?(): { readonly handle: import("@molis-ai/molis-work-plugin-sdk/page-globals").ComposerHandle; alive(): boolean } | null;
  /** The bar mounted the composer on it (with the text box it uses), or let it go (null). */
  bind(handle: null): void;
  bind(handle: import("@molis-ai/molis-work-plugin-sdk/page-globals").ComposerHandle, field: HTMLTextAreaElement, retitle: () => void, selected: () => boolean): void;
}
