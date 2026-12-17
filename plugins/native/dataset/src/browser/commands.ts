import * as record from "./record-commands.js";
import * as grid from "./table-commands.js";
import type { Dataset, DatasetPage, Failure } from "./types.js";

const uiText = globalThis.t;

type Run = (page: DatasetPage, found: HTMLElement, open: Dataset | null, button: HTMLButtonElement) => void | Promise<void>;

/** One thing a click can mean: how to find its control from the click, and what to do. `needsOpen` ones wait for a table in the editor. */
interface Command {
  find(target: Element, button: HTMLButtonElement): HTMLElement | null;
  needsOpen: boolean;
  run: Run;
}

const at = (selector: string) => (target: Element) => target.closest<HTMLElement>(selector);
const always = (selector: string, run: Run): Command => ({ find: at(selector), needsOpen: false, run });
const withOpen = (selector: string, run: (page: DatasetPage, found: HTMLElement, open: Dataset, button: HTMLButtonElement) => void | Promise<void>): Command =>
  ({ find: at(selector), needsOpen: true, run: (page, found, open, button) => (open ? run(page, found, open, button) : undefined) });

/** In the order they are looked for: the first control the click is inside (and that can be used now) is the command. */
const COMMANDS: readonly Command[] = [
  { find: (_target, button) => button.closest<HTMLElement>("[data-dataset-reload]"), needsOpen: true, run: (page) => record.reload(page) },
  always("[data-dataset-new]", (page) => record.createTable(page)),
  always("[data-dataset-artifact]", (page, found) => record.pinFixed(page, found.dataset.datasetArtifact || "")),
  always("[data-dataset-id]", (page, found) => record.openTable(page, found.dataset.datasetId ?? "")),
  always("[data-dataset-back]", (page) => record.backToList(page)),
  withOpen("[data-dataset-add-column]", (page, _found, open) => grid.addColumn(page, open)),
  withOpen("[data-dataset-add-row]", (page, _found, open) => grid.addRow(page, open)),
  withOpen("[data-dataset-more-rows]", (page) => page.showMoreRows()),
  withOpen("[data-dataset-paste-open]", (page) => grid.openPaste(page)),
  withOpen("[data-column-remove]", (page, found, open) => grid.removeColumn(page, open, found)),
  withOpen("[data-row-remove]", (page, found, open) => grid.removeRow(page, open, found)),
  withOpen("[data-dataset-generate], [data-dataset-generate-ai]", (page, _found, _open, button) => record.generateColumn(page, button.matches("[data-dataset-generate-ai]"))),
  withOpen("[data-dataset-import]", (page) => record.importPasted(page)),
  withOpen("[data-dataset-import-file]", (page) => record.chooseImportFile(page)),
  withOpen("[data-dataset-export-csv]", (page) => record.exportCsv(page)),
  withOpen("[data-dataset-export-json]", (page) => record.exportJson(page)),
  withOpen("[data-dataset-snapshot]", (page) => record.saveVersion(page)),
  withOpen("[data-dataset-rollback]", (page, found) => record.rollBack(page, found.closest<HTMLElement>("[data-version-id]")?.dataset.versionId)),
  withOpen("[data-dataset-delete]", (page) => record.deleteTable(page)),
];

/** Runs the command a click means, holding the editor busy for its whole length. */
async function onClick(page: DatasetPage, event: Event): Promise<void> {
  const { s } = page;
  const target = event.target as Element;
  const button = target.closest("button");
  if (!button || button.closest("dialog") || button.disabled || s.busy) return;
  page.setBusy(true);
  try {
    for (const command of COMMANDS) {
      const found = command.find(target, button);
      if (!found || (command.needsOpen && !s.selected)) continue;
      await command.run(page, found, s.selected, button);
      return;
    }
  } catch (error) {
    const failure = error as Failure;
    if (page.scope.alive && failure.code === "dataset.conflict") s.saveError = error;
    const details = failure.code === "dataset.invalid" ? failure.body?.details : undefined;
    const truncated = details?.truncated === true;
    const reply = (truncated || details?.json_invalid === true) && typeof details?.text === "string" ? details.text : undefined;
    if (truncated) page.showNote(uiText.text("common.model.answer-truncated"), true, reply);
    // Whether the write was done is not known: reading the table again shows it.
    else page.showFailure(error, undefined, { check_result: () => {
      // The person looks now: whatever the table shows, the next ask is a new one.
      s.columnAttempt = null;
      const open = s.selected?.id;
      void page.loadList().then(() => open ? record.openTable(page, open) : undefined).catch((next: unknown) => page.showFailure(next));
    } }, reply);
  } finally {
    page.setBusy(false);
  }
}

/** The page's own controls: clicks, typing in the table and changing a column's type. */
export function installCommands(page: DatasetPage): void {
  const { el, s, scope } = page;
  const { bench } = el;
  const options = { signal: scope.signal };
  // The directory can name a table outside the loaded rows. Only a later selection supersedes
  // an open in flight. A save, import or confirmation runs to completion before changing tables.
  let pending: string | null | undefined;
  let opening: AbortController | undefined;
  const select = (quiet = false) => {
    if (s.busy || pending === undefined) return;
    const id = pending;
    pending = undefined;
    if (id === null) {
      if (s.selected && !s.saveRun && !s.saveError && s.editRev === s.savedRev) page.closeEditor();
      return;
    }
    if (id === s.selected?.id && !el.workspace.hidden) return;
    el.openError.hidden = true;
    const request = new AbortController();
    opening = request;
    const signal = AbortSignal.any([scope.signal, request.signal]);
    if (quiet) {
      // A restored selection must leave the list usable, even while the saved table is still loading.
      const cancel = (event: Event) => { if (event.isTrusted) { request.abort(); opening = undefined; } };
      for (const name of ["pointerdown", "keydown"]) document.addEventListener(name, cancel, { capture: true, signal });
    } else page.setBusy(true);
    void record.openTable(page, id, signal, quiet).catch(error => {
      if (!signal.aborted) page.showFailure(error);
    }).finally(() => {
      request.abort();
      if (opening !== request) return;
      opening = undefined;
      if (!quiet) page.setBusy(false);
    });
  };
  bench.addEventListener("molis-work:select-item", event => {
    const { itemId: id, quiet, intent } = (event as CustomEvent<{ itemId?: string | null; quiet?: boolean; intent?: string }>).detail ?? {};
    if (id === null && intent === "restore") return;
    if (id !== null && (typeof id !== "string" || !id)) return;
    event.preventDefault();
    if (quiet && (s.busy || s.selected)) return;
    pending = id;
    if (opening) {
      opening.abort();
      opening = undefined;
      if (s.busy) return page.setBusy(false);
    }
    select(quiet);
  }, options);

  // Keep confirmation dialogs usable while preventing competing editor commands.
  page.setBusy = (value) => {
    if (!scope.alive) return;
    s.busy = value;
    el.workspace.inert = value;
    el.list.inert = value;
    el.bench.setAttribute("aria-busy", String(value));
    if (s.selected) page.paintStatus(s.selected);
    if (!value) select();
  };

  bench.addEventListener("click", (event) => void onClick(page, event), options);
  bench.addEventListener("input", (event) => {
    if (s.busy) return;
    const target = event.target as Element;
    if (target === el.filterInput && s.selected) {
      s.selected = { ...s.selected, ...page.readDraft() };
      page.renderTable(s.selected, { fromTop: true });
      return;
    }
    if (target.closest("[data-dataset-csv], [data-dataset-ai-prompt], [data-dataset-version-note], [data-dataset-filter], [data-dataset-column-name], [data-dataset-column-type]")) return;
    if (target.closest(".dataset-workspace")) page.queueSave();
  }, options);
  bench.addEventListener("change", (event) => {
    if (s.busy || !s.selected || !(event.target as Element).closest("[data-column-type]")) return;
    s.selected = { ...s.selected, ...page.readDraft() };
    page.renderTable(s.selected);
    page.queueSave();
  }, options);
}
