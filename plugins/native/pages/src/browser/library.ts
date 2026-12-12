import type { ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTarget, Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { statusOf } from "./dom.js";
import { closeEditor, remember } from "./editor.js";
import { renderList } from "./list.js";
import { showNote } from "./notes.js";
import type { PagesPage } from "./page.js";
import { pageTail } from "./request.js";
import { readAllPages } from "./read-pages.js";
import type { DocumentAnswer, PagesFolder, PagesRecord } from "./types.js";

type Folder = Pick<PagesFolder, "id" | "title">;
const uiText = globalThis.t;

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
      return { id: folder.subject.id, title: folder.title };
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
  if (saved && saved.version === page.sel.version) return;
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
