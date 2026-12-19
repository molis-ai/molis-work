import type { Page } from "./page.js";

/** The name a session's unsent draft is kept under in this browser. */
export function draftKey(page: Page, id: string): string {
  return "molis-coding-draft:" + page.root.dataset.codingPrefix + ":" + id;
}

/** Puts the cursor in the composer (or in `node`, when one is given). */
export function toInput(page: Page, node?: HTMLElement | null) {
  (node || page.input).focus({ preventScroll: true });
}

/** A round's state as the ring of the state mark draws it. */
export function phaseRing(phase: string): string {
  const rings: Readonly<Record<string, string>> = {
    starting: "starting", running: "running", compacting: "running", pausing: "paused", paused: "paused", "awaiting-input": "answer", "awaiting-review": "approval",
    completed: "round-ended", failed: "failed", stopped: "stopped", cancelled: "cancelled", "reconcile-required": "verify",
  };
  return rings[phase] || "idle";
}

/**
 * A session is "on show" from the moment it is opened until its tab closes or it is archived. Going back to the directory on a
 * narrow screen does not end it: the faces there describe the session the person just left.
 */
export function onShow(page: Page): boolean {
  return page.s.sessionOnShow && Boolean(page.s.current);
}

/** The conversation follows the newest round while the reader has not scrolled away. */
export function following(page: Page): boolean {
  return page.s.follow.state === "following";
}

/**
 * Runs a change to the conversation without moving what the reader is at: following, the newest line stays in view; read back, the part at
 * the top of the view keeps its place. This is the one owner of the shift (overflow-anchor is none here; a WebView may have no scroll
 * anchoring). Everything is measured before the change; only the part that is held is measured after it.
 */
export function holdPlace(page: Page, change: () => void): void {
  const { s, turns } = page, pin = !s.reportRun && following(page);
  const top = pin || s.reportRun ? 0 : turns.getBoundingClientRect().top, below = (node: Element) => node.getBoundingClientRect().bottom > top;
  // The round first, then its part: a part of a round the browser skips would have to be laid out to be measured.
  const block = pin || s.reportRun ? undefined : [...turns.querySelectorAll(":scope > [data-run]")].find(below), held = block && ([...block.children].find(below) ?? block);
  const before = held?.getBoundingClientRect().top ?? 0;
  change();
  if (pin) s.follow.pin();
  else if (held?.isConnected) turns.scrollTop += held.getBoundingClientRect().top - before;
}

/** Draws the Host's review cards for some rounds in a container, for as long as the session stays on show. */
export function showReviews(page: Page, container: Element, refs: readonly { readonly run_id: string }[], sessionId?: string | null, workspaceId?: string | null, scope?: { readonly runSession: string; readonly limit: number }) {
  return page.host.showReviews?.(container, refs, sessionId, workspaceId, scope, { lifetime: page.lifetime, signal: page.s.viewSignal });
}

/** Forgets the rounds held for the open session, so the next read starts from the newest. */
export function resetWindow(page: Page) {
  const { s } = page;
  s.earlierRuns = [];
  s.earlierFingerprint = "";
  s.olderViews = new Map();
  s.olderPlanEntries = [];
  s.olderSubagents = [];
  s.windowRuns = [];
  s.allRuns = [];
  s.pageLoading = false;
}
