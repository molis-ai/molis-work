import * as record from "./record-commands.js";
import * as grid from "./table-commands.js";
import type { Dataset, DatasetPage, Failure } from "./types.js";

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
  withOpen("[data-dataset-reload]", (page) => record.reload(page)),
  always("[data-dataset-new]", (page) => record.createTable(page)),
  withOpen("[data-dataset-artifact]", (page) => record.pinFixed(page)),
  always("[data-dataset-back]", (page) => record.backToList(page)),
  withOpen("[data-dataset-add-column]", (page, _found, open) => grid.addColumn(page, open), "here"),
  withOpen("[data-dataset-add-row]", (page, _found, open) => grid.addRow(page, open), "here"),
  withOpen("[data-dataset-more-rows]", (page) => page.showMoreRows(), "here"),
  withOpen("[data-dataset-paste-open]", (page) => grid.openPaste(page), "here"),
  withOpen("[data-column-remove]", (page, found, open) => grid.removeColumn(page, open, found), "here"),
  withOpen("[data-row-remove]", (page, found, open) => grid.removeRow(page, open, found), "here"),
  withOpen("[data-dataset-generate]", (page) => record.generateColumn(page, false)),
  withOpen("[data-dataset-generate-ai]", (page) => record.generateColumn(page, true), "beside"),
  withOpen("[data-dataset-import]", (page) => record.importPasted(page)),
  withOpen("[data-dataset-import-file]", (page) => record.chooseImportFile(page), "here"),
  withOpen("[data-dataset-export-csv]", (page) => record.exportCsv(page)),
  withOpen("[data-dataset-export-json]", (page) => record.exportJson(page)),
  withOpen("[data-dataset-snapshot]", (page) => record.saveVersion(page)),
  withOpen("[data-dataset-rollback]", (page, found) => record.rollBack(page, found.closest<HTMLElement>("[data-version-id]")?.dataset.versionId)),
  withOpen("[data-dataset-delete]", (page) => record.deleteTable(page)),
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
    void page.work.inTurn(() => s.selected ? record.reload(page) : page.loadList()).catch((next: unknown) => page.showFailure(next));
  } }, reply);
}

/** Runs the command a click means: at once, or after the ones pressed before it. */
async function onClick(page: DatasetPage, event: Event): Promise<void> {
  const { s } = page;
  const target = event.target as Element;
  const button = target.closest("button");
  if (!button || button.closest("dialog") || button.disabled) return;
  const row = button.closest<HTMLElement>("[data-dataset-id]");
  if (row) return page.choose(row.dataset.datasetId ?? "");
  const command = COMMANDS.find(({ selector, open }) => button.closest(selector) && (!open || s.selected));
  if (!command) return;
  // A pressed menu item has been answered: its menu closes and the focus goes back to the menu's own button.
  const menu = button.closest<HTMLDetailsElement>(".plugin-stage-more");
  if (menu?.open) { menu.open = false; menu.querySelector("summary")?.focus(); }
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
    void page.work.choose(signal => record.openTable(page, id, AbortSignal.any([scope.signal, signal]), quiet))
      .catch((error: unknown) => page.showFailure(error))
      .finally(() => done.abort());
  };
  el.bench.addEventListener("molis-work:select-item", event => {
    const { itemId: id, quiet, intent } = (event as CustomEvent<{ itemId?: string | null; quiet?: boolean; intent?: string }>).detail ?? {};
    if (id === null && intent === "restore") return;
    if (id !== null && (typeof id !== "string" || !id)) return;
    event.preventDefault();
    if (id === null) {
      page.work.unchoose();
      void page.work.inTurn(async () => { if (s.selected && !s.saveRun && !page.unsaved()) page.closeEditor(); });
    } else if (id === s.selected?.id && !el.workspace.hidden) page.work.unchoose();
    else if (!quiet || !s.selected) page.choose(id, quiet);
  }, { signal: scope.signal });
}

/** The page's own controls: clicks, typing in the table and changing a column's type. */
export function installCommands(page: DatasetPage): void {
  const { el, s, scope } = page;
  const { bench } = el;
  const options = { signal: scope.signal };
  installChoosing(page);
  bench.addEventListener("click", (event) => void onClick(page, event), options);
  bench.addEventListener("input", (event) => {
    const target = event.target as Element;
    if (target === el.filterInput && s.selected) {
      s.selected = { ...s.selected, ...page.readDraft() };
      page.renderTable(s.selected, { fromTop: true });
      return;
    }
    if (target.closest("[data-dataset-kept]") && s.selected) page.queueSave();
  }, options);
  bench.addEventListener("change", (event) => {
    if (!s.selected || !(event.target as Element).closest("[data-column-type]")) return;
    s.selected = { ...s.selected, ...page.readDraft() };
    page.renderTable(s.selected);
    page.queueSave();
  }, options);
}
