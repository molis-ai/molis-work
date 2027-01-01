import type { DirectoryPageQuery } from "@molis-ai/molis-work-plugin-sdk";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createSaveWatcher, fieldAfterSave, type SaveWatcher } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { fieldText } from "../whole-characters.js";
import { pageTail } from "./page.js";
import type { PagesPage } from "./page.js";
import type { ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTarget, Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { readAllPages, statusOf } from "./dom.js";
import type { ArtifactPinResult } from "@molis-ai/molis-work-contracts/platform/actions";
import type { DocumentAnswer, Draft, PagesFolder, PagesRecord, PlacedDetail } from "./dom.js";
import { renderList } from "./list.js";
import { noteFailure, showNote } from "./notes.js";
import { keepDraft, saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { closeCreate, closeMore, closeMove, markSelected, publishContext, publishTools, reportFocus, sendPanel, syncEditorChrome } from "./context.js";
import { leaveDocument, retrySave } from "./leaving.js";
import { materializeShared, readTeamPage } from "./shared.js";
import type { CreatedPagesDocument } from "../action-schema.js";
import type { PagesAiResult } from "../schema-attrs.js";
import { escapeHtml, STANDALONE_PAGE_COLORS } from "@molis-ai/molis-work-plugin-sdk/ui";

const uiText = globalThis.t;

const saveWatchers = new WeakMap<PagesPage, SaveWatcher>();

function saveWatcherOf(page: PagesPage): SaveWatcher {
  let watcher = saveWatchers.get(page);
  if (!watcher) {
    watcher = createSaveWatcher({
      line: page.statusEl,
      words: { unsaved: uiText.text("pages.status.unsaved"), saving: uiText.text("pages.status.saving"), saved: uiText.text("pages.status.saved"),
        failed: uiText.text("pages.error.save"), retry: uiText.text("pages.action.retry") },
      save: () => page.writing ?? Promise.resolve(),
      retry: () => void retrySave(page),
    });
    saveWatchers.set(page, watcher);
  }
  return watcher;
}

/** The save line beside the title, for the document now open. 「重试」 on it sends the same draft again. */
export function watchSave(page: PagesPage) {
  page.writing = null;
  page.autosave = saveWatcherOf(page).watch();
}

/** The save line follows this write until it is stored or refused. */
export function followWrite(page: PagesPage, write: Promise<unknown>) {
  page.writing = write;
  void saveWatchers.get(page)?.flush();
}

/** The room takes no edits from here now: the line says so in place of how the last save went. */
export function sayReadOnly(page: PagesPage) {
  unwatchSave(page);
  page.statusEl.className = "mw-status mw-status--plain mw-status--quiet";
  delete page.statusEl.dataset.mwState;
  page.statusEl.textContent = uiText.text("pages.realtime.read-only");
}

export function unwatchSave(page: PagesPage) {
  saveWatchers.get(page)?.dispose();
  page.autosave = null;
  page.writing = null;
}

type Folder = Pick<PagesFolder, "id" | "title">;
// SQLite's lower(title) folds ASCII. Its UTF-8 BINARY order compares Unicode code points.
const lower = (s: string) => s.replace(/[A-Z]/g, c => c.toLowerCase());
function binary(a: string, b: string): number {
  if (a === b) return 0;
  for (let i = 0; i < a.length && i < b.length;) {
    const left = a.codePointAt(i)!, right = b.codePointAt(i)!;
    if (left !== right) return left - right;
    i += left > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}
const byName = (a: Folder, b: Folder) => binary(lower(a.title), lower(b.title)) || binary(a.id, b.id);
const seconds = (date: string) => Math.floor(Date.parse(date) / 1000);
const byDocument = (a: PagesRecord, b: PagesRecord) => Number(b.starred) - Number(a.starred) || seconds(b.updated_at) - seconds(a.updated_at) || byName(a, b);

async function readChanged<T>(ids: readonly string[], read: (id: string) => Promise<T>, signal?: AbortSignal): Promise<T[]> {
  const items: T[] = [];
  for (const id of ids) {
    signal?.throwIfAborted();
    try { items.push(await read(id)); }
    catch (error) {
      if (statusOf(error) !== 404 && statusOf(error) !== 403) throw error;
    }
    signal?.throwIfAborted();
  }
  return items;
}

async function readLibrary(page: PagesPage, target?: InvalidateTarget, signal = page.lifetime?.signal) {
  if (signal?.aborted || (target?.topics && !target.topics.some(topic => topic === "self" || topic === "view:directory"))) return;
  const subjects = target?.subjects;
  const documentIds = new Set(subjects?.filter(s => s.kind === "pages_document").map(s => s.id));
  const folderIds = new Set(subjects?.filter(s => s.kind === "pages_folder").map(s => s.id));
  if (subjects && !documentIds.size && !folderIds.size) return;
  const open = page.sel;
  const before = new Map(page.records.map(record => [record.id, record]));
  const [documents, folders] = await Promise.all([
    subjects ? readChanged([...documentIds], async id => (await page.api<DocumentAnswer>("GET", pageTail(id), undefined, signal)).document, signal)
      : readAllPages("", path => page.api<Page<PagesRecord>>("GET", path, undefined, signal), signal),
    subjects ? readChanged([...folderIds], async id => {
      const folder = await page.api<ActionSubjectContext>("GET", "/folders" + pageTail(id), undefined, signal);
      // The subject title is a display name. Its content is the original, possibly empty, folder name.
      return { id: folder.subject.id, title: folder.content };
    }, signal) : readAllPages("/folders", path => page.api<Page<Folder>>("GET", path, undefined, signal), signal),
  ]);
  if (signal?.aborted) return;
  const next = new Map(documents.map(record => [record.id, record]));
  const current = new Set(page.records.map(record => record.id));
  for (const id of before.keys()) if (!current.has(id)) next.delete(id);
  for (const local of page.records) {
    const read = next.get(local.id);
    // An acknowledged local create/save can land while this read is on the wire.
    if ((subjects && !documentIds.has(local.id)) || (read && local.version > read.version)
      || (!read && before.get(local.id) !== local)) next.set(local.id, local);
  }
  if (page.sharedPreview && !next.has(page.sharedPreview.id)) next.set(page.sharedPreview.id, page.sharedPreview);
  page.records = [...next.values()].sort(byDocument);
  page.folders = subjects ? [...page.folders.filter(folder => !folderIds.has(folder.id)), ...folders].sort(byName) : folders;
  renderList(page);
  if (!open || open.id !== page.sel?.id || (subjects && !documentIds.has(open.id))) return;
  const saved = next.get(open.id);
  if (saved && saved.version === page.sel.version && saved.fixed_ordinal === page.sel.fixed_ordinal) return;
  setCreationToken(page);
  if (page.dirty || page.saveTimer || page.editor?.view?.composing) {
    showNote(page, uiText.text("pages.note.changed-elsewhere"), true, saved?.version);
  } else if (saved) {
    remember(page, saved);
    page.editRev++;
  } else {
    closeEditor(page);
  }
}

/** Keep a startup/full read and a later targeted read in order, even when a page command also reloads the list. */
export function loadList(page: PagesPage, target?: InvalidateTarget, signal?: AbortSignal): Promise<void> {
  const read = page.listQueue.then(() => readLibrary(page, target, signal));
  page.listQueue = read.catch(() => {});
  return read;
}

/** A successful page command can identify the same subjects as an external invalidation. */
export const readDocuments = (page: PagesPage, ids: readonly string[]) =>
  loadList(page, { subjects: ids.map(id => ({ kind: "pages_document", id })) });

export function setDraftKept(page: PagesPage, kept: boolean) {
  const pane = page.el('[data-pages-pane="editor"]');
  const fields = [pane, page.titleInput, page.editorHost].filter(
    (node): node is HTMLElement => Boolean(node && typeof node.toggleAttribute === "function"),
  );
  keepDraft(fields, kept);
}

function syncEditability(page: PagesPage) {
  const locked = page.unshowable || Boolean(page.roomReadOnly);
  page.editor?.view?.setProps({ editable: () => !locked });
  page.titleInput.disabled = locked;
  if (page.goalSelect) page.goalSelect.disabled = locked;
}

/** Only the creating editor can take back an untouched document. The page markup never carries the token. */
export function setCreationToken(page: PagesPage, token?: string) {
  page.creationToken = token;
  if (token) page.bench.dataset.stageNew = "";
  else delete page.bench.dataset.stageNew;
}

/** Adopt an external revision in the existing EditorView. Its undo history, caret and open controls belong to this page. */
export function remember(page: PagesPage, record: PagesRecord) {
  const prior = page.sel;
  if (!prior || prior.id !== record.id || record.version < prior.version) return;
  if (record.version !== prior.version || record.fixed_ordinal !== prior.fixed_ordinal) setCreationToken(page);
  const unsupported = Boolean(record.body && !page.Editor.canShow(record.body));
  if (page.editor && record.version !== prior.version) {
    const scroller = page.el(".pages-workspace"), top = scroller?.scrollTop;
    page.filling = true;
    try {
      if (page.unshowable || unsupported) page.Editor.setDoc(page.editor, record.body);
      else if (!unsupported) page.Editor.absorb(page.editor, prior.body, record.body);
    } finally {
      page.filling = false;
      if (scroller && top !== undefined) scroller.scrollTop = top;
    }
  }
  page.unshowable = unsupported;
  syncEditability(page);
  if (fieldText(page.titleInput.value, record.title).trim() !== record.title) {
    const { selectionStart, selectionEnd, selectionDirection } = page.titleInput;
    page.titleInput.value = record.title;
    if (document.activeElement === page.titleInput && selectionStart != null && selectionEnd != null) {
      page.titleInput.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
    }
  }
  page.sel = record;
  page.titleEl.textContent = record.title || uiText.text("pages.doc.untitled");
  markSelected(page, record.id);
  syncEditorChrome(page);
  showNote(page, "", false);
}

function ensureEditor(page: PagesPage, body: unknown) {
  const { Editor, editorHost, readText } = page;
  if (!editorHost) throw new Error(uiText.text("pages.error.editor-missing"));
  if (page.editor) {
    Editor.setDoc(page.editor, body);
    return;
  }
  page.editor = Editor.mount(editorHost, {
    doc: body,
    onComment: (markId) => { void page.commentOpen(markId); },
    onChange: () => { if (!page.filling) queueSave(page); },
    onFocus: (focus) => { page.focusNow = focus; reportFocus(page); },
    onTools: () => { publishTools(page); page.landing.report(); },
    onScreen: () => reportFocus(page),
    openPanel: (panel) => Boolean(page.focusShown || !panel.node) && sendPanel(page, panel),
    translate: readText,
    pictures: { ...page.pictures,
      leftBehind: count => showNote(page, uiText.text("pages.editor.pictures-left-behind", { count }), true),
      refused: name => showNote(page, uiText.text("pages.error.picture-refused", { name: name || uiText.text("pages.editor.image") }), true),
      failed: error => noteFailure(page, error, uiText.text("pages.error.save")),
    },
    pages: () => page.records.map((item) => ({ id: item.id, title: item.title })),
    onOpenPage: (id) => {
      const record = page.records.find((item) => item.id === id);
      if (record) void openDocument(page, record).catch((error) => noteFailure(page, error, uiText.text("pages.error.save")));
    },
    runAi: async (input, signal) => {
      if (!page.sel) throw new Error(uiText.text("pages.error.request"));
      const id = page.sel.id;
      if (page.saveTimer || page.dirty) await persist(page);
      signal.throwIfAborted();
      if (!page.sel || page.sel.id !== id) throw new Error(uiText.text("pages.ai.doc-changed"));
      const result = await page.api<PagesAiResult>("POST", pageTail(id, "/ai"), input, signal);
      // Typing meanwhile keeps the result: the candidate lands at the frozen range, which follows the edits. Another document open now has nowhere for it.
      if (!page.sel || page.sel.id !== id) throw new Error(uiText.text("pages.ai.doc-changed"));
      return result;
    },
    onCreateFromAi: async (input, current) => {
      const text = String(input.text || "");
      const content = [text ? { type: "paragraph", content: [{ type: "text", text }] } : { type: "paragraph" }];
      return createPage(page, { title: input.title, body: { type: "doc", content }, request_id: input.request_id }, current);
    },
  });
}

/** What would be saved from the open document now, or nothing when it has none or cannot show it. */
export function draftOf(page: PagesPage): Draft | null {
  const { sel } = page;
  if (!sel || page.unshowable) return null;
  return {
    id: sel.id,
    title: fieldText(page.titleInput.value, sel.title),
    body: page.editor ? page.Editor.getDoc(page.editor) : sel.body,
    version: page.editRev,
    server_version: sel.version, baseTitle: sel.title,
    base: sel.body,
  };
}

export function storeDocument(page: PagesPage, document: PagesRecord) {
  const index = page.records.findIndex((item) => item.id === document.id);
  if (index >= 0 && page.records[index]!.version > document.version) return;
  if (index >= 0) page.records[index] = document;
  else page.records.unshift(document);
  renderList(page);
}

/**
 * What the Host saved comes back to the page: kept in the list and taken as what the page has read. A save merged what
 * another place changed meanwhile into the draft (roadmap item 75), and a publication fixes the document as it is now: either
 * way the saved blocks come into the editor block by block, beside whatever the person typed since the draft, and the caret
 * stays where it is. The title box takes the saved title only while the person has not changed it since.
 */
export function adoptSaved(page: PagesPage, draft: Draft, saved: PagesRecord): PagesRecord {
  storeDocument(page, saved);
  if (!page.sel || page.sel.id !== draft.id || saved.version < page.sel.version) return saved;
  if (page.editor && !page.unshowable && JSON.stringify(saved.body) !== JSON.stringify(draft.body)) {
    page.filling = true;
    try { page.Editor.absorb(page.editor, draft.body, saved.body); } finally { page.filling = false; }
  }
  page.titleInput.value = fieldAfterSave(fieldText(page.titleInput.value, draft.title), draft.title, saved.title);
  if (saved.version !== page.sel.version) setCreationToken(page);
  page.sel = saved;
  if (page.pendingGoalId === saved.goal_id) page.pendingGoalId = undefined;
  page.titleEl.textContent = page.titleInput.value || uiText.text("pages.doc.untitled");
  markSelected(page, saved.id);
  syncEditorChrome(page);
  if (page.note?.dataset.externalRevision && saved.version >= Number(page.note.dataset.externalRevision)) showNote(page, "", false);
  setDraftKept(page, true);
  return saved;
}

/**
 * Read the open draft when its turn comes, against the preceding save. Only send fields the person changed.
 * A title or goal change alone must leave concurrent block reorders intact.
 */
export function enqueueSave(page: PagesPage, draft: Draft): Promise<PagesRecord> {
  const run = page.saveQueue.then(async () => {
    const attempt = page.unconfirmed;
    let unresolved: Draft | undefined;
    if (attempt?.id === draft.id && page.sel?.id === draft.id) {
      // Reconcile before computing a diff. An edit back to the old title or paragraph may itself need a write.
      const { document } = await page.api<DocumentAnswer>("GET", pageTail(draft.id));
      if (page.unconfirmed !== attempt) return document;
      if (document.id !== draft.id) throw new Error(uiText.text("pages.error.request"));
      assertReadable(page, document);
      if (document.version !== attempt.server_version) {
        if (!page.Editor.hasSavedEdits(attempt.body, attempt.base, document.body)) {
          unresolved = attempt;
        } else {
          // Keep a title not yet stored as well as any later typing.
          const pending = document.title !== attempt.title.trim() && fieldText(page.titleInput.value, attempt.title) === attempt.title;
          adoptSaved(page, pending ? { ...attempt, title: attempt.baseTitle } : attempt, document);
        }
      }
      if (!unresolved) delete page.unconfirmed;
    }
    if (page.roomKey && page.sel?.id === draft.id && page.editor) {
      const result = page.roomReadOnly ? "read-only" : await page.Editor.confirmSave(page.editor);
      if (result === "read-only") throw new Error(uiText.text("pages.realtime.save-read-only"));
      if (result === "offline") throw new Error(uiText.text("pages.realtime.save-offline"));
      if (result !== "confirmed") throw new Error(uiText.text("pages.realtime.waiting"));
    }
    if (page.sharedPreview?.id === draft.id) {
      await materializeShared(page, page.sharedPreview);
      page.sharedPreview = undefined;
    }
    const sending = page.sel?.id === draft.id ? draftOf(page) ?? draft : draft;
    const goalId = page.sel?.id === draft.id ? page.pendingGoalId : undefined;
    // The space kept in the box while the next word is on its way is not a change to send.
    const titleChanged = sending.title.trim() !== sending.baseTitle || Boolean(unresolved && unresolved.title.trim() !== sending.title.trim());
    let edited = sending.body === sending.base ? null : page.Editor.editedBlocks(sending.body, sending.base);
    // If the attempted blocks differ on disk, leave concurrent changes to the store's three-way merge.
    const later = unresolved && page.Editor.editedBlocks(sending.body, unresolved.body);
    if (later) edited = [...new Set([...(edited ?? []), ...later])];
    if (goalId === undefined && !titleChanged && edited === null && page.sel?.id === sending.id) {
      setDraftKept(page, true);
      return page.sel;
    }
    const payload = await page.api<DocumentAnswer>("POST", pageTail(draft.id), {
      ...(goalId !== undefined ? { goal_id: goalId } : {}),
      ...(titleChanged ? { title: sending.title } : {}),
      ...(edited !== null ? { body: sending.body, edited_blocks: edited } : {}),
      read_version: sending.server_version,
    }).catch((error: unknown) => {
      if (stepOf(error) === "check_result" && page.sel?.id === sending.id) page.unconfirmed = sending;
      throw error;
    });
    if (!payload.document || payload.document.id !== draft.id) throw new Error(uiText.text("pages.error.request"));
    if (page.unconfirmed === attempt) delete page.unconfirmed;
    return adoptSaved(page, sending, payload.document);
  });
  page.saveQueue = run.then(() => undefined, () => undefined);
  return run;
}

/** Shows a record after its caller has saved the leaving draft. */
export function fillEditor(page: PagesPage, record: PagesRecord) {
  const { Editor, bench, workspace } = page;
  setCreationToken(page);
  page.editorEpoch += 1;
  const roomKey = page.host.realtime && JSON.stringify([page.host.projectId(), record.id]);
  const sameRoom = Boolean(roomKey && page.roomKey === roomKey);
  if (!sameRoom) leaveRoom(page);
  clearTimeout(page.saveTimer);
  page.saveTimer = 0;
  page.filling = true;
  page.sel = record;
  delete page.unconfirmed;
  page.pendingGoalId = undefined;
  bench.setAttribute("data-expanded", "true");
  workspace.hidden = false; delete workspace.dataset.missing;
  page.titleEl.textContent = record.title || uiText.text("pages.doc.untitled");
  watchSave(page);
  setDraftKept(page, true);
  page.titleInput.value = record.title;
  // A body this editor cannot show (written elsewhere in another structure) is not shown as an empty page: the next
  // keystroke would save that empty page over it. It stays read-only and unsaved until it is replaced or undone.
  page.unshowable = Boolean(record.body && !Editor.canShow(record.body));
  try {
    if (sameRoom && page.editor && !page.unshowable) {
      Editor.absorb(page.editor, Editor.getDoc(page.editor), record.body);
    } else {
      ensureEditor(page, record.body || Editor.emptyDoc());
    }
  } finally {
    page.filling = false;
  }
  syncEditability(page);
  if (page.unshowable) leaveRoom(page);
  else if (roomKey && !sameRoom && page.editor) {
    page.roomKey = roomKey;
    page.closeRoom = Editor.connectPageEditor(page.editor.view, page.host, record.id, locked => {
      if (page.roomKey !== roomKey) return;
      page.roomReadOnly = locked;
      syncEditability(page);
      if (locked) {
        clearTimeout(page.saveTimer);
        page.saveTimer = 0;
        sayReadOnly(page);
      } else {
        watchSave(page);
        if (page.dirty) queueSave(page);
      }
    }, record.body.room_checkpoint, {
      title: () => fieldText(page.titleInput.value, page.sel?.title ?? ""),
      receiveTitle(title) {
        page.titleInput.value = page.titleEl.textContent = title;
        if (!page.roomReadOnly) queueSave(page);
      },
      storageFailed: () => showNote(page, uiText.text("pages.error.save"), true),
      rejected: reason => showNote(page, uiText.text(reason === "denied" ? "pages.realtime.rejected" : "pages.realtime.invalid"), true),
    });
  }
  const shareId = page.el<HTMLInputElement>("[data-pages-share-id]");
  if (shareId) shareId.value = record.id;
  markSelected(page, record.id);
  syncEditorChrome(page);
  showNote(page, "", false);
}

function leaveRoom(page: PagesPage) {
  if (page.editor) page.Editor.endPagesTransients(page.editor.view);
  page.roomKey = undefined;
  page.closeRoom?.();
  page.closeRoom = undefined;
  page.roomReadOnly = false;
}

export function closeEditor(page: PagesPage) {
  leaveRoom(page);
  const { bench, workspace } = page;
  page.selectionSeq++; page.openingId = null;
  clearTimeout(page.saveTimer);
  unwatchSave(page);
  page.sel = null; page.editorEpoch += 1;
  setDraftKept(page, true);
  delete page.unconfirmed;
  page.pendingGoalId = undefined;
  syncEditorChrome(page);
  setCreationToken(page);
  bench.setAttribute("data-expanded", "false");
  workspace.hidden = true; delete workspace.dataset.missing;
  closeMore(page);
  closeCreate(page);
  closeMove(page);
  page.els(".pages-slash, .pages-pop, .pages-block-handle, .pages-block-menu, .pages-block-ghost, .pages-drop-line").forEach((node) => { node.hidden = true; });
  sendPanel(page, { node: null });
}

export async function save(page: PagesPage): Promise<PagesRecord | null> {
  clearTimeout(page.saveTimer);
  page.saveTimer = 0;
  const draft = draftOf(page);
  if (!draft) return null;
  const waiting = page.dirty, write = enqueueSave(page, draft);
  if (waiting) followWrite(page, write);
  try {
    const saved = await write;
    if (page.editRev === draft.version && !page.saveTimer) {
      page.dirty = false;
      if (page.note?.dataset.autosaveFailure) showNote(page, "");
    }
    publishContext(page);
    return saved;
  } catch (error) {
    page.dirty = true;
    if (!waiting) followWrite(page, write);
    setDraftKept(page, false);
    throw error;
  }
}

/** A save nobody waits for. Why it was refused stays on the note line until one goes through. */
export function saveQuietly(page: PagesPage) {
  void save(page).catch((error) => noteSaveFailure(page, error));
}

export function noteSaveFailure(page: PagesPage, error: unknown) {
  const note = noteFailure(page, error, uiText.text("pages.error.save"));
  if (note) note.dataset.autosaveFailure = "true";
}

/** Whether the open document holds words that are not stored and that this page can store. */
export const hasUnsaved = (page: PagesPage) => Boolean(page.sel && (page.saveTimer || page.dirty) && !page.unshowable && !page.roomReadOnly);

/** A goal choice flushes typing immediately, so its response acknowledges the same draft. */
export function queueSave(page: PagesPage, goalId?: string) {
  if (page.unshowable || page.roomReadOnly) return;
  if (goalId !== undefined) page.pendingGoalId = goalId;
  setCreationToken(page);
  page.editRev += 1;
  page.dirty = true;
  page.autosave?.markDirty();
  publishContext(page);
  clearTimeout(page.saveTimer);
  if (goalId !== undefined) saveQuietly(page);
  else page.saveTimer = setTimeout(() => saveQuietly(page), 400);
}

export async function persist(page: PagesPage) {
  if (!page.sel || page.unshowable || page.roomReadOnly) return;
  do { await save(page); } while (page.sel && (page.saveTimer || page.dirty));
}

export const saveOpen = (page: PagesPage, id: string): Promise<void> | false => page.sel?.id === id && Boolean(page.saveTimer || page.dirty) && persist(page);

// Shown again (item tab, reload): the workbench took its name off when it hid it, so name it again.
function revealEditor(page: PagesPage) {
  page.bench.setAttribute("data-expanded", "true");
  page.workspace.hidden = false;
  syncEditorChrome(page);
}

/** Puts a record in the editor, after what was there has been left. */
export function showDocument(page: PagesPage, record: PagesRecord) {
  fillEditor(page, record);
  page.dirty = false;
  page.editRev += 1;
}

/** Reserve the selection at the person's click, before reading a document or its template. */
export function beginSelection(page: PagesPage) {
  page.openingId = null;
  return ++page.selectionSeq;
}

export async function openDocument(page: PagesPage, record: PagesRecord | null | undefined, current = () => true): Promise<boolean> {
  if (!record || !current()) return false;
  const seq = beginSelection(page);
  if (page.sel && page.sel.id === record.id) {
    revealEditor(page);
    return true;
  }
  if (!await leaveDocument(page) || seq !== page.selectionSeq || !current()) return false;
  showDocument(page, record);
  return true;
}

/** Tell the workbench what just happened, so it can say where the result is and what comes next. */
export const placed = (detail: PlacedDetail) => { window.dispatchEvent(new CustomEvent("molis:placement-result", { detail })); };

const safeName = (title: string) => [...title.replace(/[\\/:*?"<>|\p{Cc}]/gu, "_")].slice(0, 80).join("");

const htmlDocument = (page: PagesPage, rawTitle: string, body: unknown) => {
  const title = escapeHtml(rawTitle);
  // The exported/printed page keeps the language the page is shown in; the frame's `lang` already follows the language switch.
  const lang = escapeHtml(document.documentElement.lang || "");
  return '<!doctype html><html lang="' + lang + '"><head><meta charset="utf-8"><title>' + title
    + "</title><style>" + STANDALONE_PAGE_COLORS + "@media screen{body{background:var(--page)}}body{max-width:760px;margin:40px auto;padding:0 20px;font:15px/1.7 -apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;color:var(--ink)}:lang(ja) body{font-family:-apple-system,BlinkMacSystemFont,'Hiragino Sans','Hiragino Kaku Gothic ProN','Yu Gothic UI','Yu Gothic','Meiryo','Noto Sans JP',sans-serif}h1,h2,h3,p,figcaption,strong,li{white-space:pre-wrap;overflow-wrap:anywhere}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid var(--line-strong);padding:4px 8px}</style></head><body><h1>"
    + title + "</h1>" + page.Editor.toHTML(body) + "</body></html>";
};

export const assertReadable = (page: PagesPage, record: PagesRecord | null = page.sel) => {
  if (record?.body && !page.Editor.canShow(record.body)) throw new Error(uiText.text("pages.note.unsupported-op"));
};

function outputDraft(page: PagesPage) {
  assertReadable(page);
  const draft = draftOf(page);
  return draft && { title: draft.title || uiText.text("pages.doc.untitled"), body: draft.body };
}

/** The open document written out with its pictures in it: what is on the page now, stored or not. */
async function writtenDocument(page: PagesPage, format: string) {
  const draft = outputDraft(page);
  if (!draft) return null;
  const { title } = draft, markdown = format === "md", { body, missing } = await page.pictures.whole(draft.body);
  return { title, markdown, missing, html: markdown ? "# " + title + "\n\n" + page.Editor.toMarkdown(body) : htmlDocument(page, title, body) };
}

const fileOf = ({ html, title, markdown }: NonNullable<Awaited<ReturnType<typeof writtenDocument>>>) => ({
  blob: new Blob([html], { type: markdown ? "text/markdown;charset=utf-8" : "text/html;charset=utf-8" }),
  name: safeName(title) + (markdown ? ".md" : ".html"), format: markdown ? "Markdown" : uiText.text("pages.export.web"),
});

/** The open document as a Markdown file, for words that cannot be stored. */
export async function draftFile(page: PagesPage) {
  const written = await writtenDocument(page, "md");
  return written && { ...fileOf(written), missing: written.missing };
}

const leftOut = (missing: number) => missing ? { note: uiText.text("pages.export.pictures-left-out", { count: missing }) } : {};

export async function exportDocument(page: PagesPage, wanted: string) {
  try {
    const written = await writtenDocument(page, wanted);
    if (!written) return;
    const { blob, name, format } = fileOf(written);
    if (await page.host.download(blob, name)) placed({ verb: "exported", title: written.title, file: { name, format }, ...leftOut(written.missing) });
  } catch (error) { noteFailure(page, error, uiText.text("pages.export.failed")); }
}

export async function printDocument(page: PagesPage) {
  try {
    const written = await writtenDocument(page, "html");
    if (written && await page.host.printDocument(written.html)) placed({ verb: "printed", title: written.title, ...leftOut(written.missing) });
  } catch (error) { noteFailure(page, error, uiText.text("pages.export.print-failed")); }
}

/** Makes a document (blank, from a template, in a folder, from a text) and opens it with its title selected. */
export async function createPage(page: PagesPage, body?: Record<string, unknown>, current = () => true, target?: { selection: number; warning?: string }) {
  if (!current()) return false;
  const epoch = page.editorEpoch, requested = target?.selection ?? beginSelection(page);
  // A later choice leaves this creation in the library without saving or leaving the newly opened draft.
  const selected = () => page.selectionSeq === requested && page.editorEpoch === epoch;
  if (selected() && !await leaveDocument(page)) return false;
  if (page.editorEpoch !== epoch || !current() || page.lifetime?.signal?.aborted) return false;
  const records = page.records;
  const { document, creation_token } = await page.api<CreatedPagesDocument>("POST", "", body || {});
  placed({ verb: "created", title: document.title || uiText.text("pages.doc.untitled"), object: { kind: "pages_document", id: document.id },
    ...(!selected() && target?.warning ? { note: target.warning } : {}) });
  // The create is accepted. A later list/read/save failure must not turn its receipt into a new create attempt.
  try {
    // A refresh during creation may already have seen a saved version or a removal.
    if (records === page.records) storeDocument(page, document);
    else if (!page.records.some(record => record.id === document.id && record.version >= document.version)) await readDocuments(page, [document.id]);
    if (selected() && current()) {
      const latest = page.records.find(record => record.id === document.id);
      if (!latest) return true;
      const opening = openDocument(page, latest, current), selection = page.selectionSeq;
      if (await opening && page.selectionSeq === selection) {
        if (target?.warning) showNote(page, target.warning, true);
        if (!body?.title && !body?.body && !body?.template_id && !page.dirty &&
            page.sel?.id === document.id && page.sel.version === document.version && !page.sel.fixed_ordinal) {
          setCreationToken(page, creation_token);
        }
        page.titleInput.focus();
        page.titleInput.select();
      }
    }
  } catch (error) { noteFailure(page, error, uiText.text("pages.error.request")); }
  return true;
}

export async function toggleStar(page: PagesPage, id: string) {
  const record = page.records.find((item) => item.id === id);
  if (!record) return;
  await saveOpen(page, id);
  await page.api("POST", pageTail(id), { starred: !record.starred });
  await readDocuments(page, [id]);
}

/** Saves the document as a fixed version (an artifact); a half-finished earlier save is picked up where it stopped. */
export async function publishPage(page: PagesPage, id: string) {
  if (page.publishing.has(id)) return;
  page.publishing.add(id);
  let draft = null;
  const epoch = page.editorEpoch;
  try {
    if (page.sel?.id === id) await persist(page);
    const current = page.sel?.id === id ? page.sel : page.records.find((record) => record.id === id);
    if (!current) return;
    assertReadable(page, current);
    draft = page.sel?.id === id ? draftOf(page) : null;
    const { artifact, ordinal, recovered } = await page.api<ArtifactPinResult>("POST", pageTail(id, "/pin"), {});
    // A pin writes nothing on the document: only the number of its newest version is new here.
    const { sel } = page, open = sel?.id === id;
    storeDocument(page, { ...(open ? sel : page.records.find(record => record.id === id) ?? current), fixed_ordinal: ordinal });
    if (open) { setCreationToken(page); page.sel = { ...sel, fixed_ordinal: ordinal }; syncEditorChrome(page); }
    const note = recovered ? uiText.text("pages.version.recovered", { version: ordinal }) : uiText.text("pages.version.saved-note", { version: ordinal });
    if (recovered && open && page.editorEpoch === epoch) showNote(page, note, false);
    placed({ verb: "versioned", title: current.title, object: { kind: "pages_document", id }, artifact, ordinal, note });
  } catch (error) {
    // This read may contain somebody else's edits. It is not an acknowledgement of our draft.
    try {
      const payload = await page.api<DocumentAnswer>("GET", pageTail(id));
      storeDocument(page, payload.document);
      if (draft && page.sel?.id === id && page.editorEpoch === epoch && page.editRev === draft.version && !page.dirty && !page.saveTimer) {
        remember(page, payload.document);
        page.editRev += 1;
      }
      if (page.sel?.id === id) syncEditorChrome(page);
    } catch { /* Keep the original error and the user's draft. */ }
    throw error;
  } finally { page.publishing.delete(id); }
}

/** Listeners that keep the open document and the list in step with the workbench: opening an item, a placement, a flush before a move. */
export function bindDocument(page: PagesPage) {
  const { bench, host, readText } = page;
  page.commentOpen = page.Editor.bindComments({ workbench: bench, messages: host.messages, persistCurrent: () => persist(page), showFailure: error => noteFailure(page, error, uiText.text("pages.error.save")), translate: readText,
    get selected() { return page.sel; }, get editor() { return page.editor; }, get unshowable() { return page.unshowable; }, get dirty() { return page.dirty || Boolean(page.saveTimer); } });
  bench.addEventListener("molis-work:select-item", (event) => {
    const detail = (event as CustomEvent<{ itemId?: string | null; quiet?: boolean; directory?: DirectoryPageQuery } | undefined>).detail;
    const id = detail?.itemId;
    event.preventDefault(); // This owner reads, saves and opens the item; the frame must not also click its row.
    if (!id) {
      const seq = ++page.selectionSeq;
      page.openingId = null;
      const directory = detail?.directory;
      if (directory) void leaveDocument(page).then(left => {
        if (!left || seq !== page.selectionSeq) return;
        closeEditor(page);
        page.query = directory.search ?? "";
        if (page.searchInput) page.searchInput.value = page.query;
        renderList(page);
      }).catch(error => noteFailure(page, error, uiText.text("pages.error.save")));
      return;
    }
    if (page.sel?.id === id) {
      page.selectionSeq++; page.openingId = null;
      revealEditor(page);
      return;
    }
    if (page.openingId === id) return;
    page.openingId = id;
    const seq = ++page.selectionSeq;
    void (async () => {
      const { document } = await page.api<DocumentAnswer>("GET", pageTail(id)).catch(async error => {
        if (statusOf(error) !== 404 || !page.host.realtime) throw error;
        return { document: await readTeamPage(page, id) };
      });
      // The document now open stays editable while the other one is read, so it is stored and left only once that one is here.
      if (seq !== page.selectionSeq || !await leaveDocument(page) || seq !== page.selectionSeq) return;
      showDocument(page, document);
    })().catch((error: unknown) => {
      if (seq !== page.selectionSeq) return;
      // Only reading the document asked for gets here: a save of the one being left has its own question.
      const status = statusOf(error);
      if (status === 404 || status === 403) bench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
      if (!page.sel && (!detail?.quiet || status === 403)) { bench.setAttribute("data-expanded", "true"); page.workspace.hidden = false; page.workspace.dataset.missing = ""; page.titleEl.textContent = uiText.text("pages.doc.name"); }
      noteFailure(page, error, uiText.text("pages.error.open"));
    }).finally(() => { if (seq === page.selectionSeq) page.openingId = null; });
  });
  window.addEventListener?.("molis:placement-flush", (event) => {
    const detail = (event as CustomEvent<{ mode?: string; object?: { kind?: string; id: string }; settle?: unknown[] } | undefined>).detail || {};
    if (detail.mode === "move" && detail.object?.kind === "pages_document") detail.settle?.push(saveOpen(page, detail.object.id));
  }, { signal: page.lifetime?.signal });
  saveOnDraftFlush(
    document,
    () => (hasUnsaved(page) ? persist(page) : null),
    page.lifetime?.signal,
  );
  window.addEventListener?.("beforeunload", (event) => {
    if (hasUnsaved(page)) { event.preventDefault(); event.returnValue = ""; }
  }, { signal: page.lifetime?.signal });
}
