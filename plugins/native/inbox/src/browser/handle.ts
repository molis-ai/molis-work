import { isAbort, isCraftStill, motionDuration, reflow, svgIcon, waitForMotion } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { AttentionStatus } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { InboxActionEntry } from "../actions.js";
import { focusFallback, inView, isActive, keyOf, restoreInboxRowOrder, titleOf, type InboxPage } from "./page.js";

const uiText = globalThis.t;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** One change the person made, with what it was before and the revision it left, so it can be taken back. */
interface Change { key: string; title: string; from: AttentionStatus; to: AttentionStatus; revision: number }

const NOTE: Record<string, [one: string, many: string]> = {
  done: ["inbox.note.done", "inbox.note.done-count"],
  dismissed: ["inbox.note.dismissed", "inbox.note.dismissed-count"],
  open: ["inbox.note.reopened", "inbox.note.reopened-count"],
};

const reportFailure = (page: InboxPage, error: unknown) => {
  if (page.host.scope.alive && !isAbort(error)) page.host.showToast(molisWorkRequest.text(error), { tone: "error" });
};

const paintMark = (row: HTMLElement, mark: HTMLElement, status: AttentionStatus) => {
  const active = isActive(status);
  mark.classList.toggle("is-done", status === "done");
  mark.innerHTML = svgIcon(active ? "circle" : status === "done" ? "check" : "x");
  const label = uiText.text(active ? "inbox.row.mark-handled" : "inbox.row.reopen", { title: titleOf(row) });
  mark.setAttribute("aria-label", label);
  mark.title = label;
  if (active) row.removeAttribute("data-dimmed"); else row.setAttribute("data-dimmed", "");
};

const changeFor = (row: HTMLElement, to: AttentionStatus, seen = row): Change => ({
  key: keyOf(row), title: titleOf(row), from: row.dataset.inboxStatus as AttentionStatus, to, revision: Number(seen.dataset.inboxRevision),
});

interface Outcome {
  readonly keys: string[];
  readonly applied: Change[];
  readonly saved: InboxActionEntry[];
  readonly errors: unknown[];
  advancedTo?: { key: string; epoch: number };
}
const outcome = (): Outcome => ({ keys: [], applied: [], saved: [], errors: [] });

const stillShowing = (row: HTMLElement | null, { revision, to }: Change) =>
  Number(row?.dataset.inboxRevision) === revision && row?.dataset.inboxStatus === to;

/** Handling does not change the owner's revision. A newer one can win even when the request succeeded. */
function settle(page: InboxPage, result: Outcome, change: Change, entry: InboxActionEntry, undoing = false): boolean {
  result.keys.push(change.key);
  const row = page.rowOf(change.key);
  if (!row || Number(row.dataset.inboxRevision) !== change.revision || entry.revision !== change.revision || entry.status !== change.to) return false;
  result.applied.push(change);
  result.saved.push(entry);
  if (undoing) restoreInboxRowOrder(page, row, entry);
  row.dataset.inboxStatus = entry.status;
  const mark = row.querySelector<HTMLElement>("[data-inbox-done]");
  if (mark) paintMark(row, mark, entry.status);
  return true;
}

/** Where the keyboard goes when what held it went away: the row now at that place in the list, else the way out of an empty view. */
const landFocus = (page: InboxPage, at: number) => {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.isConnected && active !== document.body && !active.closest("[hidden]") && !(active as HTMLButtonElement).disabled) return;
  focusFallback(page, at);
};

/** The entry after this one in the view that still waits, else the nearest before it: where the reading goes once this one is handled. */
const nextWaiting = (page: InboxPage, key: string) => {
  const shown = page.shownRows(), at = shown.findIndex(row => keyOf(row) === key);
  if (at < 0) return "";
  const waiting = (row: HTMLElement) => isActive(row.dataset.inboxStatus);
  const next = shown.slice(at + 1).find(waiting) ?? shown.slice(0, at).reverse().find(waiting);
  return next ? keyOf(next) : "";
};

/**
 * The rows (already marked with their new status) leave the view after the mark has been seen; their neighbours close up, and the
 * keyboard goes to the row that took the place of the one it was on (to its mark, if it was on a mark).
 */
async function stepOutRows(page: InboxPage, rows: readonly HTMLElement[]): Promise<void> {
  const going = rows.filter(row => row.isConnected && !row.hidden);
  const shown = page.shownRows();
  const active = document.activeElement;
  const holder = going.find(row => active instanceof HTMLElement && row.contains(active));
  const onMark = Boolean(holder && active instanceof HTMLElement && active.matches("[data-inbox-done]"));
  const at = holder ? shown.indexOf(holder) : -1;
  const following = holder ? [...shown.slice(at + 1), ...shown.slice(0, at).reverse()].find(row => !going.includes(row)) : undefined;
  const list = page.q("[data-inbox-rows]")!;
  if (!isCraftStill()) await pause(motionDuration("--dur-arrive", 320));
  if (!page.host.scope.alive) return;
  reflow(list, () => {
    page.applyView();
    page.paintPicks();
    if (!holder) return;
    const next = following ? (onMark ? following.querySelector<HTMLElement>("[data-inbox-done]") : following) : null;
    if (next?.isConnected && !next.closest("[hidden]")) next.focus({ preventScroll: true }); else landFocus(page, at);
  });
  await waitForMotion(list);
}

/** Report only the changes still in effect. The read can fail after a successful write. Keep its undo in the same toast. */
async function finish(page: InboxPage, inFlight: Set<string>, result: Outcome, undoing = false): Promise<Change[]> {
  let refreshFailed = false;
  if (result.keys.length) {
    try { await page.refreshEntries(result.keys, result.saved); }
    catch (error) { if (!isAbort(error)) refreshFailed = true; }
  }
  if (!page.host.scope.alive) return [];
  const applied = result.applied.filter(change => stillShowing(page.rowOf(change.key), change));
  const changed = result.keys.length - applied.length;
  const note = !undoing && applied.length ? NOTE[applied[0]!.to] : undefined;
  const done = !note ? "" : applied.length === 1 ? uiText.text(note[0], { title: applied[0]!.title }) : uiText.text(note[1], { count: applied.length });
  const count = result.errors.length;
  const reason = count ? molisWorkRequest.text(result.errors[0]) : "";
  const message = (success: string) => [
    !count ? success : success ? uiText.text("inbox.note.partial", { done: success, count, reason }) : uiText.text("inbox.note.failed-count", { count, reason }),
    changed ? refreshFailed ? uiText.text("inbox.error.entry-changed") : uiText.text("inbox.note.changed", { count: changed }) : "",
    refreshFailed && applied.length ? uiText.text(undoing && !count ? "inbox.note.undone-refresh-failed" : "inbox.client.could-not-refresh-inbox-list") : "",
  ].filter(Boolean).join(" ");
  // The frame accepts at most 4000 UTF-16 units for the entire toast. Use the count instead of cutting a title.
  let words = message(done);
  if (words.length > 4000 && note && applied.length === 1) words = message(uiText.text(note[1], { count: 1 }));
  const { advancedTo } = result;
  const undo = !undoing && applied.length ? () => { void takeBackChanges(page, inFlight, applied, advancedTo); } : undefined;
  if (words) page.host.showToast(words, { ...(count || refreshFailed ? { tone: "error" as const } : {}), ...(undo ? { undo } : {}) });
  return applied;
}

/** Undo only the revision that the person handled. Returning to an open entry must not replace a later selection. */
async function takeBackChanges(page: InboxPage, inFlight: Set<string>, changes: readonly Change[], advancedTo?: Outcome["advancedTo"]): Promise<void> {
  const { host, state } = page;
  const result = outcome();
  for (const change of changes) {
    if (!host.scope.alive) return;
    if (inFlight.has(change.key) || !stillShowing(page.rowOf(change.key), change)) {
      result.keys.push(change.key);
      continue;
    }
    inFlight.add(change.key);
    const back = { ...change, from: change.to, to: change.from };
    let reopened: InboxActionEntry | undefined;
    try {
      // A handled entry can only return through open. The source must still be the one the person saw.
      if (back.to === "in_progress" && !isActive(back.from)) {
        reopened = await page.write(change.key, "open", change.revision);
        if (!host.scope.alive) return;
        const row = page.rowOf(change.key);
        if (reopened.revision !== change.revision || reopened.status !== "open"
          || !(stillShowing(row, change) || stillShowing(row, { ...change, to: "open" }))) {
          result.keys.push(change.key);
          continue;
        }
      }
      const entry = await page.write(change.key, back.to, change.revision);
      if (!host.scope.alive) return;
      settle(page, result, back, entry, true);
    } catch (error) {
      if (isAbort(error)) return;
      if (reopened && host.scope.alive) settle(page, result, { ...back, to: "open" }, reopened, true);
      result.errors.push(error);
    } finally { inFlight.delete(change.key); }
  }
  if (!host.scope.alive) return;
  page.applyView(); page.paintPicks();
  const restored = await finish(page, inFlight, result, true);
  if (!result.errors.length && restored.length === 1 && advancedTo?.key === state.selected && advancedTo.epoch === page.selectionEpoch)
    page.open(restored[0]!.key, true);
}

/**
 * Handling an entry (product-experience-polish §3.2, UXP-09): 「已处理」 and 「忽略」 take effect at once, without asking first, and
 * the toast that says so can take it back. In the list the row's mark answers at once; once Inbox has the change, the row leaves a
 * view it no longer belongs to and its neighbours close up, with the keyboard on the row that took its place. In the reading page the
 * next entry still waiting in the same view opens in its place. If Inbox refuses, the row or page is as it was and says why.
 */
export function installHandle(page: InboxPage): void {
  const { host, state } = page;
  const inFlight = new Set<string>();

  page.toggleRow = async (key) => {
    const row = page.rowOf(key), mark = row?.querySelector<HTMLElement>("[data-inbox-done]");
    if (!host.scope.alive || !row || !mark || inFlight.has(key)) return;
    inFlight.add(key);
    const to = isActive(row.dataset.inboxStatus) ? "done" : "open";
    const change = changeFor(row, to), result = outcome();
    paintMark(row, mark, to);
    if (to === "done") mark.classList.add("is-ticking");
    mark.setAttribute("aria-busy", "true");
    try {
      let entry: InboxActionEntry;
      try { entry = await page.write(key, to, change.revision); }
      catch (error) { if (host.scope.alive) paintMark(row, mark, change.from); reportFailure(page, error); return; }
      if (!host.scope.alive) return;
      if (!settle(page, result, change, entry)) paintMark(row, mark, row.dataset.inboxStatus as AttentionStatus);
      else {
        if (to === "done" && !isCraftStill()) window.molisCraft?.celebrate(mark);
        if (!inView(to, state.view)) await stepOutRows(page, [page.rowOf(key)!]); else { page.applyView(); page.paintPicks(); }
      }
      if (host.scope.alive) await finish(page, inFlight, result);
    } finally {
      inFlight.delete(key);
      mark.classList.remove("is-ticking");
      mark.removeAttribute("aria-busy");
    }
  };

  page.handleDetail = async (button) => {
    const key = button.dataset.inboxEntryKey ?? "", to = button.dataset.inboxAction as AttentionStatus;
    if (!host.scope.alive || !key || !to || inFlight.has(key)) return;
    const row = page.rowOf(key), status = button.closest<HTMLElement>("[data-inbox-detail]")?.querySelector<HTMLElement>("[data-inbox-action-status]");
    if (!row) return;
    const change = changeFor(row, to, button), result = outcome(), at = page.selectionEpoch;
    inFlight.add(key);
    try {
      if (status) status.hidden = true;
      let entry: InboxActionEntry;
      try { entry = await window.molisBusy!(button, () => page.write(key, to, change.revision)); }
      catch (error) {
        if (host.scope.alive && !isAbort(error) && status?.isConnected) { status.hidden = false; molisWorkRequest.show(status, error); }
        return;
      }
      if (!host.scope.alive) return;
      if (settle(page, result, change, entry)) {
        const advance = to !== "open" && state.selected === key && at === page.selectionEpoch;
        const next = advance ? nextWaiting(page, key) : "";
        page.applyView(); page.paintPicks();
        if (next) {
          page.open(next, true);
          result.advancedTo = { key: next, epoch: page.selectionEpoch };
        } else if (advance) page.collapse(true);
      }
      await finish(page, inFlight, result);
    } finally { inFlight.delete(key); }
  };

  page.batch = async (action, button) => {
    const to = action as AttentionStatus;
    if (!host.scope.alive || !["done", "dismissed", "open"].includes(to)) return;
    const rows = [...state.picked].flatMap(key => page.rowOf(key) ?? [])
      .filter(row => !inFlight.has(keyOf(row)) && (to === "open" ? !isActive(row.dataset.inboxStatus) : isActive(row.dataset.inboxStatus)));
    if (!rows.length) return;
    const at = Math.max(0, page.shownRows().indexOf(rows[0]!));
    const changes = rows.map(row => changeFor(row, to)), result = outcome();
    let aborted = false;
    for (const change of changes) inFlight.add(change.key);
    try {
      await window.molisBusy!(button, async () => {
        for (const change of changes) {
          if (!host.scope.alive) { aborted = true; return; }
          try {
            const entry = await page.write(change.key, to, change.revision);
            if (!host.scope.alive) { aborted = true; return; }
            settle(page, result, change, entry);
          } catch (error) {
            if (isAbort(error)) throw error;
            result.errors.push(error);
          }
        }
      });
    } catch (error) {
      if (isAbort(error)) aborted = true;
      else reportFailure(page, error);
    } finally { for (const change of changes) inFlight.delete(change.key); }
    if (aborted || !host.scope.alive) return;
    for (const change of result.applied) state.picked.delete(change.key);
    page.paintPicks();
    const leaving = result.applied.flatMap(change => inView(to, state.view) ? [] : page.rowOf(change.key) ?? []);
    if (leaving.length) await stepOutRows(page, leaving); else page.applyView();
    if (!host.scope.alive) return;
    landFocus(page, at);
    await finish(page, inFlight, result);
  };
}
