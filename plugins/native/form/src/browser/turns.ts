import type { FormPage } from "./page.js";

/**
 * What the page is doing, without freezing it. The editor stays open to typing the whole time: a save always sends what differs
 * from the version the page last read, so an edit made during another write is simply the next save's.
 */
export const track = async <T>(page: FormPage, work: () => Promise<T> | T): Promise<T> => {
  page.working += 1;
  page.bench.setAttribute("aria-busy", "true");
  try { return await work(); }
  finally {
    page.working -= 1;
    page.bench.setAttribute("aria-busy", String(page.working > 0));
  }
};

/** Writes and openings run one at a time in the order they were asked for: a press made during another waits for it instead of being lost. */
export const inTurn = <T>(page: FormPage, work: () => Promise<T>): Promise<T> => track(page, () => {
  const run = page.turn ? page.turn.then(work) : work();
  const turn = run.then(() => {}, () => {}).then(() => { if (page.turn === turn) page.turn = null; });
  page.turn = turn;
  return run;
});

/** The pressed button alone waits (the platform's `molisBusy`); a row, a tab or the back arrow has no waiting look of its own. */
export const pressing = <T>(button: HTMLButtonElement | null, work: () => Promise<T>): Promise<T> =>
  button?.matches(".mw-btn") && window.molisBusy ? window.molisBusy(button, work) : work();
