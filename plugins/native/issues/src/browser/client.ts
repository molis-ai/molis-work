import type {} from "@molis-ai/molis-work-plugin-sdk";
import { composerKey, createFailureToast, isAbort, pluginRequest, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { DraftStore, formDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { installCapture, installDetail, installReturns, installReview, isPending, reportUnreadable, retainDraft, returnToSavedIssue } from "./detail.js";
import { installImages, required } from "./images.js";
import { installList } from "./list.js";
import { issueNoteText, type IssueNote } from "./note.js";
import type { EditorData, Issue, IssuesHost, IssuesPage, IssuesState, Scope } from "./types.js";
import { renderIssuesWorkbench } from "./workbench.js";

const t = globalThis.t;

/** The style sheet, minified: the package's build script defines it (`--define:ISSUES_CSS`, from src/styles.ts). */
declare const ISSUES_CSS: string;

/** The writes whose lost answer may still have happened: say so instead of inviting a blind repeat. */
const WRITES = /(update|delete|capture|discard|run|name-draft)$/;

/**
 * Requests to Issue's routes (`path` is relative to its Host-provided plugin route, or is a full `/api/…` path). A request
 * with no answer is said in the person's words; a refused read says why (`host.readRefusal`); leaving the page cancels it.
 */
function issuesRequest(host: IssuesHost, scope: Scope) {
  const request = pluginRequest(host, { fallback: () => t.text("issues.error.failed"), readRefusal: true, scope });
  return async <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> => {
    const method = body === undefined ? "GET" : "POST";
    const target = path.startsWith("/api/") ? path : "/" + path;
    try {
      return await request<T>(method, target, body as Record<string, unknown> | undefined, signal);
    } catch (error) {
      const failure = error as UiRequestFailure;
      if (scope.signal.aborted || signal?.aborted || isAbort(failure)) throw failure;
      const write = body !== undefined && WRITES.test(path);
      if (failure.status === 0 || (write && failure.code === "ui_host.invalid_response")) {
        failure.message = t.text(write ? "issues.error.lost-write" : "issues.error.lost-read");
      }
      throw failure;
    }
  };
}

function initialState(): IssuesState {
  return {
    rows: [], next: null, pending: [], current: null, editing: false, saving: false, images: [], edits: [], fresh: null, dirtyRows: new Set(), readEpoch: 0,
    reported: "", importing: 0, restoring: true, review: null, held: new Set(),
  };
}

/** Main and capture use the same page in their own frame. */
function issuesPage(host: IssuesHost): IssuesPage | null {
  const { root } = host;
  if (!root) return null;
  const scope = host.mountPluginClient(root);
  if (!scope) return null;
  renderIssuesWorkbench(root, Boolean(host.side));
  root.dataset.ready = "true";
  const style = document.createElement("style");
  style.textContent = ISSUES_CSS;
  root.appendChild(style);
  scope.own(() => { style.remove(); delete root.dataset.ready; });
  const $ = <T extends HTMLElement = HTMLElement>(key: string): T => required<T>(root, `[data-issue-${key}]`);
  const composer = $<HTMLFormElement>("composer");
  const editor = $<HTMLFormElement>("editor");
  const el = {
    root, home: $("home"), detail: $("detail"), composer, editor, list: $("list"), gone: $("gone"),
    desc: required<HTMLTextAreaElement>(composer, 'textarea[name="description"]'),
    titleInput: required<HTMLTextAreaElement>(editor, 'textarea[name="title"]'),
    detailInput: required<HTMLTextAreaElement>(editor, 'textarea[name="description"]'),
  };
  const state = initialState();
  const drafts = new DraftStore(host.drafts), composerDraft = formDraft(drafts, "issue-draft", composer);
  scope.own(() => composerDraft.stop());
  const api = issuesRequest(host, scope);
  const failureToast = createFailureToast(root, scope);
  const toast = (text: string, undo?: () => Promise<void>) => host.showToast(text, undo ? { undo: () => page.run(undo) } : undefined);
  // Textareas expose LF even for CRLF input. An edit to another field must not send a rewritten copy over a newer save.
  const asEntered = (input: HTMLTextAreaElement, original = "") => input.value === original.replace(/\r\n?/gu, "\n") ? original : input.value;
  const values = (): EditorData => {
    const { current } = state;
    const title = isPending(current) ? current.card?.title : current?.title;
    const description = isPending(current) ? current.text : current?.description;
    return { title: asEntered(el.titleInput, title), type: editor.dataset.type ?? "", description: asEntered(el.detailInput, description), images: state.edits };
  };
  const changed = () => {
    const now = values();
    const base: Record<string, unknown> = { ...state.current };
    return Object.fromEntries(Object.entries(now).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(base[key]))) as Partial<EditorData>;
  };

  const page = {
    host, scope, el, state, $, api, mac: /Mac|iP/.test(navigator.platform), drafts, composerDraft, toast, values, changed,
    read: (id: string, signal?: AbortSignal) => api<Issue>("read?id=" + encodeURIComponent(id), undefined, signal),
    run: (work: () => Promise<unknown>) => { void Promise.resolve().then(work).catch((error: unknown) => { if (scope.alive && !isAbort(error)) failureToast(error, t.text("issues.error.failed")); }); },
    primary: (key: string, yes = true) => { $(key).className = "mw-btn mw-btn--sm mw-btn--" + (yes ? "primary" : "secondary"); },
    confirm: (title: string, text: string, label: string, run?: () => Promise<unknown>) => {
      const dialog = $<HTMLDialogElement>("dialog");
      const ok = required<HTMLElement>(dialog, "[value=confirm]");
      required<HTMLElement>(dialog, "h2").textContent = title;
      required<HTMLElement>(dialog, "p").textContent = text;
      ok.textContent = label;
      return host.confirmBox(dialog, ok, run);
    },
    flag: (note?: IssueNote, missingShots?: boolean, failure?: unknown, ask = false) => {
      const box = $("flag");
      const text = issueNoteText(note, !failure && missingShots);
      editor.querySelector("[data-issue-resume]")?.remove();
      $("redo").hidden = stepOf(failure) === "retry";
      box.hidden = !text && !failure;
      if (ask) box.dataset.tone = "ask"; else delete box.dataset.tone;
      if (failure) {
        const waiting = state.current;
        molisWorkRequest.show(box, failure, text, {
          check_result: isPending(waiting) ? () => page.run(() => page.checkCapture(waiting)) : undefined,
          retry: () => page.run(async () => {
            const item = state.current;
            if (isPending(item)) await page.redo(item); else await page.reviewIssue();
          }),
        });
        if (failure instanceof Error && text) box.prepend(text, " ");
        if (missingShots) box.append(" ", t.text("issues.capture.unfinished-shots"));
      } else box.textContent = text;
      if (typeof note === "object" && "reply" in note && note.reply) {
        const reply = document.createElement("span");
        reply.className = "issues-reply";
        reply.dir = "auto";
        reply.textContent = note.reply;
        box.append(document.createElement("br"), t.text("issues.naming.reply"), reply);
      }
    },
    pick: (type = "") => {
      editor.dataset.type = type;
      for (const button of editor.querySelectorAll<HTMLElement>("[data-type]")) button.setAttribute("aria-pressed", String(button.dataset.type === type));
    },
    fit: (area: HTMLElement) => globalThis.molisFit?.(area),
    draft: () => isPending(state.current),
    ready: () => {
      $<HTMLButtonElement>("submit").disabled = Boolean(state.importing || state.restoring) || (!el.desc.value.trim() && !state.images.length);
    },
  } as IssuesPage;
  return page;
}

/** The button a click landed on, and what it asks for. */
async function onClick(page: IssuesPage, event: Event) {
  const { el, state } = page;
  const button = (event.target as Element).closest<HTMLElement>("button, a[data-issue-id]");
  if (!button || state.saving) return;
  const is = (key: string) => button.hasAttribute("data-issue-" + key);
  const current = state.current;
  if (button.dataset.issueId) await page.open(button.dataset.issueId);
  else if (button.dataset.type) { page.pick(button.dataset.type); retainDraft(page); page.flag(); }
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
      () => page.api("delete", { id: target.id }))) return;
    state.rows = state.rows.filter((row) => row.id !== target.id);
    if (state.current === target) await page.back();
    page.toast(t.text("issues.editor.deleted"));
  }
  else if (is("more")) await page.loadMore();
}

/** An item that is gone is said where it would have been; a quiet reopen forgets it without a word. */
function onSelectItem(page: IssuesPage, event: Event) {
  const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: unknown; directory?: unknown } | undefined>).detail;
  if (detail?.directory) {
    event.preventDefault();
    if (!page.state.saving) page.run(() => page.back());
    return;
  }
  const id = detail?.itemId, quiet = detail?.quiet === true;
  if (typeof id !== "string") return;
  event.preventDefault();
  page.el.gone.hidden = true;
  page.run(async () => {
    if (page.state.editing && page.state.current) {
      if (page.state.current.id === id) {
        // Acknowledge the directory selection without refilling the editor over the draft.
        page.el.root.dataset.expanded = "true";
        return;
      }
      if (page.state.saving || quiet) return;
      await page.back();
      if (page.state.current) return;
    }
    await page.open(id).catch((error: unknown) => reportUnreadable(page, id, error, quiet));
  });
}

async function refreshIssues(page: IssuesPage, { target, trigger, signal }: RefreshEvent): Promise<void> {
  if (signal.aborted) return;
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
    const field = key.target instanceof HTMLTextAreaElement || key.target instanceof HTMLInputElement ? key.target : null;
    if (field?.form && (field.form === el.composer || field.form === el.editor) && composerKey(key) !== null) { key.preventDefault(); field.form.requestSubmit(); }
    else if (key.key === "Escape" && !el.detail.hidden && !state.editing && !el.root.querySelector("dialog[open]")) { key.preventDefault(); page.run(page.back); }
  });
  scope.listen(el.root, "input", (event) => {
    const target = event.target;
    if (target === el.desc) { page.fit(el.desc); page.ready(); }
    if (target === el.detailInput || target === el.titleInput) retainDraft(page);
    if (target instanceof HTMLTextAreaElement && target.form === el.editor) page.fit(target);
  });
}

function listenToPage(page: IssuesPage) {
  const { el, state, scope } = page;
  scope.listen(window, "beforeunload", (event) => {
    if (state.importing || page.drafts.unsaved || state.pending.some((item) => item.state === "organizing")
      || (state.editing && !page.draft() && Object.keys(page.changed()).length)) { event.preventDefault(); (event as BeforeUnloadEvent).returnValue = ""; }
  });
  let pointed = 0;
  scope.listen(document, "pointerdown", () => { pointed = Date.now(); }, true);
  scope.listen(window, "blur", () => { pointed = 0; });
  scope.listen(window, "focus", () => {
    if (Date.now() - pointed < 500 || el.home.hidden || ![document.body, null].includes(document.activeElement as HTMLElement | null)) return;
    el.home.scrollTop = 0;
    el.desc.focus({ preventScroll: true });
  });
}

/** One view in every place it mounts. Writing is never blocked: a capture leaves the composer at once and Issue names it in the background. */
export function mountIssues(host: IssuesHost): void {
  host.bindDirectoryPage?.({ capability_id: "issues.directory.list", title: globalThis.t.text("issues.directory.name"), nativeList: true });
  const page = issuesPage(host);
  if (!page) return;
  const { el, scope } = page;
  page.$("key").textContent = "↵";
  installList(page);
  installDetail(page);
  installImages(page);
  installCapture(page);
  installReview(page);
  installReturns(page);
  listenToKeys(page);
  scope.listen(el.root, "click", (event) => page.run(() => onClick(page, event)));
  scope.listen(el.root, "molis-work:select-item", (event) => onSelectItem(page, event));
  listenToPage(page);
  page.ready();
  scope.own(host.onRefresh(event => refreshIssues(page, event)));
  page.run(() => page.refreshList(scope.signal));
  scope.frame(() => page.fit(el.desc));
}
