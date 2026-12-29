import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { TodoBatch } from "../contract.js";
import { laterOptions } from "./list-rows.js";
import { arrive, closeMenu, undoOf, type ApplyPayload, type CandidateDecision, type ItemPayload, type RevertPayload, type TodoPage } from "./page.js";
import { applyLabel, choiceFor, keptDecisions } from "./review.js";

const uiText = globalThis.t;

async function decide(page: TodoPage, batch: TodoBatch, decisions: CandidateDecision[], text: string): Promise<void> {
  const payload = await page.request<ApplyPayload>("POST", `/organize/${encodeURIComponent(batch.batch_id)}/apply`, { decisions });
  for (const decision of decisions) page.state.choices.delete(decision.candidate_id);
  await page.load();
  page.showNote(text, { undo: { batch_id: payload.change_batch_id } });
}

async function stopPendingSave(state: TodoPage["state"]): Promise<void> {
  clearTimeout(state.saveTimer);
  state.saveTimer = 0;
  if (state.saving) await state.saving.catch(() => undefined);
}

type Command = (page: TodoPage, button: HTMLButtonElement) => Promise<boolean>;

const listControls: Command = async (page, button) => {
  const { state, el } = page, data = button.dataset;
  if (button.matches("[data-todo-more]")) { await page.loadList(undefined, true); return true; }
  if (button.matches("[data-todo-nudge]")) { const person = state.people.get(data.todoNudge ?? ""); if (person) await page.openNudge(person); return true; }
  if (button.matches("[data-todo-repeat-open]")) {
    const item = page.rowOf(data.todoRepeatOpen ?? "");
    if (item) await page.openRepeat(item, `[data-todo-repeat-open="${CSS.escape(item.id)}"]`);
    return true;
  }
  if (button.matches("[data-todo-closed-fold]")) { await page.showClosed(state.closed === null); return true; }
  if (button.matches("[data-todo-view]")) { page.closeSide(); state.picking = false; state.view = data.todoView ?? "all"; state.picked.clear(); await page.load(); return true; }
  if (button.matches("[data-todo-quick-drop]")) { state.dropped.add(data.todoQuickDrop ?? ""); page.renderQuick(); el.quickInput.focus(); return true; }
  if (button.matches("[data-todo-note-view]") && state.noteView) {
    const target = state.noteView;
    state.noteView = null; el.viewButton.hidden = true; state.view = target.key; state.query = el.search.value = ""; state.picked.clear();
    await page.load();
    const query = state.query;
    while (state.view === target.key && state.query === query && state.listCursor && !state.items.some(item => item.id === target.id)) {
      const previous = state.listCursor;
      await page.loadList(undefined, true);
      if (state.listCursor === previous) break;
    }
    page.settled(() => {
      const row = el.rowsEl.querySelector<HTMLElement>(`[data-todo-row="${CSS.escape(target.id)}"]`);
      row?.scrollIntoView({ block: "nearest" }); arrive(row);
    });
    return true;
  }
  if (button.matches("[data-todo-undo]") && state.undo) {
    const target = state.undo;
    state.undo = null; el.undoButton.hidden = true; page.showNote("");
    const payload = await page.request<RevertPayload>("POST", "/revert", target);
    await page.load();
    if (state.selected && payload.removed_ids.includes(state.selected.id)) await page.closeDetail();
    else if (state.selected) await page.openDetail(state.selected.id, true);
    page.showNote(uiText.text("todo.note.undone"));
    return true;
  }
  if (button.matches("[data-todo-done]")) { await page.completeRow(data.todoDone ?? ""); return true; }
  if (button.matches("[data-todo-search-clear]")) { state.query = el.search.value = ""; state.picked.clear(); await page.load(); el.search.focus(); return true; }
  return false;
};

const reviewControls: Command = async (page, button) => {
  const { state } = page, data = button.dataset;
  const candidateId = data.todoCandidateIgnore || data.todoCandidateEditToggle || data.todoCandidateSuggest || data.candidate;
  const owner = candidateId ? page.candidateOf(candidateId) : null;
  if (owner && candidateId) {
    const { batch, candidate } = owner, choice = choiceFor(page, candidate);
    if (data.todoCandidateIgnore) { await decide(page, batch, [{ candidate_id: candidateId, action: "ignore" }], uiText.text("todo.note.ignored-one", { title: candidate.title })); return true; }
    if (data.todoCandidateEditToggle) { choice.editing = !choice.editing; page.renderReview(); return true; }
    if (data.todoCandidateSuggest) { choice.edits.planned_date = candidate.suggested_date; page.renderReview(); return true; }
  }
  const batchId = data.todoApply || data.todoIgnoreRest || data.todoCloseBatch;
  const batch = batchId ? state.batches.find(entry => entry.batch_id === batchId) : null;
  if (!batch) return false;
  if (data.todoCloseBatch) {
    await page.request("POST", `/organize/${encodeURIComponent(batch.batch_id)}/close`, {});
    await page.load();
    page.showNote(uiText.text("todo.note.put-away", { title: batch.title || uiText.text("todo.batch.default-title", { count: batch.materials.length }) }));
    return true;
  }
  if (data.todoIgnoreRest) {
    const rest = batch.candidates.filter(candidate => !candidate.decision && !choiceFor(page, candidate).picked);
    await decide(page, batch, rest.map(candidate => ({ candidate_id: candidate.candidate_id, action: "ignore" })), uiText.text("todo.note.ignored-many", { count: rest.length }));
    return true;
  }
  await decide(page, batch, keptDecisions(page, batch), uiText.text("todo.note.processed", { what: applyLabel(page, batch) }));
  return true;
};

const reminderControls: Command = async (page, button) => {
  const { state } = page, data = button.dataset;
  const reminder = state.reminders.find(entry => [data.todoReminderDone, data.todoReminderAck, data.todoReminderClose, data.todoReminderLater].includes(entry.item.id));
  if (!reminder) return false;
  const item = reminder.item;
  if (data.todoReminderAck) { await page.request("POST", `/items/${encodeURIComponent(item.id)}/acknowledge`, { remind_at: item.remind_at }).finally(() => page.loadReminders()); return true; }
  if (data.todoReminderDone) { await page.setStatus(item.id, "done"); return true; }
  const remindAt = data.todoReminderLater ? laterOptions().find(([key]) => key === data.todoReminderAt)?.[2].toISOString() ?? null : null;
  if (data.todoReminderLater) { closeMenu(button); if (!remindAt) { page.renderReminders(); return true; } }
  const payload = await page.post<ItemPayload>(item, "", { remind_at: remindAt });
  await page.load();
  if (state.selected?.id === item.id) await page.openDetail(item.id, true);
  page.showNote(remindAt ? uiText.text("todo.note.remind-again", { time: page.timeLabel(remindAt), title: item.title }) : uiText.text("todo.note.remind-off", { title: item.title }), { undo: undoOf(payload) });
  return true;
};

const batchControls: Command = async (page, button) => {
  if (!button.matches("[data-todo-batch-action]")) return false;
  const action = button.dataset.todoBatchAction;
  if (action === "done") await page.runBatch({ status: "done" }, count => uiText.text("todo.note.batch-done", { count }));
  if (action === "shift") await page.runBatch({ shift_days: 1 }, count => uiText.text("todo.note.batch-shift", { count }));
  if (action === "today") await page.runBatch({ planned_date: page.state.today }, count => uiText.text("todo.note.batch-today", { count }));
  if (action === "unplan") await page.runBatch({ planned_date: null }, count => uiText.text("todo.note.batch-unplan", { count }));
  if (action === "archive") await page.runBatch({ archive: true }, count => uiText.text("todo.note.batch-archive", { count }));
  return true;
};

const detailControls: Command = async (page, button) => {
  const { state } = page, data = button.dataset;
  if (button.matches("[data-todo-step]")) { await page.step(Number(data.todoStep)); return true; }
  if (data.todoOpenLinked) { await page.openLinked(data.todoOpenLinked); return true; }
  if (button.matches("[data-todo-draft-wait]") && state.selected?.status === "waiting") { await page.openNudge(state.selected); return true; }
  if (button.matches("[data-todo-edit-wait]")) {
    const wait = page.$("#todo-wait-edit");
    if (!wait.hidden && !page.field("waiting.address").reportValidity()) return true;
    wait.hidden = !wait.hidden;
    page.paintDraft();
    if (!wait.hidden) page.field("waiting.who").focus();
    return true;
  }
  if (button.matches("[data-todo-flag], [data-todo-important-flag]")) {
    const flag = page.field("important") as HTMLInputElement;
    flag.checked = !flag.checked;
    page.queueSave("important"); page.paintDraft();
    page.$(".todo-more > summary").focus();
    return true;
  }
  if (button.matches("[data-todo-show-history]")) {
    const history = page.$<HTMLDetailsElement>("[data-todo-history-fold]");
    history.open = true;
    history.querySelector("summary")?.focus();
    history.scrollIntoView({ block: "nearest" });
    return true;
  }
  if (button.matches("[data-todo-dates],[data-todo-dates-close]")) {
    const open = button.hasAttribute("data-todo-dates");
    page.$("#todo-dates").hidden = !open;
    page.$("[data-todo-dates]").setAttribute("aria-expanded", String(open));
    page.$(open ? '#todo-dates [data-todo-pop-open="planned"]' : ".todo-more > summary").focus();
    return true;
  }
  if (button.matches("[data-todo-delegate]") && state.selected) {
    const going = state.works.find(work => !["completed", "failed", "stopped"].includes(work.state));
    page.tellAssistant("delegate", state.selected, { materials: [page.material(state.selected)], ...(going ? { work_id: going.work_id } : {}) });
    return true;
  }
  if (button.matches("[data-todo-continue-work]") && state.selected) {
    page.tellAssistant("delegate", state.selected, { materials: [page.material(state.selected)], work_id: data.todoContinueWork });
    return true;
  }
  if (button.matches("[data-todo-repeat-here],[data-todo-repeat-label]") && state.selected) { await page.openRepeat(state.selected, button.matches("[data-todo-repeat-here]") ? "[data-todo-repeat-here]" : "[data-todo-repeat-label]"); return true; }
  if (button.matches("[data-todo-back]")) { await page.back(); return true; }
  return false;
};

const editorControls: Command = async (page, button) => {
  const { state } = page, data = button.dataset, current = state.selected;
  if (!current) return false;
  if (button.matches("[data-todo-status]")) { page.closePop(); if (data.todoStatus !== current.status) await page.setStatus(current.id, data.todoStatus ?? "open"); return true; }
  if (button.matches("[data-todo-history-more]")) { await page.moreHistory(); return true; }
  if (button.matches("[data-todo-revert]")) {
    const payload = await page.request<RevertPayload>("POST", "/revert", { change_id: data.todoRevert });
    await page.load();
    if (payload.removed_ids.includes(current.id)) { await page.closeDetail(); page.showNote(uiText.text("todo.note.create-undone")); }
    else { await page.openDetail(current.id); page.showNote(uiText.text("todo.note.undone")); }
    return true;
  }
  if (button.matches("[data-todo-link-pick]")) {
    const target = data.todoLinkPick ?? "", other = state.linkPool.find(entry => entry.id === target);
    page.closePop();
    await page.post(current, "/link", { add: { kind: "todo", subject: { kind: "todo_item", id: target }, title: other ? other.title : target, relation: state.linkRelation } });
    await page.openDetail(current.id);
    return true;
  }
  if (button.matches("[data-todo-unlink]")) { await page.post(current, "/link", { remove_link_id: data.todoUnlink }); await page.openDetail(current.id); return true; }
  if (button.matches("[data-todo-archive]")) {
    closeMenu(button);
    const payload = await page.post<ItemPayload>(current, "/archive", { archived: !current.archived_at });
    await page.load();
    await page.openDetail(payload.item.id);
    page.showNote(payload.item.archived_at ? uiText.text("todo.note.archived") : uiText.text("todo.note.restored"), { undo: undoOf(payload) });
    return true;
  }
  if (button.matches("[data-todo-reload],[data-todo-reload-here]")) {
    if (state.saving) await state.saving.catch(() => undefined);
    closeMenu(button);
    const refreshList = () => page.load().catch((error: Error) => page.showFailure(error));
    if (state.dirtyKeys.size) {
      await page.ask(uiText.text("todo.confirm.reload"), uiText.text("todo.action.reload"), async () => {
        await stopPendingSave(state);
        if (await page.reloadDetail(current.id)) await refreshList();
      });
    } else { await page.openDetail(current.id); await refreshList(); }
    return true;
  }
  if (button.matches("[data-todo-delete]")) {
    closeMenu(button);
    const title = current.title;
    const confirmed = await page.ask(uiText.text("todo.confirm.delete", { title }), uiText.text("todo.action.delete"), async () => {
      await stopPendingSave(state);
      if (state.selected) await page.post(state.selected, "/delete");
    }, "danger");
    if (!confirmed) return true;
    state.dirtyKeys = new Set();
    await page.closeDetail();
    await page.load();
    page.showNote(uiText.text("todo.note.deleted", { title }));
    return true;
  }
  return false;
};

const CHAIN: Command[] = [listControls, reviewControls, reminderControls, detailControls, batchControls, editorControls];

/** One click on a button of the page. Anything but reload and delete first saves what is being typed. */
export async function runCommand(page: TodoPage, button: HTMLButtonElement): Promise<void> {
  if (button.closest(".todo-more")) closeMenu(button);
  if (!button.matches("[data-todo-reload],[data-todo-reload-here],[data-todo-delete]")) {
    try { await page.flush(); } catch { page.closePop(); return; }
  }
  try { for (const command of CHAIN) if (await command(page, button)) return; }
  catch (error) {
    if (isAbort(error)) return;
    if (page.state.selected && button.closest("[data-todo-stage-workspace]")) page.detailFailure(error);
    else page.showFailure(error);
    if ((error as { code?: string }).code === "todo.conflict") void page.load().catch(() => undefined);
  }
}
