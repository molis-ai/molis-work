import type { DirectoryPageQuery } from "@molis-ai/molis-work-plugin-sdk";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { directoryView, TODO_SUBJECT_KIND } from "../contract.js";
import { TODO_BATCH_SUBJECT_KIND, showsText } from "../shared.js";
import { runCommand } from "./commands.js";
import { renderLinks } from "./detail-panels.js";
import { fitArea, targetElement, type TodoPage } from "./page.js";
import { choiceFor } from "./review.js";

const fieldAttribute = (name: string) => (name.startsWith("waiting.") ? "waiting" : name);

async function openRecord(page: TodoPage, id: string): Promise<boolean> {
  const { el, state } = page;
  if (id.startsWith("batch:")) {
    if (!await page.closeDetail()) return false;
    state.focusBatch = id.slice(6);
    state.view = "review";
    page.publishContext();
    await page.load();
    page.publishContext();
    return true;
  }
  try {
    const ticket = ++state.detailTicket;
    await page.flush();
    if (ticket !== state.detailTicket) return false;
    page.closeSide();
    await page.openDetail(id);
    if (state.selected?.id !== id) return false;
    page.paintReader(true);
    return true;
  } catch (error) {
    if (isAbort(error)) return false;
    const err = error as Error & { status?: number };
    if (err.status === 404 || err.status === 403) el.bench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
    page.showFailure(err);
    return false;
  }
}

/** The page's listeners: search, field edits, button clicks, and what other parts of the workbench tell it. */
export function listen(page: TodoPage): void {
  const { el, state, host } = page, { signal } = host.scope;
  let searchTimer = 0;
  host.scope.own(() => { clearTimeout(searchTimer); searchTimer = 0; });
  el.search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      searchTimer = 0;
      if (signal.aborted) return;
      state.query = el.search.value.trim();
      state.picking = false;
      state.picked.clear();
      void page.load().catch((error: Error) => page.showFailure(error));
    }, 250);
  }, { signal });
  el.bench.addEventListener("change", (event) => {
    const target = targetElement(event);
    if (!target) return;
    const pickCandidate = target.closest<HTMLInputElement>("[data-todo-pick-candidate]");
    if (pickCandidate) { const found = page.candidateOf(pickCandidate.dataset.todoPickCandidate ?? ""); if (found) { choiceFor(page, found.candidate).picked = pickCandidate.checked; page.renderReview(); } return; }
    const accept = target.closest<HTMLInputElement>("[data-todo-accept-protected]");
    if (accept) {
      const found = page.candidateOf(accept.dataset.todoAcceptProtected ?? "");
      if (found) { const choice = choiceFor(page, found.candidate); if (accept.checked) choice.accept.add(accept.dataset.field ?? ""); else choice.accept.delete(accept.dataset.field ?? ""); }
      return;
    }
    const candidateField = target.closest<HTMLInputElement>("[data-todo-candidate-field]");
    if (candidateField) {
      const found = page.candidateOf(candidateField.dataset.candidate ?? "");
      if (found) {
        const choice = choiceFor(page, found.candidate), name = candidateField.dataset.todoCandidateField ?? "", value = candidateField.value.trim();
        choice.edits[name] = name === "title" ? value || undefined : value || null;
        if (choice.edits.title === undefined) delete choice.edits.title;
      }
      return;
    }
    const field = target.closest<HTMLElement>("[data-todo-field]");
    if (field && state.selected) { page.queueSave(fieldAttribute(field.dataset.todoField ?? "")); page.paintDraft(); }
  }, { signal });
  el.bench.addEventListener("input", (event) => {
    const field = targetElement(event)?.closest<HTMLInputElement>("[data-todo-field]");
    if (!field || !state.selected || ["checkbox", "date", "time", "datetime-local"].includes(field.type)) return;
    const name = field.dataset.todoField ?? "";
    if (name === "title" || name === "notes") fitArea(field);
    if (name === "notes") page.paintOtherEdits();
    if (name.startsWith("waiting.")) page.paintDraft();
    if (name === "title" && showsText(field.value)) { field.setAttribute("aria-invalid", "false"); page.$("[data-todo-title-error]").hidden = true; }
    page.queueSave(fieldAttribute(name));
    if (field.type === "hidden") page.paintDraft();
  }, { signal });
  window.addEventListener("resize", () => { if (state.selected) { fitArea(page.field("title")); fitArea(page.field("notes")); } }, { signal });
  el.bench.addEventListener("click", (event) => {
    const target = targetElement(event);
    if (target && page.popClick(target)) return;
    const button = target?.closest("button");
    if (!button || button.matches('[data-molis-failure-step],[data-molis-call-id],[data-todo-batch-action="clear"]') || button.closest("dialog, [data-todo-side]") || button.disabled) return;
    void runCommand(page, button);
  }, { signal });
  el.bench.addEventListener("molis-work:select-item", (event) => {
    const { itemId: id, directory } = (event as CustomEvent<{ itemId?: unknown; directory?: DirectoryPageQuery }>).detail ?? {};
    if (directory) {
      event.preventDefault();
      clearTimeout(searchTimer);
      void page.closeDetail().then(async closed => {
        if (!closed) return;
        state.view = directoryView(directory.filters);
        state.query = el.search.value = directory.search ?? "";
        state.picking = false;
        state.picked.clear();
        await page.load();
      }).catch((error: Error) => { if (!isAbort(error)) page.showFailure(error); });
      return;
    }
    if (!id) { el.rowsEl.querySelectorAll(".is-current").forEach(row => row.classList.remove("is-current")); return; }
    event.preventDefault();
    void openRecord(page, String(id)).catch((error: Error) => page.showFailure(error));
  }, { signal });
  const unbindOpenRecord = page.host.onOpenRecord?.(request => request.id ? openRecord(page, request.id) : Promise.resolve(false));
  if (unbindOpenRecord) host.scope.own(unbindOpenRecord);
  host.scope.own(host.onRefresh(event => refreshTodoPage(page, event)));
  window.addEventListener("beforeunload", (event) => { if (state.dirtyKeys.size || state.saving) { event.preventDefault(); event.returnValue = ""; } }, { signal });
}

/** Item changes can alter sorted membership and counts; batches also depend on adopted and matched items. */
async function refreshTodoPage(page: TodoPage, { target, signal }: RefreshEvent): Promise<void> {
  if (signal.aborted || (target?.topics && !target.topics.some(topic => topic === "self" || topic === "view:todo"))) return;
  const { state } = page, subjects = target?.subjects, all = !subjects?.length;
  const items = new Set(subjects?.filter(subject => subject.kind === TODO_SUBJECT_KIND).map(subject => subject.id));
  const batches = subjects?.some(subject => subject.kind === TODO_BATCH_SUBJECT_KIND);
  const reads: Promise<void>[] = [];
  if (all || items.size) reads.push(page.loadList(signal), page.loadReminders(signal));
  if (all || batches || state.batches.some(batch => batch.candidates.some(candidate => !candidate.decision && items.has(candidate.existing?.item_id ?? "")))) reads.push(page.loadBatches(signal));
  const selected = state.selected;
  if (selected && (all || items.size)) {
    const linked = selected.links.some(link => link.kind === "todo" && items.has(link.subject.id)) || state.backlinks.some(link => items.has(link.item_id));
    if (all || linked || items.has(selected.id)) reads.push(page.refreshDetail(signal));
    if ((all && (selected.links.some(link => link.kind === "todo") || state.backlinks.length)) || linked || !page.$('[data-todo-pop="link"]').hidden) {
      reads.push(page.refreshLinkPool(signal).then(() => { if (!signal.aborted && state.selected?.id === selected.id) renderLinks(page, state.selected); }));
    }
  }
  const results = await Promise.allSettled(reads);
  if (!signal.aborted) for (const result of results) if (result.status === "rejected") throw result.reason;
}
