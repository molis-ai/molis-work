/// <reference lib="dom" />

import { fixedVersionCell, isAbort, stepOf, svgIcon } from "./content-and-dom.js";
import { t } from "#ui-text";
import { afterPress } from "./floating-and-ime.js";

/** What one record says in its row, in the plugin's words. */
export interface RecordListRow {
  readonly title: string;
  readonly dimmed?: boolean;
  /** The facts after the title, in the order of the plugin's columns. */
  readonly cells: readonly Node[];
  /** The words for the version its owner fixed, when there is one. */
  readonly fixed: (ordinal: number) => string;
}

export interface RecordListOptions<T> {
  /** The scroller, which stays where it was when the rows are drawn again. */
  readonly list: HTMLElement | null;
  readonly rows: HTMLElement;
  readonly empty: HTMLElement | null;
  /** The `dataset` name a row keeps its record's id under. */
  readonly idKey: string;
  readonly signal?: AbortSignal;
  records(): readonly T[];
  selected(): string | undefined;
  row(record: T): RecordListRow;
  /** Runs once the rows are in place, before the scroller goes back. */
  drawn?(): void;
}

/** A plugin's list of records that open in its editor (styles: `RECORD_LIST_STYLES`). Rows wait for a press on them to end before they are drawn again. */
export function createRecordList<T extends { readonly id: string; readonly fixed_ordinal?: number }>(options: RecordListOptions<T>) {
  const { list, rows, empty, idKey } = options;
  const select = (row: HTMLElement, on: boolean) => {
    row.classList.toggle("is-selected", on);
    row.setAttribute("aria-selected", String(on));
  };
  const drawRow = (record: T): HTMLElement => {
    const { title, dimmed, cells, fixed } = options.row(record), ordinal = record.fixed_ordinal;
    const item = document.createElement("article"), row = document.createElement("button");
    const leading = document.createElement("span"), name = document.createElement("strong");
    item.className = "mw-stage-item creative-artifact-row";
    row.type = "button";
    row.className = "mw-stage-entry directory-list-row";
    row.dataset[idKey] = record.id;
    if (dimmed) row.dataset.dimmed = "";
    select(row, options.selected() === record.id);
    leading.className = "mw-stage-leading";
    name.title = name.textContent = title;
    leading.append(name);
    row.append(leading, ...cells, fixedVersionCell(ordinal, ordinal ? fixed(ordinal) : ""));
    item.append(row);
    return item;
  };
  const draw = () => {
    const top = list?.scrollTop || 0, records = options.records();
    if (empty) empty.hidden = records.length > 0;
    if (records.some(record => record.fixed_ordinal)) rows.dataset.hasFixed = "";
    else delete rows.dataset.hasFixed;
    rows.replaceChildren(...records.map(drawRow));
    options.drawn?.();
    if (list) list.scrollTop = top;
  };
  const settled = afterPress(target => rows.contains(target), options.signal);
  return {
    render: () => settled(draw),
    markSelected(id: string): void {
      rows.querySelectorAll<HTMLElement>(".directory-list-row").forEach(row => select(row, row.dataset[idKey] === id));
    },
  };
}

/** A list that cannot be read says so where its rows would be, with a way to read it again. A cancelled read says nothing. */
export function showListFailure(rows: HTMLElement, error: unknown, options: {
  readonly empty: HTMLElement | null;
  readonly title: string;
  readonly hint: string;
  readonly signal?: AbortSignal;
  /** Names the box's own button for a failure that names no next step. */
  readonly retryLabel?: string;
  load(): Promise<unknown>;
}): void {
  const { empty, title, hint, signal, retryLabel } = options;
  if (signal?.aborted || isAbort(error)) return;
  if (empty) empty.hidden = true;
  const box = document.createElement("div");
  box.className = "mw-empty mw-empty--error";
  box.setAttribute("role", "alert");
  box.innerHTML = `<span class="mw-empty__mark">${svgIcon("circle-alert")}</span><strong></strong><p></p>`;
  box.querySelector("strong")!.textContent = title;
  const words = box.querySelector("p")!;
  let own: HTMLButtonElement | undefined;
  const show = (failure: unknown) => {
    molisWorkRequest.show(words, failure, hint, { retry });
    if (!own) return;
    own.hidden = stepOf(failure) !== null;
    own.disabled = false;
  };
  const retry = () => {
    if (signal?.aborted || !box.isConnected) return;
    for (const button of [own, words.querySelector<HTMLButtonElement>("[data-molis-failure-step]")]) if (button) button.disabled = true;
    void options.load().then(() => { if (!signal?.aborted) box.remove(); }, (next: unknown) => {
      if (!signal?.aborted && box.isConnected && !isAbort(next)) show(next);
    });
  };
  if (retryLabel !== undefined) {
    own = document.createElement("button");
    own.type = "button";
    own.className = "mw-btn mw-btn--secondary";
    own.textContent = retryLabel;
    own.addEventListener("click", retry);
    box.append(own);
  }
  show(error);
  rows.replaceChildren(box);
}

/** Why a plugin's own AI step cannot run, with the way to the model settings. Hidden while it can. */
export function showModelReason(target: HTMLElement, options: { readonly available: boolean; readonly reason: string; readonly settingsLabel: string }): void {
  target.hidden = options.available;
  target.replaceChildren(document.createTextNode(options.reason));
  if (options.available) return;
  const link = document.createElement("a");
  link.href = "/settings/models";
  link.textContent = options.settingsLabel;
  target.append(document.createTextNode(" "), link);
}

/** A confirmed creation belongs in the editor even if the directory cannot be read.
 * Recovery only reads the list, never repeats the write or refills a draft. */
export async function createAndOpen<T>(
  create: () => Promise<T>, open: (answer: T) => Promise<void> | void,
  load: () => Promise<unknown>, note: HTMLElement | null, current: (answer: T) => boolean,
): Promise<void> {
  let answer: T;
  try { answer = await create(); }
  catch (error) {
    if (stepOf(error) === "check_result") await load().catch(() => undefined);
    throw error;
  }
  await open(answer);
  try { await load(); }
  catch (error) {
    if (!note || !current(answer) || isAbort(error)) return;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "mw-btn mw-btn--link";
    retry.dataset.refreshList = "";
    retry.textContent = t.text("common.directory-list.refresh");
    const text = document.createElement("span");
    text.textContent = t.text("common.directory-list.created-refresh-failed");
    retry.onclick = async () => {
      if (retry.disabled) return;
      retry.disabled = true;
      retry.textContent = t.text("common.reading.working");
      try {
        await load();
        if (note.contains(retry)) { retry.remove(); text.remove(); note.hidden = !note.textContent; }
      } catch (failure) {
        if (!isAbort(failure)) molisWorkRequest.show(text, failure, t.text("common.directory-list.created-refresh-failed"));
      } finally { retry.disabled = false; retry.textContent = t.text("common.directory-list.refresh"); }
    };
    note.hidden = false;
    note.append(text, retry);
  }
}
