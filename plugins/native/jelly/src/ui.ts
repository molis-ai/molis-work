import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import type { JellyRestoreRows } from "./contract.js";

export const JELLY_UI_CONTRIBUTION_ID = "io.molis.work.jelly.ui.v1";

export const jellyUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: JELLY_UI_CONTRIBUTION_ID,
    kind: "primary-page",
    label: "Jelly",
    surfaces: [
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    ],
    slots: [],
  },
};

export const JELLY_ITEM_SUBJECT_KIND = "jelly_item";
export const JELLY_NOTE_SUBJECT_KIND = "jelly_note";
export const JELLY_CATEGORY_SUBJECT_KIND = "jelly_category";
export const calendarTopics = ["self", "overview", "search", "home", "mainline"] as const satisfies readonly InvalidateTopic[];
export const noteTopics = ["self", "search"] as const satisfies readonly InvalidateTopic[];
export type JellyRefreshUi = Pick<PluginUiClient, "invalidate">;

/** A category deletion or an undo can change several kinds, or skip every row. Publish the committed subset. */
export function invalidateRows(ui: JellyRefreshUi, rows: JellyRestoreRows, reason?: "category-deleted"): void {
  const subjects: ActionSubject[] = [];
  for (const item of rows.items ?? []) subjects.push({ kind: JELLY_ITEM_SUBJECT_KIND, id: item.id });
  for (const series of rows.series ?? []) subjects.push({ kind: JELLY_ITEM_SUBJECT_KIND, id: series.id });
  const topics = subjects.length ? calendarTopics : rows.notes?.length ? noteTopics : ["self"] as const;
  for (const note of rows.notes ?? []) subjects.push({ kind: JELLY_NOTE_SUBJECT_KIND, id: note.id });
  for (const category of rows.categories ?? []) subjects.push({ kind: JELLY_CATEGORY_SUBJECT_KIND, id: category.id });
  // The store already reported the removed category and the changed entries separately.
  // Do not replace its "gone" notice with "changed" when refreshing the pages together.
  if (subjects.length) ui.invalidate({ topics, subjects, ...(reason === "category-deleted" ? { objects: "same" } : {}) });
}

export const clockLabel = (minutes: number | null): string =>
  minutes === null ? "" : `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

export const excerpt = (body: string) => [...body.replace(/\s+/gu, " ").trim()].slice(0, 200).join("");

/** Display only. Only a block prefix followed by whitespace or a matching pair around a whole line is formatting. */
const unprefixed = (line: string): string =>
  line.trim().replace(/^(?:#{1,6}|>|[-+*](?:\s+\[[ xX]\])?)\s+/u, "");
const wrappers = ["**", "__", "`", "*", "_"];
function plain(line: string): string {
  const text = unprefixed(line);
  for (const mark of wrappers) {
    if (text.length <= 2 * mark.length || !text.startsWith(mark) || !text.endsWith(mark)) continue;
    const inner = text.slice(mark.length, -mark.length);
    if (inner.trim() === inner && !inner.includes(mark)) return inner;
  }
  return text;
}

/** A note's name as lists show it: its title, else its whole first line with the Markdown marks rendered away; CSS shortens the row. */
export const noteName = (note: { title: string; body: string }): string =>
  note.title.trim() || plain(note.body.trim().split("\n", 1)[0]!);

/** What follows the name in a note's excerpt, so a list row never says the same words twice. */
export const noteRest = (note: { title: string; name: string; excerpt: string }): string => {
  const name = note.name.replace(/\s+/gu, " "), text = note.excerpt;
  const startsWith = (line: string, prefix: string) => line === prefix || line.startsWith(prefix + " ");
  if (startsWith(text, name)) return plain(text.slice(name.length));
  const unmarked = unprefixed(text);
  // A long first line can fill the whole excerpt. The name itself is always complete.
  if (!note.title.trim() && name.length > unmarked.length) return "";
  if (name.length <= unmarked.length) {
    for (const mark of ["", ...wrappers]) {
      const heading = mark + name + mark;
      if (startsWith(unmarked, heading)) return plain(unmarked.slice(heading.length));
      if (!note.title.trim() && heading.startsWith(unmarked)) return "";
    }
  }
  return plain(text);
};

export const JELLY_STYLES = `
  [data-jelly="workbench"] { --plugin-tint: var(--ink-soft); position: relative; }
  body.immersive-workbench .plugin-stage-shell[data-jelly="workbench"] { display: flex; flex-direction: column; min-height: 0; }
  .jelly-page { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
  /* A part is what is redrawn together; it takes no place of its own. */
  .jelly-part { display: contents; }
  .jelly-grow { flex: 1; min-width: 0; }
  .jelly-cut { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .jelly-muted { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
  .jelly-pad { padding: 16px 8px; }
  .jelly-short { display: none; }
  .jelly-center {
    display: grid; place-items: center; flex: 1; min-height: 0; overflow: auto;
    padding-block: 24px; padding-inline: var(--mw-empty-insets, 24px);
    > .mw-empty { justify-items: center; text-align: center; text-wrap: balance; overflow-wrap: anywhere; }
  }
  .jelly-notice { flex: none; margin: 0 24px 8px; padding: 8px 12px; border-radius: var(--r-control); background: var(--surface-soft); color: var(--ink); font-size: 13px; }

  .jelly-head { display: flex; align-items: center; gap: 8px; flex: none; padding: 12px 24px 8px; }
  .jelly-tabs { flex: none; .mw-toggle { display: inline-flex; align-items: center; gap: 6px; } }
  .jelly-nav { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; flex: 1; min-width: 0; margin-inline-start: 8px; > .mw-btn--secondary { margin-inline-start: 8px; } }
  .jelly-period { margin: 0; flex: none; font-size: 15px; font-weight: var(--weight-title, 600); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .jelly-modes { margin-inline-start: auto; }
  .jelly-help:empty { display: none; }
  .jelly-sub { display: flex; align-items: center; gap: 12px; flex: none; padding: 0 24px 12px; }
  .jelly-search { flex: 0 1 220px; }
  .jelly-chips { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; }
  .jelly-chip {
    display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; border: 0; border-radius: 13px; background: transparent; color: var(--ink-soft);
    font: inherit; font-size: 12px; cursor: pointer; white-space: nowrap; box-shadow: inset 0 0 0 1px var(--line);
    &:hover { background: var(--nav-hover); color: var(--ink); }
    &[aria-pressed="true"] { background: var(--category-bg); color: var(--text); box-shadow: inset 0 0 0 1.5px var(--category-mark); }
    &[aria-pressed="true"] .jelly-dot { border-radius: 2px; transform: rotate(45deg); }
  }
  .jelly-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--category-mark); }
  :is(.jelly-tabs, .jelly-sec, .jelly-ev, .jelly-row, .jelly-quick, .jelly-line, .jelly-day-note) svg { width: 14px; height: 14px; flex: none; }

  /* The calendar, and beside it the day that is chosen. */
  .jelly-body { flex: 1; min-height: 0; display: flex; }
  .jelly-main { flex: 1; min-width: 0; min-height: 0; overflow: auto; display: flex; flex-direction: column; padding: 0 24px 24px; }
  .jelly-month {
    flex: 1 0 auto; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); grid-template-rows: 30px; grid-auto-rows: auto; align-content: stretch;
    border: 1px solid var(--line); border-radius: var(--r-card); overflow: hidden;
  }
  .jelly-week-row { display: contents; }
  .jelly-wd { display: grid; place-items: center; color: var(--muted); font-size: 11px; }
  .jelly-day {
    position: relative; min-width: 0; min-height: 88px; padding: 4px; border-top: 1px solid var(--line); border-inline-start: 1px solid var(--line); cursor: pointer;
    &:first-child { border-inline-start: 0; }
    &:hover { background: var(--nav-hover); }
    &[data-selected] { background: var(--nav-active); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -2px); }
    &[data-out]:not([data-selected], :hover) { background: var(--surface-soft); .jelly-dn { color: var(--muted); } }
  }
  .jelly-dn { display: inline-grid; place-items: center; min-width: 24px; height: 24px; padding: 0 4px; border-radius: 12px; color: var(--ink-soft); font-size: 12px; font-variant-numeric: tabular-nums; }
  .jelly-day[data-selected] .jelly-dn { color: var(--ink); font-weight: 600; }
  .jelly-day[data-today] .jelly-dn { background: var(--action); color: var(--action-ink); font-weight: 600; }
  .jelly-day-note { position: absolute; top: 8px; right: 8px; color: var(--muted); svg { width: 12px; height: 12px; } }
  .jelly-ev {
    display: flex; align-items: center; gap: 5px; width: 100%; min-width: 0; margin-top: 3px; padding: 2px 6px 2px 4px; border: 0; border-radius: 5px;
    background: var(--category-bg); color: var(--text); font: inherit; font-size: 12px; text-align: left; cursor: pointer;
    box-shadow: inset 3px 0 var(--category-mark); padding-inline-start: 8px;
    &:hover, &:focus-visible { outline: 2px solid var(--category-mark); outline-offset: -2px; }
    time { flex: none; font-variant-numeric: tabular-nums; font-size: 11px; }
    svg { color: var(--category-mark); stroke-width: 2.5; }
    &[data-done] { text-decoration: line-through; background: var(--category-done); box-shadow: none; }
  }
  .jelly-more { display: block; margin: 2px 0 0 4px; color: var(--muted); font-size: 11px; }

  .jelly-week { display: grid; grid-template-columns: 52px repeat(7, minmax(0, 1fr)); border: 1px solid var(--line); border-radius: var(--r-card); overflow: hidden; }
  .jelly-wh {
    display: flex; flex-direction: column; align-items: center; justify-content: center; height: 48px; padding: 0; border: 0; border-bottom: 1px solid var(--line);
    background: transparent; color: var(--muted); font: inherit; font-size: 11px; cursor: pointer;
    b { display: grid; place-items: center; min-width: 24px; height: 24px; border-radius: 12px; font-size: 15px; color: var(--ink); font-variant-numeric: tabular-nums; }
    &[data-jelly-day]:hover { background: var(--nav-hover); }
    &[data-selected] { background: var(--nav-active); }
    &[data-today] b { background: var(--action); color: var(--action-ink); font-size: 13px; }
  }
  .jelly-allday-label { display: grid; place-items: center; color: var(--muted); font-size: 11px; border-bottom: 1px solid var(--line); }
  .jelly-allday { min-height: 30px; min-width: 0; padding: 0 3px 3px; border-bottom: 1px solid var(--line); border-left: 1px solid var(--line); }
  .jelly-ruler { position: relative; height: calc(var(--jelly-hours) * 44px); color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; span { position: absolute; right: 6px; transform: translateY(-50%); &:first-child { transform: none; } } }
  .jelly-col { position: relative; height: calc(var(--jelly-hours) * 44px); border-left: 1px solid var(--line); background: repeating-linear-gradient(to bottom, transparent 0, transparent 43px, var(--line) 43px, var(--line) 44px); }
  .jelly-slot { position: absolute; left: 3px; right: 3px; .jelly-ev { height: 100%; margin: 0; align-items: flex-start; overflow: hidden; } }

  .jelly-agenda { width: 100%; max-width: var(--measure-form, 760px); margin-inline: auto; }
  .jelly-ag { margin: 0 0 20px; h3 { display: flex; gap: 8px; align-items: baseline; margin: 0 0 4px; padding-inline: 8px; font-size: 13px; font-weight: 600; color: var(--ink); } }
  :is(.jelly-ag h3, .jelly-rail h2) small { color: var(--muted); font-weight: 400; font-size: 12px; }
  .jelly-row {
    display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 8px; border-radius: var(--r-row, 8px);
    &:hover { background: var(--nav-hover); }
    &[data-done] .jelly-cut { color: var(--muted); text-decoration: line-through; }
  }
  .jelly-row-open {
    display: flex; align-items: center; gap: 12px; flex: 1; min-width: 0; min-height: 40px; padding: 0; border: 0; background: transparent; color: var(--ink); font: inherit; text-align: left; cursor: pointer;
    time { width: 76px; flex: none; color: var(--ink-soft); font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }
    small { display: inline-flex; align-items: center; gap: 6px; flex: none; color: var(--muted); font-size: 12px; white-space: nowrap; }
    .jelly-cat { margin-inline-start: auto; }
  }
  .jelly-check {
    position: relative; display: grid; place-items: center; width: 18px; height: 18px; flex: none; padding: 0; border: 0; border-radius: 5px; background: transparent;
    box-shadow: inset 0 0 0 1.5px var(--category-mark); color: var(--category-mark); cursor: pointer;
    &::after { content: ""; position: absolute; inset: -11px -8px; }
    &:not([data-event]):hover { box-shadow: inset 0 0 0 1.5px var(--ink-soft); }
    &[aria-checked="true"] { background: var(--category-done); }
    &[data-event] { width: 8px; height: 8px; margin: 0 5px; border-radius: 50%; box-shadow: none; background: var(--category-mark); cursor: default; &::after { display: none; } }
  }
  .jelly-rail {
    width: 340px; flex: none; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 24px; box-sizing: border-box; padding: 0 24px 24px 0;
    h2 { display: flex; align-items: baseline; gap: 8px; min-height: 30px; margin: 0 0 4px; padding-inline: 8px; font-size: 17px; font-weight: var(--weight-title, 600); }
    .jelly-muted { padding: 8px; }
    .jelly-row-open { gap: 8px; time { width: auto; } }
    .jelly-cat { max-width: 6em; > span { overflow: hidden; text-overflow: ellipsis; } .jelly-dot { display: none; } }
  }
  .jelly-sec { display: flex; align-items: center; gap: 6px; min-height: 24px; margin: 0 0 4px; padding-inline: 8px; color: var(--muted); font-size: 12px; font-weight: 500; }
  .jelly-quick {
    display: flex; align-items: center; gap: 8px; margin-top: 4px; padding-inline: 10px; border-radius: var(--r-row, 8px); color: var(--muted);
    .mw-input { flex: 1; &:not(:focus) { border-color: transparent; background-color: transparent; box-shadow: none; } }
    &:hover:not(:focus-within) { background: var(--nav-hover); }
  }

  /* Notes: the list, and one page to write on. */
  .jelly-md-src { box-sizing: border-box; width: 100%; border: 0; outline: 0; resize: none; background: transparent; color: var(--ink); font: inherit; font-size: 15px; line-height: 1.75; }
  .jelly-md-src::placeholder { color: var(--muted); opacity: 1; }
  .jelly-rail .jelly-md-src { min-height: 180px; padding: 12px; border-radius: var(--r-card); background: var(--surface-soft); font-size: 13px; &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); } }
  .jelly-note-status { flex: none; white-space: nowrap; .mw-btn--link { min-height: 0; margin-inline-start: 6px; padding: 0; } }
  .jelly-notes { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); &[data-open] > .jelly-nlist, &:not([data-open]) > .jelly-editor { display: none; } }
  .jelly-nlist { min-height: 0; overflow: auto; padding-inline: var(--mw-page-insets, max(16px, 50% - 340px)); padding-bottom: 24px; > .mw-input-group { margin: 2px 8px 8px; } }
  .jelly-nrow {
    display: block; width: 100%; padding: 8px; border: 0; border-radius: var(--r-row, 8px); background: transparent; color: var(--ink); font: inherit; text-align: left; cursor: pointer;
    &:hover { background: var(--nav-hover); }
    &[aria-current="true"] { background: var(--nav-active); }
    b { display: block; font-weight: 500; }
    span { display: block; margin-top: 2px; color: var(--muted); font-size: 12px; }
  }
  .jelly-editor { --jelly-edge: var(--mw-document-insets, max(24px, (100% - 46rem) / 2)); min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  .jelly-ebar { display: flex; align-items: center; gap: 8px; flex: none; min-height: 44px; padding-inline: var(--jelly-edge); }
  .jelly-note-day { display: inline-flex; align-items: center; gap: 8px; min-width: 0; color: var(--muted); font-size: 12px; white-space: nowrap; .mw-input { width: 9.5rem; } }
  .jelly-writing { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 8px; padding-block: 16px 48px; padding-inline: var(--jelly-edge); > .jelly-md-src { flex: 1 0 auto; min-height: 12rem; padding: 0; overflow: hidden; } }
  .jelly-md {
    font-size: 15px; line-height: 1.75; overflow-wrap: anywhere;
    > :first-child { margin-top: 0; }
    code { padding: 1px 5px; border-radius: 4px; background: var(--surface-soft); font-size: 12px; }
    pre { padding: 12px; border-radius: 8px; background: var(--surface-soft); overflow: auto; }
    blockquote { margin: 8px 0; padding-left: 12px; border-left: 2px solid var(--line-strong); color: var(--ink-soft); }
    :is(h1, h2, h3, h4, h5, h6) { margin: 1.4em 0 .4em; font-size: 15px; font-weight: var(--weight-title, 600); line-height: 1.35; }
    h1 { font-size: 20px; } h2 { font-size: 17px; }
    /* A line the person ended stays its own line; one ended the Markdown way is not ended twice. */
    p { white-space: pre-line; br { display: none; } }
    table { display: block; overflow: auto; border-collapse: collapse; }
    :is(th, td) { padding: 4px 10px; border: 1px solid var(--line); text-align: start; }
  }
  .jelly-note-marks { display: grid; gap: 4px; &:empty { display: none; } }
  .jelly-other-edit > span { white-space: pre-line; overflow-wrap: anywhere; }

  /* An entry and the categories are written in a sheet at the side: the calendar stays in sight. */
  dialog.mw-sheet.jelly-sheet { inset: 0 0 0 auto; box-sizing: border-box; width: min(420px, 100vw); height: 100dvh; overflow: hidden; }
  .jelly-panel {
    display: flex; flex-direction: column; height: 100%;
    > header { display: flex; align-items: center; gap: 8px; flex: none; padding: 16px 16px 8px 24px; h2 { flex: 1; margin: 0; font-size: 17px; font-weight: var(--weight-title, 600); } }
    > footer { display: flex; align-items: center; gap: 8px; flex: none; padding: 12px 24px 20px; }
  }
  .jelly-form { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 16px; padding: 8px 24px 24px; }
  .jelly-title-in.mw-input { flex: none; height: 44px; font-size: 17px; font-weight: 600; }
  .jelly-kinds { align-self: flex-start; }
  .jelly-line { display: flex; align-items: center; gap: 8px; min-height: 32px; color: var(--ink); font-size: 13px; cursor: pointer; > svg { color: var(--muted); } }
  .jelly-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 8px; }
  :is(.jelly-grid label, .jelly-field) { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; min-width: 0; color: var(--ink-soft); font-size: 12px; .mw-input { width: 100%; min-width: 0; } }
  .jelly-repeat { width: 100%; padding: 0; border: 0; border-radius: var(--r-row, 8px); background: transparent; font: inherit; font-size: 13px; text-align: start; &:hover .jelly-rule { color: var(--ink); } }
  .jelly-rule { flex: 1; min-width: 0; color: var(--ink); text-align: end; &[data-none] { color: var(--muted); } }
  .jelly-choices { display: grid; gap: 6px; }
  .jelly-choice {
    display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 8px 12px; border: 0; border-radius: var(--r-control); background: var(--surface-soft); color: var(--ink); font: inherit; font-size: 13px; text-align: start; cursor: pointer;
    > span { flex: 1; min-width: 0; } small { display: block; margin-top: 2px; color: var(--muted); font-size: 12px; } &:hover { background: var(--nav-hover); }
  }
  @container plugin-stage (min-width: 808px) {
    .jelly-page:has(.jelly-listing) :is(.jelly-head, .jelly-sub) { padding-inline: var(--mw-form-insets, 24px); flex-wrap: wrap; }
  }
  .jelly-listing { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; .jelly-main { flex: 1; padding-inline: var(--mw-form-insets, 24px); } .mw-selection-bar { margin-inline: var(--mw-form-insets, max(24px, 50% - 380px)); } }
  .jelly-pick { flex: none; width: 16px; height: 16px; margin: 0; opacity: 0; :is(.jelly-row:hover, .jelly-row:focus-within, [aria-selected="true"], [data-picking]) > &, [data-picking] & { opacity: 1; } }
  /* While rows are being picked, the box to tick off steps aside: two empty boxes in a row read as one question twice. */
  [data-picking] .jelly-check[aria-checked="false"] { visibility: hidden; }
  .jelly-row[role="option"] { cursor: pointer; &[aria-selected="true"] { background: var(--nav-active); } }
  .jelly-batch-move { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-soft); font-size: 12px; white-space: nowrap; }
  .jelly-form-error { flex: none; margin: 0; padding: 8px 24px 0; color: var(--red); font-size: 12px; }
  .jelly-cats { flex: 1; min-height: 0; align-content: start; list-style: none; margin: 0; padding: 8px 24px; display: grid; gap: 12px; overflow: auto; }
  .jelly-cat-row {
    display: grid; gap: 0 8px; grid-template-columns: 44px minmax(0, 1fr) auto; align-items: center;
    position: relative; grid-template-rows: minmax(44px, auto) auto;
    > :is(.mw-input, .jelly-grow) { grid-column: 2; grid-row: 1; min-width: 0; }
    > button { grid-column: 3; grid-row: 1; }
    > details { grid-column: 1 / -1; grid-row: 2; }
    summary { position: absolute; inset: 0 auto auto 0; display: flex; align-items: center; justify-content: center; gap: 3px; width: 44px; height: 44px; border-radius: var(--r-control); cursor: pointer; }
    summary::-webkit-details-marker { display: none; }
    summary svg { width: 12px; height: 12px; color: var(--ink-soft); }
    summary .jelly-dot { width: 20px; height: 20px; background: var(--category); box-shadow: inset 0 0 0 1px var(--category-mark); }
    summary:hover, details[open] summary { background: var(--nav-hover); }
    details[open] summary svg { transform: rotate(180deg); }
    .mw-color-grid { margin: 4px auto; }
  }
  .jelly-cat-other { grid-column: 1 / -1; margin: 0; }
  .jelly-cat-new { display: flex; align-items: center; gap: 8px; flex: none; padding: 12px 24px 20px; }
  .jelly-ask form { display: flex; flex-direction: column; gap: 16px; padding: 24px; } .jelly-ask h2 { margin: 0; font-size: 16px; font-weight: var(--weight-title, 600); } .jelly-ask p { margin: 0; font-size: 13px; line-height: 1.6; } .jelly-ask-actions { display: flex; justify-content: flex-end; gap: 8px; }

  @media (pointer: coarse) {
    /* Give selection and completion separate 44px targets, visible before the first pick. */
    .jelly-listing .jelly-row { display: grid; grid-template-columns: 44px 44px minmax(0, 1fr); gap: 0; min-height: 44px; padding-inline-start: 0; }
    .jelly-pick { opacity: 1; position: relative; justify-self: center; &::before { content: ""; position: absolute; inset: -15px; } }
    .jelly-listing .jelly-check { justify-self: center; &::after { inset: -13px; } }
    .jelly-batch-move .mw-input { min-height: 44px; }
  }
  /* By the pane's width, not the window's: Jelly beside another page is as narrow as it is on a phone. */
  @container plugin-stage (max-width: 1040px) { .jelly-rail { width: 288px; } .jelly-search { flex-basis: 160px; } }
  @container plugin-stage (max-width: 720px) {
    .jelly-head { flex-wrap: wrap; padding-inline: 16px; }
    .jelly-new { margin-inline-start: auto; }
    .jelly-help [data-slot="button-label"] { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .jelly-nav { order: 1; flex: 1 0 100%; margin: 0; }
    .jelly-sub { flex-wrap: wrap; gap: 8px; padding-inline: 16px; > .jelly-grow { display: none; } > .jelly-search { flex: 1 1 140px; } > .jelly-chips { order: 1; flex-basis: 100%; } }
    /* Keep the week visible even when many categories wrap. The rail scrolls with the focused chip. */
    .jelly-sub .jelly-chips { max-height: 90px; overflow-y: auto; padding: 2px; }
    .jelly-notice { margin-inline: 16px; }
    /* One page to scroll: the calendar at its own height, then the day. */
    .jelly-body { display: block; overflow: auto; }
    .jelly-main { overflow: visible; padding: 0 16px 24px; }
    .jelly-rail { width: auto; overflow: visible; padding: 0 16px 24px; }
    .jelly-long { display: none; } .jelly-short { display: inline; }
    /* A phone's month says how full a day is with dots; what is on it stands in the list below. */
    .jelly-day { min-height: 52px; padding: 2px; text-align: center; }
    .jelly-day-entries { display: flex; justify-content: center; gap: 3px; min-height: 6px; }
    .jelly-day .jelly-ev { width: 6px; height: 6px; margin: 0; padding: 0; border-radius: 50%; background: var(--category-mark); box-shadow: none; pointer-events: none; > * { display: none; } &[data-done] { background: var(--category-done); box-shadow: inset 0 0 0 1.5px var(--category-mark); } }
    .jelly-more, .jelly-day-note { display: none; }
    .jelly-week { grid-template-columns: 40px repeat(7, minmax(0, 1fr)); .jelly-ev { padding: 2px 2px 2px 5px; font-size: 11px; svg, time { display: none; } .jelly-cut { white-space: normal; text-overflow: clip; overflow-wrap: anywhere; line-height: 1.25; } } }
    .jelly-allday .jelly-cut { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    .jelly-ruler span { right: 3px; }
    .jelly-row-open { gap: 8px; }
    .jelly-listing .mw-selection-bar:not([hidden]) { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
    .jelly-listing .mw-selection-bar__actions { grid-area: 2 / 1 / auto / -1; flex-wrap: wrap; }
    .jelly-batch-move {
      flex: 1 1 260px; flex-wrap: wrap; min-width: 0;
      > :is(.mw-input, .mw-date-wrap) { flex: 1 1 176px; min-width: 0; }
      .mw-input { min-width: 0; }
    }
    .jelly-nlist { padding-inline: 8px; }
    .jelly-editor { --jelly-edge: 16px; }
    .jelly-ebar { flex-wrap: wrap; > .jelly-note-day { order: 1; flex-basis: 100%; .mw-input { width: 12rem; } } }
    .jelly-md-src, .jelly-rail .jelly-md-src { font-size: 16px; }
    .jelly-quick svg { width: 16px; height: 16px; }
  }
  @container plugin-stage (max-width: 480px) {
    .jelly-new { aspect-ratio: 1; padding-inline: 0; [data-slot="button-label"] { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); } }
    dialog.mw-sheet.jelly-sheet { inset: auto 0 0; width: 100vw; max-width: none; height: auto; max-height: calc(100dvh - 24px); border-radius: 16px 16px 0 0; }
    .jelly-panel { max-height: calc(100dvh - 24px); > footer { padding-inline: 16px; } }
    .jelly-form { padding-inline: 16px; }
    .jelly-cats, .jelly-cat-new { padding-inline: 16px; }
  }
`;
