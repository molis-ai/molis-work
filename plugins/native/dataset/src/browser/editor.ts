import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { itemsAfterSave, itemsForSave } from "@molis-ai/molis-work-plugin-sdk/merge";
import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { createSaveWatcher } from "@molis-ai/molis-work-plugin-sdk/page-work";
import type { DatasetEditedCell } from "../contract.js";
import { appendMoreButton, datasetUrl, uiText } from "./page.js";
import type { Column, Dataset, DatasetPage, Draft, Row, Version } from "./types.js";

const sameColumn = (a: Column, b: Column) => a.name === b.name && a.type === b.type;
type Table = { readonly columns: readonly Column[]; readonly rows: readonly Row[] };
type Sent = Pick<Draft, "title" | "description"> & Table;
const cellOf = (row: Row | undefined, columnId: string) => row?.cells?.[columnId] ?? "";
const sameRow = (a: Row, b: Row) => Object.keys({ ...a.cells, ...b.cells }).every(column => cellOf(a, column) === cellOf(b, column));

/** The columns on the page that differ from the ones in `before`, and the rows new since then: the person's edits (by id). */
const editedIds = (before: Table, after: Table) => {
  const columns = new Map(before.columns.map(column => [column.id, column])), rows = new Set(before.rows.map(row => row.id));
  return [
    ...after.columns.filter(column => !columns.has(column.id) || !sameColumn(columns.get(column.id)!, column)).map(column => column.id),
    ...after.rows.filter(row => !rows.has(row.id)).map(row => row.id),
  ];
};

/** The cells of rows already in `before` whose value the person changed since then. */
const editedCells = (before: Pick<Table, "rows">, after: Table): DatasetEditedCell[] => {
  const rows = new Map(before.rows.map(row => [row.id, row]));
  return after.rows.flatMap(row => {
    const was = rows.get(row.id);
    return was ? after.columns.filter(column => cellOf(was, column.id) !== cellOf(row, column.id)).map(column => ({ row_id: row.id, column_id: column.id })) : [];
  });
};

/**
 * The table a save leaves on the page: the Host's, with what the person typed while it was in flight drawn over it. A field, column or
 * cell the person changed after sending stays theirs; a column or row they removed meanwhile stays removed; the rest is the Host's.
 */
const afterSave = (read: Dataset, sent: Sent, now: Draft, saved: Dataset): Dataset => {
  const columns = itemsAfterSave(sent.columns, {
    server: saved.columns, body: now.columns, readVersion: read.version,
    edited: new Set(editedIds({ columns: sent.columns, rows: [] }, { columns: now.columns, rows: [] })), same: sameColumn, bothChanged: "mine",
  }).map((column, index) => ({ ...column, order: index + 1 }));
  // A row the person typed in after sending keeps the cells they typed; its other cells are the Host's.
  const sentRows = new Map(sent.rows.map(row => [row.id, row]));
  const typed = (row: Row) => Object.fromEntries(Object.entries(row.cells ?? {}).filter(([column, value]) => cellOf(sentRows.get(row.id), column) !== value));
  const rows = itemsAfterSave(sent.rows, {
    server: saved.rows, body: now.rows, readVersion: read.version,
    edited: new Set([...editedIds({ columns: [], rows: sent.rows }, now), ...editedCells(sent, now).map(cell => cell.row_id)]), same: sameRow,
    bothChanged: (theirs, mine) => ({ ...mine, cells: { ...theirs.cells, ...typed(mine) } }),
  });
  return {
    ...saved, columns, rows,
    // The Host keeps a title without its outer spaces; the space just typed before the next word stays in the field.
    title: now.title !== sent.title || saved.title === sent.title.trim() ? now.title : saved.title,
    description: now.description !== sent.description ? now.description : saved.description,
  };
};

/** Keep the caret in its cell or column name when a save or a refresh redraws the table. */
function redrawKeepingFocus(page: DatasetPage, record: Dataset): void {
  const { el } = page;
  const active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  const inTable = active && el.tableEl.contains(active) ? active : null;
  const rowId = inTable?.closest<HTMLElement>("[data-dataset-row]")?.dataset.rowId;
  const columnId = inTable?.dataset.columnId ?? inTable?.closest<HTMLElement>("[data-dataset-column]")?.dataset.columnId;
  const caret = inTable && typeof inTable.selectionStart === "number" ? [inTable.selectionStart, inTable.selectionEnd ?? inTable.selectionStart] as const : null;
  page.renderTable(record);
  if (!inTable || !columnId) return;
  const selector = rowId
    ? `[data-dataset-row][data-row-id="${CSS.escape(rowId)}"] [data-cell][data-column-id="${CSS.escape(columnId)}"]`
    : `[data-dataset-column][data-column-id="${CSS.escape(columnId)}"] [data-column-name]`;
  const again = el.tableEl.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!again) return;
  again.focus();
  if (caret) try { again.setSelectionRange(caret[0], caret[1]); } catch { /* a date or number input has no caret */ }
}

function createVersionLoader(page: DatasetPage) {
  const { el, s, scope } = page;
  let versionRead = 0, versionCount = 0, versionCursor: string | null = null;
  const reset = () => { versionCount = 0; versionCursor = null; };
  const load = async (id: string, signal?: AbortSignal, more = false) => {
    const epoch = s.editorSeq, read = ++versionRead;
    const query = new URLSearchParams();
    if (more && versionCursor) query.set("cursor", versionCursor);
    else if (versionCount) query.set("page_size", String(Math.max(50, versionCount)));
    const payload = await page.request<Page<Version>>("GET", datasetUrl(page, id, `/versions${query.size ? "?" + query : ""}`), undefined, signal);
    scope.assertCurrent(signal);
    if (read !== versionRead || epoch !== s.editorSeq || s.selected?.id !== id) return;
    versionCursor = payload.next_cursor;
    versionCount = (more ? versionCount : 0) + payload.items.length;
    el.versionsEl.querySelector("[data-more-versions]")?.remove();
    page.renderVersions(payload.items, more);
    if (versionCursor !== null) {
      appendMoreButton(el.versionsEl, uiText.text("dataset.list.more"), () => load(id, undefined, true), error => page.showFailure(error), "moreVersions");
    }
  };
  return { reset, load };
}

function createSaver(page: DatasetPage) {
  const { s, scope } = page;
  // Preserve edits made while the previous request was in flight.
  const drain = async (): Promise<Dataset | null> => {
    s.saveError = null;
    const seq = s.editorSeq;
    while (s.selected && s.savedRev < s.editRev) {
      if (seq !== s.editorSeq) return null;
      const savingId = s.selected.id;
      const revision = s.editRev;
      const draft = page.readDraft(), read = s.read ?? s.selected;
      try {
        // Sent with the version this page read, the columns and rows changed since and the cells typed in: what another writer added or
        // changed meanwhile stays. A field goes only when the person changed it, so a page that read earlier does not put back another's.
        const changed = Object.fromEntries((["title", "description"] as const).filter(field => draft[field] !== read[field]).map(field => [field, draft[field]]));
        const edited = editedIds(read, draft), cells = editedCells(read, draft);
        const touched = new Set([...edited, ...cells.map(cell => cell.row_id)]);
        const payload = await page.request<{ dataset: Dataset }>("POST", datasetUrl(page, savingId), {
          ...changed, read_version: read.version, edited, edited_cells: cells,
          columns: itemsForSave(read.columns, draft.columns, touched),
          rows: itemsForSave(read.rows, draft.rows, touched),
        });
        scope.assertCurrent();
        if (seq !== s.editorSeq || s.selected?.id !== savingId) return null;
        s.savedRev = revision;
        page.bringIn(payload.dataset, read, draft);
        if (s.saveNote) page.showNote("");
      } catch (error) {
        if (scope.alive && seq === s.editorSeq && s.selected?.id === savingId) {
          if (s.editRev > revision) continue;
          s.saveError = error;
        }
        throw error;
      }
    }
    return seq === s.editorSeq ? s.selected : null;
  };

  /** One save at a time: a press that needs the table stored waits for the one already going out. */
  const store = () => {
    clearTimeout(s.saveTimer);
    if (s.saveRun) return s.saveRun;
    const run = drain().finally(() => {
      if (s.saveRun === run) s.saveRun = null;
      if (scope.alive && s.selected) page.paintStatus(s.selected);
    });
    s.saveRun = run;
    return run;
  };

  const save = () => {
    const waiting = page.unsaved();
    const run = store();
    // The save line follows this same save; with nothing to store it stays silent.
    if (waiting) void s.autosave?.flush();
    return run;
  };

  const queueSave = () => {
    const seq = s.editorSeq;
    s.editRev += 1;
    s.saveError = null;
    s.autosave?.markDirty();
    if (s.selected) page.paintStatus(s.selected);
    clearTimeout(s.saveTimer);
    s.saveTimer = setTimeout(() => {
      if (!scope.alive || seq !== s.editorSeq) return;
      void save().catch((error: unknown) => {
        if (scope.alive && seq === s.editorSeq) page.showSaveFailure(error);
      });
    }, 400);
  };

  return { store, save, queueSave };
}

const drawn = (table: Table) => JSON.stringify([
  table.columns.map(column => [column.id, column.name, column.type]),
  table.rows.map(row => [row.id, table.columns.map(column => cellOf(row, column.id))]),
]);

/** The open table: opening and closing the editor, and saving what has been typed. */
export function installEditor(page: DatasetPage): void {
  const { el, s, scope } = page;
  const fit = () => { for (const field of [el.titleInput, el.descInput]) window.molisFit?.(field); };
  const versions = createVersionLoader(page);
  const saver = createSaver(page);
  scope.own(() => { clearTimeout(s.saveTimer); saveWatcher.dispose(); });

  page.unsaved = () => Boolean(s.saveError || s.editRev > s.savedRev);
  page.showSaveFailure = (error) => {
    page.showFailure(error, uiText.text("dataset.save.failed"));
    s.saveNote = true;
  };
  page.loadVersions = versions.load;
  page.save = saver.save;
  page.queueSave = saver.queueSave;

  /** The save line of the table now open. 「重试」 on it sends the same edits again. */
  const saveWatcher = createSaveWatcher({
    line: el.statusEl,
    words: { unsaved: uiText.text("dataset.save.unsaved"), saving: uiText.text("dataset.save.saving"), saved: uiText.text("dataset.save.saved"),
      failed: uiText.text("dataset.save.failed"), retry: uiText.text("dataset.save.retry") },
    save: () => saver.store(),
    retry: () => void saver.save().catch(page.showSaveFailure),
  });
  const watchSave = () => { s.autosave = saveWatcher.watch(); };

  page.fillEditor = async (record) => {
    scope.assertCurrent();
    clearTimeout(s.saveTimer);
    s.editRev = s.savedRev = 0;
    s.saveError = null;
    s.saveRun = null;
    page.showNote("", false);
    s.editorSeq++;
    if (s.selected?.id !== record.id) versions.reset();
    el.bench.setAttribute("data-expanded", "true");
    el.openError.hidden = true;
    el.workspace.hidden = false;
    el.titleInput.value = record.title;
    el.descInput.value = record.description || "";
    s.read = record;
    watchSave();
    page.remember(record, true);
    fit();
    await versions.load(record.id);
  };

  page.closeEditor = () => {
    if (!scope.alive) return;
    clearTimeout(s.saveTimer);
    s.editRev = s.savedRev = 0;
    s.saveError = null;
    s.saveRun = null;
    s.editorSeq += 1;
    s.selected = s.read = null;
    saveWatcher.dispose();
    s.autosave = null;
    el.bench.setAttribute("data-expanded", "false");
    el.workspace.hidden = true;
    // The list stops marking the closed table at once, before any refresh of the list arrives.
    page.renderList();
    page.publishContext();
  };

  page.bringIn = (record, read = s.read ?? record, sent = read) => {
    s.read = record;
    const before = page.readDraft(), next = afterSave(read, sent, before, record);
    // What came from elsewhere reaches the fields and the cells the person is not typing in.
    if (next.title !== before.title) el.titleInput.value = next.title;
    if (next.description !== before.description) el.descInput.value = next.description;
    if (next.title !== before.title || next.description !== before.description) fit();
    page.remember(next, false);
    if (drawn(next) !== drawn(before)) redrawKeepingFocus(page, next);
  };

  // The title, description and table save after a pause: a reload (a language switch) saves them now, and waits for it.
  saveOnDraftFlush(document, () => s.selected ? saver.save() : null, scope.signal);
}
