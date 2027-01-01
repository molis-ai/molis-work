import { nextRecurrenceDates, recurrenceProblem } from "@molis-ai/molis-work-plugin-sdk/recurrence";
import { liveMarks } from "@molis-ai/molis-work-plugin-sdk/merge";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import {
  addLocalDays,
  CATEGORY_COLORS,
  CATEGORY_COLOR_IDS,
  dateArg,
  escapeHtml as esc,
  icon,
  localDate,
  renderAlert,
  renderButton,
  renderEmpty,
  renderMenu,
  renderMenuItem,
  recurrenceTimingText,
  renderNote,
  renderSelectionBar,
  renderSwitch,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { clockLabel, noteRest } from "../ui.js";
import {
  dateLabel,
  dayDate,
  monthLabel,
  relativeDay,
  repeatPreview,
  ruleChanged,
  shortDate,
  weekdayLabel,
  weekStart,
  type Draft,
  type JellyCategory,
  type JellyOccurrence,
  type JellyState,
  type NoteEditor,
} from "./util.js";

const TAB_KEY = { calendar: "jelly.tab.calendar", notes: "jelly.tab.notes" } as const;
const MODE_KEY = { month: "jelly.mode.month", week: "jelly.mode.week", list: "jelly.mode.list" } as const;
const KIND_KEY = { event: "jelly.kind.event", task: "jelly.kind.task" } as const;
const TONE_KEY = {
  blue: "jelly.tone.blue",
  orange: "jelly.tone.orange",
  green: "jelly.tone.green",
  pink: "jelly.tone.pink",
  cyan: "jelly.tone.cyan",
  yellow: "jelly.tone.yellow",
  purple: "jelly.tone.purple",
  red: "jelly.tone.red",
  aubergine: "jelly.tone.aubergine",
  loquat: "jelly.tone.loquat",
  blueberry: "jelly.tone.blueberry",
  dianthus: "jelly.tone.dianthus",
  olive: "jelly.tone.olive",
  bay: "jelly.tone.bay",
  pomegranate: "jelly.tone.pomegranate",
  glass: "jelly.tone.glass",
  apricot: "jelly.tone.apricot",
  sage: "jelly.tone.sage",
  lilac: "jelly.tone.lilac",
  cream: "jelly.tone.cream",
  clay: "jelly.tone.clay",
  rain: "jelly.tone.rain",
  hazel: "jelly.tone.hazel",
  grey: "jelly.tone.grey",
} as const;

const uiText = globalThis.t;
const button = (
  label: string,
  attrs: Record<string, string | boolean>,
  options: Partial<Parameters<typeof renderButton>[0]> = {},
): string => renderButton({ variant: "ghost", size: "sm", label, attrs, ...options });
const HEX = /^#[0-9a-f]{6}$/iu;

export function categoryOf(state: JellyState, id: string): JellyCategory | undefined {
  return state.categories.find((category) => category.id === id);
}
export const categoryName = (category: JellyCategory | undefined): string =>
  !category || category.id === "uncategorized" ? uiText.text("jelly.category.uncategorized") : category.name;
const colour = (state: JellyState, id: string): string => {
  const value = categoryOf(state, id)?.color ?? CATEGORY_COLORS.grey;
  return HEX.test(value) ? value : CATEGORY_COLORS.grey;
};
/** What the filters let through: the chosen categories (none chosen is all) and the search words. */
export const shown = (state: JellyState, entry: JellyOccurrence): boolean =>
  (!state.filter.size || state.filter.has(categoryOf(state, entry.category_id) ? entry.category_id : "uncategorized")) &&
  (!state.query || `${entry.title}\n${entry.notes}`.toLocaleLowerCase().includes(state.query.trim().toLocaleLowerCase()));
const onDay = (state: JellyState, day: string): JellyOccurrence[] =>
  state.occurrences.filter((entry) => entry.start_date <= day && entry.end_date >= day && shown(state, entry));
const timeOf = (entry: JellyOccurrence): string =>
  entry.start_time === null ? uiText.text("jelly.item.all-day") : `${clockLabel(entry.start_time)}–${clockLabel(entry.end_time)}`;

/** The period on screen: a month is the whole weeks that hold it, a week is the seven days of the language's week, the list is the next fortnight. */
export function period(state: JellyState): { start: string; end: string } {
  if (state.mode === "week") {
    const start = weekStart(state.anchor);
    return { start, end: addLocalDays(start, 6) };
  }
  if (state.mode === "list") return { start: state.anchor, end: addLocalDays(state.anchor, 13) };
  const first = `${state.anchor.slice(0, 7)}-01`, next = dayDate(first);
  next.setMonth(next.getMonth() + 1);
  return { start: weekStart(first), end: addLocalDays(weekStart(addLocalDays(localDate(next), -1)), 6) };
}
const covers = (state: JellyState, day: string): boolean => state.loaded !== null && state.loaded.start <= day && state.loaded.end >= day;
const slot = (name: string): string => `<div class="jelly-part" data-jelly-part="${name}"></div>`;
const dayHeading = (day: string, tag: "h2" | "h3"): string => {
  const near = relativeDay(day);
  return `<${tag}>${esc(shortDate(day))}<small>${esc(weekdayLabel(day))}${near ? ` · ${esc(near)}` : ""}</small></${tag}>`;
};
const more = (id: string, items: string): string => {
  const label = uiText.text("common.presentation.more");
  return button(label, { id: `${id}-button`, title: label, "data-anchored-menu": true, popovertarget: id, "aria-controls": id, "aria-haspopup": "menu", "aria-expanded": "false" }, { icon: "more", iconOnly: true })
    + renderMenu({ items, labelledBy: `${id}-button`, className: "mw-anchored-menu", attrs: { id, popover: "auto" } });
};
const searchInput = (attr: string, placeholder: string, className = ""): string =>
  `<label class="mw-input-group${className ? ` ${className}` : ""}">${icon("search")}<input class="mw-input" type="search" ${attr} placeholder="${placeholder}" aria-label="${placeholder}"></label>`;
const categoryChips = (state: JellyState, attr: string, pressed: (id: string) => boolean, groupAttrs = ""): string =>
  `<div class="jelly-chips"${groupAttrs}>${state.categories.map(category =>
    `<button type="button" class="jelly-chip mw-category" style="--category:${colour(state, category.id)}" aria-pressed="${pressed(category.id)}" ${attr}="${esc(category.id)}"><i class="jelly-dot"></i>${esc(categoryName(category))}</button>`,
  ).join("")}</div>`;
const conflictAlert = (title: string, action: string): string => renderAlert({
  tone: "warning", state: "conflict", title, body: uiText.text("jelly.conflict.body"), role: "alert",
  actions: [{ label: uiText.text("jelly.conflict.show-latest"), variant: "secondary", attrs: { "data-jelly-act": action } }],
});

/** What never changes: the bar with the platform's 「帮助」 in it, the body, and the two side sheets. */
export function renderShell(): string {
  return `<header class="jelly-head">${slot("head")}</header>
  <p class="jelly-notice" role="status" data-jelly-notice hidden></p>
  ${slot("body")}
  <dialog class="mw-sheet jelly-sheet" data-jelly-panel aria-labelledby="jelly-panel-title">${slot("panel")}</dialog>
  <dialog class="mw-sheet jelly-sheet" data-jelly-categories aria-labelledby="jelly-categories-title"><div class="jelly-panel">
    <header><h2 id="jelly-categories-title">${uiText("jelly.category.manage")}</h2>${button(uiText.text("jelly.action.close"), { "data-jelly-act": "close-categories" }, { icon: "x", iconOnly: true })}</header>
    ${slot("categories")}
    <form class="jelly-cat-new" data-jelly-category-new><input class="mw-input jelly-grow" name="name" required placeholder="${uiText("jelly.category.new-placeholder")}" aria-label="${uiText("jelly.category.new")}">${renderButton({ variant: "secondary", size: "sm", type: "submit", icon: "plus", label: uiText.text("jelly.category.new") })}</form>
  </div></dialog>
  <dialog class="mw-dialog jelly-ask" data-jelly-ask aria-labelledby="jelly-choice-title"><form method="dialog" data-jelly-part="ask"></form></dialog>
  <dialog class="mw-dialog jelly-ask" data-jelly-confirm aria-labelledby="jelly-ask-text"><form method="dialog">
    <p id="jelly-ask-text">${uiText("jelly.item.discard-question")}</p>
    <div class="jelly-ask-actions">${button(uiText.text("jelly.item.keep-writing"), { value: "cancel" }, { type: "submit" })}${button(uiText.text("jelly.item.discard"), { value: "ok", "data-confirm-ok": true }, { type: "submit", variant: "danger" })}</div>
  </form></dialog>`;
}

export function renderHead(state: JellyState): string {
  const tabs = `<div class="mw-toggle-group jelly-tabs" data-view-switch data-slot="toggle-group" role="tablist" aria-label="${uiText("jelly.page.label")}">${(
    [["calendar", "calendar"], ["notes", "note"]] as const
  ).map(([id, glyph]) =>
    `<button type="button" role="tab" class="mw-toggle${state.tab === id ? " is-current" : ""}" aria-selected="${state.tab === id}" data-jelly-tab="${id}">${icon(glyph)}<span>${uiText(TAB_KEY[id])}</span></button>`,
  ).join("")}</div>`;
  const cal = state.tab === "calendar";
  const find = uiText.text(cal ? "jelly.search.placeholder" : "jelly.notes.search");
  const items = cal
    ? renderMenuItem({ label: uiText.text("jelly.rail.expand"), iconName: "note", attrs: { "data-jelly-act": "expand" } })
      + renderMenuItem({ label: uiText.text("jelly.category.manage"), iconName: "tag", attrs: { "data-jelly-act": "categories" } })
    : renderMenuItem({ label: uiText.text("jelly.note.dated"), iconName: "calendar", attrs: { "data-jelly-act": "dated" } });
  const help = renderMenuItem({ label: uiText.text("common.help.title"), iconName: "question",
    attrs: { "data-mw-help-trigger": true, "data-help-topic": "page", "aria-controls": "mw-help-region" } });
  return tabs + `<span class="jelly-grow"></span>`
    + searchInput(cal ? "data-jelly-search" : "data-jelly-note-search", esc(find), "jelly-search")
    + button(find, { "data-jelly-act": "find" }, { icon: "search", iconOnly: true })
    + button(uiText.text("jelly.action.close"), { "data-jelly-act": "end-find" }, { icon: "x", iconOnly: true })
    + button(uiText.text(cal ? "jelly.item.new" : "jelly.note.new"), { "data-jelly-act": cal ? "new" : "new-note" }, { variant: "primary", icon: "plus", className: "jelly-new" })
    + more("jelly-page-menu", items + help);
}

export function renderPeriod(state: JellyState): string {
  const { start, end } = period(state);
  const title = state.mode === "month" ? monthLabel(state.anchor) : uiText.text("jelly.list.title", {
    start: dateArg(start, "date"), end: dateArg(end, "date"),
  });
  const modes = `<span class="mw-toggle-group jelly-modes" data-view-switch data-slot="toggle-group" role="group" aria-label="${uiText("jelly.mode.label")}">${(
    ["month", "week", "list"] as const
  ).map(mode => `<button type="button" class="mw-toggle" aria-pressed="${state.mode === mode}" data-jelly-mode="${mode}">${uiText(MODE_KEY[mode])}</button>`).join("")}</span>`;
  return `<div class="jelly-nav">
    <h1 id="jelly-period" class="jelly-period" data-jelly-period><button type="button" data-anchored-menu popovertarget="jelly-jump" aria-haspopup="dialog" aria-label="${uiText("jelly.nav.jump")} · ${esc(title)}">${esc(title)}${icon("chevron-down")}</button></h1>
    <div id="jelly-jump" class="mw-menu mw-anchored-menu jelly-jump" role="dialog" popover="auto"><label>${uiText("jelly.nav.jump")}<input class="mw-input" type="date" data-mw-date data-jelly-jump required value="${state.selected}"></label></div>
    ${button(uiText.text("jelly.nav.previous"), { "data-jelly-step": "-1" }, { icon: "chevron-left", iconOnly: true })}
    ${button(uiText.text("jelly.nav.next"), { "data-jelly-step": "1" }, { icon: "chevron-right", iconOnly: true })}
    ${button(uiText.text("jelly.nav.today"), { "data-jelly-act": "today" }, { variant: "secondary" })}
    ${modes}</div>`;
}

export function renderFilters(state: JellyState): string {
  if (state.categories.length < 2) return "";
  const all = `<button type="button" class="jelly-chip" data-jelly-filter="" aria-pressed="${!state.filter.size}">${uiText("jelly.category.all")}</button>`;
  return `<div class="jelly-sub" role="group" aria-label="${uiText("jelly.category.filter")}" data-jelly-category-filters>${all}${categoryChips(state, "data-jelly-filter", id => state.filter.has(id))}</div>`;
}

/** One occurrence opens here; a one-off entry is also a record of its own, which the workbench can open behind in a tab. */
const opens = (entry: JellyOccurrence): string =>
  `data-jelly-open="${esc(entry.id)}"${entry.series_id ? "" : ` data-jelly-id="${esc(entry.id)}" data-frame-asset-title="${esc(entry.title)}"`}`;
const chip = (state: JellyState, entry: JellyOccurrence): string => {
  const done = entry.completed_at !== null;
  const hint = `${entry.title} · ${timeOf(entry)} · ${categoryName(categoryOf(state, entry.category_id))}`;
  return `<button type="button" class="jelly-ev mw-category" style="--category:${colour(state, entry.category_id)}" ${entry.start_time === null ? "data-all-day" : ""} ${done ? "data-done" : ""} ${opens(entry)} title="${esc(hint)}"><span class="jelly-cut">${esc(entry.title)}</span>${entry.start_time === null ? "" : `<time>${clockLabel(entry.start_time)}</time>`}</button>`;
};
function completion(entry: JellyOccurrence, list = false): string {
  if (entry.kind !== "task") return "";
  const done = entry.completed_at !== null;
  return `<button type="button" class="jelly-check" ${list ? 'tabindex="-1"' : ""} role="checkbox" aria-checked="${done}" aria-label="${uiText(done ? "jelly.item.reopen-named" : "jelly.item.complete-named", { title: entry.title })}" data-jelly-toggle="${esc(entry.id)}">${done ? icon("check") : ""}</button>`;
}
export const renderRow = (state: JellyState, entry: JellyOccurrence): string => {
  const desc = entry.notes.trim() || categoryName(categoryOf(state, entry.category_id));
  const time = entry.start_time === null ? uiText("jelly.item.all-day")
    : `${clockLabel(entry.start_time)}<small>${clockLabel(entry.end_time)}</small>`;
  return `<div class="jelly-row mw-category" style="--category:${colour(state, entry.category_id)}" ${entry.completed_at !== null ? "data-done" : ""}>
    <button type="button" class="jelly-row-open" ${opens(entry)}><time>${time}</time>
      <span class="jelly-summary"><b>${esc(entry.title)}</b><small>${entry.series_id ? `<span title="${uiText("jelly.item.repeats")}">${icon("refresh")}</span>` : ""}<span class="jelly-cut" title="${esc(desc)}">${esc(desc)}</span></small></span>
    </button>${completion(entry)}</div>`;
};
/** The same entry in the list, where several can be picked: the row is the option, its circle still ticks it off. */
const renderListRow = (state: JellyState, entry: JellyOccurrence): string => {
  const done = entry.completed_at !== null, category = categoryOf(state, entry.category_id);
  const mark = completion(entry, true);
  const named = category && category.id !== "uncategorized"
    ? `<small class="jelly-cat mw-category" title="${esc(categoryName(category))}" style="--category:${colour(state, category.id)}"><i class="jelly-dot"></i><span>${esc(categoryName(category))}</span></small>` : "";
  return `<div class="jelly-row" role="option" aria-selected="false" tabindex="-1" data-jelly-row="${esc(entry.id)}" ${done ? "data-done" : ""}${entry.series_id ? "" : ` data-jelly-id="${esc(entry.id)}" data-frame-asset-title="${esc(entry.title)}"`}><input type="checkbox" class="jelly-pick" tabindex="-1" data-jelly-pick aria-label="${uiText("jelly.batch.pick", { title: entry.title })}"><span class="jelly-row-open"><time>${esc(timeOf(entry))}</time><span class="jelly-cut">${esc(entry.title)}</span>${entry.series_id ? `<small title="${uiText("jelly.item.repeats")}">${icon("refresh")}</small>` : ""}${named}</span>${mark}</div>`;
};
/** A weekday, said in full and drawn short where the column is narrow. */
const weekdayHead = (day: string): string =>
  `<span class="jelly-long">${esc(weekdayLabel(day))}</span><span class="jelly-short" aria-hidden="true">${esc(weekdayLabel(day, true))}</span>`;

function month(state: JellyState, noteDays: ReadonlySet<string>): string {
  const { start, end } = period(state), today = localDate(), inMonth = state.anchor.slice(0, 7);
  const heads = Array.from({ length: 7 }, (_, index) =>
    `<div class="jelly-wd" role="columnheader" aria-label="${esc(weekdayLabel(addLocalDays(start, index)))}">${weekdayHead(addLocalDays(start, index))}</div>`).join("");
  const cell = (day: string): string => {
    const list = onDay(state, day), on = day === state.selected;
    return `<div class="jelly-day" role="gridcell" tabindex="${on ? 0 : -1}" aria-selected="${on}" aria-label="${esc(dateLabel(day))}" ${day.slice(0, 7) !== inMonth ? "data-out" : ""} ${day === today ? 'data-today aria-current="date"' : ""} ${on ? "data-selected" : ""} data-jelly-day="${day}">
      <span class="jelly-dn">${dayDate(day).getDate()}</span>
      <div class="jelly-day-entries">${list.slice(0, 3).map((entry) => chip(state, entry)).join("")}
        ${noteDays.has(day) ? `<span class="jelly-day-note" title="${uiText("jelly.rail.has-note")}">${icon("note")}</span>` : ""}
      </div>${list.length > 2 ? `<span class="jelly-more" ${list.length === 3 ? "data-third" : ""}>${uiText("jelly.month.more", { count: list.length - 2 })}</span>` : ""}</div>`;
  };
  let rows = "";
  for (let from = start; from <= end; from = addLocalDays(from, 7))
    rows += `<div class="jelly-week-row" role="row">${Array.from({ length: 7 }, (_, index) => cell(addLocalDays(from, index))).join("")}</div>`;
  return `<div class="jelly-month" role="grid" aria-label="${esc(monthLabel(state.anchor))}"><div class="jelly-week-row" role="row">${heads}</div>${rows}</div>`;
}
/** Lay out intersecting time blocks side by side. Each cluster reclaims the full day column. */
function weekBlocks(slots: { entry: JellyOccurrence; from: number; until: number }[], top: (minute: number) => number) {
  let ends: number[] = [], bottom = 0;
  return slots.sort((a, b) => a.from - b.from || b.until - a.until).map(({ entry, from, until }) => {
    const y = Math.min(top(from), top(1440) - 22);
    const height = Math.min(top(1440) - y, Math.max(22, top(until) - y - 2));
    if (y >= bottom) ends = [];
    const free = ends.findIndex(end => end <= y);
    const column = free < 0 ? ends.length : free;
    ends[column] = y + height;
    bottom = Math.max(bottom, y + height);
    return { entry, y, height, column, cluster: ends };
  });
}

function week(state: JellyState): string {
  const { start } = period(state), today = localDate(), days = Array.from({ length: 7 }, (_, index) => addLocalDays(start, index));
  // Split timed entries at midnight. Both the ruler and the columns use these visible intervals.
  const slots = days.map(day => onDay(state, day).flatMap(entry => {
    if (entry.start_time === null || entry.end_time === null) return [];
    const from = day === entry.start_date ? entry.start_time : 0, until = day === entry.end_date ? entry.end_time : 1440;
    return until > from ? [{ entry, from, until }] : [];
  }));
  const first = slots.reduce((hour, column) => column.reduce((earliest, item) => Math.min(earliest, Math.floor(item.from / 60)), hour), 8);
  const hour = 52, top = (minute: number) => (minute / 60 - first) * hour;
  const heads = `<div class="jelly-wh"></div>${days.map((day) => `<button type="button" class="jelly-wh" ${day === today ? "data-today" : ""} ${day === state.selected ? "data-selected" : ""} data-jelly-day="${day}" aria-label="${esc(dateLabel(day))}">${weekdayHead(day)}<b>${dayDate(day).getDate()}</b></button>`).join("")}`;
  const allDay = `<div class="jelly-allday-label">${uiText("jelly.item.all-day")}</div>${days.map((day) =>
    `<div class="jelly-allday" data-jelly-day="${day}">${onDay(state, day).filter((entry) => entry.start_time === null).map((entry) => chip(state, entry)).join("")}</div>`).join("")}`;
  const ruler = `<div class="jelly-ruler">${Array.from({ length: 24 - first }, (_, index) => `<span style="top:${index * hour}px">${String(first + index).padStart(2, "0")}:00</span>`).join("")}</div>`;
  const columns = days.map((day, index) => `<div class="jelly-col" data-jelly-day="${day}" ${day === state.selected ? "data-selected" : ""}>${weekBlocks(slots[index]!, top).map(({ entry, y, height, column, cluster }) => {
    const width = 100 / cluster.length;
    return `<div class="jelly-slot" style="top:${y}px;height:${height}px;left:${column * width}%;width:${width}%">${chip(state, entry)}</div>`;
  }).join("")}</div>`).join("");
  return `<div class="jelly-week" style="--jelly-hours:${24 - first}">${heads}${allDay}${ruler}${columns}</div>`;
}
function list(state: JellyState): string {
  const { start, end } = period(state), sections: string[] = [];
  for (let day = start; day <= end; day = addLocalDays(day, 1)) {
    const entries = onDay(state, day).filter(entry => entry.start_date === day || day === start);
    if (entries.length) sections.push(`<section class="jelly-ag" ${state.selected === day ? "data-selected" : ""} role="group" aria-label="${esc(dateLabel(day))}">${dayHeading(day, "h3")}${entries.map((entry) => renderListRow(state, entry)).join("")}</section>`);
  }
  if (sections.length) return `<div class="jelly-agenda">${sections.join("")}</div>`;
  const narrowed = state.query.trim() || state.filter.size;
  return `<p class="jelly-muted jelly-pad">${!covers(state, start) ? "" : narrowed ? uiText("jelly.list.no-match") : uiText("jelly.list.empty")}</p>`;
}

/**
 * What another writer changed that the person had not seen when their save merged it in (roadmap item 75): its title when
 * both changed the title differently, and each run of its lines kept right after the person's, while those lines still stand.
 */
export function noteMarks(editor: NoteEditor): string {
  const note = editor.note;
  if (!note) return "";
  const lines = [
    ...(note.other_title ? [uiText.text("jelly.note.other-title", { title: note.other_title })] : []),
    ...liveMarks(editor.body, note.body_marks).map((mark) => uiText.text("jelly.note.other-edit", { line: mark.start + 1, text: mark.text.trim() })),
  ];
  return lines.map((text) => renderNote({ text, className: "jelly-other-edit" })).join("");
}

/** A note's text or its reading view. The text, the save line and another writer's marks are filled in place, so typing is never redrawn. */
function noteBox(editor: NoteEditor, label: string, read: boolean): string {
  const conflict = editor.conflict ? conflictAlert(uiText.text("jelly.conflict.note-title"), "reload-note") : "";
  const body = read && editor.note
    ? `<div class="jelly-md">${renderRichText(editor.body, { as_written: true })}</div>`
    : `<textarea class="mw-textarea jelly-md-src" spellcheck="false" data-fit data-draft-kept data-jelly-note-body aria-label="${label}" placeholder="${uiText("jelly.note.placeholder")}"></textarea>`;
  return `${conflict}<div class="jelly-note-marks" data-jelly-note-marks></div>${body}`;
}
const NOTE_STATUS = `<span role="status" data-jelly-note-status></span>`;

/** The chosen day's entries; the day with nothing in a calendar with nothing says how to begin. */
export function renderDay(state: JellyState): string {
  const day = state.selected, entries = onDay(state, day);
  const narrowed = state.query.trim() || state.filter.size;
  const nothing = !covers(state, day) ? "" : !state.occurrences.length && !narrowed
    ? `<p class="jelly-muted" data-jelly-empty-hint>${uiText("jelly.empty.hint")}</p>` : `<p class="jelly-muted">${uiText(narrowed ? "jelly.rail.no-match" : "jelly.rail.nothing")}</p>`;
  return `${dayHeading(day, "h2")}${entries.length ? entries.map((entry) => renderRow(state, entry)).join("") : nothing}`;
}
export const renderDayNote = (state: JellyState): string =>
  `<div class="jelly-sec">${button(uiText.text("jelly.rail.note"), { "data-jelly-act": "expand" }, { icon: "note", variant: "link" })}<span class="jelly-grow"></span>${NOTE_STATUS}${button(uiText.text("jelly.rail.expand"), { "data-jelly-act": "expand" }, { icon: "maximize", iconOnly: true })}</div>${noteBox(state.dayNote, uiText("jelly.rail.note"), false)}`;
const loadFailed = (): string => `<div class="jelly-center"><div class="mw-empty mw-empty--error" role="alert"><span class="mw-empty__mark">${icon("circle-alert")}</span><strong>${uiText("jelly.load.failed-title")}</strong><p data-jelly-load-error></p></div></div>`;
/** Days that could not be read are not days with nothing on: the failure stands in their place, and the rest of the page stays. */
export const renderMain = (state: JellyState, noteDays: ReadonlySet<string>): string => state.load === "failed" ? loadFailed() :
  state.mode === "week" ? week(state) : state.mode === "list" ? list(state) : month(state, noteDays);

const noteOpen = (state: JellyState): boolean => Boolean(state.note.note || state.note.dirty || state.note.open);
/** The tab's own frame; what it holds is drawn into it part by part. */
export function renderBody(state: JellyState): string {
  if (state.tab === "calendar") {
    if (state.load === "failed" && !state.loaded) return loadFailed();
    const listing = state.mode === "list";
    const bar = listing ? renderSelectionBar({ count: "", label: uiText.text("jelly.batch.label"), clearLabel: uiText.text("jelly.batch.clear"), hidden: true, attrs: { "data-jelly-bar": true },
      actions: button(uiText.text("jelly.batch.complete"), { "data-jelly-batch": "complete" }, { icon: "check" })
        + button(uiText.text("jelly.batch.delete"), { "data-jelly-batch": "delete" }, { icon: "trash" })
        + `<label class="jelly-batch-move">${uiText("jelly.batch.move")}<input class="mw-input mw-input--sm" type="date" data-mw-date data-jelly-batch-move></label>` }) : "";
    const tools = listing ? `<div class="jelly-list-tools">${button(uiText.text("jelly.batch.start"), { "data-jelly-act": "pick", "aria-pressed": "false" }, { icon: "list", variant: "link" })}</div>` : "";
    return `<div class="jelly-body"><div class="jelly-left${listing ? " jelly-listing" : ""}">
      ${slot("period")}${tools}${bar}
      <div class="jelly-main"${listing ? ` role="listbox" aria-multiselectable="true" aria-labelledby="jelly-period" data-jelly-list` : ""}>${slot("main")}</div>
      ${slot("filters")}</div><div class="jelly-side"><aside class="jelly-rail" aria-label="${uiText("jelly.rail.label")}">
      <section>${slot("day")}
        <div class="jelly-quick">${icon("plus", "jelly-quick-mark")}<input class="mw-input mw-input--sm" data-jelly-quick placeholder="${uiText("jelly.rail.quick")}" aria-label="${uiText("jelly.rail.quick")}">${button(uiText.text("jelly.rail.apply"), { "data-jelly-act": "quick" }, { icon: "plus", iconOnly: true })}</div></section>
      <section data-jelly-day-note>${slot("day-note")}</section></aside></div></div>`;
  }
  if (!state.notes.length && state.notesCursor === null && !state.noteQuery && !noteOpen(state))
    return state.notesRead ? `<div class="jelly-center">${renderEmpty({
      icon: "note", title: uiText.text("jelly.notes.empty-title"), body: uiText.text("jelly.notes.empty-text"),
      action: renderButton({ variant: "primary", size: "sm", icon: "plus", label: uiText.text("jelly.note.new"), attrs: { "data-jelly-act": "new-note" } }),
    })}</div>` : "";
  return `<div class="jelly-notes"><nav class="jelly-nlist" aria-label="${uiText("jelly.tab.notes")}">
    <h1>${uiText("jelly.note.all")}</h1>
    ${slot("rows")}</nav><section class="jelly-editor" data-jelly-notes-editor>${slot("note")}</section></div>`;
}

export function renderNoteRows(state: JellyState): string {
  const current = state.note.note?.id ?? "";
  const rows = state.notes.map((note) => {
    const about = noteRest(note);
    const updated = uiText("common.generated.formatted", { value: dateArg(note.updated_at, "time") });
    return `<button type="button" class="jelly-nrow" aria-current="${note.id === current}" data-jelly-note="${esc(note.id)}" data-jelly-id="${esc(note.id)}" data-frame-asset-title="${esc(note.name)}"><b class="jelly-cut">${esc(note.name || uiText.text("jelly.note.untitled"))}</b><time>${updated}</time><span class="jelly-cut">${esc(about)}</span><small>${note.day ? esc(shortDate(note.day)) : uiText("jelly.note.undated")}</small></button>`;
  }).join("");
  return `${rows || (state.notesRead && state.notesCursor === null ? `<p class="jelly-muted jelly-pad">${uiText("jelly.notes.no-match")}</p>` : "")}
    ${state.notesCursor !== null ? button(uiText.text("jelly.notes.more"), { "data-jelly-act": "more-notes" }) : ""}`;
}

export function renderNoteEditor(state: JellyState): string {
  if (!noteOpen(state)) return "";
  const order = state.noteOrder ?? [], index = order.indexOf(state.note.note?.id ?? "");
  const pager = !state.fromDay && order.length > 1 && index >= 0
    ? button(uiText.text("jelly.note.previous"), { "data-jelly-note-step": "-1", disabled: index === 0 }, { icon: "chevron-up", iconOnly: true })
      + `<span class="jelly-position">${index + 1} / ${order.length}</span>`
      + button(uiText.text("jelly.note.next"), { "data-jelly-note-step": "1", disabled: index === order.length - 1 }, { icon: "chevron-down", iconOnly: true }) : "";
  const back = state.fromDay ? shortDate(state.fromDay.day) : uiText.text("jelly.note.list");
  const title = state.noteRead
    ? `<h1>${esc(state.note.title ?? state.note.note?.title ?? "") || uiText("jelly.note.untitled")}</h1>`
    : `<textarea rows="1" class="mw-textarea jelly-note-title" aria-label="${uiText("jelly.note.title")}" placeholder="${uiText("jelly.field.title")}" data-fit data-draft-kept data-jelly-note-title></textarea>`;
  const menu = renderMenuItem({ label: uiText.text("jelly.note.date-link"), iconName: "calendar", attrs: { "data-jelly-act": "goto-day", hidden: true } })
    + renderMenuItem({ label: uiText.text("jelly.note.delete"), iconName: "trash", attrs: { "data-jelly-act": "delete-note", hidden: true } });
  return `<div class="jelly-ebar">${button(back, { "data-jelly-act": "note-back", title: uiText.text("jelly.detail.back") }, { icon: "chevron-left", variant: "link" })}${pager}
      <span class="jelly-grow"></span>
      <span class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="${uiText("jelly.note.mode")}" data-view-switch><button type="button" class="mw-toggle" aria-pressed="${!state.noteRead}" data-jelly-note-mode="write">${uiText("jelly.note.write")}</button><button type="button" class="mw-toggle" aria-pressed="${state.noteRead}" data-jelly-note-mode="read">${uiText("jelly.note.read")}</button></span>
      ${more("jelly-note-menu", menu)}
    </div><div class="jelly-writing" data-jelly-scroll>${title}
      <div class="jelly-meta"><button type="button" class="jelly-note-day" data-anchored-menu popovertarget="jelly-date" aria-haspopup="dialog">${icon("calendar")}<span data-jelly-date-label></span>${icon("chevron-down")}</button>
      <div id="jelly-date" popover="auto" class="mw-menu mw-anchored-menu jelly-jump" role="dialog"><label>${uiText("jelly.note.pin-day")}<input class="mw-input mw-input--sm" type="date" data-mw-date data-jelly-note-day></label></div>${NOTE_STATUS}</div>
      ${noteBox(state.note, uiText("jelly.note.body"), state.noteRead)}</div>`;
}

/** The entry's repeat in a line: "Every other Friday, until June 30, 2027". */
const ruleText = (draft: Draft): string => {
  if (!draft.rule) return uiText.text("jelly.field.no-repeat");
  const preview = ruleChanged(draft) ? repeatPreview(draft, draft.rule) : undefined;
  const rule = preview?.rule ?? draft.rule;
  const start = preview?.start ?? draft.series?.start_date ?? draft.start_date;
  const label = recurrenceTimingText({ rule });
  if (rule.count === undefined || recurrenceProblem(rule, start)) return label;
  const last = nextRecurrenceDates(rule, start, start, rule.count).at(-1);
  return last ? uiText.text("jelly.repeat.last", { rule: label, day: dateArg(last.date, "date") }) : label;
};

/** The repeat editor in the form's place, in the same sheet: the platform's shared editor fills the box. */
const renderRepeat = (draft: Draft): string => `<div class="jelly-panel">
    <header>${button(uiText.text("jelly.repeat.back"), { "data-jelly-act": "repeat-back" }, { icon: "chevron-left", iconOnly: true })}<h2 id="jelly-panel-title">${uiText("jelly.field.repeat")}</h2></header>
    <div class="jelly-form" data-jelly-scroll><div data-jelly-recurrence></div></div>
    <footer>${draft.rule ? button(uiText.text("jelly.repeat.stop"), { "data-jelly-act": "repeat-stop" }) : ""}<span class="jelly-grow"></span>${button(uiText.text("jelly.repeat.done"), { "data-jelly-act": "repeat-done" }, { variant: "primary" })}</footer>
  </div>`;

/** One question with its answers, each one press or its number: which occurrences a change is for. */
export const renderAsk = (ask: { title: string; note: string; options: readonly { label: string; hint?: string }[] }): string => `<h2 id="jelly-choice-title">${esc(ask.title)}</h2><p>${esc(ask.note)}</p>
  <div class="jelly-choices">${ask.options.map((option, index) => `<button type="submit" class="jelly-choice" value="${index}"${index ? "" : " autofocus"}><span>${esc(option.label)}${option.hint ? `<small>${esc(option.hint)}</small>` : ""}</span><kbd class="mw-kbd">${index + 1}</kbd></button>`).join("")}</div>`;

export function renderPanel(state: JellyState, draft: Draft): string {
  if (draft.editingRepeat) return renderRepeat(draft);
  const existing = draft.occurrence;
  const conflict = draft.conflict ? conflictAlert(uiText.text("jelly.conflict.item-title", { title: draft.title || existing?.title || "" }), "reload-item") : "";
  const done = existing?.completed_at != null;
  // HTML drops the first LF inside a textarea. Supply one before the notes to preserve a leading blank line.
  return `<div class="jelly-panel">
    <header><h2 id="jelly-panel-title" aria-label="${uiText(existing ? "jelly.item.edit" : "jelly.item.new")}">${button(dateLabel(draft.occurrence?.start_date ?? state.selected), { "data-jelly-act": "close" }, { icon: "chevron-left", variant: "link" })}</h2>${button(uiText.text("jelly.action.close"), { "data-jelly-act": "close" }, { icon: "x", iconOnly: true })}</header>
    <form class="jelly-form" id="jelly-item-form" data-jelly-form data-jelly-scroll novalidate>
      ${conflict}
      <input class="mw-input jelly-title-in" name="title" value="${esc(draft.title)}" required placeholder="${uiText(draft.kind === "task" ? "jelly.field.task-title" : "jelly.field.title-placeholder")}" aria-label="${uiText("jelly.field.title")}">
      <div class="jelly-kind-line"><span class="mw-toggle-group jelly-kinds" data-view-switch data-slot="toggle-group" role="group" aria-label="${uiText("jelly.field.kind")}">${(["event", "task"] as const).map((kind) => `<button type="button" class="mw-toggle" aria-pressed="${draft.kind === kind}" data-jelly-kind="${kind}">${uiText(KIND_KEY[kind])}</button>`).join("")}</span>
      <label class="jelly-line">${renderSwitch({ name: "all_day", checked: draft.allDay, attrs: { "data-jelly-all-day": true } })}${uiText("jelly.item.all-day")}</label></div>
      <div class="jelly-grid">
        <span>${uiText("jelly.field.start")}</span><input class="mw-input" type="date" data-mw-date name="start_date" aria-label="${uiText("jelly.field.start-date")}" value="${esc(draft.start_date)}" required>
        ${draft.allDay ? "" : `<input class="mw-input" type="time" data-mw-time name="start_time" aria-label="${uiText("jelly.field.start-time")}" value="${esc(draft.start_time)}" required>`}
        <span>${uiText("jelly.field.end")}</span><input class="mw-input" type="date" data-mw-date name="end_date" aria-label="${uiText("jelly.field.end-date")}" value="${esc(draft.end_date)}" required>
        ${draft.allDay ? "" : `<input class="mw-input" type="time" data-mw-time name="end_time" aria-label="${uiText("jelly.field.end-time")}" value="${esc(draft.end_time)}" required>`}
      </div>
      <button type="button" class="jelly-line jelly-repeat" data-jelly-act="repeat">${icon("refresh")}<span>${uiText("jelly.field.repeat")}</span><span class="jelly-rule"${draft.rule ? "" : " data-none"}>${esc(ruleText(draft))}</span>${icon("chevron-right")}</button>
      <label class="jelly-field jelly-remind">${icon("clock")}<span>${uiText("jelly.field.reminder")}</span><input class="mw-input" type="number" name="reminder_minutes" min="0" max="10080" step="1" value="${esc(draft.reminder_minutes)}" placeholder="${uiText("jelly.field.no-reminder")}"></label>
      <label class="jelly-field jelly-select">${icon("tag")}<span>${uiText("jelly.field.category")}</span><select class="mw-select" name="category_id" aria-label="${uiText("jelly.field.category")}">${state.categories.map(c => `<option value="${esc(c.id)}"${c.id === draft.category_id ? " selected" : ""}>${esc(categoryName(c))}</option>`).join("")}</select></label>
      <label class="jelly-field"><span>${uiText("jelly.field.notes")}</span><textarea class="mw-textarea" name="notes" rows="3" data-fit placeholder="${uiText("jelly.field.notes-placeholder")}">\n${esc(draft.notes)}</textarea></label>
    </form>
    <p class="jelly-form-error" role="alert" hidden></p>
    <footer>${existing ? button(uiText.text("jelly.item.delete"), { "data-jelly-act": "delete-item", title: uiText.text("jelly.item.delete") }, { icon: "trash", variant: "link", iconOnly: draft.kind === "task" }) : ""}${existing?.kind === "task" && draft.kind === "task" ? button(done ? uiText.text("jelly.item.reopen") : uiText.text("jelly.item.complete"), { "data-jelly-act": "complete-item" }, { icon: "check", variant: "link" }) : ""}<span class="jelly-form-actions">
      ${button(uiText.text("jelly.action.cancel"), { "data-jelly-act": "cancel" }, { variant: "secondary" })}${button(uiText.text("jelly.action.save"), { "data-jelly-save": true, form: "jelly-item-form" }, { variant: "primary", type: "submit" })}</span></footer>
  </div>`;
}

export function renderCategories(state: JellyState): string {
  const rows = state.categories.map((category) => {
    const fixed = category.id === "uncategorized";
    const swatches = CATEGORY_COLOR_IDS.map(tone => {
      const name = uiText(TONE_KEY[tone]);
      const current = category.color.toUpperCase() === CATEGORY_COLORS[tone];
      return `<button type="button" class="mw-color-dot" style="--category:var(--garden-${tone})" aria-pressed="${current}" aria-label="${name}" title="${name}" data-jelly-colour="${tone}" data-jelly-category="${esc(category.id)}"></button>`;
    }).join("");
    const label = uiText("jelly.category.color", { name: categoryName(category) });
    return `<li class="jelly-cat-row" data-jelly-category-row="${esc(category.id)}">
      <details name="jelly-colors" data-jelly-palette="${esc(category.id)}">
        <summary class="mw-category" style="--category:${colour(state, category.id)}" title="${label}" aria-label="${label}"><i class="jelly-dot"></i>${icon("chevron-down")}</summary>
        <div class="mw-color-grid" role="group" aria-label="${label}">${swatches}</div>
      </details>
      ${fixed ? `<span class="jelly-grow">${esc(categoryName(category))}</span>` : `<input class="mw-input jelly-grow" value="${esc(category.name)}" data-jelly-category-name="${esc(category.id)}" aria-label="${uiText("jelly.category.name")}">`}
      ${fixed ? "" : button(uiText.text("jelly.category.delete", { name: category.name }), { "data-jelly-category-delete": category.id }, { icon: "trash", iconOnly: true })}${
        category.other_name ? renderNote({ text: uiText.text("jelly.category.other-edit", { name: category.other_name }), className: "jelly-other-edit jelly-cat-other" }) : ""}</li>`;
  }).join("");
  return `<ul class="jelly-cats" data-jelly-scroll>${rows}</ul>`;
}
