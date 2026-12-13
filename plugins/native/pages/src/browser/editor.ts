import { keepDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { markSelected, publishTools, reportFocus, sendPanel, syncEditorChrome } from "./context.js";
import { createPage, openDocument, persist, queueSave } from "./document.js";
import { materializeShared } from "./shared.js";
import { renderList } from "./list.js";
import { closeCreate, closeMore, closeMove } from "./menus.js";
import { noteFailure, showNote } from "./notes.js";
import type { PagesPage } from "./page.js";
import { pageTail } from "./request.js";
import type { Draft, DocumentAnswer, PagesRecord } from "./types.js";

const uiText = globalThis.t;

export function setDraftKept(page: PagesPage, kept: boolean) {
  const pane = page.el('[data-pages-pane="editor"]');
  const fields = [pane, page.titleInput, page.editorHost].filter(
    (node): node is HTMLElement => Boolean(node && typeof node.toggleAttribute === "function"),
  );
  keepDraft(fields, kept);
}

/** Adopt an external revision in the existing EditorView. Its undo history, caret and open controls belong to this page. */
export function remember(page: PagesPage, record: PagesRecord) {
  const prior = page.sel;
  if (!prior || prior.id !== record.id || record.version < prior.version) return;
  const unsupported = Boolean(record.body && !page.Editor.canShow(record.body));
  if (page.editor && record.version !== prior.version) {
    const scroller = page.el(".pages-workspace"), top = scroller?.scrollTop;
    page.filling = true;
    try {
      if (page.unshowable !== unsupported) page.Editor.setDoc(page.editor, unsupported ? page.Editor.emptyDoc() : record.body);
      else if (!unsupported) page.Editor.absorb(page.editor, prior.body, record.body);
    } finally {
      page.filling = false;
      if (scroller && top !== undefined) scroller.scrollTop = top;
    }
  }
  page.unshowable = unsupported;
  page.editor?.view?.setProps({ editable: () => !page.unshowable });
  page.titleInput.disabled = unsupported;
  if (page.titleInput.value !== record.title) {
    const { selectionStart, selectionEnd, selectionDirection } = page.titleInput;
    page.titleInput.value = record.title;
    if (document.activeElement === page.titleInput && selectionStart != null && selectionEnd != null) {
      page.titleInput.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
    }
  }
  page.sel = record;
  page.titleEl.textContent = record.title || uiText.text("pages.doc.untitled");
  page.statusEl.textContent = uiText.text("pages.status.saved"); page.statusEl.dataset.mwState = "saved";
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
      const result = await page.api<{ text: string; not_shorter?: boolean }>("POST", pageTail(id, "/ai"), input, signal);
      // Typing meanwhile keeps the result: the candidate lands at the frozen range, which follows the edits. Another document open now has nowhere for it.
      if (!page.sel || page.sel.id !== id) throw new Error(uiText.text("pages.ai.doc-changed"));
      return result;
    },
    onCreateFromAi: async (input, current) => {
      const content = String(input.text || "").split(/\n{2,}/).map((part) => (
        part.trim()
          ? { type: "paragraph", content: [{ type: "text", text: part.trim() }] }
          : { type: "paragraph" }
      ));
      await createPage(page, { title: input.title, body: { type: "doc", content }, request_id: input.request_id }, current);
    },
  });
}

/** What would be saved from the open document now, or nothing when it has none or cannot show it. */
export function draftOf(page: PagesPage): Draft | null {
  const { sel } = page;
  if (!sel || page.unshowable) return null;
  return {
    id: sel.id,
    title: page.titleInput.value,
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
  if (page.titleInput.value === draft.title) page.titleInput.value = saved.title;
  page.sel = saved;
  page.titleEl.textContent = saved.title || uiText.text("pages.doc.untitled");
  markSelected(page, saved.id);
  syncEditorChrome(page);
  if (page.note?.dataset.externalRevision && saved.version >= Number(page.note.dataset.externalRevision)) showNote(page, "", false);
  if (page.editRev === draft.version && !page.saveTimer) { page.statusEl.textContent = uiText.text("pages.status.saved"); page.statusEl.dataset.mwState = "saved"; }
  setDraftKept(page, true);
  return saved;
}

/**
 * Saves one at a time, in order; a patch saves those fields instead of the draft's title and body. The open document's draft
 * is taken again when its turn comes, so it is measured against the save before it: what that save brought in is not sent
 * back as the person's edit, and what it sent is not met again as another place's.
 * When only the title changed, omit `body` and `edited_blocks` so editing a title never sends full body or overwrites concurrent block reorders.
 */
export function enqueueSave(page: PagesPage, draft: Draft, patch?: Record<string, unknown>): Promise<PagesRecord> {
  const run = page.saveQueue.then(async () => {
    if (page.roomKey && page.sel?.id === draft.id && page.editor) {
      if (page.roomReadOnly || !await page.Editor.confirmedForSave(page.editor)) throw new Error(uiText.text("pages.realtime.waiting"));
    }
    if (page.sharedPreview?.id === draft.id) {
      await materializeShared(page, page.sharedPreview);
      page.sharedPreview = undefined;
    }
    const sending = !patch && page.sel?.id === draft.id ? draftOf(page) ?? draft : draft;
    let bodyPayload: Record<string, unknown>;
    if (patch) {
      bodyPayload = patch;
    } else {
      const titleChanged = sending.title !== sending.baseTitle;
      const bodyChanged = JSON.stringify(sending.body) !== JSON.stringify(sending.base);
      if (!titleChanged && !bodyChanged && page.sel?.id === sending.id) {
        if (page.editRev === sending.version && !page.saveTimer) {
          page.statusEl.textContent = uiText.text("pages.status.saved");
          page.statusEl.dataset.mwState = "saved";
        }
        setDraftKept(page, true);
        return page.sel;
      }
      bodyPayload = bodyChanged
        ? { ...(titleChanged ? { title: sending.title } : {}), body: sending.body, edited_blocks: page.Editor.editedBlocks(sending.body, sending.base) }
        : { title: sending.title };
    }
    const payload = await page.api<DocumentAnswer>("POST", pageTail(draft.id), {
      ...bodyPayload,
      read_version: sending.server_version,
    });
    if (!payload.document || payload.document.id !== draft.id) throw new Error(uiText.text("pages.error.request"));
    return adoptSaved(page, sending, payload.document);
  });
  page.saveQueue = run.then(() => undefined, () => undefined);
  return run;
}

/** Shows a record after its caller has saved the leaving draft. */
export function fillEditor(page: PagesPage, record: PagesRecord) {
  const { Editor, bench, workspace } = page;
  page.editorEpoch += 1;
  const roomKey = page.host.realtime && JSON.stringify([page.host.projectId(), record.id]);
  const sameRoom = Boolean(roomKey && page.roomKey === roomKey);
  if (!sameRoom) leaveRoom(page);
  clearTimeout(page.saveTimer);
  page.saveTimer = 0;
  page.filling = true;
  page.sel = record;
  bench.setAttribute("data-expanded", "true");
  workspace.hidden = false; delete workspace.dataset.missing;
  page.titleEl.textContent = record.title || uiText.text("pages.doc.untitled");
  page.statusEl.textContent = uiText.text("pages.status.saved"); page.statusEl.dataset.mwState = "saved";
  setDraftKept(page, true);
  page.titleInput.value = record.title;
  // A body this editor cannot show (written elsewhere in another structure) is not shown as an empty page: the next
  // keystroke would save that empty page over it. It stays read-only and unsaved until it is replaced or undone.
  page.unshowable = Boolean(record.body && !Editor.canShow(record.body));
  try {
    if (sameRoom && page.editor && !page.unshowable) {
      Editor.absorb(page.editor, Editor.getDoc(page.editor), record.body);
    } else {
      ensureEditor(page, page.unshowable ? Editor.emptyDoc() : record.body || Editor.emptyDoc());
    }
  } finally {
    page.filling = false;
  }
  if (page.editor?.view) page.editor.view.setProps({ editable: () => !page.unshowable && !page.roomReadOnly });
  page.titleInput.disabled = page.unshowable || Boolean(page.roomReadOnly);
  if (page.unshowable) leaveRoom(page);
  else if (roomKey && !sameRoom && page.editor) {
    page.roomKey = roomKey;
    page.closeRoom = Editor.connectPageEditor(page.editor.view, page.host, record.id, locked => {
      if (page.roomKey !== roomKey) return;
      page.roomReadOnly = locked;
      page.titleInput.disabled = locked || page.unshowable;
      page.editor?.view.setProps({ editable: () => !page.unshowable && !page.roomReadOnly });
      if (locked) {
        clearTimeout(page.saveTimer);
        page.saveTimer = 0;
        page.statusEl.textContent = uiText.text("pages.realtime.read-only");
      } else if (page.dirty) queueSave(page);
      else page.statusEl.textContent = uiText.text("pages.status.saved");
    }, record.body.room_checkpoint, {
      title: () => page.titleInput.value,
      receiveTitle(title) {
        page.titleInput.value = page.titleEl.textContent = title;
        if (!page.roomReadOnly) queueSave(page);
      },
      storageFailed: () => {
        page.statusEl.textContent = uiText.text("pages.error.save");
        page.statusEl.dataset.mwState = "failed";
      },
      rejected: () => showNote(page, uiText.text("pages.realtime.rejected"), true),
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
  page.sel = null; page.editorEpoch += 1;
  syncEditorChrome(page);
  bench.setAttribute("data-expanded", "false");
  workspace.hidden = true; delete workspace.dataset.missing;
  closeMore(page);
  closeCreate(page);
  closeMove(page);
  page.els(".pages-slash, .pages-pop, .pages-block-handle, .pages-block-menu, .pages-block-ghost, .pages-drop-line").forEach((node) => { node.hidden = true; });
  sendPanel(page, { node: null });
}
