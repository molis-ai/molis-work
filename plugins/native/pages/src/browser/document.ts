import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { publishContext, syncEditorChrome } from "./context.js";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { statusOf } from "./dom.js";
import { adoptSaved, draftOf, enqueueSave, fillEditor, remember, setDraftKept, storeDocument } from "./editor.js";
import { loadList, readDocuments } from "./library.js";
import { readTeamPage } from "./shared.js";
import { noteFailure, showNote } from "./notes.js";
import type { PagesVersionChoice, PagesVersionDiffResult } from "../version-diff.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PagesPage } from "./page.js";
import { pageTail } from "./request.js";
import { withCursor } from "./read-pages.js";
import type { DocumentAnswer, PagesRecord, PlacedDetail } from "./types.js";

const uiText = globalThis.t;

export async function save(page: PagesPage): Promise<PagesRecord | null> {
  clearTimeout(page.saveTimer);
  page.saveTimer = 0;
  const draft = draftOf(page);
  if (!draft) return null;
  try {
    const saved = await enqueueSave(page, draft);
    if (page.editRev === draft.version && !page.saveTimer) {
      page.dirty = false;
      if (page.note?.dataset.autosaveFailure) showNote(page, "");
    }
    publishContext(page);
    return saved;
  } catch (error) {
    page.dirty = true;
    page.statusEl.textContent = uiText.text("pages.error.save"); page.statusEl.dataset.mwState = "failed";
    setDraftKept(page, false);
    throw error;
  }
}

/** A goal choice flushes typing immediately, so its response acknowledges the same draft. */
export function queueSave(page: PagesPage, goalId?: string) {
  if (page.unshowable || page.roomReadOnly) return;
  if (goalId !== undefined) page.pendingGoalId = goalId;
  page.statusEl.textContent = uiText.text("pages.status.saving"); page.statusEl.dataset.mwState = "saving";
  page.editRev += 1;
  page.dirty = true;
  publishContext(page);
  clearTimeout(page.saveTimer);
  const flush = () => {
    void save(page).catch((error) => {
      const note = noteFailure(page, error, uiText.text("pages.error.save"));
      if (note) note.dataset.autosaveFailure = "true";
    });
  };
  if (goalId !== undefined) flush();
  else page.saveTimer = setTimeout(flush, 400);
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

const safeName = (title: string) => [...title.replace(/[\\/:*?"<>|]/g, "_")].slice(0, 80).join("");

const htmlDocument = (page: PagesPage, rawTitle: string, body: unknown) => {
  const title = escapeHtml(rawTitle);
  // The exported/printed page keeps the language the page is shown in; the frame's `lang` already follows the language switch.
  const lang = escapeHtml(document.documentElement.lang || "");
  return '<!doctype html><html lang="' + lang + '"><head><meta charset="utf-8"><title>' + title
    + "</title><style>body{max-width:760px;margin:40px auto;padding:0 20px;font:15px/1.7 -apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;color:#222}:lang(ja) body{font-family:-apple-system,BlinkMacSystemFont,'Hiragino Sans','Hiragino Kaku Gothic ProN','Yu Gothic UI','Yu Gothic','Meiryo','Noto Sans JP',sans-serif}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 8px}</style></head><body><h1>"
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

export function exportDocument(page: PagesPage, format: string) {
  const draft = outputDraft(page);
  if (!draft) return;
  const { title, body } = draft;
  const markdown = format === "md";
  const content = markdown ? "# " + title + "\n\n" + page.Editor.toMarkdown(body) : htmlDocument(page, title, body);
  const blob = new Blob([content], { type: markdown ? "text/markdown;charset=utf-8" : "text/html;charset=utf-8" });
  const name = safeName(title) + (markdown ? ".md" : ".html");
  void page.host.download(blob, name).then(() => {
    placed({ verb: "exported", title, file: { name, format: markdown ? "Markdown" : uiText.text("pages.export.web") } });
  }).catch((error: unknown) => noteFailure(page, error, uiText.text("pages.error.save")));
}

export function printDocument(page: PagesPage) {
  const draft = outputDraft(page);
  if (!draft) return;
  page.host.printDocument(htmlDocument(page, draft.title, draft.body));
  placed({ verb: "printed", title: draft.title });
}

/** Makes a document (blank, from a template, in a folder, from a text) and opens it with its title selected. */
export async function createPage(page: PagesPage, body?: Record<string, unknown>, current = () => true) {
  const epoch = page.editorEpoch;
  if (page.sel && (page.saveTimer || page.dirty)) await persist(page);
  if (page.editorEpoch !== epoch || !current()) return;
  const payload = await page.api<DocumentAnswer>("POST", "", body || {});
  storeDocument(page, payload.document); placed({ verb: "created", title: payload.document.title || uiText.text("pages.doc.untitled"), object: { kind: "pages_document", id: payload.document.id } });
  // The create is accepted. A later list/read/save failure must not turn its receipt into a new create attempt.
  try {
    await loadList(page);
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
  await readDocuments(page, [id]);
}

export async function movePage(page: PagesPage, id: string, folderId: string) {
  const record = page.records.find((item) => item.id === id);
  if (!record || (record.folder_id || "") === folderId) return;
  await saveOpen(page, id);
  await page.api("POST", pageTail(id), { folder_id: folderId });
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
    const payload = await page.api<DocumentAnswer>("POST", pageTail(id, "/promote"), {
      goal_id: current.goal_id ?? "",
    });
    if (draft) adoptSaved(page, draft, payload.document); else storeDocument(page, payload.document);
    if (payload.recovered) showNote(page, uiText.text("pages.version.recovered"), false);
    placed({ verb: "versioned", title: payload.document.title, object: { kind: "pages_document", id: payload.document.id }, artifact: payload.artifact,
      note: uiText.text("pages.version.saved-note", { version: payload.ordinal ?? payload.document.fixed_ordinal }) });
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
  const more = dialog?.querySelector<HTMLButtonElement>("[data-pages-version-more]");
  if (!sel || sel.fixed_ordinal < 2 || !dialog || dialog.open || !before || !after || !status || !result || !more) return;
  const projectId = page.host.projectId(), epoch = page.editorEpoch;
  const active = () => dialog.open && page.editorEpoch === epoch && page.host.projectId() === projectId;
  before.replaceChildren(); after.replaceChildren();
  result.replaceChildren(); more.hidden = true;
  let sequence = 0;
  const update = async (signal?: AbortSignal) => {
    const requested = ++sequence;
    const current = () => active() && requested === sequence && !signal?.aborted;
    if (!current()) return;
    result.replaceChildren();
    if (!before.value || !after.value) {
      status.textContent = uiText.text("pages.version.missing");
      return;
    }
    if (before.value === after.value) {
      status.textContent = uiText.text("pages.version.different");
      return;
    }
    status.textContent = uiText.text("pages.version.loading");
    const query = new URLSearchParams({ before: before.value, after: after.value });
    try {
      const diff = await page.api<PagesVersionDiffResult>("GET", pageTail(sel.id, "/versions/diff?" + query), undefined, signal);
      if (!current()) return;
      status.textContent = uiText.text(diff.identical ? "pages.version.identical" : "pages.version.summary", { ...diff.summary });
      renderVersionDiff(result, diff);
    } catch (error) {
      if (current()) {
        molisWorkRequest.show(status, error, statusOf(error) === 404 ? uiText.text("pages.version.missing") : uiText.text("pages.error.request"));
      }
    }
  };
  let cursor: string | null = null, loading = 0;
  const versions = async (append: boolean, signal?: AbortSignal) => {
    if (!active() || signal?.aborted) return;
    const seq = ++loading;
    const current = () => active() && seq === loading && !signal?.aborted;
    let next = append ? cursor : null;
    const values: PagesVersionChoice[] = [];
    const seen = new Set<string>();
    more.disabled = true;
    try {
      // Restore the visible window and both selections by identity, even across a page boundary.
      do {
        const rows: Page<PagesVersionChoice> = await page.api("GET", withCursor(pageTail(sel.id, "/versions"), next), undefined, signal);
        if (!current()) return;
        for (const row of rows.items) {
          if (!seen.has(row.version_uuid)) values.push(row);
          seen.add(row.version_uuid);
        }
        next = rows.next_cursor;
      } while (!append && next !== null && (values.length < before.options.length ||
        (before.value && !seen.has(before.value)) || (after.value && !seen.has(after.value))));
      const left = before.value, right = after.value;
      const initial = !before.options.length;
      if (!append) { before.replaceChildren(); after.replaceChildren(); }
      for (const { version_uuid, ordinal } of values) {
        const option = dialog.ownerDocument.createElement("option");
        option.value = version_uuid;
        option.textContent = uiText.text("pages.version.number", { version: ordinal });
        before.append(option); after.append(option.cloneNode(true));
      }
      // An unavailable selection must not silently become a different version.
      before.value = initial ? (values[1] ?? values[0])?.version_uuid ?? "" : left;
      after.value = initial ? values[0]?.version_uuid ?? "" : right;
      cursor = next;
      more.hidden = cursor === null;
      if (!append || initial) await update(signal);
    } catch (error) {
      if (current()) { molisWorkRequest.show(status, error, uiText.text("pages.error.request")); more.hidden = false; }
    } finally { if (current()) more.disabled = false; }
  };
  more.onclick = () => { void versions(cursor !== null); };
  before.onchange = after.onchange = () => { void update(); };
  const off = page.host.onRefresh?.(({ target, signal }) => {
    if (target?.topics && !target.topics.some(t => t === "self" || t === "view:directory")) return;
    if (target?.subjects && !target.subjects.some(s => s.kind === "pages_document" && s.id === sel.id)) return;
    return versions(false, signal);
  });
  dialog.onclose = () => {
    off?.();
    sequence++;
    loading++;
    result.replaceChildren();
  };
  dialog.dataset.pageId = sel.id;
  dialog.showModal();
  status.textContent = uiText.text("pages.version.loading");
  void versions(false);
}

/** Listeners that keep the open document and the list in step with the workbench: opening an item, a placement, a flush before a move. */
export function bindDocument(page: PagesPage) {
  const { bench, host, readText } = page;
  page.commentOpen = page.Editor.bindComments({ workbench: bench, messages: host.messages, persistCurrent: () => persist(page), showFailure: error => noteFailure(page, error, uiText.text("pages.error.save")), translate: readText,
    get selected() { return page.sel; }, get editor() { return page.editor; }, get unshowable() { return page.unshowable; }, get dirty() { return page.dirty || Boolean(page.saveTimer); } });
  bench.addEventListener("molis-work:select-item", (event) => {
    const detail = (event as CustomEvent<{ itemId?: string | null; quiet?: boolean } | undefined>).detail;
    const id = detail?.itemId;
    event.preventDefault(); // This owner reads, saves and opens the item; the frame must not also click its row.
    if (!id) { page.selectionSeq++; page.openingId = null; return; }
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
      const payload = await page.api<DocumentAnswer>("GET", pageTail(id)).catch(async error => {
        if (statusOf(error) !== 404 || !page.host.realtime) throw error;
        return { document: await readTeamPage(page, id) };
      });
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
      noteFailure(page, error, uiText.text("pages.error.save"));
    }).finally(() => { if (seq === page.selectionSeq) page.openingId = null; });
  });
  window.addEventListener?.("molis:placement-flush", (event) => {
    const detail = (event as CustomEvent<{ mode?: string; object?: { kind?: string; id: string }; settle?: unknown[] } | undefined>).detail || {};
    if (detail.mode === "move" && detail.object?.kind === "pages_document") detail.settle?.push(saveOpen(page, detail.object.id));
  });
  saveOnDraftFlush(
    document,
    () => (page.sel && (page.saveTimer || page.dirty) && !page.unshowable && !page.roomReadOnly ? persist(page) : null),
    page.lifetime?.signal,
  );
}
