// The return trip a plugin page may ask for (`UiPluginClientHost.returns`, specs/draft-and-return/spec.md §2.4), published through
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
   * was rebuilt without the person leaving it (a reload, a pane frame the workbench let go of), this waits until that trip
   * settles and resolves with its outcome, or resolves `null` when it ends without one or this mount ends first. With no such
   * trip it resolves `null` at once. Show the outcome with the platform's resume prompt; never redo the step unasked.
   */
  arrived(): Promise<UiReturnOutcome | null>;
}

/** The limits a carry is checked against (§2.1); a carry over any of them is refused whole. */
export const UI_RETURN_CARRY_LIMITS = { draft_key: 256, step: 128, object_id: 256, object_kind: 64 } as const;
