import { isAbort, isCraftStill, motionDuration, reflow, svgIcon, waitForMotion } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { AttentionStatus } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { InboxStatusChange, InboxUndoStatusInput } from "../actions.js";
import { focusFallback, inView, isActive, keyOf, titleOf, type InboxPage } from "./page.js";

const uiText = globalThis.t;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

interface Change { key: string; title: string; to: AttentionStatus; undo?: InboxUndoStatusInput; advanced?: AbortSignal }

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

/** Inbox has the change: the row says its new status, so the views, counts and pager follow it before the entry is read again. */
const settleRow = (row: HTMLElement | null, status: AttentionStatus) => {
  if (!row) return;
  row.dataset.inboxStatus = status;
  const mark = row.querySelector<HTMLElement>("[data-inbox-done]");
  if (mark) paintMark(row, mark, status);
};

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
  if (!isCraftStill()) await pause(motionDuration("--dur-arrive", 320));
  if (!page.host.scope.alive) return;
  const going = rows.filter(row => row.isConnected && !row.hidden);
  const shown = page.shownRows();
  const active = document.activeElement;
  const holder = going.find(row => active instanceof HTMLElement && row.contains(active));
  const onMark = Boolean(holder && active instanceof HTMLElement && active.matches("[data-inbox-done]"));
  const at = holder ? shown.indexOf(holder) : -1;
  const following = holder ? [...shown.slice(at + 1), ...shown.slice(0, at).reverse()].find(row => !going.includes(row)) : undefined;
  const list = page.q("[data-inbox-rows]")!;
  reflow(list, () => {
    page.applyView();
    page.paintPicks();
    if (!holder) return;
    const next = following ? (onMark ? following.querySelector<HTMLElement>("[data-inbox-done]") : following) : null;
    if (next?.isConnected && !next.closest("[hidden]")) next.focus({ preventScroll: true }); else landFocus(page, at);
  });
  await waitForMotion(list);
}

async function takeBackChanges(page: InboxPage, inFlight: Set<string>, changes: readonly Change[]): Promise<void> {
  const { host } = page;
  if (!host.scope.alive) return;
  let returnTo: Change | undefined;
  let refused: unknown;
  for (const change of changes) {
    if (!host.scope.alive) return;
    if (!change.undo || inFlight.has(change.key)) continue;
    inFlight.add(change.key);
    try {
      await host.invokeAction({ capability_id: "inbox.entry.status.undo" }, change.undo);
      if (change.advanced) returnTo = change;
    } catch (error) {
      if (isAbort(error)) return;
      refused ??= error;
    } finally { inFlight.delete(change.key); }
  }
  if (!host.scope.alive) return;
  try { await page.refreshEntries(changes.map(change => change.key)); } catch (error) { reportFailure(page, error); }
  if (!host.scope.alive) return;
  if (returnTo?.advanced && !returnTo.advanced.aborted) page.open(returnTo.key, true);
  if (refused !== undefined) reportFailure(page, refused);
}

const offerUndo = (page: InboxPage, inFlight: Set<string>, changes: readonly Change[], failed?: { count: number; error: unknown }) => {
  if (!page.host.scope.alive) return;
  const [one, many] = NOTE[changes[0]?.to ?? "done"]!;
  const done = changes.length === 1 ? uiText.text(one, { title: changes[0]!.title }) : changes.length ? uiText.text(many, { count: changes.length }) : "";
  const reason = failed ? molisWorkRequest.text(failed.error) : "";
  const words = !failed ? done : done ? uiText.text("inbox.note.partial", { done, count: failed.count, reason }) : uiText.text("inbox.note.failed-count", { count: failed.count, reason });
  const undo = changes.some(change => change.undo) ? () => { void takeBackChanges(page, inFlight, changes); } : undefined;
  page.host.showToast(words, { ...(failed ? { tone: "error" as const } : {}), ...(undo ? { undo } : {}) });
};

/**
 * Handling an entry (product-experience-polish §3.2, UXP-09): 「已处理」 and 「忽略」 take effect at once, without asking first, and
 * the toast that says so can take it back. In the list the row's mark answers at once; once Inbox has the change, the row leaves a
 * view it no longer belongs to and its neighbours close up, with the keyboard on the row that took its place. In the reading page the
 * next entry still waiting in the same view opens in its place. If Inbox refuses, the row or page is as it was and says why.
 */
export function installHandle(page: InboxPage): void {
  const { host, state } = page;
  const inFlight = new Set<string>();

  // The list can lag another window. Only the write knows the status it replaced and whether it changed at all.
  const write = async (key: string, row: HTMLElement | null, to: AttentionStatus, revision = row?.dataset.inboxRevision): Promise<Change> => {
    const title = titleOf(row), seen = Number(revision);
    const { entry, before, after } = await molisWorkRequest<InboxStatusChange>(host.pluginRoute("/entries/" + encodeURIComponent(key) + "/status"),
      { scope: host.scope, method: "POST", body: { status: to, ...(seen > 0 ? { seen_revision: seen } : {}) } });
    if (entry.status !== to) throw new Error(uiText.text("inbox.error.entry-changed"));
    return { key, title, to, ...(before && after ? { undo: { entry_key: key, status: before, after } } : {}) };
  };

  page.toggleRow = async (key) => {
    const row = page.rowOf(key), mark = row?.querySelector<HTMLElement>("[data-inbox-done]");
    if (!host.scope.alive || !row || !mark || inFlight.has(key)) return;
    inFlight.add(key);
    const from = row.dataset.inboxStatus as AttentionStatus, to: AttentionStatus = isActive(from) ? "done" : "open";
    paintMark(row, mark, to);
    if (to === "done") mark.classList.add("is-ticking");
    mark.setAttribute("aria-busy", "true");
    try {
      let change: Change;
      try { change = await write(key, row, to); }
      catch (error) { if (host.scope.alive) paintMark(row, mark, from); reportFailure(page, error); return; }
      if (!host.scope.alive) return;
      settleRow(row, to);
      if (to === "done" && !isCraftStill()) window.molisCraft?.celebrate(mark);
      if (!inView(to, state.view)) await stepOutRows(page, [row]); else { page.applyView(); page.paintPicks(); }
      if (!host.scope.alive) return;
      await page.refreshEntries([key]).catch(error => reportFailure(page, error));
      if (host.scope.alive) offerUndo(page, inFlight, [change]);
    } finally {
      inFlight.delete(key);
      mark.classList.remove("is-ticking");
      mark.removeAttribute("aria-busy");
    }
  };

  page.handleDetail = async (button) => {
    const key = button.dataset.inboxEntryKey ?? "", to = button.dataset.inboxAction as AttentionStatus;
    if (!host.scope.alive || !key || !to || inFlight.has(key)) return;
    const { selection } = page;
    const row = page.rowOf(key), status = button.closest<HTMLElement>("[data-inbox-detail]")?.querySelector<HTMLElement>("[data-inbox-action-status]");
    inFlight.add(key);
    let change: Change;
    try {
      if (status) status.hidden = true;
      change = await window.molisBusy!(button, () => write(key, row, to, button.dataset.inboxRevision));
    } catch (error) {
      if (host.scope.alive && !isAbort(error) && status?.isConnected) { status.hidden = false; molisWorkRequest.show(status, error); }
      return;
    } finally { inFlight.delete(key); }
    if (!host.scope.alive) return;
    const advance = to !== "open" && state.selected === key && !selection.aborted;
    const next = advance ? nextWaiting(page, key) : "";
    settleRow(row, to); page.applyView(); page.paintPicks();
    if (advance && !next) page.collapse(true);
    if (next && page.open(next, true)) change.advanced = page.selection;
    await page.refreshEntries([key]).catch(error => reportFailure(page, error));
    if (host.scope.alive) offerUndo(page, inFlight, [change]);
  };

  page.batch = async (action, button) => {
    const to = action as AttentionStatus;
    if (!host.scope.alive || !["done", "dismissed", "open"].includes(to)) return;
    const rows = [...state.picked].flatMap(key => page.rowOf(key) ?? [])
      .filter(row => !inFlight.has(keyOf(row)) && (to === "open" ? !isActive(row.dataset.inboxStatus) : isActive(row.dataset.inboxStatus)));
    if (!rows.length) return;
    const at = Math.max(0, page.shownRows().indexOf(rows[0]!));
    const changes: Change[] = [];
    let refused: { count: number; error: unknown } | undefined;
    let aborted = false;
    for (const row of rows) inFlight.add(keyOf(row));
    try {
      await window.molisBusy!(button, async () => {
        for (const row of rows) {
          if (!host.scope.alive) { aborted = true; return; }
          const key = keyOf(row);
          try {
            const change = await write(key, row, to);
            if (!host.scope.alive) { aborted = true; return; }
            changes.push(change);
            settleRow(row, to);
          } catch (error) {
            if (isAbort(error)) throw error;
            refused = { count: (refused?.count ?? 0) + 1, error: refused?.error ?? error };
          }
        }
      });
    } catch (error) {
      if (isAbort(error)) aborted = true;
      else reportFailure(page, error);
    } finally { for (const row of rows) inFlight.delete(keyOf(row)); }
    if (aborted || !host.scope.alive) return;
    for (const change of changes) state.picked.delete(change.key);
    page.paintPicks();
    const leaving = changes.flatMap(change => inView(to, state.view) ? [] : page.rowOf(change.key) ?? []);
    if (leaving.length) await stepOutRows(page, leaving); else page.applyView();
    if (!host.scope.alive) return;
    landFocus(page, at);
    if (changes.length) await page.refreshEntries(changes.map(change => change.key)).catch(error => reportFailure(page, error));
    if (host.scope.alive && (changes.length || refused)) offerUndo(page, inFlight, changes, refused);
  };
}
