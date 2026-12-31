import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { mergeWritten } from "@molis-ai/molis-work-plugin-sdk/merge";
import { createSaveWatcher, fieldAfterSave } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { required, type EditorBase, type LingguangPage, type SaveState, type Spark } from "./page.js";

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

/** The spark on screen, for the placement bar and the Assistant. */
function publishEditorContext(page: LingguangPage, unsaved: boolean): void {
  const { host, el, s } = page;
  const context: { plugin_id: string; surface_title: string; object?: { kind: string; id: string; version: string; title: string }; unsaved?: boolean } = {
    plugin_id: host.pluginId, surface_title: uiText.text("lingguang.page.title"),
  };
  if (s.selected) {
    context.object = { kind: "lingguang_spark", id: s.selected.id, version: s.selected.updated_at, title: el.titleInput.value || s.selected.title || uiText.text("lingguang.untitled") };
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
  const otherPane = el.workspace.querySelector<HTMLButtonElement>("[data-lingguang-other-pane]");
  if (otherPane) otherPane.disabled = blank;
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
  required(page.el.workbench, "[data-lingguang-heading]").toggleAttribute("data-draft-kept", state !== "failed");
  publishEditorContext(page, state !== "saved");
}

/** Puts a text into the field in place: the caret stays at the words it was in. */
function putText(field: HTMLTextAreaElement, text: string): void {
  const before = field.value, { selectionStart, selectionEnd } = field;
  if (before === text) return;
  const moved = (at: number) => text.startsWith(before.slice(0, at)) ? at : text.endsWith(before.slice(at)) ? text.length - (before.length - at) : Math.min(at, text.length);
  field.value = text;
  if (document.activeElement === field) field.setSelectionRange(moved(selectionStart), moved(selectionEnd));
  window.molisFit?.(field);
}

/** A save met a change made elsewhere: say what became of it, with one press to have it the other way. */
function sayMerged(page: LingguangPage, base: EditorBase, met: { readonly id: string; readonly body?: { readonly mine: string; readonly merged: string }; readonly title?: string }): void {
  const { host, el, s, request, api } = page, { id, body, title } = met;
  const said = [...(body ? [uiText.text("lingguang.save.merged")] : []), ...(title === undefined ? [] : [uiText.text("lingguang.save.title-kept", { title: title || uiText.text("lingguang.untitled") })])];
  host.showToast?.(said.join(" "), { duration: "long", undo: () => {
    if (s.editorBase === base) {
      // Taken out of what is on screen, so words typed since stay.
      if (body) putText(el.bodyInput, mergeWritten({ base: body.merged, mine: el.bodyInput.value, theirs: body.mine }));
      else putText(el.titleInput, title!);
      page.queueSave();
      return;
    }
    void request("POST", `${api}/${encodeURIComponent(id)}`, body ? { body: body.mine, read: { body: body.merged } } : { title })
      .then(() => page.loadList()).catch((error: unknown) => page.showFailure(error, uiText.text("lingguang.save.failed")));
  } });
}

function saveOpenSpark(page: LingguangPage, follow: (write: Promise<unknown> | null) => void, resetSaveLine: () => void): Promise<Spark | null> {
  const { el, s, request, api } = page;
  clearTimeout(s.saveTimer);
  const base = s.editorBase;
  if (!s.selected || !base || s.conversation) return Promise.resolve(null);
  const { id } = s.selected, open = () => s.editorBase === base;
  const written = () => ({ title: el.titleInput.value, body: el.bodyInput.value }), leaving = written();
  const settled = () => el.titleInput.value.trim() === base.read.title.trim() && el.bodyInput.value === base.read.body;
  const pending = s.saveQueue.then(async () => {
    // Behind another write, what the fields hold by now is what goes out: that write may have brought in a change made elsewhere.
    const { title, body } = open() ? written() : leaving, { read } = base;
    const sending = {
      // An emptied title is stored as the body's first line, so it goes along with every change of the body.
      ...(title.trim() !== read.title.trim() || !title.trim() && base.record.title ? { title } : {}),
      ...(body !== read.body ? { body, read: { body: read.body } } : {}),
    };
    if (sending.body === undefined && title.trim() === read.title.trim()) {
      if (open() && settled()) {
        if (s.saveState !== "saved") resetSaveLine();
        setEditorSave(page, "saved");
      }
      return base.record;
    }
    const sent = request<{ spark: Spark; previous: Spark }>("POST", `${api}/${encodeURIComponent(id)}`, sending);
    if (open()) { setEditorSave(page, "saving"); follow(sent); }
    const { spark, previous } = await sent;
    base.record = spark;
    // The fields stand on what was sent until what is stored has come into them.
    base.read = { title, body, stored: sending.title === undefined ? read.stored : spark.title };
    page.remember(spark, base);
    if (open()) {
      // An emptied title does not get its stored one while the person is naming the spark there.
      const next = title.trim() || document.activeElement !== el.titleInput ? fieldAfterSave(el.titleInput.value, title, spark.title) : title;
      if (el.titleInput.value === title && next !== title) { putText(el.titleInput, next); base.read.title = base.read.stored = spark.title; }
      if (el.bodyInput.value === body && !s.composing) { putText(el.bodyInput, spark.body); base.read.body = el.bodyInput.value; }
      if (settled()) { setEditorSave(page, "saved"); page.showNote("", false); }
    }
    const merged = sending.body !== undefined && spark.body !== body ? { mine: body, merged: spark.body } : undefined;
    const theirs = sending.title !== undefined && title.trim() && previous.title !== read.stored && previous.title !== spark.title ? previous.title : undefined;
    if (merged || theirs !== undefined) sayMerged(page, base, { id, body: merged, title: theirs });
    return spark;
  }).catch((error: unknown) => {
    if (open()) setEditorSave(page, "failed");
    throw error;
  });
  // Behind an earlier write, the save line waits for this one too.
  if (s.saveState !== "saved") s.writing = pending;
  s.saveQueue = pending.catch(() => {});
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
  const { life, el, s } = page;
  const saveWatcher = createSaveWatcher({
    line: el.saveStatus,
    words: { unsaved: uiText.text("lingguang.save.unsaved"), saving: uiText.text("lingguang.save.saving"), saved: uiText.text("lingguang.save.saved"),
      failed: uiText.text("lingguang.save.failed"), retry: uiText.text("lingguang.save.retry") },
    save: () => s.writing ?? Promise.resolve(),
    retry: () => void page.save().catch((error: unknown) => page.showFailure(error, uiText.text("lingguang.save.failed"))),
  });
  // A word still being composed is not written over; what came from elsewhere waits for the next save.
  for (const type of ["compositionstart", "compositionend"]) el.bodyInput.addEventListener(type, () => { s.composing = type === "compositionstart"; });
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

  page.dropBlank = id => dropBlankSpark(page, id);
  page.leaveBlank = () => leaveBlankSpark(page);
  page.leaveOnFold = () => queueMicrotask(() => {
    if (el.workbench.getAttribute("data-expanded") !== "false") return;
    if (s.conversation) {
      s.conversation = null;
      page.showChat(false);
      if (s.selected) el.titleEl.textContent = s.selected.title || uiText.text("lingguang.untitled");
    }
    void page.leaveBlank().catch(() => {});
  });
  page.resumeEditor = id => {
    const hadConversation = Boolean(s.conversation);
    if (hadConversation) {
      s.conversation = null;
      page.showChat(false);
      if (s.selected) el.titleEl.textContent = s.selected.title || uiText.text("lingguang.untitled");
    }
    if (!hadConversation && !el.workspace.hidden && el.workbench.getAttribute("data-expanded") === "true") return;
    revealEditor(el);
    page.showChat(false);
    if (hadConversation && s.selected) page.restoreReading();
    page.markSelected(id);
    publishEditorContext(page, s.saveState !== "saved");
  };
  // This view reuses the same fields. Save their state before a different spark or the talk takes their place.
  const positions = new Map<string, { top: number; start: number; end: number; ask: string }>();
  page.rememberReading = () => {
    if (!s.selected) return;
    const id = s.selected.id, saved = positions.get(id);
    if (s.conversation && saved) { saved.ask = el.askInput.value; return; }
    positions.set(id, { top: el.reader.scrollTop, start: el.bodyInput.selectionStart, end: el.bodyInput.selectionEnd, ask: el.askInput.value });
  };
  page.restoreReading = () => {
    const spot = positions.get(s.selected!.id);
    window.molisFit?.(el.titleInput);
    window.molisFit?.(el.bodyInput);
    if (spot && spot.start !== undefined) el.bodyInput.setSelectionRange(spot.start, spot.end);
    el.reader.scrollTop = spot?.top ?? 0;
  };
  page.fillEditor = (record, discussion) => {
    page.rememberReading();
    const left = s.selected && s.selected.id !== record.id ? s.selected.id : undefined;
    s.selected = record;
    if (left) page.showAsk(false);
    el.askInput.value = positions.get(record.id)?.ask ?? "";
    page.showDiscussion(discussion);
    const time = required<HTMLTimeElement>(el.workbench, "[data-lingguang-created]");
    time.dateTime = record.created_at;
    time.textContent = uiText.text("common.generated.formatted", { value: dateArg(record.created_at, "month-day-time") });
    el.titleInput.value = record.title;
    el.bodyInput.value = record.body || "";
    s.editorBase = { record, read: { title: el.titleInput.value, body: el.bodyInput.value, stored: record.title } };
    s.conversation = null;
    revealEditor(el);
    page.showChat(false);
    el.titleEl.textContent = record.title || uiText.text("lingguang.untitled");
    resetSaveLine();
    setEditorSave(page, "saved");
    page.restoreReading();
    page.markSelected(record.id);
    page.showLinks();
    void page.dropBlank(left);
  };
  page.closeWorkspace = () => {
    page.rememberReading();
    clearTimeout(s.saveTimer);
    s.selected = null;
    el.askInput.value = "";
    page.showDiscussion(undefined);
    el.links.replaceChildren();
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
  page.leaveEditing = async () => {
    if (!s.selected || s.conversation) return true;
    const base = s.editorBase;
    const stillHere = () => life.alive && s.editorBase === base && !s.conversation;
    const discard = async () => await page.ask(uiText.text("lingguang.dialog.discard-confirm"), uiText.text("lingguang.dialog.discard")) && stillHere();
    clearTimeout(s.saveTimer);
    if (s.saveState === "failed") return discard();
    try {
      // A pending write does not include text typed after it started.
      do {
        await page.save();
        if (!stillHere() || s.composing) return false;
      } while (s.saveState === "unsaved" || s.saveState === "saving");
      return s.saveState === "saved";
    } catch (error) {
      if (isAbort(error) || !stillHere()) return false;
      page.showFailure(error, uiText.text("lingguang.save.failed"));
      return discard();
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
