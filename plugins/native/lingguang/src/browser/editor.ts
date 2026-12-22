import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { createSaveWatcher } from "@molis-ai/molis-work-plugin-sdk/page-work";
import type { LingguangPage, SaveState, Spark } from "./page.js";

const uiText = globalThis.t;

const isBlank = (title: string, body: string, given: string): boolean =>
  !body.trim() && (!title.trim() || title === given);

function revealEditor({ workbench, workspace }: LingguangPage["el"]): void {
  workbench.setAttribute("data-expanded", "true");
  workspace.hidden = false;
}

function clearSaveStatus(saveStatus: HTMLElement): void {
  delete saveStatus.dataset.mwState;
  saveStatus.replaceChildren();
}

// "转为待办" puts the spark into the creation entry named todo from what the button carries, so it always carries what is on screen.
function syncTodoButton({ el, s }: LingguangPage): void {
  if (!s.selected) return;
  const button = el.todoButton, title = el.titleInput.value.trim(), body = el.bodyInput.value;
  button.dataset.contextId = s.selected.id;
  button.dataset.contextTitle = title || (body.trim().split(/\r?\n/)[0] ?? "");
  // The whole spark goes to the todo entry (decision 91).
  button.dataset.contextText = (el.titleInput.value + "\n" + body).trim();
}

/** The spark on screen, for the placement bar and the Assistant. */
function publishEditorContext(page: LingguangPage, unsaved: boolean): void {
  const { host, el, s } = page;
  const context: { plugin_id: string; surface_title: string; object?: { kind: string; id: string; version: string; title: string }; unsaved?: boolean } = {
    plugin_id: host.pluginId, surface_title: uiText.text("lingguang.page.title"),
  };
  if (s.selected) {
    context.object = { kind: "lingguang_spark", id: s.selected.id, version: s.selected.updated_at + ":" + (s.selected.status || "inbox"), title: el.titleInput.value || s.selected.title || uiText.text("lingguang.untitled") };
    if (unsaved) context.unsaved = true;
  }
  el.workbench.setAttribute("data-assistant-context", JSON.stringify(context));
  updateClosingBlank(page);
}

// Registered with the Host while the open spark is a blank one this page made and nothing has changed: the Host runs it when
// the page goes away (reload, window closed), so the list is what comes back.
function updateClosingBlank({ host, el, s }: LingguangPage): void {
  const record = s.selected ?? undefined;
  const given = record ? s.fresh.get(record.id) : undefined;
  const blank = record !== undefined && given !== undefined
    && isBlank(el.titleInput.value, el.bodyInput.value, given)
    && isBlank(record.title, record.body || "", given) && s.saveState === "saved";
  host.view.onClosing(blank ? { reference: { capability_id: "lingguang.revert" }, input: { id: record.id, expected_updated_at: record.updated_at } } : null);
}

async function dropBlankSpark(page: LingguangPage, id: string | undefined): Promise<void> {
  const { s, request, api } = page;
  const given = id ? s.fresh.get(id) : undefined;
  if (!id || given === undefined) return;
  s.fresh.delete(id);
  try {
    const { spark } = await request<{ spark: Spark }>("GET", `${api}/${encodeURIComponent(id)}`);
    if (!isBlank(spark.title, spark.body || "", given)) return;
    await request("POST", `${api}/discard`, { ids: [id], expected_updated_at: { [id]: spark.updated_at } });
    s.records = s.records.filter(item => item.id !== id);
    page.renderList();
  } catch { /* stays as it was */ }
}

async function leaveBlankSpark(page: LingguangPage): Promise<void> {
  const { el, s } = page;
  const id = s.selected?.id, given = id ? s.fresh.get(id) : undefined;
  if (!id || given === undefined || !isBlank(el.titleInput.value, el.bodyInput.value, given)) return;
  await page.save();
  if (s.selected?.id !== id) return;
  page.closeWorkspace();
  await dropBlankSpark(page, id);
}

function setEditorSave(page: LingguangPage, state: SaveState): void {
  page.s.saveState = state;
  // The title and body save themselves, so a reload (a language switch) loses nothing there, unless a save failed.
  page.el.workbench.querySelector('[data-lingguang-pane="editor"]')?.toggleAttribute("data-draft-kept", state !== "failed");
  publishEditorContext(page, state !== "saved");
}

function saveOpenSpark(page: LingguangPage, follow: (write: Promise<unknown> | null) => void, resetSaveLine: () => void): Promise<Spark | null> {
  const { el, s, request, api } = page;
  clearTimeout(s.saveTimer);
  const record = s.selected, base = s.editorBase;
  if (!record || !base || s.conversation) return Promise.resolve(null);
  const title = el.titleInput.value, body = el.bodyInput.value;
  const captured = base.record, queued = base.submitted;
  const submitted = base.submitted = { title, body };
  const pending = s.saveQueue.then(async () => {
    const current = base.record;
    const changed = {
      ...((captured.title !== title || (queued && queued.title !== title)) && current.title !== title ? { title } : {}),
      ...(((captured.body ?? "") !== body || (queued && queued.body !== body)) && (current.body ?? "") !== body ? { body } : {}),
    };
    if (!Object.keys(changed).length) {
      if (s.editorBase === base && el.titleInput.value === title && el.bodyInput.value === body) {
        if (s.saveState !== "saved") resetSaveLine();
        setEditorSave(page, "saved");
      }
      return current;
    }
    const sent = request<{ spark: Spark }>("POST", `${api}/${encodeURIComponent(record.id)}`, changed);
    if (s.editorBase === base) { setEditorSave(page, "saving"); follow(sent); }
    const payload = await sent;
    base.record = payload.spark;
    page.remember(payload.spark, base);
    if (s.editorBase === base) {
      if (el.titleInput.value === title && document.activeElement !== el.titleInput) el.titleInput.value = payload.spark.title;
      if (el.bodyInput.value === body && document.activeElement !== el.bodyInput) { el.bodyInput.value = payload.spark.body || ""; window.molisFit?.(el.bodyInput); }
    }
    if (s.editorBase === base && el.titleInput.value === title && el.bodyInput.value === body) {
      setEditorSave(page, "saved");
      page.showNote("", false);
    }
    return payload.spark;
  }).catch((error: unknown) => {
    if (s.editorBase === base) setEditorSave(page, "failed");
    throw error;
  });
  // Behind an earlier write, the save line waits for this one too.
  if (s.saveState !== "saved") s.writing = pending;
  s.saveQueue = pending.catch(() => {}).finally(() => { if (base.submitted === submitted) delete base.submitted; });
  return pending;
}

/**
 * The editor: the open spark, its autosave and the blank-spark discard.
 *
 * Leaving a blank spark (W2-18 decision 6): `fresh` holds the sparks 「记下」 made blank, with the title the Host gave them. When
 * the person leaves one (back to the list, another spark, another new one) it is read once more from the Host, and if that copy
 * still has no body and the given title or none, it is thrown away with lingguang.discard, without asking. The discard names the
 * updated_at of the copy that decided (expected_updated_at), and the Host refuses a spark that
 * has changed since: words that arrived from elsewhere between the read and the discard keep it. A spark that went into a
 * brainstorm is in use and stays. A failed read, a refused or a failed discard changes nothing.
 *
 * Leaving also means the surface going away. When the workbench hides this page (another plugin, Home, Settings) the open blank
 * spark is saved, the editor closed and the spark taken back the same way, so what comes back is the list. When the page itself
 * is going away (reload, window closed) there is no time to read the Host's copy: the copy this page last saw decides (its
 * updated_at is the one the discard names, so the Host refuses if the spark changed after that). The page registers its own
 * conditional cleanup while alive (`closingBlank`); the Host folds the editor and runs it before revoking the page. The workbench
 * keeps the open record of a plugin's page to reopen after a reload and forgets it when the page reports it is back at its list
 * (data-expanded false), and a record it still held would be asked for by id 1.5 s after the reload and answered 「这条灵光已丢掉
 * 或不存在」. A spark that stays (words on the screen or in the saved copy) keeps its editor and its record. A tab or window that
 * is only hidden is not leaving. Input and pending saves cancel the closing registration.
 *
 * The workbench's own ways back to the list (its Back button, ⌘[, the mouse back button, the plugin's name on the tab strip) say
 * "no item" with a select-item event and then fold the page without asking it to close the editor (`leaveOnFold`): once the fold
 * is done, the blank spark is left like any other. An event with no item that is not followed by a fold leaves it open.
 */
export function installEditor(page: LingguangPage): void {
  const { life, el, s, request, api } = page;
  const saveWatcher = createSaveWatcher({
    line: el.saveStatus,
    words: { unsaved: uiText.text("lingguang.save.unsaved"), saving: uiText.text("lingguang.save.saving"), saved: uiText.text("lingguang.save.saved"),
      failed: uiText.text("lingguang.save.failed"), retry: uiText.text("lingguang.save.retry") },
    save: () => s.writing ?? Promise.resolve(),
    retry: () => void page.save().catch((error: unknown) => page.showFailure(error, uiText.text("lingguang.save.failed"))),
  });
  life.own(() => { clearTimeout(s.saveTimer); saveWatcher.dispose(); s.autosave = null; });
  /** The save line of the spark now open. 「重试」 on it sends the same words again. */
  const watchSave = () => {
    s.writing = null;
    s.autosave = saveWatcher.watch();
  };
  /** The save line follows this write; `null` is a write that turned out to have nothing to send. */
  const follow = (write: Promise<unknown> | null) => { s.writing = write; void saveWatcher.flush(); };
  /** Returns the save line to quiet/idle without flashing "Saved" when edits were reverted back to the saved copy. */
  const resetSaveLine = () => { clearSaveStatus(el.saveStatus); watchSave(); };

  page.syncTodo = () => syncTodoButton(page);
  page.dropBlank = id => dropBlankSpark(page, id);
  page.leaveBlank = () => leaveBlankSpark(page);
  page.leaveOnFold = () => queueMicrotask(() => {
    if (el.workbench.getAttribute("data-expanded") === "false") void page.leaveBlank().catch(() => {});
  });
  page.resumeEditor = id => {
    if (!el.workspace.hidden) return;
    revealEditor(el);
    page.markSelected(id);
    publishEditorContext(page, s.saveState !== "saved");
  };
  page.openRecord = async id => {
    const { spark } = await request<{ spark: Spark }>("GET", `${api}/${encodeURIComponent(id)}`);
    if (spark.status !== "inbox") return false;
    page.fillEditor(spark);
    return true;
  };
  page.fillEditor = record => {
    const left = s.selected && s.selected.id !== record.id ? s.selected.id : undefined;
    s.selected = record;
    s.editorBase = { record };
    s.conversation = null;
    revealEditor(el);
    page.showChat(false);
    el.titleEl.textContent = record.title || uiText.text("lingguang.untitled");
    resetSaveLine();
    setEditorSave(page, "saved");
    el.titleInput.value = record.title;
    el.bodyInput.value = record.body || "";
    window.molisFit?.(el.bodyInput);
    page.syncTodo();
    page.markSelected(record.id);
    void page.dropBlank(left);
  };
  page.closeWorkspace = () => {
    clearTimeout(s.saveTimer);
    s.selected = null;
    s.editorBase = null;
    s.conversation = null;
    saveWatcher.dispose();
    s.autosave = null;
    s.saveState = "saved";
    clearSaveStatus(el.saveStatus);
    s.picks.clear();
    el.workbench.setAttribute("data-expanded", "false");
    el.workspace.hidden = true;
    page.showChat(false);
    page.showAsk(false);
    page.markSelected("");
    page.paintPicks();
    publishEditorContext(page, false);
  };
  page.save = () => saveOpenSpark(page, follow, resetSaveLine);
  page.leaveEditing = async signal => {
    if (!s.selected || s.conversation) return true;
    if (!life.alive || signal?.aborted) return false;
    clearTimeout(s.saveTimer);
    if (s.saveState === "failed") {
      return page.ask(uiText.text("lingguang.dialog.discard-confirm"), uiText.text("lingguang.dialog.discard"), signal);
    }
    try {
      await page.save();
      return !signal?.aborted && life.alive;
    } catch (error) {
      if (isAbort(error) || signal?.aborted || !life.alive) return false;
      page.showFailure(error, uiText.text("lingguang.save.failed"));
      return page.ask(uiText.text("lingguang.dialog.discard-confirm"), uiText.text("lingguang.dialog.discard"), signal);
    }
  };
  page.queueSave = () => {
    setEditorSave(page, "unsaved");
    saveWatcher.markDirty();
    clearTimeout(s.saveTimer);
    s.saveTimer = setTimeout(() => {
      void page.save().catch((error: unknown) => page.showFailure(error, uiText.text("lingguang.save.failed")));
    }, 400);
  };
  // The title and body save after a pause: a reload (a language switch) saves them now, and waits for it.
  saveOnDraftFlush(document, () => page.save(), page.life.signal);
}
