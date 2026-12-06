import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { blankLeaving, dropBlank, leaveOnFold } from "./blank.js";
import { publishContext, syncEditorChrome } from "./context.js";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { said, statusOf } from "./dom.js";
import { adoptSaved, closeEditor, draftOf, enqueueSave, fillEditor, remember, storeDocument } from "./editor.js";
import { renderList } from "./list.js";
import { noteFailure, showNote } from "./notes.js";
import type { PagesVersionDiffResult } from "../version-diff.js";
import type { PagesPage } from "./page.js";
import { pageTail, readPages } from "./request.js";
import type { DocumentAnswer, PagesFolder, PagesRecord, PlacedDetail } from "./types.js";

const uiText = globalThis.t;

/** Keep the directory in its published order when replacing only the documents named by a refresh. */
const foldedTitle = (title: string) => title.replace(/[A-Z]/g, letter => letter.toLowerCase());
// SQLite's NOCASE folds ASCII; otherwise text sorts by Unicode scalar value.
function compareText(a: string, b: string): number {
  const right = b[Symbol.iterator]();
  for (const letter of a) {
    const other = right.next();
    if (other.done) return 1;
    if (letter !== other.value) return letter.codePointAt(0)! - other.value.codePointAt(0)!;
  }
  return right.next().done ? 0 : -1;
}
const directoryOrder = (a: PagesRecord, b: PagesRecord) => Number(b.starred) - Number(a.starred)
  || Math.floor(Date.parse(b.updated_at) / 1000) - Math.floor(Date.parse(a.updated_at) / 1000)
  || compareText(foldedTitle(a.title), foldedTitle(b.title)) || compareText(a.id, b.id);

export async function loadList(page: PagesPage, signal?: AbortSignal, subjects?: readonly ActionSubject[]) {
  const seq = ++page.listSeq;
  const scoped = page.directoryReady && subjects?.length ? subjects : undefined;
  const starting = new Map(page.records.map(record => [record.id, record]));
  const read = <T>(path: string) => page.api<T>("GET", path, undefined, signal);
  const foldersChanged = !scoped || scoped.some(subject => subject.kind === "pages_folder");
  const folders = foldersChanged ? (await readPages("/folders", path => read<Page<PagesFolder>>(path), { signal })).items : page.folders;
  if (signal?.aborted || seq !== page.listSeq) return;
  let records: PagesRecord[];
  if (!scoped) {
    records = (await readPages("", path => read<Page<PagesRecord>>(path), { signal, enough: batch => {
      if (seq !== page.listSeq || signal?.aborted) return true;
      // Group counts and title filtering need the whole tree. Show its first page as soon as it arrives.
      if (!page.directoryReady && !page.records.length) {
        page.folders = folders;
        page.records = [...batch];
        renderList(page);
      }
      return false;
    } })).items;
  } else {
    const ids = new Set(scoped.filter(subject => subject.kind === "pages_document").map(subject => subject.id));
    // Deleting a folder moves its former documents to the root and changes their versions.
    if (foldersChanged) {
      const remaining = new Set(folders.map(folder => folder.id));
      for (const record of page.records) if (record.folder_id && !remaining.has(record.folder_id)) ids.add(record.id);
    }
    const current = new Map(page.records.map(record => [record.id, record]));
    for (const id of ids) {
      if (signal?.aborted || seq !== page.listSeq) return;
      try { current.set(id, (await read<DocumentAnswer>(pageTail(id))).document); }
      catch (error) {
        if (statusOf(error) !== 404 && (error as { code?: string }).code !== "pages.not_found") throw error;
        current.delete(id);
      }
    }
    records = [...current.values()].sort(directoryOrder);
  }
  if (signal?.aborted || seq !== page.listSeq) return;
  // A local save may have committed while the read was in flight.
  const byId = new Map(records.map(record => [record.id, record]));
  let localChanged = false;
  for (const record of page.records) {
    const received = byId.get(record.id);
    if (record !== starting.get(record.id) && (!received || record.version > received.version)) {
      byId.set(record.id, record);
      localChanged = true;
    }
  }
  page.records = localChanged ? [...byId.values()].sort(directoryOrder) : records;
  page.folders = folders;
  page.directoryReady = true;
  renderList(page);
  const open = page.sel;
  if (!open) return;
  const next = page.records.find(record => record.id === open.id);
  if (next && next.version <= open.version) return;
  if (page.saveTimer || page.dirty) { showNote(page, uiText.text("pages.note.changed-elsewhere"), true); return; }
  if (next) { remember(page, next, true); page.editRev += 1; }
  else closeEditor(page);
}

export async function save(page: PagesPage): Promise<PagesRecord | null> {
  clearTimeout(page.saveTimer);
  page.saveTimer = 0;
  const draft = draftOf(page);
  if (!draft) return null;
  try {
    const saved = await enqueueSave(page, draft);
    if (page.editRev === draft.version && !page.saveTimer) page.dirty = false;
    publishContext(page);
    return saved;
  } catch (error) {
    page.dirty = true;
    page.statusEl.textContent = uiText.text("pages.error.save"); page.statusEl.dataset.mwState = "failed";
    throw error;
  }
}

/** A change was made: say so, and save it after a short quiet. */
export function queueSave(page: PagesPage) {
  if (page.unshowable) return;
  page.statusEl.textContent = uiText.text("pages.status.saving"); page.statusEl.dataset.mwState = "saving";
  page.editRev += 1;
  page.dirty = true;
  publishContext(page);
  clearTimeout(page.saveTimer);
  page.saveTimer = setTimeout(() => { void save(page).catch((error) => noteFailure(page, error, uiText.text("pages.error.save"))); }, 400);
}

export async function persist(page: PagesPage) {
  if (!page.sel || page.unshowable) return;
  do { await save(page); } while (page.sel && (page.saveTimer || page.dirty));
}

export const saveOpen = (page: PagesPage, id: string): Promise<void> | false => page.sel?.id === id && Boolean(page.saveTimer || page.dirty) && persist(page);

// Shown again (item tab, reload): the workbench took its name off when it hid it, so name it again.
function revealEditor(page: PagesPage) {
  page.bench.setAttribute("data-expanded", "true");
  page.workspace.hidden = false;
  syncEditorChrome(page);
}

export async function openDocument(page: PagesPage, record: PagesRecord | null | undefined, current = () => true): Promise<boolean> {
  if (!record || !current()) return false;
  const seq = ++page.selectionSeq;
  page.openingId = null;
  if (page.sel && page.sel.id === record.id) {
    revealEditor(page);
    return true;
  }
  if (page.sel && (page.saveTimer || page.dirty)) await persist(page);
  if (seq !== page.selectionSeq || !current()) return false;
  fillEditor(page, record);
  page.dirty = false;
  page.editRev += 1;
  return true;
}

/** Tell the workbench what just happened, so it can say where the result is and what comes next. */
export const placed = (detail: PlacedDetail) => { window.dispatchEvent(new CustomEvent("molis:placement-result", { detail })); };

const safeName = (_page: PagesPage, value: string | undefined) => [...String(value || uiText.text("pages.doc.untitled")).replace(/[\\/:*?"<>|]/g, "_")].slice(0, 80).join("");

const htmlDocument = (page: PagesPage, body: unknown) => {
  const title = escapeHtml(page.sel!.title);
  // The exported/printed page keeps the language the page is shown in; the frame's `lang` already follows the language switch.
  const lang = escapeHtml(document.documentElement.lang || "");
  return '<!doctype html><html lang="' + lang + '"><head><meta charset="utf-8"><title>' + title
    + "</title><style>body{max-width:760px;margin:40px auto;padding:0 20px;font:15px/1.7 -apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;color:#222}:lang(ja) body{font-family:-apple-system,BlinkMacSystemFont,'Hiragino Sans','Hiragino Kaku Gothic ProN','Yu Gothic UI','Yu Gothic','Meiryo','Noto Sans JP',sans-serif}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 8px}</style></head><body><h1>"
    + title + "</h1>" + page.Editor.toHTML(body) + "</body></html>";
};

export const assertReadable = (page: PagesPage, record: PagesRecord | null = page.sel) => {
  if (record?.body && !page.Editor.canShow(record.body)) throw new Error(uiText.text("pages.note.unsupported-op"));
};

export function exportDocument(page: PagesPage, format: string) {
  const { sel, editor, Editor } = page;
  assertReadable(page); if (!sel) return;
  const body = editor ? Editor.getDoc(editor) : sel.body;
  const markdown = format === "md";
  const content = markdown ? "# " + (sel.title || uiText.text("pages.doc.untitled")) + "\n\n" + Editor.toMarkdown(body) : htmlDocument(page, body);
  const blob = new Blob([content], { type: markdown ? "text/markdown;charset=utf-8" : "text/html;charset=utf-8" });
  const name = safeName(page, sel.title) + (markdown ? ".md" : ".html");
  void page.host.download(blob, name).catch((error: unknown) => showNote(page, said(error, ""), true));
  placed({ verb: "exported", title: sel.title, file: { name, format: markdown ? "Markdown" : uiText.text("pages.export.web") } });
}

export function printDocument(page: PagesPage) {
  const { sel, editor, Editor } = page;
  assertReadable(page); if (!sel) return;
  page.host.printDocument(htmlDocument(page, editor ? Editor.getDoc(editor) : sel.body));
  placed({ verb: "printed", title: sel.title });
}

/** Makes a document (blank, from a template, in a folder, from a text) and opens it with its title selected. */
export async function createPage(page: PagesPage, body?: Record<string, unknown>, current = () => true) {
  const epoch = page.editorEpoch;
  if (page.sel && (page.saveTimer || page.dirty)) await persist(page);
  if (page.editorEpoch !== epoch || !current()) return;
  const left = blankLeaving(page);
  const payload = await page.api<DocumentAnswer>("POST", "", body || {});
  if (!body || !(body.template_id || body.body || body.title)) page.fresh.set(payload.document.id, { title: payload.document.title, version: payload.document.version });
  storeDocument(page, payload.document); placed({ verb: "created", title: payload.document.title || uiText.text("pages.doc.untitled"), object: { kind: "pages_document", id: payload.document.id } });
  // The create is accepted. A later list/read/save failure must not turn its receipt into a new create attempt.
  try {
    await loadList(page);
    void dropBlank(page, left);
    if (page.editorEpoch === epoch && current()) {
      const opening = openDocument(page, payload.document, current), selection = page.selectionSeq;
      if (await opening && page.selectionSeq === selection) { page.titleInput.focus(); page.titleInput.select(); }
    }
  } catch (error) { noteFailure(page, error, uiText.text("pages.error.save")); }
}

export async function toggleStar(page: PagesPage, id: string) {
  const record = page.records.find((item) => item.id === id);
  if (!record) return;
  await saveOpen(page, id);
  await page.api("POST", pageTail(id), { starred: !record.starred });
  await loadList(page);
}

export async function movePage(page: PagesPage, id: string, folderId: string) {
  const record = page.records.find((item) => item.id === id);
  if (!record || (record.folder_id || "") === folderId) return;
  await saveOpen(page, id);
  await page.api("POST", pageTail(id), { folder_id: folderId });
  await loadList(page);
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
    const payload = await page.api<DocumentAnswer>("POST", pageTail(id, "/promote"), {
      goal_id: current.publication_pending?.goal_id ?? current.goal_id ?? "",
    });
    if (draft) adoptSaved(page, draft, payload.document); else storeDocument(page, payload.document);
    if (payload.recovered) showNote(page, uiText.text("pages.version.recovered"), false);
    placed({ verb: "versioned", title: payload.document.title, object: { kind: "pages_document", id: payload.document.id }, artifact: payload.artifact,
      note: uiText.text("pages.version.saved-note", { version: payload.document.artifact_version }) });
  } catch (error) {
    // This read may contain somebody else's edits. It is not an acknowledgement of our draft.
    try {
      const payload = await page.api<DocumentAnswer>("GET", pageTail(id));
      storeDocument(page, payload.document);
      if (draft && page.sel?.id === id && page.editorEpoch === epoch && page.editRev === draft.version && !page.dirty && !page.saveTimer) {
        remember(page, payload.document, true);
        page.editRev += 1;
      }
      if (page.sel?.id === id) syncEditorChrome(page);
    } catch { /* Keep the original error and the user's draft. */ }
    throw error;
  } finally { page.publishing.delete(id); }
}

const changeLabel = {
  equal: "pages.version.equal", modified: "pages.version.modified", added: "pages.version.added", removed: "pages.version.removed",
} as const;

function renderVersionDiff(container: HTMLElement, diff: PagesVersionDiffResult) {
  const doc = container.ownerDocument;
  const fragment = doc.createDocumentFragment();
  const appendText = (parent: Node, tag: string, text: string) => {
    const element = doc.createElement(tag);
    element.textContent = text;
    parent.appendChild(element);
  };
  if (diff.title_changed) {
    const title = doc.createElement("section");
    appendText(title, "h3", uiText.text("pages.version.title-change"));
    appendText(title, "p", uiText.text("pages.version.previous-title", { title: diff.before_title }));
    appendText(title, "p", uiText.text("pages.version.next-title", { title: diff.after_title }));
    fragment.append(title);
  }
  const list = doc.createElement("ul");
  for (const row of diff.paragraphs) {
    const item = doc.createElement("li");
    item.className = "pages-version-block";
    appendText(item, "h3", uiText.text(changeLabel[row.kind]));
    if (row.before_text !== null && row.before_index !== null && row.kind !== "equal") {
      appendText(item, "p", uiText.text("pages.version.previous-block", { index: row.before_index }));
      appendText(item, "pre", row.before_text);
    }
    if (row.after_text !== null && row.after_index !== null) {
      const location = row.kind === "equal" && row.before_index !== null
        ? uiText.text("pages.version.same-block", { before: row.before_index, after: row.after_index })
        : uiText.text("pages.version.next-block", { index: row.after_index });
      appendText(item, "p", location);
      appendText(item, "pre", row.after_text);
    }
    list.append(item);
  }
  fragment.append(list);
  container.replaceChildren(fragment);
}

export function openVersionDiff(page: PagesPage) {
  const sel = page.sel;
  const dialog = page.el<HTMLDialogElement>("[data-pages-version-diff]");
  const before = dialog?.querySelector<HTMLSelectElement>("[data-pages-version-before]");
  const after = dialog?.querySelector<HTMLSelectElement>("[data-pages-version-after]");
  const status = dialog?.querySelector<HTMLElement>("[data-pages-version-status]");
  const result = dialog?.querySelector<HTMLElement>("[data-pages-version-result]");
  if (!sel || sel.artifact_version < 2 || !dialog || dialog.open || !before || !after || !status || !result) return;
  const projectId = page.host.projectId(), epoch = page.editorEpoch;
  const options = Array.from({ length: sel.artifact_version }, (_, index) => {
    const option = dialog.ownerDocument.createElement("option");
    option.value = String(index + 1);
    option.textContent = uiText.text("pages.version.number", { version: index + 1 });
    return option;
  });
  before.replaceChildren(...options);
  after.replaceChildren(...options.map(option => option.cloneNode(true)));
  before.value = String(sel.artifact_version - 1);
  after.value = String(sel.artifact_version);

  let sequence = 0;
  const update = async () => {
    const requested = ++sequence;
    const current = () => dialog.open && requested === sequence && page.editorEpoch === epoch && page.host.projectId() === projectId;
    if (!current()) {
      dialog.close();
      return;
    }
    result.replaceChildren();
    if (before.value === after.value) {
      status.textContent = uiText.text("pages.version.different");
      return;
    }
    status.textContent = uiText.text("pages.version.loading");
    const query = new URLSearchParams({ before: before.value, after: after.value });
    try {
      const diff = await page.api<PagesVersionDiffResult>("GET", pageTail(sel.id, "/versions/diff?" + query));
      if (!current()) return;
      status.textContent = uiText.text(diff.identical ? "pages.version.identical" : "pages.version.summary", { ...diff.summary });
      renderVersionDiff(result, diff);
    } catch (error) {
      if (current()) {
        status.textContent = statusOf(error) === 404 ? uiText.text("pages.version.missing") : uiText.text("pages.error.request");
      }
    }
  };
  before.onchange = after.onchange = () => { void update(); };
  dialog.onclose = () => {
    sequence++;
    result.replaceChildren();
  };
  dialog.dataset.pageId = sel.id;
  dialog.showModal();
  void update();
}

/** Listeners that keep the open document and the list in step with the workbench: opening an item, a placement, a flush before a move. */
export function bindDocument(page: PagesPage) {
  const { bench, host, readText } = page;
  page.commentOpen = page.Editor.bindComments({ workbench: bench, messages: host.messages, persistCurrent: () => persist(page), showNote: (message, isError) => showNote(page, message, isError), translate: readText,
    get selected() { return page.sel; }, get editor() { return page.editor; }, get unshowable() { return page.unshowable; }, get dirty() { return page.dirty || Boolean(page.saveTimer); } });
  bench.addEventListener("molis-work:select-item", (event) => {
    const detail = (event as CustomEvent<{ itemId?: string | null; quiet?: boolean } | undefined>).detail;
    const id = detail?.itemId;
    if (id === undefined) return;
    event.preventDefault(); // This owner reads, saves and opens the item; the frame must not also click its row.
    if (!id) { page.selectionSeq++; page.openingId = null; leaveOnFold(page); return; }
    if (page.sel?.id === id) {
      page.selectionSeq++; page.openingId = null;
      revealEditor(page);
      return;
    }
    if (page.openingId === id) return;
    page.openingId = id;
    const seq = ++page.selectionSeq;
    void (async () => {
      if (page.sel && (page.saveTimer || page.dirty)) await persist(page);
      if (seq !== page.selectionSeq) return;
      const payload = await page.api<DocumentAnswer>("GET", pageTail(id));
      if (seq !== page.selectionSeq) return;
      // Reading the destination can take time. The still-visible draft may have changed meanwhile.
      if (page.sel && (page.saveTimer || page.dirty)) await persist(page);
      if (seq !== page.selectionSeq) return;
      fillEditor(page, payload.document);
      page.dirty = false;
      page.editRev += 1;
      showNote(page, "", false);
    })().catch((error: unknown) => {
      if (seq !== page.selectionSeq) return;
      const status = statusOf(error);
      if (status === 404 || status === 403) bench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
      if (!page.sel && (!detail?.quiet || status === 403)) { bench.setAttribute("data-expanded", "true"); page.workspace.hidden = false; page.workspace.dataset.missing = ""; page.titleEl.textContent = uiText.text("pages.doc.name"); }
      showNote(page, said(error, uiText.text("pages.error.save")), true);
    }).finally(() => { if (seq === page.selectionSeq) page.openingId = null; });
  });
  window.addEventListener?.("molis:placement-flush", (event) => {
    const detail = (event as CustomEvent<{ mode?: string; object?: { kind?: string; id: string }; settle?: unknown[] } | undefined>).detail || {};
    if (detail.mode === "move" && detail.object?.kind === "pages_document") detail.settle?.push(saveOpen(page, detail.object.id));
  });
  window.addEventListener?.("molis:placement-changed", (event) => {
    const detail = (event as CustomEvent<{ mode?: string; from?: { kind?: string; id: string }; to?: { kind?: string } } | undefined>).detail || {};
    if (![detail.from && detail.from.kind, detail.to && detail.to.kind].includes("pages_document")) return;
    void (async () => {
      if (detail.mode === "move" && detail.from && page.sel && page.sel.id === detail.from.id) closeEditor(page);
      await loadList(page);
    })().catch((error: unknown) => noteFailure(page, error, uiText.text("pages.error.request")));
  });
}
