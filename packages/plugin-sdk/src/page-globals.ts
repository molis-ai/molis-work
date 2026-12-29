/// <reference lib="dom" />
import type { ActionRecovery, ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ComposerMaterial, ComposerPickItem } from "@molis-ai/molis-work-contracts/platform/composer";
import type { UiDevicePreferences } from "@molis-ai/molis-work-contracts/platform/ui";
import type { UiTransferLook, UiTransferPoint, UiTransferTone, UiTransferVisualSnapshot } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
import type { AgentSteerMode, AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { MemorySessionTarget } from "@molis-ai/molis-work-contracts/services/memory";
import type { MwComposerAiLabels, MwComposerLabels } from "./ui/composer.js";
import type { PluginIconName } from "./ui/html.js";

/**
 * What the Workbench page puts on `window` for every plugin page, and the shapes those helpers take and give. The helpers are
 * installed by the host (design-system's page clients); this file is only their types, so a plugin's browser code can call
 * `window.molisCopy?.(…)` or take a `Reflow` without importing anything from the host. Nothing here runs.
 */

/** Media Zoom (specs/visual-ui-experience §media-affine, VUX-32): what `browser/media-zoom.ts` takes and gives, and its rules. */
export type MediaZoomState = "fit" | "zoomed";

export type MediaZoomOptions = {
  /** Called when the view goes between fitting the viewport and zoomed in, so the page's own control can say what it does next. */
  onChange?: (state: MediaZoomState) => void;
};

export type MediaZoom = {
  /** The whole image in the viewport, centred; never larger than its own pixels. Eased unless `eased` is false (opening). */
  fit(eased?: boolean): void;
  /** One image pixel to one CSS pixel, about the viewport's centre. */
  actual(): void;
  /** Fit, or zoomed in. */
  state(): MediaZoomState;
  /** Whether fitting already shows the image at its own pixels, so "actual size" would change nothing. */
  fitsAtActual(): boolean;
  /** Lets go of every listener and the observer; the image keeps its last place. */
  dispose(): void;
};

/** What a drag carries that a browser lets a page read while it is still over the page: its types, and each item's kind
 * (`file` or `string`) and MIME type. File names and contents stay hidden until the drop. */
export type DropItem = { readonly kind: string; readonly type: string };

export type DropAccepts = (types: readonly string[], items: readonly DropItem[]) => boolean;

/** Shows or hides a zone's "drop here" state; zones that share one are one place. */
export type DropMark = (on: boolean) => void;

/** Show More (specs/visual-ui-experience §assistant-information, VUX-08): what `browser/show-more.ts` takes, and its rule. */
export type ShowMoreOptions = {
  /** Names the list for the page's life: revealed once, it stays revealed when drawn again under this key. */
  key: string;
  /** The button's words, with `{n}` for how many are tucked away (「再显示 {n} 项」). */
  label: string;
  /** How many items stay in sight; 5 unless said. */
  limit?: number;
  /** Items matching this selector (a failure) are never tucked away. */
  keep?: string;
};

/**
 * Streamed text (specs/visual-ui-experience §stream-rendering, VUX-14/15): what `browser/stream-text.ts` takes and gives,
 * the one place fresh text starts, and its styles.
 */
export type StreamTextOptions = {
  /** Treat the entire string as literal text, preserving line breaks and markup characters without HTML parsing. */
  plain?: boolean;
  /** Pace and reveal new words in a live AI reply. Omit for history, restores and the final frame to settle immediately. */
  reveal?: boolean;
  /** For one wrapped reply, only reparse HTML after a sealed prefix of complete
   * blocks. `open` ends the wrapper's opening tag, `from` ends the prefix and
   * `keep` counts its direct child nodes. Offsets are UTF-16 code units.
   * Supply only when those blocks are already on screen. */
  stable?: { open: number; from: number; keep: number };
  /** Also defer the DOM patch to coalesce updates within one frame. The visual pacing of `reveal` works either way. */
  pace?: boolean;
  /**
   * A block with the same tag that changed and would otherwise be put in again whole (a code block the page has coloured and
   * given a copy button, a figure whose attributes carry its text) is offered to its owner first: `kept` is the node on the
   * page, `next` what the renderer gave now. Returning true means the owner found it only grew and brought `kept` up to `next`
   * itself, from where it ended (VUX-33: a streamed code block is coloured from its last line, not again from the top); false
   * puts `next` in as before.
   */
  grow?: (kept: Element, next: Element) => boolean;
};

export type StreamTextResult = {
  /** Top-level blocks kept as the same nodes (their selection, focus and listeners stay). */
  kept: number;
  /** Blocks put in: the tail that grew, a block rewritten, and the new ones. */
  replaced: number;
  /** Pieces of fresh text being shown arriving. */
  fresh: number;
  /** Blocks their owner brought up to date in place (`grow`), counted among neither the kept nor the replaced. */
  grown: number;
};

/** Under which answer of which conversation `window.molisMemoryNoted` stands: `since`, when the round began that the person last spoke in. */
export type MemoryNotedAbout = { session: MemorySessionTarget; since: string };

/** The words a copy button answers with; an icon-only button reads them out and shows a check or a cross. */
export type CopyLabels = { done?: string; failed?: string };
/** How `window.molisAnnounce` says its words: `urgent` interrupts, as a failure does; otherwise they wait their turn. */
export type AnnounceOptions = { urgent?: boolean };

/** A scroller's state: following its end, or detached because the person read back. */
export type FollowState = "following" | "detached";

/** What `window.molisFollow(scroller, { onChange })` returns; the same element always gets the same one. */
export type ScrollFollower = {
  readonly state: FollowState;
  pin(): void; toLatest(): void; resume(): void; restore(top: number): void; release(): void; dispose(): void;
};

/** `window.molisReflow(list, change, options)`: runs `change` (which adds, removes or redraws the list's children in place) and
 * eases the children that stayed from where they were seen to where they now are; a new child (or one that was not seen) grows
 * in, or comes in as `enter` says. */
export type Reflow = (list: Element, change: () => void, options?: { readonly enter?: Keyframe[] }) => void;

/** What a questionnaire holds, read from its controls by their `data-ix-*` hooks. */
export interface InteractionValues {
  /** `choice`: the picked option values; `other` is the free "other" text if the field has that slot. */
  /** `reference`: the picked objects, each as the caller named it (`value`) and the label it was offered with. */
  [fieldId: string]: string | string[] | { picked: string[]; other?: string } | { date: string; time: string } | InteractionPicked[];
}

export interface InteractionPicked { value: string; label: string }

export interface InteractionClientHost {
  /** The person changed something. A composition (Chinese input) reports once, when it ends. */
  onChange?(change: { field: string; part?: string; value: InteractionValues[string] }): void;
  /** A `data-ix-action` button was pressed. */
  onAction?(id: string, button: HTMLButtonElement): void;
  /** The form was submitted: its submit button, or ⌘/Ctrl+Enter. Never plain Enter in a single-line field. */
  onSubmit?(): void;
  /** The "next step" button beside a composer was pressed. */
  onStep?(index: number, button: HTMLButtonElement): void;
  /** Objects a reference field may take whose names match what the person typed; `source` is the field's own, untouched. */
  references?(source: string, query: string): Promise<{ items: Array<{ value: string; label: string; meta?: string }> }>;
}

export interface InteractionClient {
  /** True while a composition is in progress inside the card. */
  readonly composing: boolean;
  /** Every field's current value. */
  read(): InteractionValues;
  /** Write values the person is not editing: a focused control, and one in the middle of a composition, are left alone. */
  write(values: InteractionValues): void;
  /** Show per-field errors (`{ fieldId: text }`); every other field's error clears. Focuses the first when asked. */
  showErrors(errors: Record<string, string>, options?: { focus?: boolean }): void;
  focusField(fieldId: string): void;
  destroy(): void;
}

/**
 * The unified input (specs/unified-input-voice/implementation-plan.md §3.2, slice K0): what `window.molisComposer(root, options)`
 * takes and gives. The options are this one instance's own and are seen by no other plugin; a source another plugin offers in the
 * `+` menu is registered as an action (`composer_source`) instead. The keys are the platform's (`composerKey`: Enter sends or supplements,
 * Shift+Enter breaks the line, ⌘/Ctrl+Shift+Enter is for the next turn, Esc closes a menu, Tab moves focus): nothing here rebinds them,
 * and neither commands nor controls see them. ＋ is drawn only when something is behind it: `attachments`, registered sources
 * (`sources`), or `commands`. The words are `labels`, the same object the first screen (`renderComposer`) takes.
 *
 * `receiver`, `delivery`, `pause`, `controls`, `commands` and `notice` are read again on every draw: a page whose choices change gives them
 * as functions or getters and calls `refresh()` once they did, so the bar always shows the page's own state.
 */
/** Another receiver of the page's that 「发给」 lists (another session), by its own id. */
export interface ComposerReceiverChoice { id: string; label: string; detail?: string }

export type ComposerOptions = ComposerCommonOptions & (
  /** The editor layer only. */
  | { kind: "plain"; labels: MwComposerLabels }
  /** The receiver row and the delivery menu besides. */
  | { kind: "ai"; labels: MwComposerAiLabels;
      /**
       * Who it goes to now, as a tag beside ＋ (`icon`: what it is); null or absent draws none. `open` makes its name a button that opens the conversation; `reset` puts back the default receiver (the tag's ×), named `resetLabel`.
       * In the workbench's bar (one input, specs/unified-input-voice §10.4) the tag opens 「发给」 instead: `detail` says what the receiver is (「Coding 会话」),
       * `others` are the page's other receivers the person may switch to (its other sessions, at most 20), and `choose` opens the one picked by its `id`.
       */
      receiver?: () => { label: string; icon?: PluginIconName; detail?: string; others?: ComposerReceiverChoice[]; choose?: (id: string) => void; open?: () => void; reset?: () => void; resetLabel?: string } | null;
      /** Which deliveries the target takes now; without it only the default (`next-boundary`) is offered. */
      delivery?: () => ComposerDelivery;
      /** Stops the turn under way; without it no stop is drawn. */
      stop?(signal: AbortSignal): Promise<void>;
      /**
       * Pausing the turn under way, for a target that takes it (Coding): its words now (暂停, 继续, 正在暂停…), drawn beside stop while
       * a turn runs; `busy` holds it while the change is on its way. Null or absent draws none.
       */
      pause?: () => ComposerPause | null }
);

export interface ComposerCommonOptions {
  /** Keep this instance in its given root, including an AI composer in a plugin frame. Omit to use the workbench bar's normal receiver routing. */
  placement?: "local";
  /** The entry's name, unique inside the plugin ("session"). */
  entry: string;
  /**
   * A platform draft kept on this machine per conversation (project and installation come from the page), or the owner's own.
   * Absent: nothing is kept (a dialog's field that starts from what the page puts in it each time it opens).
   */
  draft?: { conversation: string } | { adapter: ComposerDraftAdapter };
  /** When the page paints a pending message immediately, let the editor start
   * a fresh draft on submit. The composer keeps the previous selection and
   * materials until a receipt. Recovering it swaps drafts without merging them. */
  newDraftOnSend?: { checking: string; restore: string; returnToDraft: string };
  /** A local editor may carry context outside its field, e.g. the page selection. While its program loads, a press
   * applies only if this value still matches at handover. Compared in this document only, never sent or persisted. */
  sendContext?(): string;
  /** A decision's reason, say, is submitted by the page's own button: the send keys then only write. */
  submitKeys?: false;
  /** Scene controls, drawn with the board's controls and folded into "more" on a narrow screen. */
  controls?: readonly ComposerControl[];
  /** This page's own `/` commands. */
  commands?: readonly ComposerCommand[];
  /**
   * How the `/` menu groups them (Coding A2): `groups` in order, each command under the one its `group` names, the page's commands with
   * none first; a group with no command says its `empty` line while nothing is typed after `/`. `note` closes the menu.
   */
  commandMenu?: ComposerCommandMenu;
  /**
   * The command the next send is made from (Coding A2), drawn as a chip at the start of the box: what is typed after it is its argument.
   * `prompt` is the whole prompt that will be sent, drawn folded under the box; `remove` takes the command off. Null draws none.
   */
  chip?: () => ComposerChip | null;
  /**
   * What the person could say here, each sent as their own words with one press: the first line inside the box, only while nothing is
   * written or attached and no turn runs (user 2026-12-14: in the box, never a row over it). Up to three short ones, about what is on the
   * page now. A send that fails leaves the words in the input. Call `refresh("lines")` when they change.
   */
  suggestions?: () => readonly string[];
  /** A named group alongside system search. Only choosing a row invokes it, with no text insertion. */
  mentionChoices?: (query: string, signal: AbortSignal) => Promise<readonly ComposerChoiceMention[]>;
  /**
   * What `@` names in this page's own text (Coding: a workspace's files and their definitions), in place of the system search: the
   * words after `@` (no space, at most 200 characters) are looked up after a pause. Choosing one waits for its `take`: its `label`
   * goes in place of the `@words` as plain text, sent exactly as written and never read back, and its reference onto the strip as a
   * `mention` (`ComposerMaterial`), which the page gets back with its send. A rejection's message, of the look-up or of `take`, is said
   * in the menu, and nothing is put in. The page's own references: no other plugin reaches them.
   */
  mentions?: (query: string, signal: AbortSignal) => Promise<readonly ComposerMention[]>;
  /**
   * Files the person brings. With `pictures` the strip is one row of previews that scrolls sideways (Coding A3): `label` names the row,
   * `open` ("打开 {name}") names a preview's button, which opens the picture in the board's dialog, and `close` names its close.
   */
  attachments?: {
    accept?: string;
    upload(file: File, signal: AbortSignal): Promise<ComposerAttachmentState>;
    /** Discard the temporary upload reference when its row is removed or delivered. Never delete a saved source. */
    release?(ref: string): void;
    pictures?: { label: string; open: string; close: string };
  };
  /**
   * Passages the person lets go over the box from elsewhere in the workbench. They are somebody else's words, so they never go into the
   * text (S-13): the page keeps one as its own object, with where it came from, and gives the reference its target reads again at send, as
   * a pick from `+` is. A rejection's message is said to the person and nothing is put in. Without this the box takes no passages.
   */
  excerpts?: { keep(excerpt: ComposerExcerpt, signal: AbortSignal): Promise<ComposerPickItem> };
  /** Something the page keeps beside the box goes with the send, so it may go without words. Call `refresh()` when it changes. A framed plugin page's input does not pass this on. */
  carries?(): boolean;
  /** Called after what the strip carries (`ComposerHandle.materials()`) or its files (`files()`) changed, for a page that names it elsewhere too. */
  onMaterials?(): void;
  /** Whether the registered sources are listed in `+`; by default when `kind` is `ai`. */
  sources?: boolean;
  /**
   * The object the page is on, handed to a source as `near` only when that source's own `subject_kinds` hold its kind: a source
   * never learns which object of another owner the page shows (S-composer-source-call). `plugin_id` narrows to the page object's owner; otherwise the mount root's owner is used. Missing ownership means no near. This hint never grants access.
   */
  near?: () => (ActionSubject & { plugin_id?: string }) | null;
  /** A string explains a refused send. A requirement with an action is shown above the input while it blocks sending. */
  required?: () => string | ComposerRequirement | null;
  /** A line above the box saying what holds for the next send (a read-only mode, say), with at most one way out; null draws none. Never stops a send: that is `required`. */
  notice?: () => ComposerNotice | null;
  /**
   * `signal` aborts when the instance is mounted again or let go. If the reply was lost but the target later proves receipt,
   * call `acknowledge`: it settles this invocation's original draft/selections only. A newer submission supersedes it,
   * even when it reuses request_id. This is a success notification, not permission to resend or an unknown-outcome check.
   */
  submit(input: ComposerSubmission, signal: AbortSignal, acknowledge: () => void): Promise<ComposerOutcome>;
}

/** A draft its owner already keeps (the Assistant per work, Coding per session); the composer keeps no second persistent copy. Reuse the adapter object for the same draft within this document to retain its selected attachments. */
export interface ComposerDraftAdapter {
  /** Set only when this adapter enqueues write and sent in call order itself. The composer then calls write synchronously
   * before submit, even during a previous save, so submit can capture that exact draft revision without waiting for storage. */
  readonly serializesWrites?: true;
  read(signal: AbortSignal): Promise<string>;
  /** Throttled as the person writes; a rejection is told in the status line and the text stays. */
  write(text: string): Promise<void>;
  /** On reconnect or confirmation of a preceding Send, retry only a still-current failed edit. Protect newer writes in other windows. */
  retryWrite?(): Promise<void> | undefined;
  /** Notify the mounted editor when this draft's own service reconnects without a browser online event. Unsubscribe on abort. */
  onReconnect?(retry: () => void, signal: AbortSignal): void;
  /** Settle a successful send when the owner already clears its persistent draft atomically. Otherwise the composer writes an empty draft. */
  sent?(): Promise<void>;
  /**
   * With `newDraftOnSend`, whole messages that newer words displaced from this draft before they were known to have been sent. The owner
   * keeps them with the draft, exactly as written; `drop` takes one out once it is sent or back in the input. Without this the page says
   * the input holds text a reload would lose. `id` is the send's `request_id` when it had one.
   */
  readonly held?: { read(): Promise<readonly ComposerHeldMessage[]>; keep(message: ComposerHeldMessage): Promise<unknown>; drop(id: string): Promise<unknown> };
}

export interface ComposerHeldMessage { readonly id: string; readonly text: string }

/** Each delivery the target may take now, or why not: a mode it does not take is shown and cannot be picked, never sent as another. */
export type ComposerDelivery = { readonly [Mode in AgentSteerMode]: { available: true } | { available: false; reason: string } };

/**
 * A select's value is one of its options; a toggle's is `"on"` or `"off"`; a button only runs. In the workbench's bar a page's controls stand
 * over the box, beside who it goes to, always in sight: so few of them, and short. `disabled` holds a control while
 * the page cannot take its change (a send on its way); an option that is `disabled` is listed but cannot be chosen, its label
 * saying why (a way of working this runtime does not offer yet).
 */
export type ComposerControl =
  | { kind: "select"; id: string; label: string; options: readonly { value: string; label: string; disabled?: boolean }[]; value: string; disabled?: boolean; change?(value: string): void }
  | { kind: "toggle"; id: string; label: string; icon?: PluginIconName; on: boolean; disabled?: boolean; change?(on: boolean): void }
  | { kind: "button"; id: string; label: string; icon?: PluginIconName; title?: string; disabled?: boolean; run(): void };

/**
 * A `/` command. `keywords` are other words that find it (an English name, a synonym). `add: false` keeps it out of ＋, whose menu
 * is for what goes with the next send: it is offered under `/` only (switching the way of working, opening a panel). `icon` leads its
 * row, as a source's does.
 */
export interface ComposerCommand { slash: string; label: string; hint?: string; keywords?: readonly string[]; icon?: PluginIconName; add?: false;
  /** The `commandMenu` group it is listed under. */
  group?: string;
  /** A short warning beside it (「读不了」); its `hint` says why. It is still listed, and choosing it still runs. */
  warning?: string;
  run(): void }

/** The `/` menu's groups and closing line (`commandMenu`). */
export interface ComposerCommandMenu { groups?: readonly { label: string; empty?: string }[]; note?: string }

/**
 * The command chip at the start of the box (`chip`): its `/name`, where it is from, how to take it off, and the prompt it makes.
 * `name` is without its slash; `source` is where it is from, in the reader's words; `remove.label` names the command (「去掉 /补测试」).
 */
export interface ComposerChip { kind?: "command" | "folder"; name: string; source: string; remove: { label: string; run(): void }; prompt?: { label: string; text: string } }

/** A named group's row beside the system search (`mentionChoices`): only choosing it runs `pick`. `label`, the plain words that go in the text in place of the `@words`; without it nothing does. */
export interface ComposerChoiceMention { title: string; hint: string; group: string; icon: PluginIconName; disabled?: boolean; label?: string; pick(): void }
/** One thing the page's own `@` names (`mentions`): its name, a line saying where it is, and how the page takes it once chosen. */
export interface ComposerMention { title: string; hint?: string; take(signal: AbortSignal): Promise<ComposerMentionPick> }
/**
 * What a chosen `@` row is (`ComposerMention.take`): the exact reference that goes onto the strip, its `title` there, and `label`, the
 * plain words that go in the text in place of the `@words` (Coding: `src/a.ts`, `src/lib/`, `currentStreak`; never with an `@`).
 */
export interface ComposerMentionPick extends ComposerPickItem { label: string }

/** A passage from another page of the workbench (`ComposerCommonOptions.excerpts`): its words exactly as they were chosen, and what they were chosen in, as that page named it. */
export interface ComposerExcerpt {
  readonly text: string;
  readonly source: ActionSubject & { readonly title?: string; readonly plugin_id?: string };
}

/** The page owns the action. The composer blocks sending and keeps the draft until the check clears. */
export interface ComposerRequirement { text: string; label: string; run(): void }

/**
 * One line above the box: what holds for the next send, with at most one way out (specs/coding-harness-optimization/batch12-design.md §2).
 * `readonly`: the next send changes nothing, and the box's outline takes the read-only colour; `info`: a plain line. The text is the
 * page's own words; the platform escapes it.
 */
export interface ComposerNotice { text: string; tone: "readonly" | "info"; icon?: PluginIconName; action?: { label: string; run(): void };
  /** A lesser second way out beside `action` (「不带图发」 beside 「换成能看图的模型」), drawn quieter after it; only with an `action`. */
  also?: { label: string; run(): void } }
/** Pause as the page has it now (`pause`): the button's name and tooltip, and what pressing it does. */
export interface ComposerPause { label: string; title: string; busy?: boolean; run(signal: AbortSignal): Promise<void> }

/**
 * What an upload ends as; while it runs the strip says it is being read. `failed` is a file that will not go (its row offers only
 * ×); an upload that rejects could not be read this time, and its row offers 重试 beside × (VUX-18).
 */
export type ComposerAttachmentState = { state: "attached"; ref: string; title: string; /** Its size and state in a few words, shown under it (「240 KB · 已存一份」). */ meta?: string; /** Plain-text excerpt shown only in the upload's source card. Never submitted. */ excerpt?: string } | { state: "failed"; reason: string };

export interface ComposerSubmission {
  text: string;
  materials: readonly ComposerMaterial[];
  /** `ai` only. */
  delivery?: AgentSteerMode;
  /** Each control's value by its id. */
  controls: Readonly<Record<string, string>>;
  /**
   * Names this send, so the target can tell a repeat of it. The mount page decides what it means: the Assistant sends it as the
   * Host's `request_id` and its unknown-outcome check looks the same id up; Coding keeps its own receipt keys (its `draft.adapter`
   * and `input-receipts` own the retry identity on the Coding server) and names only a held message by it. The composer itself reuses the id
   * only for a retry of the same words while its outcome is unknown, and drops it once the words change.
   */
  request_id: string;
}

/**
 * `unknown`: the page cannot tell yet whether it went; `check` asks the target. A failure may name the materials the target could
 * not read (by their place in `materials`): the strip says why beside each, they stay, and the next send waits until the person
 * removes them (never sent without them unasked).
 * `recovery` is the next step the failure names (`UiRequestFailure.recovery`, an `ActionError`'s): the input offers it instead of
 * another send when it is not safe or not useful to send the same again (the outcome is not known, the materials are too large) or
 * when the fix is elsewhere (the model settings, the service connections).
 * `feedback: "page"` means the calling page already shows this failure and its recovery actions. The input keeps the unsent
 * draft and materials, including unreadable rows, but does not repeat the error or offer a generic retry. Never use it for an
 * unknown outcome or a failure the page has not explained.
 */
export type ComposerOutcome =
  | { state: "sent"; receipt?: AgentSteerReceipt }
  | { state: "failed"; message: string; feedback?: "page"; unreadable?: readonly { index: number; reason: string }[]; recovery?: ActionRecovery }
  | { state: "unknown"; check(): Promise<"sent" | "not-sent" | "unknown"> };

/**
 * Something handed to a box from elsewhere in the workbench (`ComposerHandle.put`). An upload is a file and comes in through `attach`; a
 * `mention` is the page's own `@` and never comes from outside.
 */
export type ComposerReference = Extract<ComposerMaterial, { kind: "material" }> & {
  /** Where it came from, in the person's language: the row's second line. Shown only, never sent. */
  readonly from?: string;
};
/** What became of a `put`. */
export interface ComposerPut {
  /** How many went onto the strip. One already there (the same object, pin and range) is not put twice and not counted. */
  readonly added: number;
  /** Why nothing was taken, in the person's language: the page is on `hold`, or the draft this handle was mounted for is gone. Absent when it was. */
  readonly refused?: string;
  /**
   * Takes back what this call added and nothing else: what was on the strip before, and what the person typed or added since, stays.
   * While a send that carries it is under way, or its outcome is not known, this does nothing; it works again if that send comes back
   * unsent. Once sent, or taken off by hand, there is nothing left to take back.
   */
  undo(): void;
}

/** What the page can tell of a file on the strip; a `File` is one. Across a frame it is these, not the file. */
export type ComposerFileFact = Pick<File, "name" | "size" | "type" | "lastModified">;

export interface ComposerHandle {
  /** Wait for this input program to mount. A load failure rejects; another call retries. Closed or inactive mounts reject. Draft reads settle separately. */
  ready(): Promise<void>;
  setRunning(running: boolean): void; focus(): void; insert(text: string): void;
  /**
   * Draws the page's options again. By default the bar's start too (its controls and commands; a `/` menu being typed in is drawn
   * again with it); `"lines"` only the lines read on every draw — the notice, the status line and the command chip with its prompt —
   * so a menu that is open stays as it is (the chip's prompt following what is typed).
   */
  refresh(what?: "lines"): void;
  /**
   * The page cannot take words now (Coding until a session's first read is in, or while it starts a round by another button): the
   * text, ＋, the controls and send wait, and the status line says `reason`; null lets go. A send already on its way is the composer's
   * own state, not a hold.
   */
  hold(reason: string | null): void;
  /**
   * Files the page was handed elsewhere (its own side pane, say) go onto the strip as if dropped on the box, through `attachments`.
   * Rows for the files in `replacing` go first: a picture the page shrank takes the place of the one that was too large.
   */
  attach(files: readonly File[], replacing?: readonly ComposerFileFact[]): void;
  /**
   * What the person brought from elsewhere in the workbench (let go over the box, or sent to it from the keyboard) goes onto the strip
   * as if picked from `+`: a reference the target reads again when the person sends. It is never words in the text, which would make
   * somebody else's words the person's own (S-13), and nothing is sent.
   *
   * It lands in the draft this handle was mounted for, also after the box has turned to another receiver: whoever has to save something
   * first takes the handle at the drop, waits for its `ready()`, and puts when the save is done. Like a pick, it is kept with that draft
   * in this document.
   *
   * Only the workbench calls it, on the handle it mounted. It is there exactly where `sources` are offered; a framed page's own handle
   * never has it, although the box drawn for that page does. Without it the box takes no references.
   */
  put?(references: readonly ComposerReference[]): ComposerPut;
  /** Read rows in strip order; none until loaded. A framed receiver sees only its own attachments here: parent source references arrive in submit after the person sends. */
  materials(): readonly ComposerMaterial[];
  /** The files on the strip now, read or not (a row the page refused included): a note about one goes once its row is gone. */
  files(): readonly ComposerFileFact[];
  /** The page learned by itself, after a reload say, that this send (`request_id`) had landed: its held message goes. */
  landed?(id: string): void;
  destroy(): void;
}

/** Shared toast presentation options (`window.molisToast` / `host.showToast`). */
export interface MolisToastOptions {
  readonly tone?: "default" | "success" | "warning" | "error";
  readonly duration?: "short" | "normal" | "long" | number;
  readonly action?: { readonly label: string; readonly onClick: () => void };
  readonly undo?: () => void;
  readonly undoLabel?: string;
}

/** Shared button busy options (`window.molisBusy`). */
export interface MolisBusyOptions {
  readonly delayMs?: number;
}

/** Five-state autosave lifecycle (`window.molisAutosave`). */
export type AutosaveState = "idle" | "dirty" | "saving" | "saved" | "error";

export interface AutosaveOptions {
  readonly debounceMs?: number;
  readonly delayMs?: number;
  readonly savedHoldMs?: number;
  readonly statusEl?: HTMLElement | null;
  readonly labels?: Partial<Record<AutosaveState, string>>;
  readonly onStateChange?: (state: AutosaveState, error?: unknown) => void;
}

export interface AutosaveController {
  readonly state: AutosaveState;
  markDirty(): void;
  flush(): Promise<boolean>;
  retry(): Promise<boolean>;
  dispose(): void;
}

/** Optimistic toggle options (`window.molisOptimisticToggle`). */
export interface OptimisticToggleOptions {
  readonly errorMessage?: string;
  readonly onRollback?: (error: unknown) => void;
}

/** Shared motion helpers (`window.molisCraft`, presentation only). */
export interface MolisCraft {
  celebrate(mark: Element): void;
  land(node: Element | null, variant?: "field"): void;
  turn(node: Element | null, back?: boolean): void;
  ask(node: Element | null): void;
  carry<T = unknown>(from: Element | null, change: () => T): T | void;
  /**
   * Something went from one place to another in this document: `from` (the element, or what it looks like and where) lifts,
   * arcs into a small token and `to` catches it. `from: null` only marks `to` (work done out of sight). Presentation only; with
   * reduced motion the place simply is as it is.
   */
  transfer(from: Element | MolisCraftTransferBox | null, to: Element | null, options?: MolisCraftTransferOptions): void;
}

/** A transfer's source that is not an element of this document (the shell draws a framed page's), in this viewport. */
export type MolisCraftTransferBox = Omit<UiTransferVisualSnapshot<CanvasImageSource>, "thumbnail"> & { readonly thumbnail?: CanvasImageSource };

export interface MolisCraftTransferOptions {
  /** What the source looks like, where the element does not say it (or in place of an element). */
  readonly snapshot?: UiTransferLook;
  /** Where the source was pressed: a wide row gathers around it. */
  readonly point?: UiTransferPoint;
  /** How many went together; the flight carries `+N` for the others. */
  readonly count?: number;
  /** Transfers with the same key within 250 ms fly as one; by default, the same source element to the same place. */
  readonly coalesceKey?: string;
  readonly tone?: UiTransferTone;
}

declare global {
  var molisWorkPreferences: {
    theme(): UiDevicePreferences["theme"];
    density(): UiDevicePreferences["density"];
    sync(): void;
  } | undefined;
  interface Window {
    /** Shared Soft Workbench motion moments (`celebrate`, `land`, `turn`, `ask`, `carry`, `transfer`); presentation only. */
    molisCraft?: MolisCraft;
    /** `window.molisComposer(root, options)`: the unified input in `root`; mounting the same root again lets the last one go first. */
    molisComposer?: (root: HTMLElement, options: ComposerOptions) => ComposerHandle;
    /**
     * `window.molisDictate(field)`: the person speaks and the words go into `field` at its caret (120-2). Call it from their own press
     * on a voice button (`icon: "mic"`): without one nothing starts. The platform shows the recording and asks what has to be asked; the
     * page never gets the sound, only the words in its field, told by an `input` event as if typed. Words that arrive after the field was
     * edited wait for the person to put them in. When `signal` aborts, or the field leaves the page, the dictation ends and nothing arrives:
     * abort it when the field is to show another record. An input made with `molisComposer({ kind: "ai" })` has its microphone already. Whether
     * voice input can be used is `voice.status.read` in the action directory.
     */
    molisDictate?: (field: HTMLTextAreaElement | HTMLInputElement, options?: { signal?: AbortSignal }) => void;
    /** `window.molisPicture(opener, picture)`: one picture larger in the board's dialog, named by its title; closing it gives focus back to `opener`. */
    molisPicture?: (opener: HTMLElement, picture: { src: string; title: string; close?: string }) => void;
    /** `window.molisMediaZoom(viewport, image, options)`: zoom about the point looked at, and bounded panning, for one image. */
    molisMediaZoom?: (viewport: HTMLElement, image: HTMLImageElement, options?: MediaZoomOptions) => MediaZoom;
    /** `window.molisDropZone(zone, mark, accepts, reason)`: `mark(true)` while a drag `accepts` takes (files, unless said) is over the
     * zone (an element, or a selector for zones drawn again). A zone given a `reason` (its words, already translated) also says "not
     * this" while a drag it does not take, and that came from outside the page, is over it. */
    molisDropZone?: (zone: Element | string, mark: DropMark, accepts?: DropAccepts, reason?: string) => void;
    molisReflow?: Reflow;
    /** Alias for `window.molisReflow` with smooth container height breathing for zero-refresh list transitions. */
    molisListTransition?: Reflow;
    /** `window.molisShowMore(list, options)`: keeps a long list's first items in sight and the rest behind one button. */
    molisShowMore?: (list: HTMLElement, options: ShowMoreOptions) => void;
    molisFollow?: (scroller: HTMLElement, options?: { onChange?: (state: FollowState) => void }) => ScrollFollower;
    /** Render a live reply from sanitized HTML or, with `plain: true`, literal text. Keep unchanged blocks in place. */
    molisStreamText?: (container: HTMLElement, html: string, options?: StreamTextOptions) => StreamTextResult;
    /** `window.molisMemoryNoted(slot, about)`: says in `slot`, right under a conversation's latest answer once that is over, what the platform
     * kept in the person's memory from it, folded into one line. Call it whenever that answer is drawn; the platform reads, draws and answers. */
    molisMemoryNoted?: (slot: HTMLElement, about: MemoryNotedAbout) => void;
    /** `window.molisCopy(button, text, labels)`: writes the text and answers on the button; resolves whether the clipboard took it. */
    molisCopy?: (button: HTMLElement, source: string | (() => string | Promise<string>), labels?: CopyLabels) => Promise<boolean>;
    /** `window.molisAnnounce(text, options)`: reads `text` out once through the page's one announcer (copy results, a size changed by keys);
     * `urgent` says it at once, as a failure is. In a plugin's view the host page says it. Say one short line, the outcome and not a
     * description of the screen: lines said before the next frame are read together and only the latest few are kept. */
    molisAnnounce?: (text: string, options?: AnnounceOptions) => void;
    /** `window.molisFit(field)`: fits a `data-fit` field again after its value was set by code (a draft put back). */
    molisFit?: (field: HTMLTextAreaElement) => void;
    /** `window.molisBusy(button, work, options)`: disables only the action button and waits 250ms before showing its spinner. */
    molisBusy?: <T>(button: HTMLButtonElement | HTMLElement, work: () => Promise<T>, options?: MolisBusyOptions) => Promise<T>;
    /** `window.molisToast(message, options)`: unified host toast with 3 duration tiers, hover-pause, undo/action, and --helm-h clearance. */
    molisToast?: (message: string, options?: boolean | MolisToastOptions) => void;
    /** `window.molisAutosave(target, save, options)`: five-state autosave lifecycle with 250ms silent saving threshold. */
    molisAutosave?: (target: HTMLElement, save: () => Promise<unknown>, options?: AutosaveOptions) => AutosaveController;
    /** `window.molisOptimisticToggle(control, work, options)`: flips control immediately and rolls back with toast on failure. */
    molisOptimisticToggle?: (control: HTMLInputElement | HTMLButtonElement, work: (next: boolean) => Promise<unknown>, options?: OptimisticToggleOptions) => Promise<boolean>;
    /** `window.molisEnhanceDateInputs(root)`: progressively enhances native date/time inputs with consistent control styling and clear action. */
    molisEnhanceDateInputs?: (root?: ParentNode) => void;
  }
}
