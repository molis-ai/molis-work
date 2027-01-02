import type { ArtifactPinResult } from "@molis-ai/molis-work-contracts/platform/actions";
import { createAndOpen, isAbort, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { datasetContent } from "../contract.js";
import { datasetDisplayTitle } from "../display-title.js";
import { datasetUrl, uiText } from "./page.js";
import * as grid from "./table.js";
import { catchUp } from "./undo.js";
import type { Dataset, DatasetPage, Failure, Place } from "./types.js";
import type { DatasetRecord } from "../contract.js";

type Reply = { dataset: DatasetRecord };
type Replaced = Reply & { replaced_version_id?: string };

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

/** Reads the open table again, asking first when what is typed would be lost. Also how a write whose outcome is not known is checked. */
async function reload(page: DatasetPage): Promise<void> {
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
  await page.loadList();
}

async function createTable(page: DatasetPage): Promise<void> {
  if (!await leaveEditing(page)) return;
  const left = page.s.editRev;
  await createAndOpen(() => page.request<Reply>("POST", page.api, {}), async payload => {
    // Typed on in the table still open while the new one was made: that is stored before it gives way.
    if (page.s.editRev !== left && !await leaveEditing(page)) return;
    const { dataset } = payload, row_count = dataset.rows.length;
    await page.fillEditor({ ...dataset, row_count, at: { cursor: null, next_cursor: null, previous_cursor: null, start: 0, row_count } }, dataset.version);
    page.placed({ verb: "created", title: datasetDisplayTitle(payload.dataset), object: { kind: "dataset", id: payload.dataset.id } });
  }, () => page.loadList(), page.el.note, result => page.scope.alive && page.s.selected?.id === result.dataset.id);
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
  await page.loadList();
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
async function generateColumn(page: DatasetPage, withModel: boolean): Promise<void> {
  const { el, s } = page;
  const table = s.selected!, prompt = el.aiPrompt.value;
  await page.save();
  if (!page.scope.alive || s.selected?.id !== table.id) return;
  // The same ask sent again is the same request: one key until the column is added, so a column already added is not added twice.
  const ask = JSON.stringify([table.id, withModel, prompt]), key = s.columnAsks.get(ask) ?? crypto.randomUUID();
  s.columnAsks.set(ask, key);
  let payload: Reply;
  try { payload = await page.request<Reply>("POST", datasetUrl(page, table.id, withModel ? "/generate-ai-column" : "/generate-column"), { prompt }, undefined, key, true); }
  catch (error) {
    if (s.selected?.id === table.id || isAbort(error)) throw error;
    page.host.showToast(uiText.text("dataset.ai.failed-elsewhere", { title: datasetDisplayTitle(table) }), true);
    return;
  }
  s.columnAsks.delete(ask);
  page.scope.assertCurrent();
  if (s.selected?.id === table.id) {
    if (el.aiPrompt.value === prompt) {
      el.aiPrompt.value = "";
      if (el.workspace.dataset.panel === "assist") page.showPanel("grid");
    }
    // The column is already saved, even if the next read fails.
    el.bench.removeAttribute("data-stage-new");
    page.showNote("");
    // Edits made while the column was being named go first. The Host keeps both, so that save can already bring the column.
    if (s.saveRun || page.unsaved()) await page.save().catch(page.showSaveFailure);
    await catchUp(page, payload.dataset);
    showNewColumns(page, table);
  }
  await page.loadList();
}

/** Says the table was replaced. What was there was kept as a version, so one press has it back (Decision 60: undone, not confirmed first). */
function sayReplaced(page: DatasetPage, id: string, message: string, version: string | undefined): void {
  if (!version) { page.showNote(message); return; }
  page.showNote("");
  page.host.showToast(message, { duration: "long", undo: () => void takeVersion(page, id, version).then(async () => {
    page.showNote(uiText.text("dataset.version.rolled-back"));
    await page.loadList();
  }).catch((error: unknown) => page.showFailure(error)) });
}

/** Puts a version in the table's place; the open editor follows when it still shows this table. */
async function takeVersion(page: DatasetPage, id: string, versionId: string): Promise<Replaced> {
  const { s } = page, seq = s.editorSeq;
  const shown = () => page.scope.alive && seq === s.editorSeq && s.selected?.id === id;
  const { reply, table } = await page.replacing(async () => {
    if (shown()) await page.save();
    const reply = await page.request<Replaced>("POST", datasetUrl(page, id, "/rollback"), { version_id: versionId });
    return { reply, table: shown() ? await page.readRows(id) : null };
  });
  page.scope.assertCurrent();
  if (table && shown()) await page.fillEditor(table);
  return reply;
}

async function openPanel(page: DatasetPage, panel: "csv" | "history" | "assist"): Promise<void> {
  const epoch = page.s.editorSeq;
  await page.save();
  if (!page.scope.alive || epoch !== page.s.editorSeq || !page.s.selected) return;
  page.showPanel(panel);
  // An empty history has its own message. No content means the initial load did not finish.
  if (panel === "history" && !page.el.versionsEl.firstElementChild) await page.loadVersions(page.s.selected.id);
}

function chooseImportFile(page: DatasetPage): void {
  const input = page.el.importInput;
  if (!input) return;
  input.value = "";
  input.click();
}

async function exportTable(page: DatasetPage, run: (target: Dataset, title: string, isCurrent: () => boolean) => Promise<void>): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  await page.save();
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const target = s.selected;
  const isCurrent = () => page.scope.alive && seq === s.editorSeq && s.selected?.id === target.id;
  await run(target, datasetDisplayTitle(target), isCurrent);
}

const download = (page: DatasetPage, filename: string, text: string, type: string) => {
  page.scope.assertCurrent();
  return page.host.download(new Blob([text], { type }), filename);
};

async function exportCsv(page: DatasetPage): Promise<void> {
  await exportTable(page, async (target, title, isCurrent) => {
    const payload = await page.request<{ csv?: string }>("GET", datasetUrl(page, target.id, "/export"));
    if (!isCurrent()) return;
    const name = title + ".csv";
    if (!await download(page, name, "\ufeff" + (payload.csv || ""), "text/csv;charset=utf-8")) return;
    page.placed({ verb: "exported", title, file: { name, format: uiText.text("dataset.export.csv-format", { count: target.row_count }) } });
  });
}

async function exportJson(page: DatasetPage): Promise<void> {
  await exportTable(page, async (target, title, isCurrent) => {
    const { dataset } = await page.request<Reply>("GET", datasetUrl(page, target.id));
    if (!isCurrent()) return;
    const name = title + ".json";
    if (!await download(page, name, JSON.stringify(datasetContent(dataset), null, 2), "application/json")) return;
    page.placed({ verb: "exported", title, file: { name, format: uiText.text("dataset.export.json-format") } });
  });
}

async function saveVersion(page: DatasetPage): Promise<void> {
  const { el, s } = page;
  const seq = s.editorSeq;
  await page.save();
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id, note = el.versionNote.value;
  await page.request("POST", datasetUrl(page, id, "/versions"), { note });
  page.scope.assertCurrent();
  if (seq !== s.editorSeq || s.selected?.id !== id) return;
  el.bench.removeAttribute("data-stage-new");
  if (el.versionNote.value === note) el.versionNote.value = "";
  await page.loadVersions(id);
  if (!page.scope.alive || seq !== s.editorSeq || s.selected?.id !== id) return;
  page.land(el.versionsEl.firstElementChild);
  page.showNote(uiText.text("dataset.version.saved"));
}

/** Confirm only the preview that was visible when the person pressed the button. */
async function replacePreview(page: DatasetPage, draft: DatasetPage["s"]["preview"]): Promise<void> {
  const { s } = page;
  if (!draft || s.preview !== draft || !s.selected) return;
  const epoch = s.editorSeq, { id } = s.selected;
  const current = () => page.scope.alive && epoch === s.editorSeq && s.selected?.id === id && s.preview === draft;
  const receipt = (reply: Replaced) => sayReplaced(page, id, draft.version_id ? uiText.text("dataset.version.rolled-back")
    : uiText.text("dataset.import.done", { count: reply.dataset.rows.length }), reply.replaced_version_id);
  const replaced = await page.replacing(async () => {
    await page.save();
    if (!current()) return;
    const { read_version: _read, ...body } = draft;
    const reply = await page.request<Replaced>("POST", datasetUrl(page, id, draft.version_id ? "/rollback" : "/import-csv"), body);
    if (!current()) return;
    // The replacement succeeded. A failed read must not leave another replacement or a stale editable grid on screen.
    try { return { reply, first: await page.readRows(id) }; }
    catch (error) {
      if (current()) {
        page.closeEditor();
        receipt(reply);
      }
      throw error;
    }
  });
  if (!replaced || !current()) return;
  const { reply, first } = replaced;
  const filling = page.fillEditor(first);
  receipt(reply);
  await filling;
  await page.loadList();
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
  if (sameEditor()) page.closeEditor();
  if (page.scope.alive) await page.loadList();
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
interface Command {
  readonly selector: string;
  readonly when?: "here" | "beside";
  readonly open: boolean;
  run(page: DatasetPage, found: HTMLElement, open: Dataset): void | Promise<void>;
}

const always = (selector: string, run: Command["run"]): Command => ({ selector, open: false, run });
const withOpen = (selector: string, run: Command["run"], when?: Command["when"]): Command => ({ selector, open: true, run, ...(when ? { when } : {}) });

/** In the order they are looked for: the first control the click is inside (and that can be used now) is the command. */
const COMMANDS: readonly Command[] = [
  withOpen("[data-dataset-reload]", reload),
  always("[data-dataset-new]", createTable),
  withOpen("[data-dataset-artifact]", pinFixed),
  always("[data-dataset-back]", backToList),
  withOpen("[data-open-history]", page => openPanel(page, "history")),
  withOpen("[data-open-assist]", page => openPanel(page, "assist")),
  withOpen("[data-row-insert]", (page, found, open) => grid.insertRow(page, open, found)),
  withOpen("[data-dataset-add-row]", (page) => grid.addRow(page)),
  withOpen("[data-dataset-previous]", (page, _found, open) => turn(page, { cursor: open.at.previous_cursor })),
  withOpen("[data-dataset-next]", (page, _found, open) => turn(page, { cursor: open.at.next_cursor })),
  withOpen("[data-dataset-view]", (page, found) => showView(page, found.dataset.datasetView === "groups")),
  withOpen("[data-dataset-paste-open]", page => openPanel(page, "csv")),
  withOpen("[data-row-remove]", (page, found, open) => grid.removeRow(page, open, found), "here"),
  withOpen("[data-dataset-generate]", (page) => generateColumn(page, false)),
  withOpen("[data-dataset-generate-ai]", (page) => generateColumn(page, true), "beside"),
  withOpen("[data-dataset-import-file]", (page) => {
    if (page.el.workspace.dataset.panel !== "csv") page.showPanel("csv");
    chooseImportFile(page);
  }, "here"),
  withOpen("[data-dataset-export-csv]", exportCsv),
  withOpen("[data-dataset-export-json]", exportJson),
  withOpen("[data-dataset-snapshot]", saveVersion),

  withOpen("[data-dataset-delete]", deleteTable),
];

/** Why a command failed, on the note line, with the way on it names. */
function showCommandFailure(page: DatasetPage, error: unknown): void {
  const { s } = page;
  const failure = error as Failure;
  if (page.scope.alive && failure.code === "dataset.conflict") s.saveError = error;
  const details = failure.code === "dataset.invalid" ? failure.body?.details : undefined;
  const truncated = details?.truncated === true;
  const reply = (truncated || details?.json_invalid === true) && typeof details?.text === "string" ? details.text : undefined;
  // Whether the write was done is not known: reading the table again shows it. Truncated AI replies already carry
  // common.error.model-output-truncated and diagnostic call_id, so route them through showFailure as well.
  page.showFailure(error, undefined, truncated ? undefined : { check_result: () => {
    // The person looks now: whatever the table shows, the next ask is a new one.
    s.columnAsks.clear();
    void page.work.inTurn(() => s.selected ? reload(page) : page.loadList()).catch((next: unknown) => page.showFailure(next));
  } }, reply);
}

/** Runs the command a click means: at once, or after the ones pressed before it. */
async function onClick(page: DatasetPage, event: Event): Promise<void> {
  const { s } = page;
  const button = (event.target as Element).closest("button");
  if (!button || button.closest("dialog") || button.disabled) return;
  const row = button.closest<HTMLElement>("[data-dataset-id]");
  if (row) return page.choose(row.dataset.datasetId ?? "");
  if (button.matches("[data-dataset-import], [data-dataset-rollback]")) {
    const draft = s.preview;
    try { await page.work.press(button, () => page.work.inTurn(() => replacePreview(page, draft))); }
    catch (error) { page.showFailure(error, draft?.csv !== undefined ? uiText.text("dataset.import.failed") : undefined); }
    return;
  }
  const command = COMMANDS.find(({ selector, open }) => button.closest(selector) && (!open || s.selected));
  if (!command) return;
  const found = button.closest<HTMLElement>(command.selector)!, pressedOn = s.selected?.id;
  const run = async () => { if (!command.open || s.selected && s.selected.id === pressedOn) await command.run(page, found, s.selected!); };
  try {
    await (command.when === "here" ? run() : page.work.press(button, () => command.when === "beside" ? page.work.track(run) : page.work.inTurn(run)));
  } catch (error) {
    showCommandFailure(page, error);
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
    if (target === el.filterInput) {
      clearTimeout(finding);
      finding = setTimeout(() => {
        const query = el.filterInput.value.trim();
        if (scope.alive && s.selected && query !== s.query) void page.turnTo({}, query).catch(page.showSaveFailure);
      }, 200);
      return;
    }
    if (target.matches("[data-cell], [data-dataset-title], [data-dataset-description]") && s.selected) page.queueSave();
  }, options);
  bench.addEventListener("change", (event) => {
    if (event.target === el.groupBy) void page.loadTotals();
  }, options);
}
