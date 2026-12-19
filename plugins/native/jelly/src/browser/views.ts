import {
  addLocalDays,
  escapeHtml as esc,
  icon,
  localDate,
  renderAlert,
  renderButton,
  renderEmpty,
  renderNote,
  renderSwitch,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { liveMarks } from "@molis-ai/molis-work-plugin-sdk/merge";
import { renderMarkdown } from "./markdown.js";
import { noteRest } from "../note-name.js";
import {
  clockLabel,
  dateLabel,
  dayDate,
  monthLabel,
  relativeDay,
  shortDate,
  TONE_COLORS,
  TONES,
  weekdayLabel,
  weekdaysInOrder,
  weekStart,
} from "./util.js";
import type { Draft, JellyCategory, JellyOccurrence, JellyState, NoteEditor } from "./types.js";

const TAB_KEY = { calendar: "jelly.tab.calendar", notes: "jelly.tab.notes" } as const;
const MODE_KEY = { month: "jelly.mode.month", week: "jelly.mode.week", list: "jelly.mode.list" } as const;
const SCOPE_KEY = { onlyThis: "jelly.scope.only-this", thisAndFuture: "jelly.scope.this-and-future", all: "jelly.scope.all" } as const;
const KIND_KEY = { event: "jelly.kind.event", task: "jelly.kind.task" } as const;
const TONE_KEY = {
  blue: "jelly.tone.blue",
  green: "jelly.tone.green",
  amber: "jelly.tone.amber",
  red: "jelly.tone.red",
  purple: "jelly.tone.purple",
  teal: "jelly.tone.teal",
  gray: "jelly.tone.gray",
} as const;

const uiText = globalThis.t;
const tx = (key: string, values?: Record<string, string | number>): string => uiText.text(key, values);
const button = (
  label: string,
  attrs: Record<string, string | boolean>,
  options: Partial<Parameters<typeof renderButton>[0]> = {},
): string => renderButton({ variant: "ghost", size: "md", label: tx(label), attrs, ...options });
const HEX = /^#[0-9a-f]{6}$/iu;

export function categoryOf(state: JellyState, id: string): JellyCategory | undefined {
  return state.categories.find((category) => category.id === id);
}
export const categoryName = (category: JellyCategory | undefined): string =>
  !category || category.id === "uncategorized" ? tx("jelly.category.uncategorized") : category.name;
const colour = (state: JellyState, id: string): string => {
  const value = categoryOf(state, id)?.color ?? TONE_COLORS.gray;
  return HEX.test(value) ? value : TONE_COLORS.gray;
};
/** What the filters let through: the chosen categories (none chosen is all) and the search words. */
export const shown = (state: JellyState, entry: JellyOccurrence): boolean =>
  (!state.filter.size ||
    state.filter.has(categoryOf(state, entry.category_id) ? entry.category_id : "uncategorized")) &&
  (!state.query || `${entry.title}\n${entry.notes}`.toLocaleLowerCase().includes(state.query.trim().toLocaleLowerCase()));
const onDay = (state: JellyState, day: string): JellyOccurrence[] =>
  state.occurrences.filter((entry) => entry.start_date <= day && entry.end_date >= day && shown(state, entry));
const timeOf = (entry: JellyOccurrence, long = true): string =>
  entry.start_time === null
    ? tx("jelly.item.all-day")
    : long
      ? `${clockLabel(entry.start_time)}–${clockLabel(entry.end_time)}`
      : clockLabel(entry.start_time);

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

/** A part of the page: `paint` redraws it alone, when what it shows has changed. */
const slot = (name: string): string => `<div class="jelly-part" data-jelly-part="${name}"></div>`;

/** What never changes: the bar with the platform's 「帮助」 in it, the body, and the two side sheets. */
export function renderShell(): string {
  return `<header class="jelly-head">${slot("head")}<span class="jelly-help" data-help-slot></span></header>
  ${slot("filters")}
  <p class="jelly-notice" role="status" data-jelly-notice hidden></p>
  ${slot("body")}
  <dialog class="mw-sheet jelly-sheet" data-jelly-panel aria-labelledby="jelly-panel-title">${slot("panel")}</dialog>
  <dialog class="mw-sheet jelly-sheet" data-jelly-categories aria-labelledby="jelly-categories-title"><div class="jelly-panel">
    <header><h2 id="jelly-categories-title">${uiText("jelly.category.manage")}</h2>${button("jelly.action.close", { "data-jelly-act": "close-categories" }, { icon: "x", iconOnly: true })}</header>
    ${slot("categories")}
    <form class="jelly-cat-new" data-jelly-category-new><input class="mw-input jelly-grow" name="name" required placeholder="${uiText("jelly.category.new-placeholder")}" aria-label="${uiText("jelly.category.new")}">${renderButton({ variant: "secondary", size: "md", type: "submit", icon: "plus", label: tx("jelly.category.new") })}</form>
  </div></dialog>
  <dialog class="mw-dialog jelly-ask" data-jelly-confirm aria-labelledby="jelly-ask-text"><form method="dialog">
    <p id="jelly-ask-text">${uiText("jelly.item.discard-question")}</p>
    <div class="jelly-ask-actions">${button("jelly.item.keep-writing", { value: "cancel" }, { type: "submit" })}${button("jelly.item.discard", { value: "ok", "data-confirm-ok": true }, { type: "submit", variant: "danger" })}</div>
  </form></dialog>`;
}

export function renderHead(state: JellyState): string {
  const tabs = `<div class="mw-toggle-group jelly-tabs" data-slot="toggle-group" role="tablist" aria-label="${uiText("jelly.page.label")}">${(
    [
      ["calendar", "calendar"],
      ["notes", "note"],
    ] as const
  )
    .map(
      ([id, glyph]) =>
        `<button type="button" role="tab" class="mw-toggle${state.tab === id ? " is-current" : ""}" aria-selected="${state.tab === id}" data-jelly-tab="${id}">${icon(glyph)}<span>${uiText(TAB_KEY[id])}</span></button>`,
    )
    .join("")}</div>`;
  if (state.tab === "notes")
    return `${tabs}<span class="jelly-grow"></span>${button("jelly.note.new", { "data-jelly-act": "new-note" }, { variant: "primary", icon: "plus", className: "jelly-new" })}`;
  const { start, end } = period(state);
  const title =
    state.mode === "month"
      ? monthLabel(state.anchor)
      : state.mode === "week"
        ? `${shortDate(start)} – ${shortDate(end)}`
        : tx("jelly.list.title");
  const modes = `<span class="mw-toggle-group jelly-modes" data-slot="toggle-group" role="group" aria-label="${uiText("jelly.mode.label")}">${(
    ["month", "week", "list"] as const
  )
    .map(
      (mode) =>
        `<button type="button" class="mw-toggle" aria-pressed="${state.mode === mode}" data-jelly-mode="${mode}">${uiText(MODE_KEY[mode])}</button>`,
    )
    .join("")}</span>`;
  return `${tabs}<div class="jelly-nav">
    ${button("jelly.nav.previous", { "data-jelly-step": "-1" }, { icon: "chevron-left", iconOnly: true })}
    <h1 class="jelly-period" data-jelly-period>${esc(title)}</h1>
    ${button("jelly.nav.next", { "data-jelly-step": "1" }, { icon: "chevron-right", iconOnly: true })}
    ${button("jelly.nav.today", { "data-jelly-act": "today" }, { variant: "secondary" })}
    ${modes}</div>${button("jelly.item.new", { "data-jelly-act": "new" }, { variant: "primary", icon: "plus", className: "jelly-new" })}`;
}

/** Search and the categories to look at. With only 「未分类」 there is nothing to choose between. */
export function renderFilters(state: JellyState): string {
  const chips = state.categories.length > 1 ? `<div class="jelly-chips" role="group" aria-label="${uiText("jelly.category.filter")}" data-jelly-category-filters>${state.categories
    .map(
      (category) =>
        `<button type="button" class="jelly-chip" style="--jelly-c:${colour(state, category.id)}" aria-pressed="${state.filter.has(category.id)}" data-jelly-filter="${esc(category.id)}"><i class="jelly-dot"></i>${esc(categoryName(category))}</button>`,
    )
    .join("")}</div>` : "";
  return `<div class="jelly-sub">
    <label class="mw-input-group jelly-search">${icon("search")}<input class="mw-input" type="search" data-jelly-search placeholder="${uiText("jelly.search.placeholder")}" aria-label="${uiText("jelly.search.placeholder")}"></label>
    ${chips}<span class="jelly-grow"></span>${button("jelly.category.manage", { "data-jelly-act": "categories" }, { icon: "tag" })}
  </div>`;
}

/** One occurrence opens here; a one-off entry is also a record of its own, which the workbench can open behind in a tab. */
const opens = (entry: JellyOccurrence): string =>
  `data-jelly-open="${esc(entry.id)}"${entry.series_id ? "" : ` data-jelly-id="${esc(entry.id)}" data-frame-asset-title="${esc(entry.title)}"`}`;
const chip = (state: JellyState, entry: JellyOccurrence): string => {
  const done = entry.completed_at !== null,
    task = entry.kind === "task";
  return `<button type="button" class="jelly-ev" style="--jelly-c:${colour(state, entry.category_id)}" ${entry.start_time === null ? "data-all-day" : ""} ${done ? "data-done" : ""} ${opens(entry)} title="${esc(entry.title)}">${task ? icon(done ? "check" : "circle") : entry.start_time !== null ? `<time>${clockLabel(entry.start_time)}</time>` : ""}<span class="jelly-cut">${esc(entry.title)}</span></button>`;
};
export const renderRow = (state: JellyState, entry: JellyOccurrence): string => {
  const done = entry.completed_at !== null;
  const mark =
    entry.kind === "task"
      ? `<button type="button" class="jelly-check" role="checkbox" aria-checked="${done}" aria-label="${uiText(done ? "jelly.item.reopen" : "jelly.item.complete")}" data-jelly-toggle="${esc(entry.id)}">${done ? icon("check") : ""}</button>`
      : `<span class="jelly-check" data-event style="--jelly-c:${colour(state, entry.category_id)}"></span>`;
  const category = categoryOf(state, entry.category_id);
  const named = category && category.id !== "uncategorized"
    ? `<small class="jelly-cat" title="${esc(categoryName(category))}" style="--jelly-c:${colour(state, category.id)}"><i class="jelly-dot"></i><span>${esc(categoryName(category))}</span></small>` : "";
  return `<div class="jelly-row" ${done ? "data-done" : ""}>${mark}<button type="button" class="jelly-row-open" ${opens(entry)}><time>${esc(timeOf(entry))}</time><span class="jelly-cut">${esc(entry.title)}</span>${entry.series_id ? `<small title="${uiText("jelly.item.repeats")}">${icon("refresh")}</small>` : ""}${named}</button></div>`;
};
/** A weekday, said in full and drawn short where the column is narrow. */
const weekdayHead = (day: string): string =>
  `<span class="jelly-long">${esc(weekdayLabel(day))}</span><span class="jelly-short" aria-hidden="true">${esc(weekdayLabel(day, true))}</span>`;

function month(state: JellyState, noteDays: ReadonlySet<string>): string {
  const { start, end } = period(state),
    today = localDate(),
    inMonth = state.anchor.slice(0, 7);
  const heads = Array.from(
    { length: 7 },
    (_, index) => `<div class="jelly-wd" role="columnheader" aria-label="${esc(weekdayLabel(addLocalDays(start, index)))}">${weekdayHead(addLocalDays(start, index))}</div>`,
  ).join("");
  const cell = (day: string): string => {
    const list = onDay(state, day), on = day === state.selected;
    return `<div class="jelly-day" role="gridcell" tabindex="${on ? 0 : -1}" aria-selected="${on}" aria-label="${esc(dateLabel(day))}" ${day.slice(0, 7) !== inMonth ? "data-out" : ""} ${day === today ? 'data-today aria-current="date"' : ""} ${on ? "data-selected" : ""} data-jelly-day="${day}">
      <span class="jelly-dn">${dayDate(day).getDate()}</span>${noteDays.has(day) ? `<span class="jelly-day-note" title="${uiText("jelly.rail.has-note")}">${icon("note")}</span>` : ""}
      <div class="jelly-day-entries">${list.slice(0, 3).map((entry) => chip(state, entry)).join("")}</div>${
        list.length > 3 ? `<span class="jelly-more">${uiText("jelly.month.more", { count: list.length - 3 })}</span>` : ""}</div>`;
  };
  let rows = "";
  for (let from = start; from <= end; from = addLocalDays(from, 7))
    rows += `<div class="jelly-week-row" role="row">${Array.from({ length: 7 }, (_, index) => cell(addLocalDays(from, index))).join("")}</div>`;
  return `<div class="jelly-month" role="grid" aria-label="${esc(monthLabel(state.anchor))}"><div class="jelly-week-row" role="row">${heads}</div>${rows}</div>`;
}
function week(state: JellyState): string {
  const { start } = period(state),
    today = localDate(),
    days = Array.from({ length: 7 }, (_, index) => addLocalDays(start, index));
  // Split timed entries at midnight. Both the ruler and the columns use these visible intervals.
  const slots = days.map(day => onDay(state, day).flatMap(entry => {
    if (entry.start_time === null || entry.end_time === null) return [];
    const from = day === entry.start_date ? entry.start_time : 0;
    const until = day === entry.end_date ? entry.end_time : 1440;
    return until > from ? [{ entry, from, until }] : [];
  }));
  const first = slots.reduce((hour, column) => column.reduce((earliest, slot) => Math.min(earliest, Math.floor(slot.from / 60)), hour), 7);
  const hour = 44, top = (minute: number) => (minute / 60 - first) * hour;
  const heads = `<div class="jelly-wh"></div>${days.map((day) => `<button type="button" class="jelly-wh" ${day === today ? "data-today" : ""} ${day === state.selected ? "data-selected" : ""} data-jelly-day="${day}" aria-label="${esc(dateLabel(day))}">${weekdayHead(day)}<b>${dayDate(day).getDate()}</b></button>`).join("")}`;
  const allDay = `<div class="jelly-allday-label">${uiText("jelly.item.all-day")}</div>${days
    .map(
      (day) =>
        `<div class="jelly-allday" data-jelly-day="${day}">${onDay(state, day)
          .filter((entry) => entry.start_time === null)
          .map((entry) => chip(state, entry))
          .join("")}</div>`,
    )
    .join("")}`;
  const ruler = `<div class="jelly-ruler">${Array.from({ length: 24 - first }, (_, index) => `<span style="top:${index * hour}px">${String(first + index).padStart(2, "0")}:00</span>`).join("")}</div>`;
  const columns = days
    .map(
      (day, index) =>
        `<div class="jelly-col" data-jelly-day="${day}">${slots[index]!
          .map(({ entry, from, until }) => {
            const y = top(from), height = Math.min(top(1440) - y, Math.max(22, top(until) - y - 2));
            return `<div class="jelly-slot" style="top:${y}px;height:${height}px">${chip(state, entry)}</div>`;
          })
          .join("")}</div>`,
    )
    .join("");
  return `<div class="jelly-week" style="--jelly-hours:${24 - first}">${heads}${allDay}${ruler}${columns}</div>`;
}
function list(state: JellyState): string {
  const { start, end } = period(state),
    sections: string[] = [];
  for (let day = start; day <= end; day = addLocalDays(day, 1)) {
    const entries = onDay(state, day);
    if (entries.length)
      sections.push(
        `<section class="jelly-ag"><h3>${esc(relativeDay(day) || dateLabel(day))}${relativeDay(day) ? `<small>${esc(dateLabel(day))}</small>` : ""}</h3>${entries.map((entry) => renderRow(state, entry)).join("")}</section>`,
      );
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
    ...(note.other_title ? [tx("jelly.note.other-title", { title: note.other_title })] : []),
    ...liveMarks(editor.body, note.body_marks).map((mark) => tx("jelly.note.other-edit", { line: mark.start + 1, text: mark.text.trim() })),
  ];
  return lines.map((text) => renderNote({ text, className: "jelly-other-edit" })).join("");
}

/** A note's text or its reading view. The text, the save line and another writer's marks are filled in place, so typing is never redrawn. */
function noteBox(editor: NoteEditor, label: string, read: boolean): string {
  const conflict = editor.conflict
    ? renderAlert({
        tone: "warning",
        state: "conflict",
        title: tx("jelly.conflict.note-title"),
        body: tx("jelly.conflict.body"),
        role: "alert",
        actions: [
          { label: tx("jelly.conflict.show-latest"), variant: "secondary", attrs: { "data-jelly-act": "reload-note" } },
        ],
      })
    : "";
  const body =
    read && editor.note
      ? `<div class="jelly-md">${renderMarkdown(editor.body)}</div>`
      : `<textarea class="jelly-md-src" spellcheck="false" data-fit data-draft-kept data-jelly-note-body aria-label="${uiText(label)}" placeholder="${uiText("jelly.note.placeholder")}"></textarea>`;
  return `${conflict}<div class="jelly-note-marks" data-jelly-note-marks></div>${body}`;
}
const NOTE_STATUS = `<span class="jelly-note-status" role="status" data-jelly-note-status></span>`;

/** The chosen day's entries; the day with nothing in a calendar with nothing says how to begin. */
export function renderDay(state: JellyState): string {
  const day = state.selected,
    near = relativeDay(day),
    entries = onDay(state, day);
  const nothing = !covers(state, day) ? "" : !state.occurrences.length && !state.query && !state.filter.size
    ? `<p class="jelly-muted" data-jelly-empty-hint>${uiText("jelly.empty.hint")}</p>` : `<p class="jelly-muted">${uiText("jelly.rail.nothing")}</p>`;
  return `<h2>${esc(near || dateLabel(day))}${near ? `<small>${esc(dateLabel(day))}</small>` : ""}</h2>
    ${entries.length ? entries.map((entry) => renderRow(state, entry)).join("") : nothing}`;
}
export const renderDayNote = (state: JellyState): string =>
  `<p class="jelly-sec">${icon("note")}<span class="jelly-grow">${uiText("jelly.rail.note")}</span>${NOTE_STATUS}</p>${noteBox(state.dayNote, "jelly.rail.note", false)}`;

export const renderMain = (state: JellyState, noteDays: ReadonlySet<string>): string =>
  state.mode === "week" ? week(state) : state.mode === "list" ? list(state) : month(state, noteDays);

const noteOpen = (state: JellyState): boolean => Boolean(state.note.note || state.note.dirty || state.note.open);
/** The tab's own frame; what it holds is drawn into it part by part. */
export function renderBody(state: JellyState): string {
  if (state.tab === "calendar") {
    if (state.load === "failed")
      return `<div class="jelly-center"><div class="mw-empty mw-empty--error" role="alert"><span class="mw-empty__mark">${icon("circle-alert")}</span><strong>${uiText("jelly.load.failed-title")}</strong><p data-jelly-load-error></p></div></div>`;
    return `<div class="jelly-body"><div class="jelly-main">${slot("main")}</div>${state.mode === "list" ? "" : `<aside class="jelly-rail" aria-label="${uiText("jelly.rail.label")}">
      <section>${slot("day")}
        <label class="jelly-quick">${icon("plus")}<input class="mw-input" data-jelly-quick placeholder="${uiText("jelly.rail.quick")}" aria-label="${uiText("jelly.rail.quick")}"></label></section>
      <section data-jelly-day-note>${slot("day-note")}</section></aside>`}</div>`;
  }
  if (!state.notes.length && state.notesCursor === null && !state.noteQuery && !noteOpen(state))
    return state.notesRead ? `<div class="jelly-center">${renderEmpty({
      icon: "note",
      title: tx("jelly.notes.empty-title"),
      body: tx("jelly.notes.empty-text"),
      action: renderButton({
        variant: "primary",
        size: "md",
        icon: "plus",
        label: tx("jelly.note.new"),
        attrs: { "data-jelly-act": "new-note" },
      }),
    })}</div>` : "";
  return `<div class="jelly-notes"><nav class="jelly-nlist" aria-label="${uiText("jelly.tab.notes")}">
    <label class="mw-input-group">${icon("search")}<input class="mw-input" type="search" data-jelly-note-search placeholder="${uiText("jelly.notes.search")}" aria-label="${uiText("jelly.notes.search")}"></label>
    ${slot("rows")}</nav><section class="jelly-editor" data-jelly-notes-editor>${slot("note")}</section></div>`;
}

export function renderNoteRows(state: JellyState): string {
  const current = state.note.note?.id ?? "";
  const rows = state.notes
    .map((note) => {
      const about = [note.day ? shortDate(note.day) : "", noteRest(note)].filter(Boolean).join(" · ");
      return `<button type="button" class="jelly-nrow" aria-current="${note.id === current}" data-jelly-note="${esc(note.id)}" data-jelly-id="${esc(note.id)}" data-frame-asset-title="${esc(note.name)}"><b class="jelly-cut">${esc(note.name || tx("jelly.note.untitled"))}</b>${about ? `<span class="jelly-cut">${esc(about)}</span>` : ""}</button>`;
    })
    .join("");
  return `${rows || (state.notesRead && state.notesCursor === null ? `<p class="jelly-muted jelly-pad">${uiText("jelly.notes.no-match")}</p>` : "")}
    ${state.notesCursor !== null ? button("jelly.notes.more", { "data-jelly-act": "more-notes" }) : ""}`;
}

export function renderNoteEditor(state: JellyState): string {
  if (!noteOpen(state)) return `<p class="jelly-muted jelly-pick">${uiText("jelly.notes.pick")}</p>`;
  return `<div class="jelly-ebar">${button("jelly.detail.back", { "data-jelly-act": "note-back" }, { icon: "chevron-left", iconOnly: true, className: "jelly-narrow" })}
      <label class="jelly-note-day"><span>${uiText("jelly.note.pin-day")}</span><input class="mw-input" type="date" data-mw-date data-jelly-note-day value="${esc(state.note.day ?? "")}"></label>
      <span class="jelly-grow"></span>${NOTE_STATUS}
      <span class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="${uiText("jelly.note.mode")}"><button type="button" class="mw-toggle" aria-pressed="${!state.noteRead}" data-jelly-note-mode="write">${uiText("jelly.note.write")}</button><button type="button" class="mw-toggle" aria-pressed="${state.noteRead}" data-jelly-note-mode="read">${uiText("jelly.note.read")}</button></span>
      ${button("jelly.note.delete", { "data-jelly-act": "delete-note", hidden: true }, { icon: "trash", iconOnly: true })}
    </div><div class="jelly-writing">${noteBox(state.note, "jelly.note.body", state.noteRead)}</div>`;
}

export function renderPanel(state: JellyState, draft: Draft): string {
  const existing = draft.occurrence,
    series = existing?.series_id ?? null;
  const ruleShown = existing ? Boolean(series) && draft.scope !== "onlyThis" : draft.repeat;
  const weekdays = weekdaysInOrder().map((weekday) => {
    // 2024-01-01 is a Monday, so weekday n falls n - 1 days after it.
    const day = addLocalDays("2024-01-01", weekday - 1);
    return `<button type="button" class="jelly-wd-pick" aria-pressed="${draft.weekdays.includes(weekday)}" data-jelly-weekday="${weekday}" aria-label="${esc(weekdayLabel(day))}">${esc(weekdayLabel(day, true))}</button>`;
  }).join("");
  const chips = state.categories
    .map(
      (category) =>
        `<button type="button" class="jelly-chip" style="--jelly-c:${colour(state, category.id)}" aria-pressed="${draft.category_id === category.id}" data-jelly-draft-category="${esc(category.id)}"><i class="jelly-dot"></i>${esc(categoryName(category))}</button>`,
    )
    .join("");
  const scope = series
    ? `<fieldset class="jelly-scope"><legend>${uiText("jelly.scope.question")}</legend>${(
        ["onlyThis", "thisAndFuture", "all"] as const
      )
        .map(
          (value) =>
            `<label><input type="radio" name="jelly-scope" value="${value}" ${draft.scope === value ? "checked" : ""} data-jelly-scope> ${uiText(SCOPE_KEY[value], value === "onlyThis" ? { date: shortDate(existing!.original_date!) } : undefined)}</label>`,
        )
        .join("")}</fieldset>`
    : "";
  const conflict = draft.conflict
    ? renderAlert({
        tone: "warning",
        state: "conflict",
        title: tx("jelly.conflict.item-title", { title: draft.title || existing?.title || "" }),
        body: tx("jelly.conflict.body"),
        role: "alert",
        actions: [
          { label: tx("jelly.conflict.show-latest"), variant: "secondary", attrs: { "data-jelly-act": "reload-item" } },
        ],
      })
    : "";
  const done = existing?.completed_at != null;
  const line = (glyph: "clock" | "refresh", key: "jelly.item.all-day" | "jelly.field.repeat", name: string, checked: boolean, attr: string): string =>
    `<label class="jelly-line">${icon(glyph)}<span class="jelly-grow">${uiText(key)}</span>${renderSwitch({ name, checked, attrs: { [attr]: true } })}</label>`;
  return `<div class="jelly-panel">
    <header><h2 id="jelly-panel-title">${uiText(existing ? "jelly.item.edit" : "jelly.item.new")}</h2>${button("jelly.action.close", { "data-jelly-act": "close" }, { icon: "x", iconOnly: true })}</header>
    <form class="jelly-form" id="jelly-item-form" data-jelly-form data-jelly-scroll novalidate>
      ${conflict}
      <input class="mw-input jelly-title-in" name="title" value="${esc(draft.title)}" required placeholder="${uiText("jelly.field.title-placeholder")}" aria-label="${uiText("jelly.field.title")}">
      <span class="mw-toggle-group jelly-kinds" data-slot="toggle-group" role="group" aria-label="${uiText("jelly.field.kind")}">${(["event", "task"] as const).map((kind) => `<button type="button" class="mw-toggle" aria-pressed="${draft.kind === kind}" data-jelly-kind="${kind}">${uiText(KIND_KEY[kind])}</button>`).join("")}</span>
      ${line("clock", "jelly.item.all-day", "all_day", draft.allDay, "data-jelly-all-day")}
      <div class="jelly-grid">
        <label>${uiText("jelly.field.start-date")}<input class="mw-input" type="date" data-mw-date name="start_date" value="${esc(draft.start_date)}" required></label>
        <label>${uiText("jelly.field.end-date")}<input class="mw-input" type="date" data-mw-date name="end_date" value="${esc(draft.end_date)}" required></label>
        ${
          draft.allDay
            ? ""
            : `<label>${uiText("jelly.field.start-time")}<input class="mw-input" type="time" data-mw-time name="start_time" value="${esc(draft.start_time)}" required></label>
        <label>${uiText("jelly.field.end-time")}<input class="mw-input" type="time" data-mw-time name="end_time" value="${esc(draft.end_time)}" required></label>`
        }
      </div>
      ${existing ? "" : line("refresh", "jelly.field.repeat", "repeat", draft.repeat, "data-jelly-repeat")}
      ${ruleShown ? `<div class="jelly-weekdays" role="group" aria-label="${uiText("jelly.field.weekdays")}">${weekdays}</div><label class="jelly-until">${uiText("jelly.field.repeat-until")}<input class="mw-input" type="date" data-mw-date name="until" value="${esc(draft.until)}"></label>` : ""}
      <label class="jelly-field">${uiText("jelly.field.reminder")}<input class="mw-input" type="number" name="reminder_minutes" min="0" max="10080" step="1" value="${esc(draft.reminder_minutes)}" placeholder="${uiText("jelly.field.no-reminder")}"></label>
      <div class="jelly-field"><span>${uiText("jelly.field.category")}</span><div class="jelly-chips">${chips}</div></div>
      <label class="jelly-field"><span>${uiText("jelly.field.notes")}</span><textarea class="mw-textarea" name="notes" rows="3" data-fit placeholder="${uiText("jelly.field.notes-placeholder")}">${esc(draft.notes)}</textarea></label>
      ${scope}
    </form>
    <p class="jelly-form-error" role="alert" hidden></p>
    <footer>${existing ? button("jelly.item.delete", { "data-jelly-act": "delete-item" }, { icon: "trash" }) : ""}${existing && draft.kind === "task" ? button(done ? "jelly.item.reopen" : "jelly.item.complete", { "data-jelly-act": "complete-item" }, { icon: "check" }) : ""}<span class="jelly-grow"></span>
      ${button("jelly.action.cancel", { "data-jelly-act": "cancel" }, { variant: "secondary" })}${button("jelly.action.save", { "data-jelly-save": true, form: "jelly-item-form" }, { variant: "primary", type: "submit" })}</footer>
  </div>`;
}

export function renderCategories(state: JellyState): string {
  const rows = state.categories
    .map((category) => {
      const fixed = category.id === "uncategorized";
      const swatches = TONES.map(
        (tone) =>
          `<button type="button" class="jelly-swatch" data-tone="${tone}" style="--jelly-c:${TONE_COLORS[tone]}" aria-pressed="${category.color.toLowerCase() === TONE_COLORS[tone].toLowerCase()}" aria-label="${uiText(TONE_KEY[tone])}" data-jelly-colour="${tone}" data-jelly-category="${esc(category.id)}"></button>`,
      ).join("");
      return `<li class="jelly-cat-row" data-jelly-category-row="${esc(category.id)}"><i class="jelly-dot" style="--jelly-c:${colour(state, category.id)}"></i>
      ${fixed ? `<span class="jelly-grow">${esc(categoryName(category))}</span>` : `<input class="mw-input jelly-grow" value="${esc(category.name)}" data-jelly-category-name="${esc(category.id)}" aria-label="${uiText("jelly.category.name")}">`}
      <span class="jelly-swatches">${swatches}</span>${fixed ? "" : button("jelly.category.delete", { "data-jelly-category-delete": category.id }, { icon: "trash", iconOnly: true })}${
        category.other_name ? renderNote({ text: tx("jelly.category.other-edit", { name: category.other_name }), className: "jelly-other-edit jelly-cat-other" }) : ""}</li>`;
    })
    .join("");
  return `<ul class="jelly-cats">${rows}</ul>`;
}
