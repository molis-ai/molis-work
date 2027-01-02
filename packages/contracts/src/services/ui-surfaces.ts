import type { TextRange } from "../text-range.js";

/**
 * An interface AI may watch and act on: the side panel's browser page (specs/archive/side-panel D05–D10) or the
 * person's Mac desktop, one app at a time (specs/computer-use). The local Host implements each driver; the Agent
 * Host adapts it to Prologue's `UiSurface` and attaches it to the runtime, so every observation and action goes through
 * Prologue's policy, approval, receipts and screenshot redaction.
 *
 * Only the Agent Host reads Prologue resources: a `text` action reaches the driver as plain text it already resolved.
 */
export type HostSurfaceKind = "browser" | "desktop";

export type HostSurfaceObservationKind = "dom" | "accessibility-tree" | "screenshot" | "window-metadata";

export type HostSurfaceAction =
  /** Browser: an opaque token from the latest observation, bound to that DOM object; the driver rereads its position and never falls back to x/y. Desktop: a tree id in brackets (`[3]`; bare `3` is a name), or `保存`, `按钮:保存`, `~保存`, resolved on the tree read at injection. */
  | { readonly what: "pointer"; readonly x: number; readonly y: number; readonly button: "left" | "right" | "middle"; readonly clicks: number; readonly node?: string }
  | { readonly what: "key"; readonly keys: readonly string[] }
  | { readonly what: "text"; readonly text: string }
  | { readonly what: "navigate"; readonly url: string }
  | { readonly what: "wait"; readonly ms: number }
  | { readonly what: "upload"; readonly from: readonly string[] }
  | { readonly what: "download"; readonly to: readonly string[] }
  /** Scroll at a point of the observed frame; positive dy shows what is further down. */
  | { readonly what: "scroll"; readonly x: number; readonly y: number; readonly dx: number; readonly dy: number }
  /** Press at one point and release at another, both on the same page or app. Browser, with `node` (as a pointer's): it goes the same way from where that control is now. */
  | { readonly what: "drag"; readonly x: number; readonly y: number; readonly to_x: number; readonly to_y: number; readonly node?: string }
  | { readonly what: "hover"; readonly x: number; readonly y: number }
  /** Browser: lay the page out this many points wide, as a phone would when `mobile`, until the round ends or the person takes the page. */
  | { readonly what: "viewport"; readonly width: number; readonly mobile: boolean }
  /** Desktop: make this app (bundle id) the one the desktop surface looks at and acts on, opening it when needed. */
  | { readonly what: "app"; readonly app: string }
  /** Desktop: choose a menu item of the current app by its titles from the menu bar down. */
  | { readonly what: "menu"; readonly path: readonly string[] };

/**
 * Why a driver will not look or act right now — the same four reasons Prologue names, so the model and the person
 * read why, and nothing is retried another way: the driver or its helper is unavailable (or lacks a permission); the
 * person is using the mouse and keyboard or has taken over; the screen is locked or the person is away; the point is
 * not on the target app.
 */
export type HostSurfaceRefusal = "driver-unavailable" | "person-present" | "screen-locked" | "outside-target" | "capture-password";

/**
 * What a desktop step leaves behind. The tree is the window after the step. A picture is attached only when that tree
 * was cut off or had nothing to click, and only for the person who will decide whether a model may see it.
 */
export interface HostSurfaceActReceipt {
  readonly tree: string;
  readonly model_image?: Uint8Array;
  readonly image_reason?: "truncated" | "no-clickable";
}

/** An error a driver throws to refuse with one of those reasons; the Agent Host maps it onto Prologue's refusal. */
export interface HostSurfaceRefusalError extends Error {
  readonly refusal: HostSurfaceRefusal;
  /** Part of the action may already have happened (the person interrupted between two events). */
  readonly partial?: boolean;
}

export function isHostSurfaceRefusal(error: unknown): error is HostSurfaceRefusalError {
  const refusal = error instanceof Error ? (error as Partial<HostSurfaceRefusalError>).refusal : undefined;
  return refusal === "driver-unavailable" || refusal === "person-present" || refusal === "screen-locked" || refusal === "outside-target" || refusal === "capture-password";
}

/** How the round that used a surface ended, as its run settled: a person or the Host stopping it is `stopped`. */
export type HostSurfaceRoundEnd = "completed" | "failed" | "stopped";

/**
 * What a round has to wait for before it may look, with nothing wrong: `person`, who took the interface from it and has not handed it back;
 * `pause`, the person is using it and it is theirs until they have left it alone for a moment; `turn`, another round has it.
 */
export type HostSurfaceWait = "person" | "pause" | "turn";

/**
 * What a round is at between its looks: `doing`, a step of its is under way; `asking`, one waits for an answer of the person's; `thinking`, its
 * last one is over and the model has not come with the next.
 */
export type HostSurfaceStep = "doing" | "asking" | "thinking";

/** Trusted, in-process control fixed to one original round. Object identity also identifies its exact driver lease. */
export interface HostSurfaceContext {
  readonly session_id: string | null;
  /** Whose round it is, so the person is told by name who uses the page. */
  readonly plugin_id?: string;
  /** The person no longer lets this round use the interface (its plugin or its network is off): the next round that asks gets it. */
  withdrawn?(): boolean;
  beforeEffect(): void | Promise<void>;
  /** Must be synchronous; called after the last wait, immediately before IO or a round-owned state change. */
  assertCurrent(): void;
}

/** The desktop landing point and private control fingerprint used to classify this exact action. */
export interface HostSurfacePointerTarget {
  readonly x: number;
  readonly y: number;
  readonly fingerprint: string;
}

/** Frozen facts of the original SDK observation/plan. Trusted in-process only; never accept these from page/model input or serialize them. */
export interface HostSurfaceExpectedTarget {
  readonly identity: string;
  readonly scope: string;
  /** Only present after the original text approval reached the SDK. Process-local driver fact. */
  readonly approved_focus?: string;
  /** Desktop: if the original assessment resolved the control, recheck it before input. */
  readonly assessed_pointer?: HostSurfacePointerTarget;
  /** The exact call's original target/epoch and cancellation; must run synchronously at each final read/input fence. */
  assertCurrent(): void;
}

/** A screenshot at a width the AI chose. `page` is the same for the same whole address and says nothing else of it. */
export interface HostSurfaceShot { readonly width: number; readonly phone?: true; readonly page: string }

export interface HostSurfaceDriver {
  readonly kind: HostSurfaceKind;
  /** The project whose page this is: a surface serves only works in that project. The desktop serves every project: null. */
  readonly project_id: string | null;
  /** Rounds only look here, and `perform` always refuses: the page the person has open themselves (Decision 138). */
  readonly looks_only?: true;
  /** Opaque, exact: the current page (full address and page identity). Never shown or stored by the caller. */
  identity(context: HostSurfaceContext): Promise<string>;
  /** scheme://host[:port] of the current page, what site rules match; `about:blank` while it has not opened a site. */
  scope(context: HostSurfaceContext): Promise<string>;
  /** Looks at the page under the original round's control; that round is shown as the one using the page. */
  observe(kind: HostSurfaceObservationKind, context: HostSurfaceContext, expected: HostSurfaceExpectedTarget): Promise<Uint8Array>;
  /** Whether the id is one this driver gives its observations: any other is someone else's to read, whatever this surface's switches say. */
  holdsObservationText?(id: string): boolean;
  /** Read a reference issued by this browser. A stale observation or revoked access still fails at the original reader. */
  readObservationText?(id: string, offset: number, length: number | undefined, context: HostSurfaceContext): Promise<TextRange | undefined>;
  /**
   * Performs one action. Refuses while the person has taken the page over.
   * A desktop step returns the accessibility tree from after it; a browser step returns nothing.
   */
  perform(action: HostSurfaceAction, context: HostSurfaceContext, expected: HostSurfaceExpectedTarget): Promise<HostSurfaceActReceipt | void>;
  /** Releases only this exact context's lease, even after its authority expired. Never releases a newer round's state. */
  release?(context: HostSurfaceContext, ended?: HostSurfaceRoundEnd): Promise<void>;
  close(): Promise<void>;
  /** Browser: the retained node's current name for approval, using the same object check as injection; unavailable tokens reject. */
  describeNode?(node: string, context: HostSurfaceContext, expected: HostSurfaceExpectedTarget): Promise<string>;
  /** The field that has focus now: its name, and whether it takes a password, card number or one-time code. */
  focusedField?(context: HostSurfaceContext, expected: HostSurfaceExpectedTarget): Promise<{
    readonly label: string; readonly sensitive: boolean;
    /** Opaque driver fact used to verify the same control. Never shown or stored. */
    readonly focus?: string;
  }>;
  /**
   * Whether a screenshot's bytes are ones this driver produced after covering password, card and one-time-code
   * fields. The Agent Host's redactor refuses any other screenshot (spec D10).
   */
  masked(bytes: Uint8Array): boolean;
  /** Browser: whether the page shows another site inside it (a frame that is no page of this computer), closed shadow roots included. */
  framesOtherSites?(context: HostSurfaceContext): Promise<boolean>;
  /** How the page was laid out in a screenshot of this driver's; nothing when it had the person's own width, or the bytes are not its. */
  shotOf?(bytes: Uint8Array): HostSurfaceShot | undefined;
  /** What this round waits for before its next look; null when it may look now, or when waiting would not help and the look says why. */
  waitsFor?(context: HostSurfaceContext): HostSurfaceWait | null;
  /** The person said that this round does without the interface: a look says so instead of waiting (`ComputerDesk.skip`). */
  declined?(context: HostSurfaceContext): boolean;
  /** Which way this round's steps go now: to something else, or back here. Between two steps it stands as at the last. */
  turned?(context: HostSurfaceContext, elsewhere: boolean): void;
  /** What this round is at now, wherever its steps go. Told each time it is something else. */
  step?(context: HostSurfaceContext, now: HostSurfaceStep): void;
  /**
   * This round waits, from now until the returned function is called, and hears when the answer to `waitsFor` may be another. A pause that runs
   * out is not told: it is asked again by the clock.
   */
  onWaitChanged?(listener: () => void, context: HostSurfaceContext): () => void;
  /** Desktop: whether looking and acting may happen at all right now; null when nothing stands in the way. */
  readiness?(context: HostSurfaceContext): Promise<{ readonly refusal: HostSurfaceRefusal; readonly detail: string } | null>;
  /**
   * Desktop: whether one action cannot be taken back (send, pay, delete, submit), judged from what is at the point or
   * the keys, so even an app allowed for this round still asks for it.
   */
  assess?(action: HostSurfaceAction, context: HostSurfaceContext, expected: HostSurfaceExpectedTarget): Promise<{
    readonly irreversible: boolean; readonly why: string; readonly pointer?: HostSurfacePointerTarget;
  }>;
  /** Desktop: the app the surface shows now, for the person's approval card; null before any app is targeted. */
  currentApp?(context: HostSurfaceContext, expected: HostSurfaceExpectedTarget): Promise<{ readonly bundle_id: string; readonly name: string } | null>;
  /** Desktop: the round about to use the computer names its goal and ids, so the record started on first look names them. */
  describeRound?(context: HostSurfaceContext, metadata: { readonly run_id: string | null; readonly project_id: string | null; readonly goal: string }): void;
  /** Desktop: the run id, known only once the round's run has started (after the surface was attached). */
  noteRun?(context: HostSurfaceContext, runId: string): void;
}
