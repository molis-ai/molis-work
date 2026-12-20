import { isAbort, setHtmlIfChanged, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { liveMarks } from "@molis-ai/molis-work-plugin-sdk/merge";
import { renderNote } from "@molis-ai/molis-work-plugin-sdk/ui";
import { TODO_PLUGIN_ID, type TodoItem } from "../contract.js";
import { paintDraft } from "./detail-head.js";
import { installWorks, renderHistory, renderLinks, renderSources, renderWorks } from "./detail-panels.js";
import { installPops } from "./detail-pops.js";
import { arrive, fitArea, fromLocalInput, make, toLocalInput } from "./dom.js";
import { undoOf } from "./page.js";
import type { DetailPayload, ItemPayload, TodoPage } from "./types.js";
import { showsText } from "../visible-text.js";

const uiText = globalThis.t;

/** The material the Assistant is handed with a todo: its words, dates, who it waits on, notes, sources and links. */
function todoMaterial(page: TodoPage, item: TodoItem) {
  const field = (key: string, value: string) => uiText.text("common.punctuation.label-value", { label: uiText.text(key), value });
  return {
    title: uiText.text("todo.material.title", { title: item.title }),
    text: [
      field("todo.field.what", item.title),
      field("todo.field.status", page.statusName(item.status)),
      item.due_date ? field("todo.field.due-date", item.due_date + (item.due_time ? ` ${item.due_time}` : "")) : "",
      item.planned_date ? field("todo.field.planned-date-long", item.planned_date) : "",
      item.waiting ? field("todo.field.waiting-who", item.waiting.what ? uiText.text("todo.material.waiting", { who: item.waiting.who, what: item.waiting.what }) : item.waiting.who) : "",
      item.notes ? field("todo.field.notes", item.notes) : "",
      ...item.sources.filter((source) => !source.manually_entered).map((source) => {
        const sourceTitle = source.title || (source.plugin_id === TODO_PLUGIN_ID && "key" in source.label_ref && source.label_ref.key === "todo.source.assistant"
          ? uiText.text("todo.source.created-by-assistant")
          : globalThis.say.text(source.label_ref));
        return field("todo.source.title", sourceTitle + (source.reason ? uiText.text("common.punctuation.in-parens", { value: source.reason }) : ""))
          + (source.excerpt ? `\n${uiText.text("common.punctuation.quoted", { value: source.excerpt })}` : "");
      }),
      ...item.links.map((link) => field("todo.link.title", link.title)),
    ].filter(Boolean).join("\n"),
  };
}

/** The fields the person changed in the editor, as the patch to send (empty text clears a date; a title or notes is kept as typed). */
function patchFromEditor(page: TodoPage): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const name of page.state.dirtyKeys) {
    if (name === "waiting") patch.waiting = { who: page.field("waiting.who").value.trim(), what: page.field("waiting.what").value.trim(), follow_up_on: page.field("waiting.follow_up_on").value || null };
    else if (name === "important") patch.important = (page.field("important") as HTMLInputElement).checked;
    else if (name === "remind_at") patch.remind_at = fromLocalInput(page.field("remind_at").value);
    else if (name === "title" || name === "notes") patch[name] = page.field(name).value;
    else patch[name] = page.field(name).value || null;
  }
  return patch;
}

/**
 * What another writer changed that the person had not seen, kept beside the field the save merged it into: the other
 * title under the title, and each run of their lines in the notes (as long as those lines still stand) under the notes.
 */
function paintOtherEdits(page: TodoPage): void {
  const item = page.state.selected;
  const title = item?.other_title ? [uiText.text("todo.detail.other-title", { title: item.other_title })] : [];
  const notes = item ? liveMarks(page.field("notes").value, item.notes_marks).map((mark) => uiText.text("todo.detail.other-edit", { line: mark.start + 1, text: mark.text.trim() })) : [];
  for (const [box, lines] of [[page.$("[data-todo-title-other]"), title], [page.$("[data-todo-notes-marks]"), notes]] as const)
    setHtmlIfChanged(box, lines.map((text) => renderNote({ text })).join(""));
}

/** The open todo: its editor with saving, sources, works, links and history. */
export function installDetail(page: TodoPage): void {
  const { el, state } = page;
  installWorks(page);
  page.paintDraft = () => paintDraft(page);
  installPops(page);
  const title = page.field("title"), notes = page.field("notes");
  const titleError = (on: boolean) => {
    title.setAttribute("aria-invalid", String(on));
    page.$("[data-todo-title-error]").hidden = !on;
  };

  // Where the save stands, said on its own at the top right; the todo's status is the chip under the title.
  page.paintSave = () => {
    const { saving, dirtyKeys } = state;
    const at = saving ? "saving" : dirtyKeys.size ? "unsaved" : "saved";
    const text = make("span", "", uiText.text(at === "saving" ? "todo.save.saving" : at === "unsaved" ? "todo.save.unsaved" : "todo.save.saved"));
    if (el.saveStatus.dataset.mwState !== at) { el.saveStatus.dataset.mwState = at; el.saveStatus.replaceChildren(text); }
    page.publishContext();
  };

  // The note about what just happened shows over the open todo too: beside it the list may be out of sight.
  const toast = page.$("[data-todo-toast]"), listNote = page.showNote;
  let toastTimer = 0;
  page.host?.scope?.own?.(() => { clearTimeout(toastTimer); toastTimer = 0; });
  page.showNote = (text, options = {}) => {
    if (options.failure && isAbort(options.failure.error)) return;
    listNote(text, options);
    clearTimeout(toastTimer);
    toastTimer = 0;
    toast.hidden = !text || el.workspace.hidden;
    const words = page.$("[data-todo-toast-text]");
    toast.firstElementChild?.classList.toggle("is-error", Boolean(options.failure));
    page.$("[data-todo-toast] [data-todo-undo]").hidden = !options.undo;
    if (options.failure) {
      if (!toast.hidden) molisWorkRequest.toast(words, options.failure.error, text, { ms: 8000, steps: options.failure.steps });
      return;
    }
    words.textContent = text;
    if (text) toastTimer = window.setTimeout(() => { toastTimer = 0; toast.hidden = true; }, options.undo ? 12000 : 4000);
  };

  const fillEditor = (item: TodoItem) => {
    const switching = !state.selected || state.selected.id !== item.id;
    state.selected = item;
    state.read = { revision: item.revision, title: item.title, notes: item.notes };
    state.dirtyKeys = new Set();
    clearTimeout(state.saveTimer);
    state.saveTimer = 0;
    const opening = el.workspace.hidden;
    el.bench.setAttribute("data-expanded", "true");
    el.workspace.hidden = false;
    if (opening) arrive(el.workspace);
    el.heading.textContent = item.title;
    title.value = item.title;
    notes.value = item.notes;
    page.field("due_date").value = item.due_date || "";
    page.field("due_time").value = item.due_time || "";
    page.field("planned_date").value = item.planned_date || "";
    page.field("remind_at").value = toLocalInput(item.remind_at);
    (page.field("important") as HTMLInputElement).checked = item.important;
    page.field("waiting.who").value = item.waiting ? item.waiting.who : "";
    page.field("waiting.what").value = item.waiting ? item.waiting.what : "";
    page.field("waiting.follow_up_on").value = item.waiting && item.waiting.follow_up_on ? item.waiting.follow_up_on : "";
    titleError(false);
    fitArea(title);
    fitArea(notes);
    if (switching) {
      page.closePop();
      page.$<HTMLDetailsElement>("[data-todo-history-fold]").open = false;
      page.$("[data-todo-scroll]").scrollTop = 0;
      toast.hidden = true;
    }
    renderSources(page, item);
    renderLinks(page, item);
    renderHistory(page);
    paintOtherEdits(page);
    if (switching) state.works = [];
    renderWorks(page);
    page.detailHint("");
    page.paintSave();
    el.rowsEl.querySelectorAll<HTMLElement>("[data-todo-row]").forEach((row) => row.classList.toggle("is-current", row.dataset.todoRow === item.id));
  };

  let opening = 0, historyDepth = 0;
  const detailPath = (id: string) => `/items/${encodeURIComponent(id)}`;
  const readItem = (id: string, signal?: AbortSignal) => {
    const size = id === state.selected?.id && historyDepth ? `?page_size=${historyDepth}` : "";
    return page.request<DetailPayload>("GET", detailPath(id) + size, undefined, signal);
  };
  const adoptDetail = (payload: DetailPayload) => {
    if (state.selected?.id !== payload.item.id) historyDepth = 0;
    state.history = payload.history;
    state.related = payload.related;
    state.backlinks = payload.backlinks;
    return payload.item;
  };
  const readForOpen = async (id: string) => {
    const ticket = ++state.detailTicket;
    opening = ticket;
    try {
      const payload = await readItem(id);
      if (ticket !== state.detailTicket) return;
      return payload;
    } finally { if (opening === ticket) opening = 0; }
  };
  page.openDetail = async (id, keepEdits) => {
    const payload = await readForOpen(id);
    if (!payload) return;
    if (state.selected && (state.dirtyKeys.size || state.saving)) {
      if (keepEdits && state.selected.id === id) state.selected = adoptDetail(payload);
      page.paintSave();
      return;
    }
    fillEditor(adoptDetail(payload));
    await page.loadWorks(payload.item);
  };
  page.reloadDetail = async (id) => {
    const selected = state.selected, draft = state.dirtyKeys;
    if (selected?.id !== id) return false;
    const payload = await readForOpen(id);
    if (!payload || state.selected !== selected || state.dirtyKeys !== draft || state.saving) return false;
    fillEditor(adoptDetail(payload));
    await page.loadWorks(payload.item);
    return true;
  };
  page.moreHistory = async () => {
    const selected = state.selected, cursor = state.history.next_cursor, ticket = state.detailTicket;
    if (!selected || cursor === null) return;
    const payload = await page.request<DetailPayload>("GET", detailPath(selected.id) + "?" + new URLSearchParams({ cursor }));
    if (ticket !== state.detailTicket || state.selected?.id !== selected.id || state.history.next_cursor !== cursor) return;
    state.history = { ...payload.history, items: [...state.history.items, ...payload.history.items] };
    historyDepth = state.history.items.length;
    renderHistory(page);
  };
  page.refreshDetail = async (signal) => {
    const selected = state.selected, ticket = state.detailTicket;
    if (!selected || opening || signal.aborted) return;
    const current = () => !signal.aborted && ticket === state.detailTicket && state.selected === selected;
    let payload: DetailPayload;
    try { payload = await readItem(selected.id, signal); }
    catch (error) {
      if (!current()) return;
      if (statusOf(error) !== 404 && statusOf(error) !== 403) throw error;
      if (state.dirtyKeys.size || state.saving) page.detailFailure(error);
      else hideDetail();
      return;
    }
    if (!current()) return;
    if (state.dirtyKeys.size || state.saving) {
      if (payload.item.revision !== selected.revision) page.detailHint(uiText.text("todo.note.changed-elsewhere"));
    } else if (payload.item.revision !== selected.revision || payload.item.reminder_acknowledged_at !== selected.reminder_acknowledged_at) {
      fillEditor(adoptDetail(payload));
    } else {
      state.related = payload.related;
      state.backlinks = payload.backlinks;
      renderLinks(page, selected);
    }
    await page.loadWorks(payload.item, signal);
  };

  page.flush = async () => {
    clearTimeout(state.saveTimer);
    state.saveTimer = 0;
    if (state.saving) await state.saving;
    const target = state.selected;
    if (!target || !state.dirtyKeys.size) return;
    if (state.dirtyKeys.has("title") && !showsText(title.value)) {
      // Said where it is: the title's own frame turns red and the reason sits under it; everything else typed stays.
      titleError(true);
      throw new Error(uiText.text("todo.error.title-empty"));
    }
    titleError(false);
    const patch = patchFromEditor(page);
    const read = state.read ?? { revision: target.revision, title: target.title, notes: target.notes };
    const sent = new Set(state.dirtyKeys);
    state.dirtyKeys = new Set();
    const run = async () => {
      let payload: ItemPayload;
      try {
        // Carries what the title and notes were typed against: what another writer changed since is merged in by line,
        // not overwritten and not refused (roadmap item 75).
        payload = await page.post(target, "", { ...patch, read_revision: read.revision, read_title: read.title, read_notes: read.notes });
      } catch (error) {
        for (const name of sent) state.dirtyKeys.add(name);
        const conflict = (error as { code?: string }).code === "todo.conflict";
        page.detailFailure(error, conflict);
        throw error;
      }
      if (!state.selected || state.selected.id !== target.id) return;
      const item = payload.item;
      state.selected = item;
      // A merged text is put in place in the field, unless the person typed on while it saved: then what they typed
      // stays, and the next save merges it against what this one sent.
      const next = { ...read };
      for (const name of ["title", "notes"] as const) {
        if (state.dirtyKeys.has(name)) {
          if (typeof patch[name] === "string") next[name] = patch[name];
          continue;
        }
        const area = name === "title" ? title : notes;
        if (area.value !== item[name]) {
          const start = area.selectionStart ?? 0, end = area.selectionEnd ?? start;
          area.value = item[name];
          area.setSelectionRange(Math.min(start, area.value.length), Math.min(end, area.value.length));
          fitArea(area);
        }
        next[name] = item[name];
      }
      if (!state.dirtyKeys.has("title") && !state.dirtyKeys.has("notes")) next.revision = item.revision;
      state.read = next;
      el.heading.textContent = item.title;
      paintOtherEdits(page);
      page.paintDraft();
      page.detailHint("");
      void page.load().catch(() => undefined);
      // Refresh history and backlinks best-effort after the confirmed write; a read failure here must never
      // re-mark already-saved fields dirty or re-send the mutation.
      try {
        const detail = await readItem(target.id);
        if (!state.selected || state.selected.id !== target.id) return;
        state.history = detail.history;
        state.related = detail.related;
        state.backlinks = detail.backlinks || [];
        renderHistory(page);
      } catch {
        // Leave the confirmed save state intact; subsequent refreshes will reload history and backlinks.
      }
    };
    state.saving = run().finally(() => { state.saving = null; page.paintSave(); });
    page.paintSave();
    await state.saving;
  };
  /** Saves soon after the person stops: text after a pause, a choice at once. */
  const queueSave = (name: string) => {
    state.dirtyKeys.add(name);
    page.paintSave();
    clearTimeout(state.saveTimer);
    state.saveTimer = window.setTimeout(() => { state.saveTimer = 0; void page.flush().catch(() => undefined); }, ["title", "notes", "waiting"].includes(name) ? 600 : 50);
  };
  page.queueSave = queueSave;
  page.paintOtherEdits = () => paintOtherEdits(page);

  const hideDetail = () => {
    state.detailTicket++;
    state.selected = null;
    page.closePop();
    el.bench.setAttribute("data-expanded", "false");
    el.workspace.hidden = true;
    el.rowsEl.querySelectorAll(".is-current").forEach((row) => row.classList.remove("is-current"));
    page.publishContext();
  };
  page.closeDetail = async () => {
    const ticket = ++state.detailTicket;
    await page.flush();
    if (ticket === state.detailTicket) hideDetail();
  };
  page.setStatus = async (id, status) => {
    const payload = await page.request<ItemPayload>("POST", `/items/${encodeURIComponent(id)}/status`, { status });
    await page.load();
    if (state.selected && state.selected.id === id) await page.openDetail(id, true);
    const title = payload.item.title;
    page.showNote(status === "done" ? uiText.text("todo.note.completed", { title }) : status === "open" ? uiText.text("todo.note.reopened", { title }) : uiText.text("todo.note.status-now", { title, status: page.statusName(status) }), { undo: undoOf(payload) });
    if (state.selected?.id === id) {
      // In the open todo: who is being waited for is asked at once, and a completion is felt on the chip.
      if (status === "waiting") page.field("waiting.who").focus();
      if (status === "done") arrive(page.$<HTMLElement>('[data-todo-pop-open="status"]'));
    }
    const row = el.rowsEl.querySelector<HTMLElement>(`[data-todo-row="${CSS.escape(id)}"]`);
    if (status === "done" && row && typeof window.molisCraft?.celebrate === "function") window.molisCraft.celebrate(row);
  };
  page.material = (item) => todoMaterial(page, item);
}
