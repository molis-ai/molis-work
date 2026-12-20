import * as record from "./record-commands.js";
import * as slide from "./slide-commands.js";
import type { Failure, PptPage } from "./types.js";

/**
 * One thing a click can mean: how to find its control, and what to do. A command that writes or opens something runs in turn
 * (`page.work`); a `here` one only changes what is on the page and runs at once. An `open` one belongs to the deck it was pressed on:
 * when that deck has been left by its turn, it is dropped.
 */
interface Command {
  readonly selector: string;
  readonly when?: "here";
  readonly open: boolean;
  run(page: PptPage, found: HTMLElement): void | Promise<void>;
}

const always = (selector: string, run: Command["run"]): Command => ({ selector, open: false, run });
const withOpen = (selector: string, run: Command["run"]): Command => ({ selector, open: true, run });
const here = (selector: string, run: Command["run"]): Command => ({ selector, open: true, when: "here", run });

/** In the order they are looked for: the first control the click is inside (and that can be used now) is the command. */
const COMMANDS: readonly Command[] = [
  withOpen("[data-ppt-reload]", (page) => record.reload(page)),
  here("[data-ppt-swatch]", (page, found) => slide.pickColor(page, found)),
  always("[data-ppt-more]", page => page.loadList(true)),
  always("[data-ppt-new]", (page) => record.createDeck(page)),
  withOpen("[data-ppt-artifact]", (page) => record.pinFixed(page)),
  always("[data-ppt-back]", (page) => record.backToList(page)),
  here("[data-ppt-outline-open]", (page) => page.openOutline()),
  here("[data-ppt-add-slide]", (page) => slide.addSlide(page)),
  here("[data-slide-select]", (page, found) => slide.selectSlide(page, found.closest<HTMLElement>("[data-slide-id]")!)),
  here("[data-slide-move]", (page, found) => slide.moveSlide(page, found)),
  here("[data-slide-remove]", (page, found) => slide.removeSlide(page, found)),
  withOpen("[data-ppt-present]", (page) => slide.presentDeck(page)),
  withOpen("[data-ppt-export]", (page, found) => record.exportDeck(page, found)),
  withOpen("[data-ppt-delete]", (page) => record.deleteDeck(page)),
];

/** Runs the command a click means: at once, or after the ones pressed before it. */
async function onClick(page: PptPage, event: Event): Promise<void> {
  const { s } = page;
  const target = event.target as Element;
  const button = target.closest("button");
  if (!button || button.closest("dialog") || button.disabled) return;
  const row = button.closest<HTMLElement>("[data-ppt-id]");
  const command = COMMANDS.find(({ selector, open }) => button.closest(selector) && (!open || s.selected));
  // A pressed menu item has been answered: its menu closes and the focus goes back to the menu's own button.
  const menu = button.closest<HTMLDetailsElement>(".plugin-stage-more");
  if (menu?.open) { menu.open = false; menu.querySelector("summary")?.focus(); }
  try {
    if (row) return await page.work.choose(signal => record.openDeck(page, row.dataset.pptId ?? "", AbortSignal.any([page.host.scope.signal, signal])));
    if (!command) return;
    const found = button.closest<HTMLElement>(command.selector)!, pressedOn = s.selected?.id;
    const run = async () => { if (!command.open || s.selected && s.selected.id === pressedOn) await command.run(page, found); };
    await (command.when === "here" ? run() : page.work.press(button, () => page.work.inTurn(run)));
  } catch (error) {
    if ((error as Failure).code === "ppt.conflict") s.saveError = error;
    if (s.saveError === error) page.showSaveFailure(error);
    else page.showFailure(error);
  }
}

/** The page's own controls: clicks, and typing in the deck's fields. */
export function installCommands(page: PptPage): void {
  const { el, s } = page;
  el.bench.addEventListener("click", (event) => void onClick(page, event));
  el.bench.addEventListener("input", (event) => {
    if (!(event.target as Element).closest(".ppt-workspace") || !s.selected) return;
    s.selected = page.liveRecord();
    page.paintView(s.selected);
    if ([el.slideTitle, el.slideBullets, el.slideNotes].includes(event.target as HTMLInputElement)) page.syncSlideLabel();
    page.queueSave();
  });
}
