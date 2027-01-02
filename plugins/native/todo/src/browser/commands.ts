import { isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { TodoBatch } from "../contract.js";
import { laterOptions } from "./list-rows.js";
import { arrive, closeMenu, showAfterChange, undoOf, type ApplyPayload, type CandidateDecision, type ItemPayload, type RevertPayload, type TodoPage } from "./page.js";
import { applyLabel, choiceFor, choiceKey, keptDecisions, showAppliedBatch } from "./review.js";

const uiText = globalThis.t;

async function decide(page: TodoPage, batch: TodoBatch, decisions: CandidateDecision[] | null, text: string): Promise<void> {
  // Closing affects every undecided suggestion. Applying a selection only locks those choices.
  const choices = decisions
    ? decisions.map(decision => page.state.choices.get(choiceKey(batch, decision.candidate_id))!)
    : batch.candidates.filter(item => !item.decision).map(item => choiceFor(page, batch, item));
  const { closingBatches } = page.state;
  if (closingBatches.has(batch.batch_id) || (decisions && !choices.length) || choices.some(choice => choice.submitting)) return;
  // A batch can contain only an unstructured reply and no choices at all.
  if (!decisions) closingBatches.add(batch.batch_id);
  for (const choice of choices) choice.submitting = true;
  page.renderReview();
  const path = `/organize/${encodeURIComponent(batch.batch_id)}`;
  const unlock = () => {
    if (!decisions) closingBatches.delete(batch.batch_id);
    for (const choice of choices) choice.submitting = false;
  };
  let payload: ApplyPayload | { batch: TodoBatch };
  try {
    payload = decisions ? await page.request<ApplyPayload>("POST", path + "/apply", { decisions })
      : await page.request<{ batch: TodoBatch }>("POST", path + "/close", {});
  } catch (error) {
    unlock();
    if (page.host.scope.alive) page.renderReview();
    throw error;
  }
  unlock();
  if (!page.host.scope.alive) return;
  // Keep the person's draft for Undo, never an earlier acceptance of a protected change.
  for (const choice of choices) choice.accept.clear();
  showAppliedBatch(page, payload.batch);
  if (!("change_batch_id" in payload)) return showAfterChange(page, text);
  const undo = { batch_id: payload.change_batch_id };
  page.showNote(text, { undo });
  await showAfterChange(page, text, { undo, refreshQuietly: () => page.load() });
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
  if (button.matches("[data-todo-view],[data-todo-archived-only]")) {
    page.closeSide();
    state.view = data.todoView ?? (state.view === "archived" ? "closed" : "archived");
    state.picked.clear();
    await page.load();
    return true;
  }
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
  if (button.matches("[data-todo-read-back]")) {
    const undo = state.undo;
    button.disabled = true;
    button.textContent = uiText.text("common.reading.working");
    try {
      await page.load();
      if (state.selected) await page.refreshDetail(page.host.scope.signal);
      if (button.isConnected) page.showNote(uiText.text("todo.note.refreshed"), { undo });
    } catch (error) {
      if (!isAbort(error) && button.isConnected) page.showNote(uiText.text("todo.note.refresh-failed"), { undo, refresh: true });
    }
    return true;
  }
  if (button.matches("[data-todo-undo]") && state.undo) {
    const target = state.undo;
    page.showNote(uiText.text("todo.note.undoing"));
    let payload: RevertPayload;
    try { payload = await page.request<RevertPayload>("POST", "/revert", target); }
    catch (error) {
      if (isAbort(error)) return true;
      if (stepOf(error) !== "check_result") page.showNote(uiText.text("todo.error.request"), { failure: { error }, undo: target });
      else {
        // The write may have arrived. Only offer a read until the person can inspect the current state.
        await page.load().catch(() => undefined);
        page.showNote(uiText.text("todo.note.undo-unknown"), { refresh: true });
      }
      return true;
    }
    await showAfterChange(page, uiText.text("todo.note.undone"), {
      ids: payload.items.map(item => item.id), removed: payload.removed_ids, refreshFailure: uiText.text("todo.note.undo-refresh-failed"),
    });
    return true;
  }
  if (button.matches("[data-todo-done]")) { await page.completeRow(data.todoDone ?? ""); return true; }
  if (button.matches("[data-todo-search-clear]")) { state.query = el.search.value = ""; state.picked.clear(); await page.loadList(); el.search.focus(); return true; }
  return false;
};

const reviewControls: Command = async (page, button) => {
  const { state } = page, data = button.dataset;
  const candidateId = data.todoCandidateIgnore || data.todoCandidateEditToggle || data.todoCandidateSuggest || data.candidate;
  const owner = candidateId ? page.candidateOf(button, candidateId) : null;
  if (owner && candidateId) {
    const { batch, candidate } = owner, choice = choiceFor(page, batch, candidate);
    if (choice.submitting) return true;
    if (data.todoCandidateIgnore) { await decide(page, batch, [{ candidate_id: candidateId, action: "ignore" }], uiText.text("todo.note.ignored-one", { title: candidate.title })); return true; }
    if (data.todoCandidateEditToggle) { choice.editing = !choice.editing; page.renderReview(); return true; }
    if (data.todoCandidateSuggest) { choice.edits.planned_date = candidate.suggested_date; page.renderReview(); return true; }
  }
  const batchId = data.todoApply || data.todoIgnoreRest || data.todoCloseBatch;
  const batch = batchId ? state.batches.find(entry => entry.batch_id === batchId) : null;
  if (!batch) return false;
  if (data.todoCloseBatch) {
    await decide(page, batch, null, uiText.text("todo.note.put-away", { title: batch.title || uiText.text("todo.batch.default-title", { count: batch.materials.length }) }));
    return true;
  }
  if (data.todoIgnoreRest) {
    const rest = batch.candidates.filter(candidate => !candidate.decision && !choiceFor(page, batch, candidate).picked);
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
  if (data.todoReminderAck) {
    const refresh = () => Promise.all([page.loadReminders(), page.loadList()]);
    try { await page.request("POST", `/items/${encodeURIComponent(item.id)}/acknowledge`, { remind_at: item.remind_at }); }
    catch (error) {
      // A reminder can have moved since it was shown. Reread it without masking the original refusal.
      await refresh().catch(() => undefined);
      throw error;
    }
    await showAfterChange(page, uiText.text("todo.note.remind-ack", { title: item.title }), { refreshQuietly: refresh });
    return true;
  }
  if (data.todoReminderDone) { await page.setStatus(item.id, "done"); return true; }
  const remindAt = data.todoReminderLater ? laterOptions().find(([key]) => key === data.todoReminderAt)?.[2].toISOString() ?? null : null;
  if (data.todoReminderLater) { closeMenu(button); if (!remindAt) { page.renderReminders(); return true; } }
  const payload = await page.post<ItemPayload>(item, "", { remind_at: remindAt });
  const result = remindAt ? uiText.text("todo.note.remind-again", { time: page.timeLabel(remindAt), title: item.title }) : uiText.text("todo.note.remind-off", { title: item.title });
  await showAfterChange(page, result, { ids: [item.id], undo: undoOf(payload) });
  return true;
};

async function batchControls(page: TodoPage, button: HTMLButtonElement) {
  const { batchBar } = page.el, { picked } = page.state;
  if (batchBar.ariaBusy === "true" || !picked.size) return;
  // The selection belongs to the press, even if the detail editor must finish saving first.
  const ids = [...picked];
  const submit = async (change: Record<string, unknown>, doneText: (count: number) => string) => {
    try { await page.flush(); } catch { page.closePop(); return; }
    const payload = await page.request<{ changed_count: number; batch_id: string | null }>("POST", "/batch", { ids, change });
    if (!page.host.scope.alive) return;
    for (const id of ids) picked.delete(id);
    page.paintPicks();
    const undo = payload.batch_id ? { batch_id: payload.batch_id } : null;
    await showAfterChange(page, undo ? doneText(payload.changed_count) : uiText.text("todo.note.batch-unchanged"), { ids, undo });
  };
  const run = async () => {
    const action = button.dataset.todoBatchAction;
    if (action === "done") return submit({ status: "done" }, count => uiText.text("todo.note.batch-done", { count }));
    if (action === "shift") return submit({ shift_days: 1 }, count => uiText.text("todo.note.batch-shift", { count }));
    if (action === "today") return submit({ planned_date: page.state.today }, count => uiText.text("todo.note.batch-today", { count }));
    if (action === "unplan") return submit({ planned_date: null }, count => uiText.text("todo.note.batch-unplan", { count }));
    if (action === "restore") return submit({ archive: false }, count => uiText.text("todo.note.batch-restore", { count }));
    if (action === "archive") return submit({ archive: true }, count => uiText.text("todo.note.batch-archive", { count }));
  };
  const others = [...batchBar.querySelectorAll<HTMLButtonElement>("[data-todo-batch-action]:enabled")].filter(other => other !== button);
  batchBar.ariaBusy = "true";
  for (const other of others) other.disabled = true;
  try { await (window.molisBusy ? window.molisBusy(button, run) : run()); }
  finally {
    for (const other of others) other.disabled = false;
    batchBar.ariaBusy = null;
  }
}

const detailControls: Command = async (page, button) => {
  const { state } = page, data = button.dataset;
  if (button.matches("[data-todo-open-linked]")) { await page.openDetail(data.todoOpenLinked ?? ""); return true; }
  if (button.matches("[data-todo-works-retry]") && state.selected) {
    if (await page.loadWorks(state.selected)) page.el.workspace.querySelector<HTMLElement>("[data-todo-continue-work], [data-todo-delegate]:not([hidden])")?.focus();
    return true;
  }
  if (button.matches("[data-todo-delegate]") && state.selected) {
    // Read first: work already going on this to-do is gone on with, and nothing is handed over while that is not known.
    button.disabled = true;
    const { id } = state.selected, known = await page.loadWorks(state.selected).finally(() => { button.disabled = false; });
    if (!known || state.selected?.id !== id) return true;
    const going = state.works.find(work => !["completed", "failed", "stopped"].includes(work.state));
    page.tellAssistant("delegate", state.selected, { materials: [page.material(state.selected)], ...(going ? { work_id: going.work_id } : {}) });
    return true;
  }
  if (button.matches("[data-todo-continue-work]") && state.selected) {
    page.tellAssistant("delegate", state.selected, { materials: [page.material(state.selected)], work_id: data.todoContinueWork });
    return true;
  }
  if (button.matches("[data-todo-repeat-here]") && state.selected) { await page.openRepeat(state.selected, "[data-todo-repeat-here]"); return true; }
  if (button.matches("[data-todo-back]")) { await page.closeDetail(); return true; }
  return false;
};

const editorControls: Command = async (page, button) => {
  const { state } = page, data = button.dataset, current = state.selected;
  if (!current) return false;
  if (button.matches("[data-todo-status]")) { page.closePop(); if (data.todoStatus !== current.status) await page.setStatus(current.id, data.todoStatus ?? "open"); return true; }
  if (button.matches("[data-todo-history-more]")) { await page.moreHistory(); return true; }
  if (button.matches("[data-todo-revert]")) {
    const payload = await page.request<RevertPayload>("POST", "/revert", { change_id: data.todoRevert });
    const result = payload.removed_ids.includes(current.id) ? uiText.text("todo.note.create-undone") : uiText.text("todo.note.undone");
    await showAfterChange(page, result, { ids: [current.id], removed: payload.removed_ids });
    return true;
  }
  if (data.todoLinkPick || data.todoUnlink) {
    const ticket = state.detailTicket, target = data.todoLinkPick;
    if (target) page.closePop();
    const payload = await page.post(current, "/link", target ? {
      add: { kind: "todo", subject: { kind: "todo_item", id: target }, title: state.linkPool.find(entry => entry.id === target)?.title ?? target, relation: state.linkRelation },
    } : { remove_link_id: data.todoUnlink });
    const result = uiText.text(target ? "todo.note.linked" : "todo.note.unlinked", { title: current.title });
    await showAfterChange(page, result, { undo: undoOf(payload), refreshQuietly: async () => {
      if (state.selected?.id === current.id && state.detailTicket === ticket) await page.openDetail(current.id, true);
    } });
    return true;
  }
  if (button.matches("[data-todo-archive]")) {
    closeMenu(button);
    const payload = await page.post<ItemPayload>(current, "/archive", { archived: !current.archived_at });
    const result = payload.item.archived_at ? uiText.text("todo.note.archived") : uiText.text("todo.note.restored");
    await showAfterChange(page, result, { ids: [current.id], undo: undoOf(payload) });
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
    let deleted = false;
    const confirmed = await page.ask(uiText.text("todo.confirm.delete", { title }), uiText.text("todo.action.delete"), async () => {
      if (state.selected?.id !== current.id) return;
      await stopPendingSave(state);
      if (state.selected?.id !== current.id) return;
      await page.post(current, "/delete", { read_revision: current.revision });
      deleted = true;
    }, "danger");
    if (!confirmed || !deleted) return true;
    if (state.selected?.id === current.id) {
      state.dirtyKeys = new Set();
      await page.closeDetail();
    }
    await showAfterChange(page, uiText.text("todo.note.deleted", { title }));
    return true;
  }
  return false;
};

const CHAIN: Command[] = [listControls, reviewControls, reminderControls, detailControls, editorControls];

/** One click on a button of the page. Anything but reload and delete first saves what is being typed. */
export async function runCommand(page: TodoPage, button: HTMLButtonElement): Promise<void> {
  try {
    if (button.matches("[data-todo-batch-action]")) return await batchControls(page, button);
    if (!button.matches("[data-todo-read-back],[data-todo-reload],[data-todo-reload-here],[data-todo-delete]")) {
      try { await page.flush(); } catch { page.closePop(); return; }
    }
    for (const command of CHAIN) if (await command(page, button)) return;
  } catch (error) {
    if (isAbort(error)) return;
    if (page.state.selected && button.closest("[data-todo-stage-workspace]")) page.detailFailure(error);
    else page.showFailure(error);
    if ((error as { code?: string }).code === "todo.conflict") void page.load().catch(() => undefined);
  }
}
