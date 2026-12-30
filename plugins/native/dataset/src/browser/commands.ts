import type { ArtifactPinResult } from "@molis-ai/molis-work-contracts/platform/actions";
import { codeOf, isAbort, statusOf, toastText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import { DATASET_TABLE_BODY_BYTES, datasetContent } from "../contract.js";
import { datasetDisplayTitle } from "../display-title.js";
import { datasetUrl, showRefreshFailure, uiText } from "./page.js";
import * as grid from "./table.js";
import { catchUp } from "./undo.js";
import type { Dataset, DatasetPage, Failure, Place } from "./types.js";
import type { DatasetRecord } from "../contract.js";

type Reply = { dataset: DatasetRecord };
type Replaced = Reply & { replaced_version_id?: string; undo_skipped?: boolean };

/** The import route takes the table bound the Manifest declares: a larger request is refused before anything is written. */
const bodyBytes = (body: unknown) => new TextEncoder().encode(JSON.stringify(body)).byteLength;
const assertTableSize = (bytes: number) => {
  if (bytes > DATASET_TABLE_BODY_BYTES) throw new Error(uiText.text("dataset.error.too-large"));
};

/** Stores the open table before another takes its place. When it can't be stored the person decides; false when they stay. */
async function leaveEditing(page: DatasetPage): Promise<boolean> {
  if (!page.s.selected) return true;
  // Don't retry an already-failed save when the user hasn't typed again since it failed; ask directly.
  if (page.s.saveError && !page.s.saveRun) {
    return page.ask(uiText.text("dataset.dialog.discard-confirm"), uiText.text("dataset.dialog.discard"));
  }
  try { await page.save(); return true; }
  catch (error) {
    page.showSaveFailure(error);
    return page.ask(uiText.text("dataset.dialog.discard-confirm"), uiText.text("dataset.dialog.discard"));
  }
}

type ColumnRequest = { ask: string; key: string };

/** Reads the open table again, asking first when what is typed would be lost. Also how a write whose outcome is not known is checked. */
async function reload(page: DatasetPage, checked?: ColumnRequest): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  clearTimeout(s.saveTimer);
  if (s.saveRun) await s.saveRun.catch(() => {});
  if (!page.scope.alive || seq !== s.editorSeq) return;
  if (page.unsaved() && !await page.ask(uiText.text("dataset.dialog.reload-confirm"), uiText.text("dataset.action.reload"))) return;
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id, edits = s.editRev;
  const table = await page.readRows(id);
  // Typed on, or moved to another table, while it was being read: that stays.
  if (!page.scope.alive || seq !== s.editorSeq || s.selected?.id !== id || s.editRev !== edits) return;
  await page.fillEditor(table);
  if (checked && s.columnAsks.get(checked.ask) === checked.key) s.columnAsks.delete(checked.ask);
  await page.loadList();
}

async function createTable(page: DatasetPage): Promise<void> {
  if (!await leaveEditing(page)) return;
  const left = page.s.editRev, seq = page.s.editorSeq;
  const { dataset } = await page.request<Reply>("POST", page.api, {});
  page.placed({ verb: "created", title: datasetDisplayTitle(dataset), object: { kind: "dataset", id: dataset.id } });
  const failed = (error: unknown) => showRefreshFailure(page, error, uiText.text("dataset.create.refresh-failed"));
  try {
    const table = await page.readRows(dataset.id).catch(error => {
      if (seq === page.s.editorSeq) failed(error);
      return null;
    });
    if (!table || seq !== page.s.editorSeq) return;
    // Typed on in the table still open while the new one was made: that is stored before it gives way.
    if (page.s.editRev !== left && !await leaveEditing(page)) return;
    if (seq !== page.s.editorSeq) return;
    const filling = page.fillEditor(table, dataset.version), opened = page.s.editorSeq;
    await filling.catch(error => { if (opened === page.s.editorSeq) failed(error); });
  } finally {
    if (page.scope.alive) await page.loadList().catch(page.listFailed);
  }
}

async function openTable(page: DatasetPage, id: string, signal?: AbortSignal, quiet = false): Promise<void> {
  const seq = page.s.editorSeq;
  let table: Dataset;
  try { table = await page.readRows(id, {}, "", signal); }
  catch (error) {
    page.scope.assertCurrent(signal);
    const status = statusOf(error);
    if (status === 404 || status === 403) {
      page.el.bench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
      if (quiet && status === 404) return;
    }
    throw error;
  }
  page.scope.assertCurrent(signal);
  // The table now open stays editable while the other one is read, so it is stored and left only once that one is here.
  if (page.s.editorSeq !== seq || !await leaveEditing(page)) return;
  page.scope.assertCurrent(signal);
  if (page.s.editorSeq === seq) await page.fillEditor(table);
}

async function backToList(page: DatasetPage): Promise<void> {
  const seq = page.s.editorSeq;
  if (!await leaveEditing(page) || !page.scope.alive || seq !== page.s.editorSeq) return;
  page.closeEditor();
  await page.loadList();
}

/** A pin leaves the editor's read version and any later edits alone. */
async function pinFixed(page: DatasetPage): Promise<void> {
  const opened = page.s.selected!, { id } = opened;
  await page.save();
  if (!page.scope.alive) return;
  const { title } = page.s.selected?.id === id ? page.s.selected : opened;
  const payload = await page.request<ArtifactPinResult>("POST", datasetUrl(page, id, "/pin"), {});
  page.scope.assertCurrent();
  page.placed({ verb: "versioned", title: datasetDisplayTitle({ title }), object: { kind: "dataset", id }, artifact: payload.artifact,
    note: uiText.text("dataset.fixed.done-note", { version: payload.ordinal }) });
  await page.loadList().catch(page.listFailed);
}

/** The columns that were not there before: washed once and, unless the person is writing in the table, brought into view. */
function showNewColumns({ el, land }: DatasetPage, before: Dataset): void {
  const known = new Set(before.columns.map(column => column.id));
  const added = [...el.tableEl.querySelectorAll<HTMLElement>("[data-dataset-column]")].filter(cell => !known.has(cell.dataset.columnId ?? ""));
  added.forEach(land);
  if (!el.tableEl.contains(document.activeElement)) added.at(-1)?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/**
 * Adds a column from the prompt box: by its name, or named by the model. The table stays open to typing meanwhile, and may no longer be
 * the one open when the answer comes; its list row is then all that changes.
 */
async function generateColumn(page: DatasetPage, prompt: string, withModel: boolean): Promise<void> {
  const { el, s } = page;
  const table = s.selected!;
  await page.save();
  if (!page.scope.alive || s.selected?.id !== table.id) return;
  // The same ask sent again is the same request: one key until the column is added, so a column already added is not added twice.
  const ask = JSON.stringify([table.id, withModel, prompt]), prior = s.columnAsks.get(ask), key = prior ?? crypto.randomUUID();
  s.columnAsks.set(ask, key);
  let payload: Reply;
  try { payload = await page.request<Reply>("POST", datasetUrl(page, table.id, withModel ? "/generate-ai-column" : "/generate-column"), { prompt }, undefined, key); }
  catch (error) {
    if (isAbort(error)) throw error;
    if (s.selected?.id === table.id) {
      // The Host refuses a completed key before it reaches the plugin. Show the current table without guessing which column is ours.
      if (prior && codeOf(error) === "actions.conflict" && statusOf(error) === 409) return reload(page, { ask, key });
      return showCommandFailure(page, error, { ask, key });
    }
    page.host.showToast(toastText(uiText.text("dataset.ai.failed-elsewhere", { title: datasetDisplayTitle(table) }), () => uiText.text("dataset.ai.check-table")), true);
    return;
  }
  s.columnAsks.delete(ask);
  page.scope.assertCurrent();
  page.submitted(table.id, "aiPrompt", prompt);
  if (s.selected?.id === table.id) {
    // The column is already saved, even if the next read fails.
    el.bench.removeAttribute("data-stage-new");
    page.showNote("");
    // Edits made while the column was being named go first. The Host keeps both, so that save can already bring the column.
    if (s.saveRun || page.unsaved()) await page.save().catch(page.showSaveFailure);
    if (await catchUp(page, payload.dataset, uiText.text("dataset.column.refresh-failed"))) showNewColumns(page, table);
  }
  if (page.scope.alive) await page.loadList().catch(page.listFailed);
}

/** The receipt, not a later read, identifies what the replacement took out and the only write it can undo. */
async function readReplacement(page: DatasetPage, message: string, { dataset: { id, version: written }, replaced_version_id: previous }: Replaced) {
  if (previous) {
    page.showNote("");
    page.host.showToast(message, { duration: "long", undo: () => void page.work.inTurn(() => takeVersion(page, id, previous, written))
      .catch((error: unknown) => page.showFailure(error)) });
  }
  const receipt = { written, note: previous ? null : message };
  try { return { ...receipt, table: await page.readRows(id) }; }
  catch (error) { return { ...receipt, table: null, error }; }
}

async function showReplacement(page: DatasetPage, taken: Awaited<ReturnType<typeof readReplacement>>): Promise<void> {
  const { table, note, written } = taken;
  if (table) {
    const filling = page.fillEditor(table), seq = page.s.editorSeq;
    if (note) page.showNote(note);
    try { await filling; }
    catch (error) {
      if (!page.scope.alive || page.s.editorSeq !== seq) return;
      if (note) page.host.showToast(note);
      page.showFailure(error);
    }
  } else {
    // Do not offer the previous cells for editing. Closing keeps drafts and leaves a newer read or edits alone.
    if (!page.unsaved() && !page.s.saveRun && (page.s.read?.version ?? 0) < written) page.closeEditor();
    if (note) page.host.showToast(note);
    page.showFailure(taken.error);
  }
}

/** Puts a version in the table's place; the open editor follows when it still shows this table. */
async function takeVersion(page: DatasetPage, id: string, versionId: string | undefined, undoOf?: number): Promise<void> {
  page.scope.assertCurrent();
  const { s } = page, seq = s.editorSeq;
  const shown = () => page.scope.alive && seq === s.editorSeq && s.selected?.id === id;
  const taken = await page.replacing(async () => {
    if (shown()) await page.save();
    page.scope.assertCurrent();
    const reply = await page.request<Replaced>("POST", datasetUrl(page, id, "/rollback"), { version_id: versionId, ...(undoOf === undefined ? {} : { undo_of: undoOf }) });
    page.scope.assertCurrent();
    if (reply.undo_skipped) {
      page.host.showToast(toastText(uiText.text("dataset.undo.changed", { title: datasetDisplayTitle(reply.dataset) }), () => uiText.text("dataset.undo.changed-table")));
      await catchUp(page, reply.dataset);
      return null;
    }
    const message = uiText.text("dataset.version.rolled-back");
    if (!shown()) { page.host.showToast(message); return null; }
    // Offer Undo for an explicit restore, never recursively for Undo itself.
    return readReplacement(page, message, undoOf === undefined ? reply : { dataset: reply.dataset });
  });
  if (taken && shown()) await showReplacement(page, taken);
  if (page.scope.alive) await page.loadList().catch(page.listFailed);
}

type CsvBody = { csv: string; restore_export_quotes?: boolean };
/** One choice for the empty table and the import panel, consumed before waiting on a save or file read. */
function importOptions({ el }: DatasetPage): Pick<CsvBody, "restore_export_quotes"> {
  const restore = el.restoreQuotes.some(option => option.checked);
  for (const option of el.restoreQuotes) option.checked = false;
  return restore ? { restore_export_quotes: true } : {};
}

async function replaceWithCsv(page: DatasetPage, id: string, current: () => boolean, readBody: () => Promise<CsvBody | null>, submitted: () => void): Promise<void> {
  const taken = await page.replacing(async () => {
    await page.save();
    if (!current()) return null;
    const body = await readBody();
    if (!body || !current()) return null;
    // Only this receipt says what the import replaced. The next read can fail or already include a different writer's changes.
    const reply = await page.request<Replaced>("POST", datasetUrl(page, id, "/import-csv"), body);
    if (!current()) return null;
    submitted();
    page.el.bench.removeAttribute("data-stage-new");
    return readReplacement(page, uiText.text("dataset.import.done", { count: reply.dataset.rows.length }), reply);
  });
  if (!taken || !current() || page.s.selected?.id !== id) return;
  await showReplacement(page, taken);
  if (page.scope.alive) await page.loadList().catch(page.listFailed);
}

function importPasted(page: DatasetPage): RunCommand {
  const { el, s } = page, csv = el.csvInput.value, body = { csv, ...importOptions(page) };
  return () => {
    const seq = s.editorSeq, id = s.selected!.id;
    const current = () => page.scope.alive && seq === s.editorSeq;
    return replaceWithCsv(page, id, current, async () => body, () => page.submitted(id, "csvInput", csv));
  };
}

function chooseImportFile(page: DatasetPage): void {
  const input = page.el.importInput;
  if (!input) return;
  input.value = "";
  input.click();
}

/**
 * Importing a CSV file. It takes its turn after the commands pressed before it; `editorSeq` invalidates pending reads and results when
 * placement closes the editor, so a late answer never opens an editor the person has left.
 */
async function importFile(page: DatasetPage, input: HTMLInputElement, file: File, id: string, seq: number, options: Pick<CsvBody, "restore_export_quotes">): Promise<void> {
  const current = () => page.scope.alive && seq === page.s.editorSeq && page.s.selected?.id === id;
  if (!current()) return;
  try {
    // JSON encoding only adds bytes, so a file already over the bound is refused before it is read into memory.
    assertTableSize(file.size);
    await replaceWithCsv(page, id, current, async () => {
      let buffer: ArrayBuffer;
      try { buffer = await file.arrayBuffer(); }
      catch { throw new Error(uiText.text("dataset.import.read-failed")); }
      const csv = fileText(new Uint8Array(buffer));
      if (csv === null) throw new Error(uiText.text("dataset.import.encoding"));
      const body: CsvBody = { csv, ...options };
      if (!current()) return null;
      assertTableSize(bodyBytes(body));
      return body;
    }, () => { input.value = ""; });
  } catch (error) {
    if (!current()) return;
    page.showFailure(error, uiText.text("dataset.import.failed"));
  }
}

async function exportTable(page: DatasetPage, run: (target: Dataset, isCurrent: () => boolean) => Promise<void>): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  await page.save();
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const target = s.selected;
  const isCurrent = () => page.scope.alive && seq === s.editorSeq && s.selected?.id === target.id;
  await run(target, isCurrent);
}

const download = (page: DatasetPage, filename: string, text: string, type: string) => {
  page.scope.assertCurrent();
  return page.host.download(new Blob([text], { type }), filename);
};

async function exportCsv(page: DatasetPage): Promise<void> {
  await exportTable(page, async (target, isCurrent) => {
    const { dataset, csv } = await page.request<Reply & { csv: string }>("GET", datasetUrl(page, target.id, "/export"));
    if (!isCurrent()) return;
    const title = datasetDisplayTitle(dataset), name = title + ".csv";
    if (!await download(page, name, "\ufeff" + csv, "text/csv;charset=utf-8")) return;
    page.placed({ verb: "exported", title, file: { name, format: uiText.text("dataset.export.csv-format", { count: dataset.rows.length }) } });
  });
}

async function exportJson(page: DatasetPage): Promise<void> {
  await exportTable(page, async (target, isCurrent) => {
    const { dataset } = await page.request<Reply>("GET", datasetUrl(page, target.id));
    if (!isCurrent()) return;
    const title = datasetDisplayTitle(dataset), name = title + ".json";
    if (!await download(page, name, JSON.stringify(datasetContent(dataset), null, 2), "application/json")) return;
    page.placed({ verb: "exported", title, file: { name, format: uiText.text("dataset.export.json-format") } });
  });
}

async function saveVersion(page: DatasetPage, note: string): Promise<void> {
  const { el, s } = page;
  const seq = s.editorSeq;
  await page.save();
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id;
  await page.request("POST", datasetUrl(page, id, "/versions"), { note });
  page.scope.assertCurrent();
  if (seq !== s.editorSeq || s.selected?.id !== id) return;
  el.bench.removeAttribute("data-stage-new");
  page.submitted(id, "versionNote", note);
  try { await page.loadVersions(id); }
  catch (error) {
    if (seq === s.editorSeq && s.selected?.id === id) showRefreshFailure(page, error, uiText.text("dataset.version.refresh-failed"));
    return;
  }
  if (!page.scope.alive || seq !== s.editorSeq || s.selected?.id !== id) return;
  page.land(el.versionsEl.firstElementChild);
  page.showNote(uiText.text("dataset.version.saved"));
}

async function deleteTable(page: DatasetPage, found: HTMLElement): Promise<void> {
  const { el, s } = page;
  const seq = s.editorSeq, table = s.selected!, discard = found.hasAttribute("data-stage-discard-new");
  let removed = false;
  const sameEditor = () => page.scope.alive && seq === s.editorSeq && s.selected?.id === table.id;
  const same = () => sameEditor() && (!discard || el.bench.hasAttribute("data-stage-new"));
  if (!await page.ask(uiText.text("dataset.dialog.delete-confirm", { title: datasetDisplayTitle({ ...table, title: el.titleInput.value }) }), uiText.text("dataset.action.delete"), async () => {
    if (same()) {
      clearTimeout(s.saveTimer);
      if (s.saveRun) await s.saveRun.catch(() => {});
    }
    if (!same()) {
      if (discard) throw new Error(uiText.text("dataset.error.discard-changed"));
      return;
    }
    try {
      await page.request("POST", datasetUrl(page, table.id, "/delete"), discard ? { discard_version: table.version } : {});
    } catch (error) {
      if (discard && sameEditor() && (statusOf(error) === 409 || (error as Failure).code === "dataset.conflict"))
        el.bench.removeAttribute("data-stage-new");
      throw error;
    }
    removed = true;
  }) || !removed) return;
  if (sameEditor()) page.closeEditor(true);
  if (page.scope.alive) await page.loadList().catch(page.listFailed);
}

/** Another page of rows starts at its top. */
async function turn(page: DatasetPage, place: Place): Promise<void> {
  if (await page.turnTo(place)) page.el.tableEl.closest(".dataset-table-wrap")?.scrollTo({ top: 0 });
}

/** The figures cover what is typed, so that is stored first. */
async function showView(page: DatasetPage, grouped: boolean): Promise<void> {
  await page.save();
  if (!page.scope.alive || !page.s.selected) return;
  page.s.grouped = grouped;
  page.showView();
  await page.loadTotals();
}

/**
 * One thing a click can mean: how to find its control, and what to do. A command that writes or opens something runs in turn
 * (`page.work`); a `here` one only changes what is on the page and runs at once, and a `beside` one waits for a model and holds nothing
 * else up. An `open` one belongs to the table it was pressed on: when that table has been left by its turn, it is dropped.
 */
type RunCommand = (page: DatasetPage, found: HTMLElement, open: Dataset) => void | Promise<void>;
interface Command {
  readonly selector: string;
  readonly when?: "here" | "beside";
  readonly open: boolean;
  /** Capture what the person submitted before waiting for any earlier write. */
  prepare(page: DatasetPage): RunCommand;
}
const always = (selector: string, run: RunCommand): Command => ({ selector, open: false, prepare: () => run });
const onPress = (selector: string, prepare: Command["prepare"], when?: Command["when"]): Command => ({ selector, open: true, prepare, ...(when ? { when } : {}) });
const withOpen = (selector: string, run: RunCommand, when?: Command["when"]) => onPress(selector, () => run, when);

/** In the order they are looked for: the first control the click is inside (and that can be used now) is the command. */
const COMMANDS: readonly Command[] = [
  withOpen("[data-dataset-reload]", page => reload(page)),
  always("[data-dataset-new]", createTable),
  withOpen("[data-dataset-artifact]", pinFixed),
  always("[data-dataset-back]", backToList),
  withOpen("[data-dataset-add-column]", (page, _found, open) => grid.addColumn(page, open), "here"),
  withOpen("[data-dataset-add-row]", (page) => grid.addRow(page)),
  withOpen("[data-dataset-previous]", (page, _found, open) => turn(page, { cursor: open.at.previous_cursor })),
  withOpen("[data-dataset-next]", (page, _found, open) => turn(page, { cursor: open.at.next_cursor })),
  withOpen("[data-dataset-view]", (page, found) => showView(page, found.dataset.datasetView === "groups")),
  withOpen("[data-dataset-paste-open]", grid.openPaste, "here"),
  withOpen("[data-column-remove]", (page, found, open) => grid.removeColumn(page, open, found), "here"),
  withOpen("[data-row-remove]", (page, found, open) => grid.removeRow(page, open, found), "here"),
  onPress("[data-dataset-generate]", page => generateColumn.bind(null, page, page.el.aiPrompt.value, false)),
  onPress("[data-dataset-generate-ai]", page => generateColumn.bind(null, page, page.el.aiPrompt.value, true), "beside"),
  onPress("[data-dataset-import]", importPasted),
  withOpen("[data-dataset-import-file]", chooseImportFile, "here"),
  withOpen("[data-dataset-export-csv]", exportCsv),
  withOpen("[data-dataset-export-json]", exportJson),
  onPress("[data-dataset-snapshot]", page => saveVersion.bind(null, page, page.el.versionNote.value)),
  withOpen("[data-dataset-rollback]", (page, found, { id }) => takeVersion(page, id, found.closest<HTMLElement>("[data-version-id]")?.dataset.versionId)),
  withOpen("[data-dataset-delete]", deleteTable),
];

/** Why a command failed, on the note line, with the way on it names. */
function showCommandFailure(page: DatasetPage, error: unknown, column?: ColumnRequest): void {
  const { s } = page, table = s.selected?.id;
  const failure = error as Failure;
  const details = failure.code === "dataset.invalid" ? failure.body?.details : undefined;
  const truncated = details?.truncated === true;
  const reply = (truncated || details?.json_invalid === true) && typeof details?.text === "string" ? details.text : undefined;
  // Whether the write was done is not known: reading the table again shows it. Truncated AI replies already carry
  // common.error.model-output-truncated and diagnostic call_id, so route them through showFailure as well.
  page.showFailure(error, undefined, truncated ? undefined : { check_result: () => {
    // Only a completed check of this request lets a repeated prompt create a new column.
    void page.work.inTurn(async () => {
      if (s.selected?.id === table) await (table ? reload(page, column) : page.loadList());
    }).catch((next: unknown) => page.showFailure(next));
  } }, reply);
}

/** Runs the command a click means: at once, or after the ones pressed before it. */
async function onClick(page: DatasetPage, event: Event): Promise<void> {
  const { s } = page;
  const button = (event.target as Element).closest("button");
  if (!button || button.closest("dialog") || button.disabled) return;
  const row = button.closest<HTMLElement>("[data-dataset-id]");
  if (row) return page.choose(row.dataset.datasetId ?? "");
  const command = COMMANDS.find(({ selector, open }) => button.closest(selector) && (!open || s.selected));
  if (!command) return;
  // A pressed menu item has been answered: its menu closes and the focus goes back to the menu's own button.
  const menu = button.closest<HTMLDetailsElement>(".plugin-stage-more");
  if (menu?.open) { menu.open = false; menu.querySelector("summary")?.focus(); }
  const found = button.closest<HTMLElement>(command.selector)!, pressedOn = s.selected?.id;
  const execute = command.prepare(page);
  const paging = found.closest("[data-dataset-pager]") ? s.pageSeq : null;
  const run = async () => {
    if (paging !== null && paging !== s.pageSeq) return;
    if (!command.open || page.scope.alive && s.selected && s.selected.id === pressedOn) await execute(page, found, s.selected!);
  };
  try {
    await (command.when === "here" ? run() : page.work.press(button, () => command.when === "beside" ? page.work.track(run) : page.work.inTurn(run)));
  } catch (error) {
    showCommandFailure(page, error);
  } finally {
    // The busy button restores its earlier state. Its availability now belongs to the new page.
    if (paging !== null && page.scope.alive) page.showView();
  }
}

/** Opening a table: from its row, or from the workbench's own directory, which can name one outside the loaded rows. */
function installChoosing(page: DatasetPage): void {
  const { el, s, scope } = page;
  page.choose = (id, quiet = false) => {
    el.openError.hidden = true;
    // A restored selection must leave the list usable, even while the saved table is still loading.
    const done = new AbortController();
    const cancel = (event: Event) => { if (event.isTrusted) page.work.unchoose(); };
    if (quiet) for (const name of ["pointerdown", "keydown"]) document.addEventListener(name, cancel, { capture: true, signal: AbortSignal.any([scope.signal, done.signal]) });
    void page.work.choose(signal => openTable(page, id, AbortSignal.any([scope.signal, signal]), quiet))
      .catch((error: unknown) => page.showFailure(error))
      .finally(() => done.abort());
  };
  el.bench.addEventListener("molis-work:select-item", event => {
    const { itemId: id, quiet, intent, directory } = (event as CustomEvent<{ itemId?: string | null; quiet?: boolean; intent?: string; directory?: unknown }>).detail ?? {};
    if (id === null && intent === "restore") return;
    if (id !== null && (typeof id !== "string" || !id)) return;
    event.preventDefault();
    if (id === null) {
      page.work.unchoose();
      if (directory) {
        void page.work.inTurn(() => backToList(page)).catch(error => page.showFailure(error));
      } else void page.work.inTurn(async () => { if (s.selected && !s.saveRun && !page.unsaved()) page.closeEditor(); });
    } else if (id === s.selected?.id && !el.workspace.hidden) page.work.unchoose();
    else if (!quiet || !s.selected) page.choose(id, quiet);
  }, { signal: scope.signal });
}

/** The page's own controls: clicks, typing in the table, changing a column's type and importing a CSV file. */
export function installCommands(page: DatasetPage): void {
  const { el, s, scope } = page;
  const { bench } = el;
  const options = { signal: scope.signal };
  let finding: ReturnType<typeof setTimeout> | undefined;
  scope.own(() => clearTimeout(finding));
  installChoosing(page);
  el.tableEl.addEventListener("keydown", event => grid.onCellKey(page, event), options);
  bench.addEventListener("click", (event) => void onClick(page, event), options);
  bench.addEventListener("input", (event) => {
    const target = event.target as Element;
    if (target.matches("[data-dataset-restore-quotes]")) {
      for (const option of el.restoreQuotes) option.checked = (target as HTMLInputElement).checked;
      return;
    }
    if (target === el.filterInput) {
      // A pending result already belongs to the old text, even if this clears the filter back to the rows on screen.
      const seq = ++s.pageSeq;
      clearTimeout(finding);
      finding = setTimeout(() => {
        const query = el.filterInput.value.trim();
        if (scope.alive && s.selected && seq === s.pageSeq && query !== s.query) void page.turnTo({}, query).catch(page.showSaveFailure);
      }, 200);
      return;
    }
    if (target.closest("[data-dataset-kept]") && s.selected) page.queueSave();
  }, options);
  bench.addEventListener("change", (event) => {
    if (event.target === el.groupBy) return void page.loadTotals();
    if (!s.selected || !(event.target as Element).closest("[data-column-type]")) return;
    s.selected = { ...s.selected, ...page.readDraft() };
    page.renderTable(s.selected);
    page.queueSave();
  }, options);
  // Opening another table may finish while the system file picker is open, or while the import waits its turn.
  const input = el.importInput;
  let picking: { id: string; seq: number } | undefined;
  input?.addEventListener("click", () => {
    picking = s.selected ? { id: s.selected.id, seq: s.editorSeq } : undefined;
  }, options);
  input?.addEventListener("change", () => {
    const target = picking, file = input.files?.[0];
    picking = undefined;
    if (!file || !target || target.seq !== s.editorSeq || s.selected?.id !== target.id) return;
    const restore = importOptions(page);
    void page.work.inTurn(() => importFile(page, input, file, target.id, target.seq, restore));
  }, options);
}
