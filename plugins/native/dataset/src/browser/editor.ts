import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { itemsAfterSave, itemsForSave } from "@molis-ai/molis-work-plugin-sdk/merge";
import { DraftStore, keepDraft, saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { createSaveWatcher, fieldAfterSave } from "@molis-ai/molis-work-plugin-sdk/page-work";
import type { DatasetEditedCell, DatasetTable } from "../contract.js";
import type { DatasetTaken } from "../actions.js";
import { appendMoreButton, datasetUrl, required, showRefreshFailure, uiText } from "./page.js";
import type { Column, Dataset, DatasetPage, Draft, Row, Version } from "./types.js";
import { pendingCells } from "./undo.js";

const sameColumn = (a: Column, b: Column) => a.name === b.name && a.type === b.type;
type Table = { readonly columns: readonly Column[]; readonly rows: readonly Row[] };
type Sent = Pick<Draft, "title" | "description"> & Table;
const cellOf = (row: Row | undefined, columnId: string) => row?.cells?.[columnId] ?? "";
const sameRow = (a: Row, b: Row) => Object.keys({ ...a.cells, ...b.cells }).every(column => cellOf(a, column) === cellOf(b, column));

/** Whether the Host may have stored a save that failed: no answer came back, or one that says nothing either way. */
const unanswered = (error: unknown) => (error as { recovery?: unknown } | null)?.recovery === "check_result";

// A row and a column may share an id. Changing one must never mark the other as edited.
const editedColumns = (before: readonly Column[], after: readonly Column[]) => {
  const columns = new Map(before.map(column => [column.id, column]));
  return after.filter(column => !columns.has(column.id) || !sameColumn(columns.get(column.id)!, column)).map(column => column.id);
};

const addedIds = (before: readonly { id: string }[], after: readonly { id: string }[]) => {
  const ids = new Set(before.map(item => item.id));
  return after.filter(item => !ids.has(item.id)).map(item => item.id);
};

/** Only after checking the original ids, including rows outside the filter, is an absent row a deletion. */
function editsRemovedItem(bases: [Table, ...Table[]], now: Table, stored: Table): boolean {
  const [known] = bases;
  const columns = new Set(addedIds(stored.columns, known.columns)), rows = new Set(addedIds(stored.rows, known.rows));
  if (!columns.size && !rows.size) return false;
  return bases.some(base => editedColumns(base.columns, now.columns).some(id => columns.has(id)) ||
    editedCells(base, now).some(cell => rows.has(cell.row_id) || columns.has(cell.column_id)));
}

/** A new row starts with empty cells. Its filled cells need the same column checks as edits to existing rows. */
const editedCells = (before: Table, after: Table): DatasetEditedCell[] => {
  const rows = new Map(before.rows.map(row => [row.id, row]));
  return after.rows.flatMap(row => {
    const was = rows.get(row.id);
    return after.columns.filter(column => cellOf(was, column.id) !== cellOf(row, column.id)).map(column => ({ row_id: row.id, column_id: column.id }));
  });
};

/**
 * The table a save leaves on the page: the Host's, with what the person typed while it was in flight drawn over it. A field, column or
 * cell the person changed after sending stays theirs; a column or row they removed meanwhile stays removed; the rest is the Host's.
 */
const afterSave = (read: Dataset, sent: Sent, now: Draft, saved: Dataset): Dataset => {
  // A synced table can carry another device's item versions. Compare the receipt with what this page sent.
  const known = new Set(sent.columns.map(column => column.id));
  const columns = itemsAfterSave(sent.columns, {
    server: saved.columns.map(column => known.has(column.id) ? column : { ...column, added_at_version: read.version + 1 }),
    body: now.columns, readVersion: read.version,
    edited: new Set(editedColumns(sent.columns, now.columns)), same: sameColumn, bothChanged: "mine",
  }).map((column, index) => ({ ...column, order: index + 1 }));
  // A row the person typed in after sending keeps the cells they typed; its other cells are the Host's.
  const sentRows = new Map(sent.rows.map(row => [row.id, row]));
  // A row this page did not have (the page was read again and moved along) is news, not one the person took away.
  const server = saved.rows.map(row => sentRows.has(row.id) ? { ...row, changed_at_version: read.version + 1 } : { ...row, added_at_version: read.version + 1 });
  const typed = (row: Row) => Object.fromEntries(Object.entries(row.cells ?? {}).filter(([column, value]) => cellOf(sentRows.get(row.id), column) !== value));
  const rows = itemsAfterSave(sent.rows, {
    server, body: now.rows, readVersion: read.version,
    edited: new Set([...addedIds(sent.rows, now.rows), ...editedCells(sent, now).map(cell => cell.row_id)]), same: sameRow,
    bothChanged: (theirs, mine) => ({ ...mine, cells: { ...theirs.cells, ...typed(mine) } }),
  });
  return {
    ...saved, columns, rows,
    title: fieldAfterSave(now.title, sent.title, saved.title),
    description: fieldAfterSave(now.description, sent.description, saved.description),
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
  const reset = () => {
    versionRead++;
    versionCount = 0;
    versionCursor = null;
    el.versionsEl.replaceChildren();
  };
  const load = async (id: string, signal?: AbortSignal, more = false) => {
    // History holds whole tables. A new table also needs to know if a snapshot rules out discarding it.
    const panel = el.workspace.dataset.panel;
    if (panel !== "history" && panel !== "past" && !el.bench.hasAttribute("data-stage-new")) return reset();
    const epoch = s.editorSeq, read = ++versionRead;
    const query = new URLSearchParams();
    if (more && versionCursor) query.set("cursor", versionCursor);
    else if (versionCount) query.set("page_size", String(Math.max(50, versionCount)));
    const payload = await page.request<Page<Version>>("GET", datasetUrl(page, id, `/versions${query.size ? "?" + query : ""}`), undefined, signal);
    scope.assertCurrent(signal);
    if (read !== versionRead || epoch !== s.editorSeq || s.selected?.id !== id) return;
    versionCursor = payload.next_cursor;
    versionCount = (more ? versionCount : 0) + payload.items.length;
    if (versionCount) el.bench.removeAttribute("data-stage-new");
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
    while (s.selected && (s.pendingCheck || s.savedRev < s.editRev)) {
      if (seq !== s.editorSeq) return null;
      const savingId = s.selected.id;
      const revision = s.editRev;
      const read = s.read ?? s.selected, check = s.pendingCheck;
      try {
        if (check) {
          const { sent, confirmed } = check;
          const latest = await page.readAgain(undefined, sent).catch(error => {
            // A confirmed save with no further typing needs only a refresh, not a discard prompt on leaving.
            if (!confirmed || s.savedRev < s.editRev || seq !== s.editorSeq) throw error;
            showRefreshFailure(page, error, uiText.text("dataset.save.refresh-failed"));
            s.saveNote = true;
            return null;
          });
          scope.assertCurrent();
          if (seq !== s.editorSeq || s.selected?.id !== savingId) return null;
          if (!latest) return s.selected;
          page.bringIn(latest, read, sent);
          const next = page.readDraft();
          if (latest.title === next.title.trim() && latest.description === next.description &&
              !s.read?.rows.some(row => s.removedRows.has(row.id)) && drawn(latest) === drawn(next)) {
            s.savedRev = s.editRev;
            s.removedRows.clear();
            void page.loadTotals();
            if (!confirmed) page.host.showToast(uiText.text("dataset.save.checked"));
          }
          continue;
        }
        const draft = page.readDraft();
        // Sent with the version this page read, the columns and rows changed since and the cells typed in: what another writer added or
        // changed meanwhile stays. A field goes only when the person changed it, so a page that read earlier does not put back another's.
        // The space kept in the title while the next word is on its way is no change.
        const changed = { ...(draft.title.trim() !== read.title ? { title: draft.title } : {}), ...(draft.description !== read.description ? { description: draft.description } : {}) };
        const edited = editedColumns(read.columns, draft.columns), cells = editedCells(read, draft);
        const columns = itemsForSave(read.columns, draft.columns, new Set(edited));
        const kept = columns && new Set(columns.map(column => column.id));
        const added = { rows: addedIds(read.rows, draft.rows), columns: columns ? addedIds(read.columns, draft.columns) : [] };
        const touched = new Set([...added.rows, ...cells.map(cell => cell.row_id)]);
        const removed = [...s.removedRows], known = new Set(read.rows.map(row => row.id));
        const { removal } = s, taking = removal !== null && removal.table === savingId && !removal.kept && !(removal.column ? draft.columns : draft.rows).some(item => item.id === removal.id);
        const payload = await page.request<{ dataset: DatasetTable; rows: readonly Row[]; removed?: DatasetTaken }>("POST", datasetUrl(page, savingId), {
          ...changed, read_version: read.version, added, edited, edited_cells: cells,
          columns, removed_columns: kept && read.columns.filter(column => !kept.has(column.id)).map(column => column.id),
          rows: draft.rows.filter(row => touched.has(row.id)),
          removed_rows: removed,
          ...(taking ? { keep_removed: true } : {}),
        }).catch((error: unknown) => {
          if (unanswered(error) && scope.alive && seq === s.editorSeq && s.selected?.id === savingId) {
            s.pendingCheck = { sent: draft, confirmed: false };
            if (taking) removal.lost = true;
          }
          throw error;
        });
        scope.assertCurrent();
        if (taking && payload.removed && (removal.column ? payload.removed.columns : payload.removed.rows).some(({ id }) => id === removal.id)) removal.kept = { taken: payload.removed, version: payload.dataset.version };
        if (seq !== s.editorSeq || s.selected?.id !== savingId) return null;
        s.savedRev = revision;
        for (const id of removed) s.removedRows.delete(id);
        if (payload.dataset.version !== read.version + 1 || s.editRev > revision) {
          // Other writers may have changed rows before this save or removed one while its reply was in flight.
          s.pendingCheck = { sent: draft, confirmed: true };
          continue;
        }
        const stored = new Map(payload.rows.map(row => [row.id, row]));
        const rows = draft.rows.map(row => stored.get(row.id) ?? row);
        const at = { ...read.at, row_count: read.at.row_count + added.rows.length - removed.filter(id => known.has(id)).length };
        page.bringIn({ ...payload.dataset, rows, at }, read, draft);
        void page.loadTotals();
      } catch (error) {
        if (scope.alive && seq === s.editorSeq && s.selected?.id === savingId) {
          if (!check && s.editRev > revision) continue;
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
    page.el.bench.removeAttribute("data-stage-new");
    s.editRev += 1;
    s.saveError = null;
    s.autosave?.markDirty();
    if (s.selected) page.paintStatus(s.selected);
    // Let the current save handle this edit. A second timer could retry a failed check.
    if (s.saveRun) { void s.autosave?.flush(); return; }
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

/** Unsubmitted text belongs to one table in this view. It is never part of the table autosave or a model request. */
function installToolDrafts(page: DatasetPage) {
  const { host, el, s, scope } = page;
  const fields = ["aiPrompt", "csvInput", "versionNote"] as const;
  const key = (id: string, field: string) => JSON.stringify([host.projectId(), host.placeKey, id, field]);
  const error = required(el.workspace, "[data-dataset-draft-error]");
  const retry = required<HTMLButtonElement>(error, "[data-dataset-draft-retry]");
  const drafts = new DraftStore(host.drafts, { changed: state => {
    if (!scope.alive) return;
    error.hidden = state !== "failed";
    keepDraft(fields.map(field => el[field]), state === "ready");
  } });
  for (const field of fields) el[field].addEventListener("input", () => {
    if (s.selected) drafts.edit(key(s.selected.id, field), el[field].value || null);
  }, { signal: scope.signal });
  page.submitted = (id, field, text) => {
    if (s.selected?.id === id && el[field].value === text) el[field].value = "";
    const entry = drafts.entry<string>(key(id, field));
    if (entry.value === text) drafts.edit(entry.key, null);
  };
  const restore = async (id: string) => {
    await Promise.all(fields.map(async field => {
      const entry = await drafts.read<string>(key(id, field));
      if (scope.alive && s.selected?.id === id && typeof entry.value === "string" && !el[field].value) el[field].value = entry.value;
    }));
  };
  retry.addEventListener("click", () => {
    retry.disabled = true;
    void drafts.retry().then(() => s.selected && restore(s.selected.id)).catch(() => {
      // The store keeps the failure visible until the retry has succeeded.
    }).finally(() => { retry.disabled = false; });
  }, { signal: scope.signal });
  return {
    clear(discard = false) {
      for (const field of fields) {
        el[field].value = "";
        if (discard && s.selected) drafts.edit(key(s.selected.id, field), null);
      }
      if (el.importInput) el.importInput.value = "";
      for (const option of el.restoreQuotes) option.checked = false;
    },
    restore: (id: string) => restore(id).catch(() => { /* The store exposes the read failure and retry. */ }),
  };
}

/** The open table: opening and closing the editor, and saving what has been typed. */
export function installEditor(page: DatasetPage): void {
  const { el, s, scope } = page;
  const fit = () => { for (const field of [el.titleInput, el.descInput]) window.molisFit?.(field); };
  const versions = createVersionLoader(page);
  const tools = installToolDrafts(page);
  const saver = createSaver(page);
  scope.own(() => { clearTimeout(s.saveTimer); saveWatcher.dispose(); });

  page.unsaved = () => Boolean(s.saveError || s.editRev > s.savedRev);
  page.showSaveFailure = (error) => {
    // The save line says this one, with the way to look it up.
    if (unanswered(error)) return;
    page.showFailure(error, uiText.text("dataset.save.failed"));
    s.saveNote = true;
  };
  page.loadVersions = versions.load;
  page.save = saver.save;
  page.queueSave = saver.queueSave;

  /** The save line retries an edit or checks it first when the table needs to be read again. */
  const saveWatcher = createSaveWatcher({
    line: el.statusEl,
    words: { unsaved: uiText.text("dataset.save.unsaved"), saving: uiText.text("dataset.save.saving"), saved: uiText.text("dataset.save.saved"),
      get failed() {
        if (s.pendingCheck?.confirmed) return uiText.text("dataset.save.refresh-failed");
        return uiText.text(s.pendingCheck ? "dataset.save.unconfirmed" : "dataset.save.failed");
      },
      get retry() { return uiText.text(s.pendingCheck ? "dataset.save.check" : "dataset.save.retry"); } },
    save: () => saver.store(),
    retry: () => void saver.save().catch(page.showSaveFailure),
  });
  page.fillEditor = async (record, createdVersion) => {
    scope.assertCurrent();
    // Set this before loading history. A change that arrives during that read must not be undone.
    const fresh = record.version === createdVersion;
    el.bench.toggleAttribute("data-stage-new", fresh);
    clearTimeout(s.saveTimer);
    s.editRev = s.savedRev = 0;
    s.saveError = null;
    s.saveRun = null;
    page.showNote("", false);
    s.editorSeq++;
    page.showPanel("grid", true);
    s.grouped = false;
    s.totals = null;
    const switching = s.selected?.id !== record.id;
    if (switching) {
      tools.clear();
      el.groupBy.replaceChildren();
    }
    versions.reset();
    el.filterInput.value = s.query = "";
    s.removedRows.clear();
    el.bench.setAttribute("data-expanded", "true");
    el.openError.hidden = true;
    el.workspace.hidden = false;
    el.titleInput.value = record.title;
    el.descInput.value = record.description || "";
    s.read = record;
    s.pendingCheck = null;
    s.autosave = saveWatcher.watch();
    page.remember(record, true);
    fit();
    void page.loadTotals();
    await Promise.all([fresh && versions.load(record.id), switching && tools.restore(record.id)]);
  };

  page.closeEditor = discardDrafts => {
    if (!scope.alive) return;
    clearTimeout(s.saveTimer);
    s.editRev = s.savedRev = 0;
    s.saveError = null;
    s.saveRun = null;
    s.editorSeq += 1;
    page.showPanel("grid", true);
    versions.reset();
    tools.clear(discardDrafts);
    s.selected = s.read = s.pendingCheck = null;
    saveWatcher.dispose();
    s.autosave = null;
    el.bench.removeAttribute("data-stage-new");
    el.bench.setAttribute("data-expanded", "false");
    el.workspace.hidden = true;
    // The list stops marking the closed table at once, before any refresh of the list arrives.
    page.renderList();
    page.publishContext();
  };

  page.bringIn = ({ outside, ...record }, read = s.read ?? record, sent = s.pendingCheck?.sent ?? read) => {
    const stored = outside?.length ? { ...record, rows: [...record.rows, ...outside] } : record;
    const before = page.readDraft(), { pendingCheck, removal } = s;
    // A receipt confirms new rows and columns as well. Without one the Host may hold either version.
    const uncertain = pendingCheck && !pendingCheck.confirmed;
    if (outside !== undefined && editsRemovedItem(uncertain ? [read, sent] : [sent], before, stored)) throw new Error(uiText.text("dataset.error.changed-before-save"));
    // A removal during the write or its refresh can include a cell cleared or changed back since sending.
    if (sent !== read && removal?.table === read.id && !removal.kept && (removal.column ? sent.columns : sent.rows).some(item => item.id === removal.id)) {
      const typed = pendingCells(removal, sent);
      removal.typed = uncertain ? { ...removal.typed, ...typed } : typed;
    }
    // Overlay an unanswered attempt, then only what the person typed after sending.
    const base = uncertain ? afterSave(read, read, pendingCheck.sent, stored) : stored;
    let next = afterSave(read, sent, before, base);
    s.pendingCheck = null;
    if (s.preview && record.version !== s.preview.read_version) page.showNote(uiText.text("dataset.preview.updated"));
    s.read = record;
    if (outside?.length) {
      // Keep a row that left the page only while a change or deletion still needs to be saved.
      const pending = new Map(outside.map(row => [row.id, row]));
      next = { ...next, rows: next.rows.filter(row => {
        const saved = pending.get(row.id);
        if (!saved || !sameRow(saved, row)) return true;
        pending.delete(row.id);
        return false;
      }) };
      if (pending.size) s.read = { ...record, rows: [...record.rows, ...pending.values()],
        at: { ...record.at, row_count: record.at.row_count + pending.size } };
    }
    // What came from elsewhere reaches the fields and the cells the person is not typing in.
    if (next.title !== before.title) el.titleInput.value = next.title;
    if (next.description !== before.description) el.descInput.value = next.description;
    if (next.title !== before.title || next.description !== before.description) fit();
    page.remember(next, false);
    if (s.saveNote && !s.saveError) page.showNote("");
    if (drawn(next) !== drawn(before)) redrawKeepingFocus(page, next);
    else page.showView();
  };

  // The title, description and table save after a pause: a reload (a language switch) saves them now, and waits for it.
  saveOnDraftFlush(document, () => s.selected ? saver.save() : null, scope.signal);
}
