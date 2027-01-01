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
  .jelly-page { --jelly-pad: 24px; --jelly-side: 316px; position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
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

  .jelly-head { display: flex; align-items: center; gap: 8px; flex: none; min-height: 56px; padding-inline: var(--jelly-pad); }
  .jelly-tabs { flex: none; gap: 10px; margin-inline-start: -6px;  .mw-toggle { display: inline-flex; align-items: center; gap: 7px; font-size: 16px; padding-inline: 6px; } }
  .jelly-tabs svg { width: 17px; height: 17px; }
  .jelly-search { --control-h: var(--compact-h); flex: 0 1 166px; min-width: 0; .mw-input { min-width: 0; width: 100%; } }
  .jelly-head :is([data-jelly-act="find"], [data-jelly-act="end-find"]) { display: none; }
  .jelly-page:has(.jelly-notes[data-open]) .jelly-head { display: none; }
  .jelly-body { flex: 1; display: flex; min-height: 0; }
  .jelly-left { flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; padding-inline: var(--jelly-pad); }
  .jelly-nav { display: flex; align-items: center; gap: 4px; min-height: 54px; flex: none; font-variant-numeric: tabular-nums; }
  .jelly-period { font-size: 22px; margin: 0 4px 0 0; font-weight: var(--weight-title, 600); line-height: 1.4; }
  .jelly-period button { display: inline-flex; gap: 6px; align-items: center; background: transparent; padding: 0; border: 0; font: inherit; color: inherit; cursor: pointer; }
  .jelly-period svg { width: 14px; height: 14px; color: var(--muted); }
  .jelly-jump label { display: grid; gap: 8px; padding: 10px; color: var(--ink-soft); font-size: 13px; }
  .jelly-modes { margin-inline-start: auto; .mw-toggle { padding-inline: 6px; &:last-child { padding-inline-end: 0; } } }
  .jelly-sub, .jelly-chips, .jelly-chip, .jelly-cat { display: flex; align-items: center; gap: 6px; }
  .jelly-sub { flex: none; border-top: 1px solid var(--line); min-height: 48px; overflow: auto; }
  .jelly-sub > .jelly-chip { padding-inline-start: 0; }
  .jelly-chip { border: 0; background: transparent; font: inherit; color: var(--ink-soft); padding: 6px; cursor: pointer; white-space: nowrap; border-radius: var(--r-control); }
  .jelly-chip:hover { background: var(--nav-hover); }
  .jelly-sub button { font-size: 12.5px; }
  .jelly-sub button[aria-pressed="true"] { font-weight: 600; color: var(--accent-strong); }
  .jelly-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--category-mark); }
  :is(.jelly-sec, .jelly-ev, .jelly-row, .jelly-quick, .jelly-line, .jelly-day-note, .jelly-field, .jelly-note-day) svg { width: 15px; height: 15px; flex: none; }

  .jelly-main { flex: 1; min-width: 0; min-height: 0; overflow: auto; display: flex; flex-direction: column; }
  .jelly-month { flex: 1 0 auto; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); grid-template-rows: 32px; grid-auto-rows: minmax(96px, 1fr); }
  .jelly-week-row { display: contents; }
  .jelly-wd { color: var(--muted); font-size: 12px; padding: 3px 0 0 8px; }
  .jelly-day {
    min-width: 0; position: relative; box-sizing: border-box; border-top: 1px solid var(--line); padding: 4px; cursor: pointer;
    &:hover { background: var(--nav-hover); }
    &[data-out] .jelly-dn { color: var(--muted); }
    &[data-selected] { border-top-color: transparent; background: var(--nav-active); border-radius: var(--r-control); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent-strong) 54%, transparent); }
    &:focus-visible { outline-offset: -2px; }
  }
  .jelly-dn { display: inline-grid; place-items: center; min-width: 23px; height: 23px; border-radius: 50%; color: var(--ink); font-size: 13px; font-weight: 500; font-variant-numeric: tabular-nums; }
  .jelly-day[data-selected] .jelly-dn { font-weight: 650; color: var(--accent-strong); }
  .jelly-day[data-today] .jelly-dn, .jelly-wh[data-today] b { color: var(--action-ink); background: var(--action); }
  .jelly-day-note { position: absolute; top: 8px; right: 7px; color: var(--muted); svg { width: 12px; height: 12px; } }
  .jelly-ev {
    display: flex; align-items: center; gap: 5px; width: 100%; min-width: 0; line-height: 19px; margin-top: 2px; padding: 0 4px; border: none; border-radius: 4px;
    background: var(--category-bg); color: var(--text); font-family: inherit; font-size: 12px; text-align: start; cursor: pointer; box-shadow: inset 3px 0 var(--category-mark);
    &:hover { background: var(--nav-hover); }
    &[data-done] { color: var(--muted); text-decoration: line-through; }
  }
  .jelly-day .jelly-ev {
    &[data-all-day] { padding-inline-start: 7px; }
    time { display: none; }
    &:not([data-all-day]) { background: transparent; color: var(--ink-soft); box-shadow: none; }
    &:not([data-all-day])::before { content: ""; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--category-mark); }
    &:hover { background: var(--nav-hover); }
  }
  .jelly-day-entries:has(+ .jelly-more:not([data-third])) .jelly-ev:nth-child(3), .jelly-more[data-third] { display: none; }
  .jelly-more { display: block; margin: 2px 0 0 4px; color: var(--muted); font-size: 11px; line-height: 18px; }

  .jelly-week { display: grid; grid-template-columns: 46px repeat(7, minmax(0, 1fr)); flex: none; }
  .jelly-wh {
    position: sticky; top: 0; z-index: 1; display: flex; align-items: center; justify-content: center; gap: 6px; height: 38px; padding: 0; border: 0; border-bottom: 1px solid var(--line);
    background: var(--paper); color: var(--muted); font: inherit; font-size: 12px; cursor: pointer;
    b { display: grid; place-items: center; min-width: 24px; height: 24px; border-radius: 50%; font-size: 13px; color: var(--ink); }
    &[data-jelly-day]:hover { background: var(--nav-hover); }
    &[data-selected] { color: var(--accent-strong); font-weight: 600; }
  }
  .jelly-allday-label { display: flex; align-items: center; color: var(--muted); font-size: 11px; border-bottom: 1px solid var(--line); }
  .jelly-allday { min-height: 30px; min-width: 0; padding: 3px 2px 5px; border-bottom: 1px solid var(--line); .jelly-ev { padding-inline-start: 6px; } }
  .jelly-ruler { position: relative; height: calc(var(--jelly-hours) * 52px); color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; span { position: absolute; left: 0; transform: translateY(-50%); &:first-child { transform: none; } } }
  .jelly-col { position: relative; border-left: 1px solid var(--line); background-image: repeating-linear-gradient(to bottom, transparent 0, transparent 51px, var(--line) 51px, var(--line) 52px); &[data-selected] { background-color: color-mix(in srgb, var(--accent-strong) 4%, transparent); } }
  .jelly-slot { position: absolute; box-sizing: border-box; padding-inline: 2px; .jelly-ev { height: 100%; padding: 2px 5px; margin: 0; gap: 0; align-items: flex-start; flex-direction: column; overflow: hidden; } .jelly-cut { flex: none; max-width: 100%; } time { font-size: 11px; } }

  .jelly-agenda { width: 100%; }
  .jelly-ag { margin: 0 0 16px; h3 { display: flex; gap: 8px; align-items: baseline; margin: 0; padding: 12px 0; border-bottom: 1px solid var(--line); font-size: 13px; font-weight: 600; color: var(--ink-soft); } }
  .jelly-ag[data-selected] h3 { color: var(--accent-strong); }
  .jelly-list-tools { display: flex; align-items: center; justify-content: space-between; color: var(--muted); font-size: 13px; }
  .jelly-row { display: flex; align-items: center; gap: 10px; min-height: 44px; border-radius: var(--r-row, 8px);
    &:hover { background: var(--nav-hover); }
    &[data-done] :is(.jelly-summary b, .jelly-row-open > .jelly-cut) { color: var(--muted); text-decoration: line-through; }
  }
  .jelly-row-open { display: flex; align-items: center; gap: 12px; flex: 1; min-width: 0; min-height: 44px; padding: 0; border: 0; background: transparent; color: var(--ink); text-align: start; font: inherit; font-size: 14px; cursor: pointer;
    time { flex: none; color: var(--ink-soft); font-size: 13px; font-variant-numeric: tabular-nums; white-space: nowrap; }
    small { font-size: 12.5px; color: var(--muted); font-weight: 400; }
  }
  .jelly-ag .jelly-row-open { time { width: 94px; } .jelly-cat { margin-inline-start: auto; width: 84px; } .jelly-cat span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; } }
  .jelly-ag .jelly-row:not(:has(.jelly-check)) { padding-inline-end: 35px; }
  .jelly-check {
    position: relative; display: grid; place-items: center; width: 18px; height: 18px; flex: none; padding: 0; border: 0; border-radius: 5px; margin-inline-end: 7px;
    box-shadow: inset 0 0 0 1.5px var(--muted); background: transparent; color: var(--ink); cursor: pointer;
    &::after { content: ""; position: absolute; inset: -11px -7px; }
    &:hover { box-shadow: inset 0 0 0 1.5px var(--ink); }
    &[aria-checked="true"] { color: var(--green); box-shadow: inset 0 0 0 1.5px currentColor; }
  }
  .jelly-rail { width: var(--jelly-side); flex: none; min-height: 0; overflow: auto; margin: 8px 0 20px; border-inline-start: 1px solid var(--line); box-sizing: border-box; padding: 0 20px 12px;
    h2 { display: flex; justify-content: space-between; align-items: center; gap: 8px; min-height: 38px; margin: 0 0 10px; font-size: 19px; font-weight: 600; }
    .jelly-muted { padding: 12px 0; }
    .jelly-row { min-height: 62px; }
    .jelly-row-open { gap: 11px; padding-block: 10px; align-items: flex-start; }
    time { display: grid; width: 44px; gap: 3px; line-height: 20px; white-space: normal; }
    [data-jelly-day-note] { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--line); }
  }
  .jelly-summary { display: grid; grid-template-columns: minmax(0, 1fr); flex: 1; gap: 3px; padding-inline-start: 11px; position: relative; min-width: 0; line-height: 20px;
    &::before { content: ""; position: absolute; inset: 3px auto 3px 0; width: 3px; border-radius: 3px; background: var(--category-mark); }
    b { font-weight: 600; font-size: 14.5px; overflow-wrap: anywhere; }
    small { display: flex; gap: 5px; align-items: center; }
    svg { width: 13px; height: 13px; vertical-align: middle; }
  }
  :is(.jelly-rail h2, .jelly-ag h3) small { color: var(--muted); font-size: 13px; font-weight: 400; }
  .jelly-sec { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-height: 28px; margin-bottom: 8px; .mw-btn--link { font-weight: 600; color: var(--ink); } }
  .jelly-quick { display: flex; align-items: center; gap: 6px; min-height: 34px; margin-top: 8px; color: var(--muted);
    .mw-input { flex: 1; min-width: 0; padding-inline: 0; background: transparent; box-shadow: none; border-color: transparent; }
    .mw-input:focus { outline: none; border-bottom-color: var(--muted); border-radius: 0; }
    &:has(input:placeholder-shown) .mw-btn, &:has(input:not(:placeholder-shown)) > .jelly-quick-mark { display: none; }
  }
  .jelly-side { display: flex; flex: none; min-height: 0; }

  .jelly-notes { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); &[data-open] > .jelly-nlist, &:not([data-open]) > .jelly-editor { display: none; } }
  .jelly-nlist { min-height: 0; overflow: auto; padding-inline: var(--mw-page-insets, max(16px, 50% - 340px)); padding-bottom: 24px; h1 { margin: 18px 0 8px; color: var(--ink); font-size: 21px; font-weight: 600; } }
  .jelly-nrow {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 5px 14px; width: 100%; padding: 15px 0; border: 0; border-bottom: 1px solid var(--line); background: transparent; color: var(--ink); font: inherit; line-height: 1.55; text-align: start; cursor: pointer;
    &:hover { background: var(--nav-hover); }
    b { font-weight: 600; font-size: 15px; }
    span { color: var(--ink-soft); font-size: 14px; }
    time, small { color: var(--muted); font-size: 12.5px; text-align: end; font-variant-numeric: tabular-nums; }
  }
  .jelly-editor { --jelly-edge: var(--mw-document-insets, max(24px, (100% - 46rem) / 2)); min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  .jelly-ebar, .jelly-meta, .jelly-note-day { display: flex; align-items: center; gap: 6px; }
  .jelly-ebar { flex: none; min-height: 54px; padding-inline: var(--jelly-edge); }
  .jelly-ebar > .mw-btn:first-child, .jelly-list-tools .mw-btn, #jelly-panel-title .mw-btn { color: var(--muted); min-height: var(--compact-h); }
  .jelly-list-tools .mw-btn[aria-pressed="true"] { color: var(--accent-strong); font-weight: 600; }
  .jelly-position { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--muted); white-space: nowrap; }
  .jelly-meta { flex-wrap: wrap; justify-content: space-between; margin: 8px 0 20px; }
  .jelly-note-day { min-width: 0; border: none; padding: 0; background: transparent; color: var(--muted); font: inherit; font-size: 13px; min-height: var(--compact-h); cursor: pointer; &:hover { color: var(--ink); } }
  .jelly-writing { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding-block: 14px 48px; padding-inline: var(--jelly-edge); }
  .jelly-page :is(.jelly-md-src, .jelly-note-title) {
    box-sizing: border-box; display: block; width: 100%; min-width: 0; min-height: 1lh; max-height: none; overflow: hidden; box-shadow: none; border: 0; resize: none; padding: 0; margin: 0; border-radius: 0; background: transparent; color: var(--ink); font: inherit; font-size: 16.5px; line-height: 1.82; caret-color: var(--accent-strong);
    &::placeholder { color: var(--muted); }
    &:focus { background: transparent; box-shadow: -7px 0 0 -4px var(--paper), -10px 0 0 -5px var(--line); }
  }
  .jelly-writing > h1, .jelly-writing .jelly-note-title { margin: 0; color: var(--ink); font-size: 28px; font-weight: 650; line-height: 1.4; white-space: pre-wrap; overflow-wrap: anywhere; }
  .jelly-writing .jelly-md-src { min-height: 12em; }
  .jelly-rail .jelly-md-src { min-height: 6em; font-size: 14px; color: var(--ink-soft); }
  /* The shared save indicator replaces its own classes. Keep the recovery action inside even the narrowest rail. */
  [data-jelly-note-status][data-mw-state="failed"] {
    order: 1; display: flex; flex: 0 0 100%; flex-wrap: wrap; justify-content: flex-start; align-items: center;
    gap: 6px; font-size: 13px; white-space: normal; overflow-wrap: anywhere; line-height: 1.5;
    [data-save-retry] { min-height: var(--compact-h); }
  }
  [data-jelly-act="delete-note"], [data-jelly-act="delete-item"] { color: var(--red); }
  .jelly-md {
    font-size: 16.5px; line-height: 1.82; overflow-wrap: anywhere;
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
  dialog.mw-sheet.jelly-sheet { inset: 0 0 0 auto; box-sizing: border-box; width: min(420px, 100%); height: 100%; overflow: hidden; }
  dialog.jelly-sheet[data-jelly-panel] { inset-block-start: 56px; height: calc(100% - 56px); width: var(--jelly-side); max-width: 100%; background: var(--paper); border: 0; border-radius: 0; border-inline-start: 1px solid var(--line); box-shadow: none; }
  dialog.jelly-sheet[data-jelly-panel]::backdrop { background: transparent; backdrop-filter: none; }
  .jelly-panel {
    display: flex; flex-direction: column; height: 100%; min-height: 0;
    > header { display: flex; align-items: center; gap: 8px; flex: none; padding: 12px 14px 6px; h2 { flex: 1; margin: 0; font-size: 17px; font-weight: 600; } }
    > footer { display: flex; align-items: center; gap: 6px; flex: none; flex-wrap: wrap; margin: 0 16px; padding-block: 12px 16px; border-top: 1px solid var(--line); }
  }
  .jelly-form-actions { display: flex; gap: 6px; margin-inline-start: auto; }
  .jelly-panel > footer .mw-btn--link, .jelly-sub .jelly-chip { min-height: var(--compact-h); }
  @media (pointer: coarse) {
    .jelly-check { margin-inline: 4px 13px; &::after { inset: -13px; } }
    .jelly-ag .jelly-row:not(:has(.jelly-check)) { padding-inline-end: 45px; }
  }
  .jelly-form { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 12px; padding: 10px 18px 20px; > * { flex: none; } }
  .jelly-title-in.mw-input { width: 100%; min-height: 38px; padding: 0 0 5px; border: 0; border-bottom: 1px solid var(--line); border-radius: 0; background: transparent; box-shadow: none; font-size: 20px; font-weight: 600; &:focus { border-color: var(--muted); } }
  .jelly-kind-line, .jelly-line { display: flex; align-items: center; justify-content: space-between; gap: 7px; }
  .jelly-line { min-height: 32px; color: var(--ink-soft); font-size: 13px; cursor: pointer; > svg { color: var(--muted); } }
  .jelly-grid { display: grid; grid-template-columns: auto minmax(0, 1fr) minmax(90px, .72fr); gap: 10px 7px; align-items: center; color: var(--ink-soft); font-size: 13px; }
  .jelly-grid:not(:has([name="start_time"])) { grid-template-columns: auto minmax(0, 1fr); }
  .jelly-field { display: grid; align-items: center; grid-template-columns: minmax(0, 1fr); gap: 5px; min-width: 0; color: var(--ink-soft); font-size: 13px; }
  :is(.jelly-grid, .jelly-field) .mw-input { box-sizing: border-box; width: 100%; min-width: 0; padding-inline: 6px; }
  .jelly-select, .jelly-remind { grid-template-columns: auto auto minmax(0, 1fr); gap: 7px; }
  .jelly-remind { grid-template-columns: auto minmax(0, 1fr) 92px; }
  .jelly-repeat { width: 100%; padding: 4px 0; align-items: flex-start; line-height: 1.6; border: 0; border-radius: var(--r-control); background: transparent; font: inherit; font-size: 13px; text-align: start; > svg { margin-top: 3px; &:last-child { align-self: center; } } &:hover .jelly-rule { color: var(--ink); } }
  .jelly-rule { flex: 1; min-width: 0; line-height: 1.6; color: var(--ink); overflow-wrap: anywhere; &[data-none] { color: var(--muted); } }
  .jelly-choices { display: grid; gap: 6px; }
  .jelly-choice {
    display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 8px 12px; border: 0; border-radius: var(--r-control); background: var(--surface-soft); color: var(--ink); font: inherit; font-size: 13px; text-align: start; cursor: pointer;
    > span { flex: 1; min-width: 0; } small { display: block; margin-top: 2px; color: var(--muted); font-size: 12px; } &:hover { background: var(--nav-hover); }
  }
  .jelly-listing:has([data-selecting]) .jelly-pick { opacity: 1; }
  .jelly-listing .mw-selection-bar:not([hidden]) { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding-block: 4px; }
  .jelly-listing .mw-selection-bar__actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; max-width: 100%; }
  .jelly-pick { flex: none; width: 16px; height: 16px; margin: 0; opacity: 0; :is(.jelly-row:hover, .jelly-row:focus-within, [aria-selected="true"], [data-picking]) > &, [data-picking] & { opacity: 1; } }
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

  /* By the pane's width, not the window's: Jelly beside another page is as narrow as it is on a phone. */
  /* The agenda keeps the workbench form column. A day fits beside it only when that margin is free. */
  @media (pointer: coarse) {
    /* Give selection and completion separate 44px targets, visible before the first pick. */
    .jelly-listing .jelly-row { display: grid; grid-template-columns: 44px 44px minmax(0, 1fr); gap: 0; min-height: 44px; padding-inline-start: 0; }
    .jelly-pick { opacity: 1; position: relative; justify-self: center; &::before { content: ""; position: absolute; inset: -15px; } }
    .jelly-listing .jelly-check { margin-inline: 0; justify-self: center; }
    .jelly-batch-move .mw-input { min-height: 44px; }
  }
  @container plugin-stage (min-width: 1104px) {
    .jelly-listing { flex: 0 0 var(--measure-form, 760px); padding-inline: 0; margin-inline-start: var(--mw-form-start, max(24px, 50% - 380px)); }
    .jelly-listing + .jelly-side { container: jelly-margin / inline-size; flex: 1; margin-inline-start: 20px; min-width: 0; }
    .jelly-listing + .jelly-side .jelly-rail { width: 100%; max-width: 356px; }
  }
  @container jelly-margin (max-width: 263px) { .jelly-rail { display: none; } }
  @container plugin-stage (max-width: 960px) {
    .jelly-page { --jelly-pad: 18px; --jelly-side: 292px; }
    .jelly-rail { padding-inline: 16px; }
    .jelly-ev { padding-inline: 2px; font-size: 11.5px; }
    .jelly-day { padding-inline: 2px; }
    .jelly-wh .jelly-long { display: none; }
    .jelly-wh .jelly-short { display: inline; }
  }
  @container plugin-stage (max-width: 803px) {
    .jelly-page { --jelly-side: 100%; }
    .jelly-body:not(:has(.jelly-listing)) { display: block; overflow: auto; }
    .jelly-left:not(.jelly-listing) .jelly-main { flex: none; max-height: 474px; }
    .jelly-side { margin-inline: var(--jelly-pad); }
    .jelly-listing + .jelly-side { display: none; }
    .jelly-rail { border-inline-start: 0; border-top: 1px solid var(--line); padding: 10px 0 24px; margin: 0; .jelly-row { min-height: 54px; } .jelly-row-open { padding-block: 7px; } }
    .jelly-rail h2 { margin-bottom: 4px; }
    .jelly-nav { min-height: 48px; }
    .jelly-month { grid-auto-rows: minmax(70px, 1fr); }
    .jelly-day { padding-block: 3px; line-height: 1; }
    .jelly-day .jelly-ev { margin-top: 1px; line-height: 18px; &:nth-child(3) { display: none; } }
    .jelly-day .jelly-more { display: block; position: absolute; top: 5px; right: 6px; margin: 0; }
    .jelly-day:has(.jelly-more) .jelly-day-note { right: auto; left: 32px; }
    .jelly-sub { min-height: 40px; border-top: none; }
    .jelly-form { padding-inline: var(--jelly-pad); }
    dialog.jelly-sheet[data-jelly-panel] { border: 0; inset-block-start: 0; height: 100%; }
  }
  @container plugin-stage (max-width: 639px) {
    .jelly-listing .mw-selection-bar:not([hidden]) { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
    .jelly-listing .mw-selection-bar__actions { grid-area: 2 / 1 / auto / -1; flex-wrap: wrap; }
    .jelly-batch-move {
      flex: 1 1 260px; flex-wrap: wrap; min-width: 0;
      > :is(.mw-input, .mw-date-wrap) { flex: 1 1 176px; min-width: 0; }
      .mw-input { min-width: 0; }
    }
    .jelly-head { min-height: 52px; gap: 5px; }
    .jelly-tabs { gap: 6px; .mw-toggle { font-size: 15px; } }
    .jelly-search { flex-basis: 138px; }
    .jelly-period { font-size: 18px; }
    .jelly-nav { gap: 2px; flex-wrap: wrap; }
    .jelly-month { grid-template-rows: 26px; grid-auto-rows: 50px; }
    .jelly-day, .jelly-wd { text-align: center; padding-inline: 0; }
    .jelly-day { padding-block: 4px; }
    .jelly-dn { font-size: 14px; height: 25px; min-width: 25px; }
    .jelly-day-entries { display: flex; justify-content: center; align-items: center; gap: 3px; min-height: 12px; }
    .jelly-month .jelly-day .jelly-day-entries .jelly-ev { display: block; width: 5px; height: 5px; margin: 0; padding: 0; border-radius: 50%; background: var(--category-mark); box-shadow: none; pointer-events: none; > *, &::before { display: none; } &[data-done] { background: var(--category-done); box-shadow: inset 0 0 0 1px var(--category-mark); } }
    .jelly-month .jelly-day .jelly-more { display: none; }
    .jelly-day-note { position: static; svg { width: 10px; height: 10px; } }
    .jelly-week { grid-template-columns: repeat(7, minmax(0, 1fr)); }
    .jelly-week > :not(button) { display: none; }
    .jelly-wh { flex-direction: column; height: 60px; gap: 4px; border: 0; border-radius: var(--r-row); }
    .jelly-wh[data-selected] { background: var(--nav-active); }
    .jelly-sub, .jelly-chips { gap: 3px; }
    .jelly-chip { padding-inline: 4px; font-size: 12px; }
    .jelly-nlist { padding-inline: var(--jelly-pad); }
    .jelly-editor { --jelly-edge: var(--jelly-pad); }
    .jelly-writing > h1, .jelly-writing .jelly-note-title { font-size: 24px; }
    .jelly-ebar { gap: 2px; }
    .jelly-rail .jelly-md-src { font-size: 16px; }
    .jelly-new { padding-inline: 8px; }
  }
  @container plugin-stage (max-width: 548px) {
    .jelly-page { --jelly-pad: 14px; }
    .jelly-head .jelly-tabs svg, .jelly-period svg, .jelly-head .jelly-search { display: none; }
    .jelly-head [data-jelly-act="find"] { display: inline-flex; }
    .jelly-head[data-searching] {
      .jelly-tabs, .jelly-grow, .jelly-new, [data-jelly-act="find"], [data-anchored-menu] { display: none; }
      .jelly-search { display: flex; flex: 1; }
      [data-jelly-act="end-find"] { display: inline-flex; }
    }
    .jelly-nav { padding-block: 4px; }
    .jelly-period { font-size: 16px; }
    .jelly-listing .mw-selection-bar__actions { order: 2; flex-basis: 100%; }
    .jelly-listing .mw-selection-bar__clear { margin-inline-start: auto; }
    .jelly-ag .jelly-cat { display: none; }
    .jelly-row-open { gap: 6px; }
    .jelly-ebar:has(.jelly-position) [data-jelly-act="note-back"] [data-slot="button-label"] { display: none; }
    .jelly-select, .jelly-remind { column-gap: 5px; }
    .jelly-form { padding-inline: 14px; }
    .jelly-cats, .jelly-cat-new { padding-inline: 16px; }
    dialog.mw-sheet.jelly-sheet { width: 100%; max-width: none; }
  }
  @container plugin-stage (max-width: 385px) {
    .jelly-page { --jelly-pad: 12px; }
    .jelly-head, .jelly-tabs { gap: 2px; }
    .jelly-head .jelly-new svg { display: none; }
    .jelly-nav { column-gap: 0; }
    .jelly-wd .jelly-long, .jelly-position { display: none; }
    .jelly-wd .jelly-short { display: inline; }
    .jelly-grid { grid-template-columns: auto minmax(0, 1fr) 88px; }
  }
`;
