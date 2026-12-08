import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { TODO_SUBJECT_KIND } from "../contract.js";
import { TODO_BATCH_SUBJECT_KIND } from "../batch-kind.js";
import { renderLinks } from "./detail-panels.js";
import { runCommand } from "./commands.js";
import { fitArea, targetElement } from "./dom.js";
import { choiceFor } from "./review-choices.js";
import type { TodoPage } from "./types.js";

const fieldAttribute = (name: string) => (name.startsWith("waiting.") ? "waiting" : name);

/** The page's listeners: search, field edits, button clicks, and what other parts of the workbench tell it. */
export function listen(page: TodoPage): void {
  const { el, state } = page;
  let searchTimer = 0;
  el.search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      state.query = el.search.value.trim();
      state.picked.clear();
      void page.load().catch((error: Error) => page.showNote(error.message, { error: true }));
    }, 250);
  });

  el.bench.addEventListener("change", (event) => {
    const target = targetElement(event);
    if (!target) return;
    const pickCandidate = target.closest<HTMLInputElement>("[data-todo-pick-candidate]");
    if (pickCandidate) {
      const found = page.candidateOf(pickCandidate.dataset.todoPickCandidate ?? "");
      if (found) { choiceFor(page, found.candidate).picked = pickCandidate.checked; page.renderReview(); }
      return;
    }
    const accept = target.closest<HTMLInputElement>("[data-todo-accept-protected]");
    if (accept) {
      const found = page.candidateOf(accept.dataset.todoAcceptProtected ?? "");
      if (found) {
        const choice = choiceFor(page, found.candidate);
        if (accept.checked) choice.accept.add(accept.dataset.field ?? ""); else choice.accept.delete(accept.dataset.field ?? "");
      }
      return;
    }
    const candidateField = target.closest<HTMLInputElement>("[data-todo-candidate-field]");
    if (candidateField) {
      const found = page.candidateOf(candidateField.dataset.candidate ?? "");
      if (found) {
        const choice = choiceFor(page, found.candidate);
        const name = candidateField.dataset.todoCandidateField ?? "";
        const value = candidateField.value.trim();
        choice.edits[name] = name === "title" ? value || undefined : value || null;
        if (choice.edits.title === undefined) delete choice.edits.title;
      }
      return;
    }
    const pick = target.closest<HTMLInputElement>("[data-todo-pick]");
    if (pick) {
      if (pick.checked) state.picked.add(pick.dataset.todoPick ?? ""); else state.picked.delete(pick.dataset.todoPick ?? "");
      page.renderBatch();
      return;
    }
    const field = target.closest<HTMLElement>("[data-todo-field]");
    if (field && state.selected) {
      page.queueSave(fieldAttribute(field.dataset.todoField ?? ""));
      page.paintDraft();
    }
  });
  el.bench.addEventListener("input", (event) => {
    const field = targetElement(event)?.closest<HTMLInputElement>("[data-todo-field]");
    if (!field || !state.selected || ["checkbox", "date", "time", "datetime-local"].includes(field.type)) return;
    const name = field.dataset.todoField ?? "";
    // The title is one line however it arrives, and both writing areas are as tall as what they hold.
    if (name === "title" && /[\r\n]/.test(field.value)) field.value = field.value.replace(/\s*[\r\n]+\s*/g, " ");
    if (name === "title" || name === "notes") fitArea(field);
    if (name === "notes") page.paintOtherEdits();
    if (name === "title" && field.value.trim()) {
      field.setAttribute("aria-invalid", "false");
      page.$("[data-todo-title-error]").hidden = true;
    }
    page.queueSave(fieldAttribute(name));
    if (field.type === "hidden") page.paintDraft();
  });
  // Enter leaves the title (it is one line); the notes take Enter as a new line.
  page.field("title").addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key !== "Enter" || (event as KeyboardEvent).isComposing) return;
    event.preventDefault();
    page.field("title").blur();
  });
  window.addEventListener("resize", () => {
    if (!state.selected) return;
    fitArea(page.field("title"));
    fitArea(page.field("notes"));
  });
  el.bench.addEventListener("click", (event) => {
    const target = targetElement(event);
    if (target && page.popClick(target)) return;
    const button = targetElement(event)?.closest("button");
    if (!button || button.closest("dialog") || button.disabled) return;
    void runCommand(page, button);
  });

  // Opening from search or another surface: the workbench names the item.
  el.bench.addEventListener("molis-work:select-item", (event) => {
    const id = (event as CustomEvent<{ itemId?: unknown }>).detail?.itemId;
    if (!id) return;
    event.preventDefault();
    const name = String(id);
    if (name.startsWith("batch:")) {
      void page.closeDetail().then(() => { state.focusBatch = name.slice(6); state.view = "review"; page.publishContext(); return page.load(); }, () => undefined).catch((error: Error) => page.showNote(error.message, { error: true }));
      return;
    }
    // Saving the open draft and reading the requested item are separate failures.
    void page.flush().then(() => page.openDetail(name), () => undefined).catch((error: Error & { status?: number }) => {
      if (error.status === 404 || error.status === 403) el.bench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: name } }));
      page.showNote(error.message, { error: true });
    });
  });
  const unbindOpenRecord = page.host.onOpenRecord?.(async (request) => {
    const id = request.id;
    if (!id) return false;
    if (id.startsWith("batch:")) {
      await page.closeDetail();
      state.focusBatch = id.slice(6);
      state.view = "review";
      page.publishContext();
      await page.load();
      page.publishContext();
      return true;
    }
    try {
      await page.flush();
      await page.openDetail(id);
      return true;
    } catch (error) {
      const err = error as Error & { status?: number };
      if (err.status === 404 || err.status === 403) el.bench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
      page.showNote(err.message, { error: true });
      return false;
    }
  });
  if (unbindOpenRecord) page.host.scope.own(unbindOpenRecord);
  page.host.scope.own(page.host.onRefresh(event => refreshTodoPage(page, event)));
  window.addEventListener("beforeunload", (event) => { if (state.dirtyKeys.size || state.saving) { event.preventDefault(); event.returnValue = ""; } });
}

/** Item changes can alter sorted membership and counts. Batches also depend on adopted and matched items. */
export async function refreshTodoPage(page: TodoPage, { target, signal }: RefreshEvent): Promise<void> {
  if (signal.aborted || (target?.topics && !target.topics.some(topic => topic === "self" || topic === "view:todo"))) return;
  const { state } = page, subjects = target?.subjects;
  const all = !subjects?.length;
  const items = new Set(subjects?.filter(subject => subject.kind === TODO_SUBJECT_KIND).map(subject => subject.id));
  const batches = subjects?.some(subject => subject.kind === TODO_BATCH_SUBJECT_KIND);
  const reads: Promise<void>[] = [];
  if (all || items.size) reads.push(page.loadList(signal), page.loadReminders(signal));
  // A hidden batch that reopens is named by its owner; a visible undecided match depends on the current item.
  if (all || batches || state.batches.some(batch => batch.candidates.some(candidate =>
    !candidate.decision && items.has(candidate.existing?.item_id ?? "")))) reads.push(page.loadBatches(signal));
  const selected = state.selected;
  if (selected && (all || items.size)) {
    const linked = selected.links.some(link => link.kind === "todo" && items.has(link.subject.id)) || state.backlinks.some(link => items.has(link.item_id));
    if (all || linked || items.has(selected.id)) reads.push(page.refreshDetail(signal));
    if ((all && (selected.links.some(link => link.kind === "todo") || state.backlinks.length)) || linked || !page.$('[data-todo-pop="link"]').hidden) {
      reads.push(page.refreshLinkPool(signal).then(() => {
        if (!signal.aborted && state.selected?.id === selected.id) renderLinks(page, state.selected);
      }));
    }
  }
  const results = await Promise.allSettled(reads);
  if (!signal.aborted) for (const result of results) if (result.status === "rejected") throw result.reason;
}
