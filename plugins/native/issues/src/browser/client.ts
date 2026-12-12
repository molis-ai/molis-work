import { installCapture } from "./capture.js";
import { installDetail, reportUnreadable, retainDraft, returnToSavedIssue } from "./detail.js";
import { composerKey } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { installImages } from "./images.js";
import { installList } from "./list.js";
import { isPending, issuesPage } from "./page.js";
import { installReview } from "./review.js";
import type { IssuesHost, IssuesPage } from "./types.js";

const t = globalThis.t;

/** The button a click landed on, and what it asks for. */
async function onClick(page: IssuesPage, event: Event) {
  const { el, state } = page;
  const button = (event.target as Element).closest<HTMLElement>("button, a[data-issue-id]");
  if (!button || state.saving) return;
  const is = (key: string) => button.hasAttribute("data-issue-" + key);
  const current = state.current;
  if (button.dataset.issueId) await page.open(button.dataset.issueId);
  else if (button.dataset.type) { page.pick(button.dataset.type); page.flag(); }
  else if (is("back")) await page.back();
  else if (is("edit") && current && !isPending(current)) { state.editing = true; page.fill(current); page.mode(); el.titleInput.focus(); }
  else if (is("cancel") && current) {
    if (isPending(current)) await page.abandon(current);
    else await returnToSavedIssue(page, current);
  }
  else if (is("redo") && current) { if (isPending(current)) await page.redo(current); else await page.reviewIssue(); }
  else if (is("delete") && current && !isPending(current)) {
    const target = current;
    if (!await page.confirm(t.text("issues.editor.delete-title"), target.title + "\n\n" + t.text("issues.editor.delete-text"), t.text("issues.detail.delete"),
      () => page.api("delete", { id: target.id, expected_version: target.version }))) return;
    state.rows = state.rows.filter((row) => row.id !== target.id);
    if (state.current === target) await page.back();
    page.toast(t.text("issues.editor.deleted"));
  }
  else if (is("more")) await page.loadMore();
  else if (is("reload")) await page.refreshList(page.scope.signal);
  else if (is("toast-action") && state.toastRun) {
    const then = state.toastRun;
    el.toastBox.hidden = true;
    state.toastRun = null;
    await then();
  }
}

/** An item that is gone is said where it would have been, and the workbench is told so it neither names it nor carries it; a reopen nobody asked for (quiet) forgets it without a word. */
function onSelectItem(page: IssuesPage, event: Event) {
  const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: unknown } | undefined>).detail;
  const id = detail?.itemId, quiet = detail?.quiet === true;
  if (typeof id !== "string") return;
  event.preventDefault();
  page.el.gone.hidden = true;
  page.run(() => page.open(id).catch((error: unknown) => reportUnreadable(page, id, error, quiet)));
}

async function refreshIssues(page: IssuesPage, { target, trigger, signal }: RefreshEvent): Promise<void> {
  if (signal.aborted) return;
  // The host has already selected this mount. Both Issue views render the same list and detail.
  if (target?.topics && !target.topics.some(topic => topic === "self" || topic === "view:issues" || topic === "view:capture")) return;
  if (trigger === "visible") page.fit(page.el.desc);
  const ids = target?.subjects && new Set(target.subjects.filter(subject => subject.kind === "issue").map(subject => subject.id));
  if (ids?.size === 0) return;
  const { current } = page.state;
  if (current && ids) {
    for (const id of ids) page.state.dirtyRows.add(id);
    if (ids.has(current.id)) await page.refreshDetail(signal);
    return;
  }
  page.state.dirtyRows.clear();
  await Promise.all([page.refreshList(signal, ids), page.refreshDetail(signal)]);
}

function listenToKeys(page: IssuesPage) {
  const { el, state, scope } = page;
  scope.listen(el.composer, "submit", (event) => { event.preventDefault(); page.run(page.submit); });
  scope.listen(el.editor, "submit", (event) => { event.preventDefault(); page.run(page.save); });
  scope.listen(el.root, "keydown", (event) => {
    const key = event as KeyboardEvent;
    // In the description and title the platform's keys (user 2026-12-03): Enter records or saves, Shift+Enter breaks the line,
    // nothing while an input method composes; ⌘/Ctrl+Enter, with or without Shift, still records (Issues has no "after this run").
    // Enter on a button still presses that button.
    const field = key.target instanceof HTMLTextAreaElement || key.target instanceof HTMLInputElement ? key.target : null;
    if (field?.form && (field.form === el.composer || field.form === el.editor) && composerKey(key) !== null) { key.preventDefault(); field.form.requestSubmit(); }
    else if (key.key === "Escape" && !el.detail.hidden && !state.editing && !el.root.querySelector("dialog[open]")) { key.preventDefault(); page.run(page.back); }
  });
  scope.listen(el.root, "input", (event) => {
    const target = event.target;
    if (target === el.desc) {
      page.fit(el.desc);
      page.ready();
    }
    if (target === el.detailInput || target === el.titleInput) retainDraft(page);
    if (target instanceof HTMLTextAreaElement && target.form === el.editor) page.fit(el.detailInput);
  });
}

function listenToPage(page: IssuesPage) {
  const { el, state, scope } = page;
  scope.listen(window, "beforeunload", (event) => {
    if (state.importing || page.drafts.unsaved || state.pending.some((item) => item.state === "organizing")
      || (state.editing && !page.draft() && Object.keys(page.changed()).length)) { event.preventDefault(); (event as BeforeUnloadEvent).returnValue = ""; }
  });
  // The side panel focuses this frame when it is summoned: land in the composer, ready to type. A click into the
  // frame also focuses it; that click goes where it was aimed, with nothing moved under it.
  let pointed = 0;
  scope.listen(document, "pointerdown", () => { pointed = Date.now(); }, true);
  scope.listen(window, "blur", () => { pointed = 0; });
  scope.listen(window, "focus", () => {
    if (Date.now() - pointed < 500 || el.home.hidden || ![document.body, null].includes(document.activeElement as HTMLElement | null)) return;
    el.home.scrollTop = 0;
    el.desc.focus({ preventScroll: true });
  });
}

/** One view in every place it mounts. Writing is never blocked: a capture leaves the composer at once and Issue names it in the background (capture.ts). Opening a record replaces the list; Back returns to it. */
export function mountIssues(host: IssuesHost): void {
  const page = issuesPage(host);
  if (!page) return;
  const { el, scope } = page;
  page.$("key").textContent = "↵";
  installList(page);
  installDetail(page);
  installImages(page);
  installCapture(page);
  installReview(page);
  listenToKeys(page);
  scope.listen(el.root, "click", (event) => page.run(() => onClick(page, event)));
  scope.listen(el.root, "molis-work:select-item", (event) => onSelectItem(page, event));
  listenToPage(page);
  page.ready();
  scope.own(host.onRefresh(event => refreshIssues(page, event)));
  page.run(() => page.refreshList(scope.signal));
  scope.frame(() => page.fit(el.desc));
}
