import { liveMarks } from "@molis-ai/molis-work-plugin-sdk/merge";
import {
  addLocalDays,
  escapeHtml as esc,
  icon,
  localDate,
  renderAlert,
  renderButton,
  renderEmpty,
  recurrenceEndText,
  recurrenceText,
  renderNote,
  renderSelectionBar,
  renderSwitch,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { noteRest } from "../ui.js";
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
  weekStart,
  type Draft,
  type JellyCategory,
  type JellyOccurrence,
  type JellyState,
  type NoteEditor,
} from "./util.js";

/** Links only to the web or mail; anything else stays text. */
const safeLink = (href: string): string | null => (/^(https?:\/\/|mailto:)/iu.test(href) ? href : null);
function inline(text: string): string {
  return esc(text)
    .replace(/`([^`]+)`/gu, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/gu, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*]+)\*/gu, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/gu, (whole, label: string, href: string) => {
      const target = safeLink(href.replace(/&amp;/gu, "&"));
      return target ? `<a href="${esc(target)}" target="_blank" rel="noopener noreferrer">${label}</a>` : whole;
    });
}
/**
 * A note's Markdown as reading text: headings, lists, task boxes, quotes, code blocks, rules and paragraphs. Everything is escaped first; the
 * only markup is what this writes, so a note can hold any text without it running.
 */
export function renderMarkdown(source: string): string {
  const out: string[] = [];
  let list: "ul" | "ol" | null = null;
  let code: string[] | null = null;
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) {
      out.push(`<p>${paragraph.map(inline).join("<br>")}</p>`);
      paragraph = [];
    }
  };
  const close = () => {
    if (list) {
      out.push(`</${list}>`);
      list = null;
    }
  };
  for (const line of source.replace(/\r\n?/gu, "\n").split("\n")) {
    if (code) {
      if (/^```/u.test(line)) { out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`); code = null; }
      else code.push(line);
      continue;
    }
    if (/^```/u.test(line)) { flush(); close(); code = []; continue; }
    const heading = /^(#{1,3})\s+(.*)$/u.exec(line),
      bullet = /^\s*[-*+]\s+(.*)$/u.exec(line),
      numbered = /^\s*\d+[.)]\s+(.*)$/u.exec(line);
    if (heading) { flush(); close(); out.push(`<h${heading[1]!.length + 2}>${inline(heading[2]!)}</h${heading[1]!.length + 2}>`); continue; }
    if (bullet || numbered) {
      flush();
      const kind = bullet ? "ul" : "ol";
      if (list !== kind) { close(); out.push(`<${kind}>`); list = kind; }
      const text = (bullet ?? numbered)![1]!, task = /^\[([ xX])\]\s+(.*)$/u.exec(text);
      out.push(task ? `<li class="jelly-md-task"><input type="checkbox" disabled${task[1] === " " ? "" : " checked"}> ${inline(task[2]!)}</li>` : `<li>${inline(text)}</li>`);
      continue;
    }
    close();
    if (/^\s*>\s?/u.test(line)) { flush(); out.push(`<blockquote>${inline(line.replace(/^\s*>\s?/u, ""))}</blockquote>`); continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/u.test(line)) { flush(); out.push("<hr>"); continue; }
    if (!line.trim()) { flush(); continue; }
    paragraph.push(line);
  }
  if (code) out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
  flush();
  close();
  return out.join("");
}

const TAB_KEY = { calendar: "jelly.tab.calendar", notes: "jelly.tab.notes" } as const;
const MODE_KEY = { month: "jelly.mode.month", week: "jelly.mode.week", list: "jelly.mode.list" } as const;
const KIND_KEY = { event: "jelly.kind.event", task: "jelly.kind.task" } as const;
const TONE_KEY = {
  blue: "jelly.tone.blue", green: "jelly.tone.green", amber: "jelly.tone.amber", red: "jelly.tone.red",
  purple: "jelly.tone.purple", teal: "jelly.tone.teal", gray: "jelly.tone.gray",
} as const;

const uiText = globalThis.t;
const button = (
  label: string,
  attrs: Record<string, string | boolean>,
  options: Partial<Parameters<typeof renderButton>[0]> = {},
): string => renderButton({ variant: "ghost", size: "md", label, attrs, ...options });
const HEX = /^#[0-9a-f]{6}$/iu;

export function categoryOf(state: JellyState, id: string): JellyCategory | undefined {
  return state.categories.find((category) => category.id === id);
}
export const categoryName = (category: JellyCategory | undefined): string =>
  !category || category.id === "uncategorized" ? uiText.text("jelly.category.uncategorized") : category.name;
const colour = (state: JellyState, id: string): string => {
  const value = categoryOf(state, id)?.color ?? TONE_COLORS.gray;
  return HEX.test(value) ? value : TONE_COLORS.gray;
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
  return `<${tag}>${esc(near || dateLabel(day))}${near ? `<small>${esc(dateLabel(day))}</small>` : ""}</${tag}>`;
};
const searchInput = (attr: string, placeholder: string, className = ""): string =>
  `<label class="mw-input-group${className ? ` ${className}` : ""}">${icon("search")}<input class="mw-input" type="search" ${attr} placeholder="${placeholder}" aria-label="${placeholder}"></label>`;
const categoryChips = (state: JellyState, attr: string, pressed: (id: string) => boolean, groupAttrs = ""): string =>
  `<div class="jelly-chips"${groupAttrs}>${state.categories.map(category =>
    `<button type="button" class="jelly-chip" style="--jelly-c:${colour(state, category.id)}" aria-pressed="${pressed(category.id)}" ${attr}="${esc(category.id)}"><i class="jelly-dot"></i>${esc(categoryName(category))}</button>`,
  ).join("")}</div>`;
const conflictAlert = (title: string, action: string): string => renderAlert({
  tone: "warning", state: "conflict", title, body: uiText.text("jelly.conflict.body"), role: "alert",
  actions: [{ label: uiText.text("jelly.conflict.show-latest"), variant: "secondary", attrs: { "data-jelly-act": action } }],
});

/** What never changes: the bar with the platform's 「帮助」 in it, the body, and the two side sheets. */
export function renderShell(): string {
  return `<header class="jelly-head">${slot("head")}<span class="jelly-help" data-help-slot></span></header>
  ${slot("filters")}
  <p class="jelly-notice" role="status" data-jelly-notice hidden></p>
  ${slot("body")}
  <dialog class="mw-sheet jelly-sheet" data-jelly-panel aria-labelledby="jelly-panel-title">${slot("panel")}</dialog>
  <dialog class="mw-sheet jelly-sheet" data-jelly-categories aria-labelledby="jelly-categories-title"><div class="jelly-panel">
    <header><h2 id="jelly-categories-title">${uiText("jelly.category.manage")}</h2>${button(uiText.text("jelly.action.close"), { "data-jelly-act": "close-categories" }, { icon: "x", iconOnly: true })}</header>
    ${slot("categories")}
    <form class="jelly-cat-new" data-jelly-category-new><input class="mw-input jelly-grow" name="name" required placeholder="${uiText("jelly.category.new-placeholder")}" aria-label="${uiText("jelly.category.new")}">${renderButton({ variant: "secondary", size: "md", type: "submit", icon: "plus", label: uiText.text("jelly.category.new") })}</form>
  </div></dialog>
  <dialog class="mw-dialog jelly-ask" data-jelly-ask aria-labelledby="jelly-choice-title"><form method="dialog" data-jelly-part="ask"></form></dialog>
  <dialog class="mw-dialog jelly-ask" data-jelly-confirm aria-labelledby="jelly-ask-text"><form method="dialog">
    <p id="jelly-ask-text">${uiText("jelly.item.discard-question")}</p>
    <div class="jelly-ask-actions">${button(uiText.text("jelly.item.keep-writing"), { value: "cancel" }, { type: "submit" })}${button(uiText.text("jelly.item.discard"), { value: "ok", "data-confirm-ok": true }, { type: "submit", variant: "danger" })}</div>
  </form></dialog>`;
}

export function renderHead(state: JellyState): string {
  const tabs = `<div class="mw-toggle-group jelly-tabs" data-slot="toggle-group" role="tablist" aria-label="${uiText("jelly.page.label")}">${(
    [["calendar", "calendar"], ["notes", "note"]] as const
  ).map(([id, glyph]) =>
    `<button type="button" role="tab" class="mw-toggle${state.tab === id ? " is-current" : ""}" aria-selected="${state.tab === id}" data-jelly-tab="${id}">${icon(glyph)}<span>${uiText(TAB_KEY[id])}</span></button>`,
  ).join("")}</div>`;
  if (state.tab === "notes")
    return `${tabs}<span class="jelly-grow"></span>${button(uiText.text("jelly.note.new"), { "data-jelly-act": "new-note" }, { variant: "primary", icon: "plus", className: "jelly-new" })}`;
  const { start, end } = period(state);
  const title = state.mode === "month" ? monthLabel(state.anchor) : state.mode === "week" ? `${shortDate(start)} – ${shortDate(end)}` : uiText.text("jelly.list.title");
  const modes = `<span class="mw-toggle-group jelly-modes" data-slot="toggle-group" role="group" aria-label="${uiText("jelly.mode.label")}">${(
    ["month", "week", "list"] as const
  ).map(mode => `<button type="button" class="mw-toggle" aria-pressed="${state.mode === mode}" data-jelly-mode="${mode}">${uiText(MODE_KEY[mode])}</button>`).join("")}</span>`;
  return `${tabs}<div class="jelly-nav">
    ${button(uiText.text("jelly.nav.previous"), { "data-jelly-step": "-1" }, { icon: "chevron-left", iconOnly: true })}
    <h1 class="jelly-period" data-jelly-period>${esc(title)}</h1>
    ${button(uiText.text("jelly.nav.next"), { "data-jelly-step": "1" }, { icon: "chevron-right", iconOnly: true })}
    ${button(uiText.text("jelly.nav.today"), { "data-jelly-act": "today" }, { variant: "secondary" })}
    ${modes}</div>${button(uiText.text("jelly.item.new"), { "data-jelly-act": "new" }, { variant: "primary", icon: "plus", className: "jelly-new" })}`;
}

/** Search and the categories to look at. With only 「未分类」 there is nothing to choose between. */
export function renderFilters(state: JellyState): string {
  const chips = state.categories.length > 1
    ? categoryChips(state, "data-jelly-filter", id => state.filter.has(id), ` role="group" aria-label="${uiText("jelly.category.filter")}" data-jelly-category-filters`)
    : "";
  return `<div class="jelly-sub">
    ${searchInput("data-jelly-search", uiText("jelly.search.placeholder"), "jelly-search")}
    ${chips}<span class="jelly-grow"></span>${button(uiText.text("jelly.category.manage"), { "data-jelly-act": "categories" }, { icon: "tag" })}
  </div>`;
}

/** One occurrence opens here; a one-off entry is also a record of its own, which the workbench can open behind in a tab. */
const opens = (entry: JellyOccurrence): string =>
  `data-jelly-open="${esc(entry.id)}"${entry.series_id ? "" : ` data-jelly-id="${esc(entry.id)}" data-frame-asset-title="${esc(entry.title)}"`}`;
const chip = (state: JellyState, entry: JellyOccurrence): string => {
  const done = entry.completed_at !== null, task = entry.kind === "task";
  return `<button type="button" class="jelly-ev" style="--jelly-c:${colour(state, entry.category_id)}" ${entry.start_time === null ? "data-all-day" : ""} ${done ? "data-done" : ""} ${opens(entry)} title="${esc(entry.title)}">${task ? icon(done ? "check" : "circle") : entry.start_time !== null ? `<time>${clockLabel(entry.start_time)}</time>` : ""}<span class="jelly-cut">${esc(entry.title)}</span></button>`;
};
export const renderRow = (state: JellyState, entry: JellyOccurrence): string => {
  const done = entry.completed_at !== null;
  const mark = entry.kind === "task"
    ? `<button type="button" class="jelly-check" role="checkbox" aria-checked="${done}" aria-label="${uiText(done ? "jelly.item.reopen" : "jelly.item.complete")}" data-jelly-toggle="${esc(entry.id)}">${done ? icon("check") : ""}</button>`
    : `<span class="jelly-check" data-event style="--jelly-c:${colour(state, entry.category_id)}"></span>`;
  const category = categoryOf(state, entry.category_id);
  const named = category && category.id !== "uncategorized"
    ? `<small class="jelly-cat" title="${esc(categoryName(category))}" style="--jelly-c:${colour(state, category.id)}"><i class="jelly-dot"></i><span>${esc(categoryName(category))}</span></small>` : "";
  return `<div class="jelly-row" ${done ? "data-done" : ""}>${mark}<button type="button" class="jelly-row-open" ${opens(entry)}><time>${esc(timeOf(entry))}</time><span class="jelly-cut">${esc(entry.title)}</span>${entry.series_id ? `<small title="${uiText("jelly.item.repeats")}">${icon("refresh")}</small>` : ""}${named}</button></div>`;
};
/** The same entry in the list, where several can be picked: the row is the option, its circle still ticks it off. */
const renderListRow = (state: JellyState, entry: JellyOccurrence): string => {
  const done = entry.completed_at !== null, category = categoryOf(state, entry.category_id);
  const mark = entry.kind === "task"
    ? `<button type="button" class="jelly-check" role="checkbox" tabindex="-1" aria-checked="${done}" aria-label="${uiText(done ? "jelly.item.reopen" : "jelly.item.complete")}" data-jelly-toggle="${esc(entry.id)}">${done ? icon("check") : ""}</button>`
    : `<span class="jelly-check" data-event style="--jelly-c:${colour(state, entry.category_id)}"></span>`;
  const named = category && category.id !== "uncategorized"
    ? `<small class="jelly-cat" title="${esc(categoryName(category))}" style="--jelly-c:${colour(state, category.id)}"><i class="jelly-dot"></i><span>${esc(categoryName(category))}</span></small>` : "";
  return `<div class="jelly-row" role="option" aria-selected="false" tabindex="-1" data-jelly-row="${esc(entry.id)}" ${done ? "data-done" : ""}${entry.series_id ? "" : ` data-jelly-id="${esc(entry.id)}" data-frame-asset-title="${esc(entry.title)}"`}><input type="checkbox" class="jelly-pick" tabindex="-1" data-jelly-pick aria-label="${uiText("jelly.batch.pick", { title: entry.title })}">${mark}<span class="jelly-row-open"><time>${esc(timeOf(entry))}</time><span class="jelly-cut">${esc(entry.title)}</span>${entry.series_id ? `<small title="${uiText("jelly.item.repeats")}">${icon("refresh")}</small>` : ""}${named}</span></div>`;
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
  const { start } = period(state), today = localDate(), days = Array.from({ length: 7 }, (_, index) => addLocalDays(start, index));
  // Split timed entries at midnight. Both the ruler and the columns use these visible intervals.
  const slots = days.map(day => onDay(state, day).flatMap(entry => {
    if (entry.start_time === null || entry.end_time === null) return [];
    const from = day === entry.start_date ? entry.start_time : 0, until = day === entry.end_date ? entry.end_time : 1440;
    return until > from ? [{ entry, from, until }] : [];
  }));
  const first = slots.reduce((hour, column) => column.reduce((earliest, item) => Math.min(earliest, Math.floor(item.from / 60)), hour), 7);
  const hour = 44, top = (minute: number) => (minute / 60 - first) * hour;
  const heads = `<div class="jelly-wh"></div>${days.map((day) => `<button type="button" class="jelly-wh" ${day === today ? "data-today" : ""} ${day === state.selected ? "data-selected" : ""} data-jelly-day="${day}" aria-label="${esc(dateLabel(day))}">${weekdayHead(day)}<b>${dayDate(day).getDate()}</b></button>`).join("")}`;
  const allDay = `<div class="jelly-allday-label">${uiText("jelly.item.all-day")}</div>${days.map((day) =>
    `<div class="jelly-allday" data-jelly-day="${day}">${onDay(state, day).filter((entry) => entry.start_time === null).map((entry) => chip(state, entry)).join("")}</div>`).join("")}`;
  const ruler = `<div class="jelly-ruler">${Array.from({ length: 24 - first }, (_, index) => `<span style="top:${index * hour}px">${String(first + index).padStart(2, "0")}:00</span>`).join("")}</div>`;
  const columns = days.map((day, index) => `<div class="jelly-col" data-jelly-day="${day}">${slots[index]!.map(({ entry, from, until }) => {
    const y = top(from), height = Math.min(top(1440) - y, Math.max(22, top(until) - y - 2));
    return `<div class="jelly-slot" style="top:${y}px;height:${height}px">${chip(state, entry)}</div>`;
  }).join("")}</div>`).join("");
  return `<div class="jelly-week" style="--jelly-hours:${24 - first}">${heads}${allDay}${ruler}${columns}</div>`;
}
function list(state: JellyState): string {
  const { start, end } = period(state), sections: string[] = [];
  for (let day = start; day <= end; day = addLocalDays(day, 1)) {
    const entries = onDay(state, day);
    if (entries.length) sections.push(`<section class="jelly-ag" role="group" aria-label="${esc(dateLabel(day))}">${dayHeading(day, "h3")}${entries.map((entry) => renderListRow(state, entry)).join("")}</section>`);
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
    ? `<div class="jelly-md">${renderMarkdown(editor.body)}</div>`
    : `<textarea class="jelly-md-src" spellcheck="false" data-fit data-draft-kept data-jelly-note-body aria-label="${label}" placeholder="${uiText("jelly.note.placeholder")}"></textarea>`;
  return `${conflict}<div class="jelly-note-marks" data-jelly-note-marks></div>${body}`;
}
const NOTE_STATUS = `<span class="jelly-note-status" role="status" data-jelly-note-status></span>`;

/** The chosen day's entries; the day with nothing in a calendar with nothing says how to begin. */
export function renderDay(state: JellyState): string {
  const day = state.selected, entries = onDay(state, day);
  const nothing = !covers(state, day) ? "" : !state.occurrences.length && !state.query && !state.filter.size
    ? `<p class="jelly-muted" data-jelly-empty-hint>${uiText("jelly.empty.hint")}</p>` : `<p class="jelly-muted">${uiText("jelly.rail.nothing")}</p>`;
  return `${dayHeading(day, "h2")}${entries.length ? entries.map((entry) => renderRow(state, entry)).join("") : nothing}`;
}
export const renderDayNote = (state: JellyState): string =>
  `<p class="jelly-sec">${icon("note")}<span class="jelly-grow">${uiText("jelly.rail.note")}</span>${NOTE_STATUS}</p>${noteBox(state.dayNote, uiText("jelly.rail.note"), false)}`;
export const renderMain = (state: JellyState, noteDays: ReadonlySet<string>): string =>
  state.mode === "week" ? week(state) : state.mode === "list" ? list(state) : month(state, noteDays);

const noteOpen = (state: JellyState): boolean => Boolean(state.note.note || state.note.dirty || state.note.open);
/** The tab's own frame; what it holds is drawn into it part by part. */
export function renderBody(state: JellyState): string {
  if (state.tab === "calendar") {
    if (state.load === "failed")
      return `<div class="jelly-center"><div class="mw-empty mw-empty--error" role="alert"><span class="mw-empty__mark">${icon("circle-alert")}</span><strong>${uiText("jelly.load.failed-title")}</strong><p data-jelly-load-error></p></div></div>`;
    if (state.mode === "list") {
      const bar = renderSelectionBar({ count: "", label: uiText.text("jelly.batch.label"), clearLabel: uiText.text("jelly.batch.clear"), hidden: true, attrs: { "data-jelly-bar": true },
        actions: button(uiText.text("jelly.batch.complete"), { "data-jelly-batch": "complete" }, { size: "sm", icon: "check" })
          + button(uiText.text("jelly.batch.delete"), { "data-jelly-batch": "delete" }, { size: "sm", icon: "trash" })
          + `<label class="jelly-batch-move">${uiText("jelly.batch.move")}<input class="mw-input mw-input--sm" type="date" data-mw-date data-jelly-batch-move></label>` });
      return `<div class="jelly-body"><div class="jelly-listing"><div class="jelly-main" role="listbox" aria-multiselectable="true" aria-label="${uiText("jelly.list.title")}" data-jelly-list>${slot("main")}</div>${bar}</div></div>`;
    }
    return `<div class="jelly-body"><div class="jelly-main">${slot("main")}</div><aside class="jelly-rail" aria-label="${uiText("jelly.rail.label")}">
      <section>${slot("day")}
        <label class="jelly-quick">${icon("plus")}<input class="mw-input" data-jelly-quick placeholder="${uiText("jelly.rail.quick")}" aria-label="${uiText("jelly.rail.quick")}"></label></section>
      <section data-jelly-day-note>${slot("day-note")}</section></aside></div>`;
  }
  if (!state.notes.length && state.notesCursor === null && !state.noteQuery && !noteOpen(state))
    return state.notesRead ? `<div class="jelly-center">${renderEmpty({
      icon: "note", title: uiText.text("jelly.notes.empty-title"), body: uiText.text("jelly.notes.empty-text"),
      action: renderButton({ variant: "primary", size: "md", icon: "plus", label: uiText.text("jelly.note.new"), attrs: { "data-jelly-act": "new-note" } }),
    })}</div>` : "";
  return `<div class="jelly-notes"><nav class="jelly-nlist" aria-label="${uiText("jelly.tab.notes")}">
    ${searchInput("data-jelly-note-search", uiText("jelly.notes.search"))}
    ${slot("rows")}</nav><section class="jelly-editor" data-jelly-notes-editor>${slot("note")}</section></div>`;
}

export function renderNoteRows(state: JellyState): string {
  const current = state.note.note?.id ?? "";
  const rows = state.notes.map((note) => {
    const about = [note.day ? shortDate(note.day) : "", noteRest(note)].filter(Boolean).join(" · ");
    return `<button type="button" class="jelly-nrow" aria-current="${note.id === current}" data-jelly-note="${esc(note.id)}" data-jelly-id="${esc(note.id)}" data-frame-asset-title="${esc(note.name)}"><b class="jelly-cut">${esc(note.name || uiText.text("jelly.note.untitled"))}</b>${about ? `<span class="jelly-cut">${esc(about)}</span>` : ""}</button>`;
  }).join("");
  return `${rows || (state.notesRead && state.notesCursor === null ? `<p class="jelly-muted jelly-pad">${uiText("jelly.notes.no-match")}</p>` : "")}
    ${state.notesCursor !== null ? button(uiText.text("jelly.notes.more"), { "data-jelly-act": "more-notes" }) : ""}`;
}

export function renderNoteEditor(state: JellyState): string {
  if (!noteOpen(state)) return `<p class="jelly-muted jelly-pick">${uiText("jelly.notes.pick")}</p>`;
  return `<div class="jelly-ebar">${button(uiText.text("jelly.detail.back"), { "data-jelly-act": "note-back" }, { icon: "chevron-left", iconOnly: true, className: "jelly-narrow" })}
      <label class="jelly-note-day"><span>${uiText("jelly.note.pin-day")}</span><input class="mw-input" type="date" data-mw-date data-jelly-note-day value="${esc(state.note.day ?? "")}"></label>
      <span class="jelly-grow"></span>${NOTE_STATUS}
      <span class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="${uiText("jelly.note.mode")}"><button type="button" class="mw-toggle" aria-pressed="${!state.noteRead}" data-jelly-note-mode="write">${uiText("jelly.note.write")}</button><button type="button" class="mw-toggle" aria-pressed="${state.noteRead}" data-jelly-note-mode="read">${uiText("jelly.note.read")}</button></span>
      ${button(uiText.text("jelly.note.delete"), { "data-jelly-act": "delete-note", hidden: true }, { icon: "trash", iconOnly: true })}
    </div><div class="jelly-writing">${noteBox(state.note, uiText("jelly.note.body"), state.noteRead)}</div>`;
}

/** The entry's repeat in a line: "Every other Friday, until June 30, 2027". */
const ruleText = (draft: Draft): string => draft.rule
  ? [recurrenceText(draft.rule), recurrenceEndText(draft.rule)].filter(Boolean).join(uiText.text("common.punctuation.clause-separator")) : uiText.text("jelly.field.no-repeat");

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
  return `<div class="jelly-panel">
    <header><h2 id="jelly-panel-title">${uiText(existing ? "jelly.item.edit" : "jelly.item.new")}</h2>${button(uiText.text("jelly.action.close"), { "data-jelly-act": "close" }, { icon: "x", iconOnly: true })}</header>
    <form class="jelly-form" id="jelly-item-form" data-jelly-form data-jelly-scroll novalidate>
      ${conflict}
      <input class="mw-input jelly-title-in" name="title" value="${esc(draft.title)}" required placeholder="${uiText("jelly.field.title-placeholder")}" aria-label="${uiText("jelly.field.title")}">
      <span class="mw-toggle-group jelly-kinds" data-slot="toggle-group" role="group" aria-label="${uiText("jelly.field.kind")}">${(["event", "task"] as const).map((kind) => `<button type="button" class="mw-toggle" aria-pressed="${draft.kind === kind}" data-jelly-kind="${kind}">${uiText(KIND_KEY[kind])}</button>`).join("")}</span>
      <label class="jelly-line">${icon("clock")}<span class="jelly-grow">${uiText("jelly.item.all-day")}</span>${renderSwitch({ name: "all_day", checked: draft.allDay, attrs: { "data-jelly-all-day": true } })}</label>
      <div class="jelly-grid">
        <label>${uiText("jelly.field.start-date")}<input class="mw-input" type="date" data-mw-date name="start_date" value="${esc(draft.start_date)}" required></label>
        <label>${uiText("jelly.field.end-date")}<input class="mw-input" type="date" data-mw-date name="end_date" value="${esc(draft.end_date)}" required></label>
        ${draft.allDay ? "" : `<label>${uiText("jelly.field.start-time")}<input class="mw-input" type="time" data-mw-time name="start_time" value="${esc(draft.start_time)}" required></label>
        <label>${uiText("jelly.field.end-time")}<input class="mw-input" type="time" data-mw-time name="end_time" value="${esc(draft.end_time)}" required></label>`}
      </div>
      <button type="button" class="jelly-line jelly-repeat" data-jelly-act="repeat">${icon("refresh")}<span>${uiText("jelly.field.repeat")}</span><span class="jelly-rule"${draft.rule ? "" : " data-none"}>${esc(ruleText(draft))}</span>${icon("chevron-right")}</button>
      <label class="jelly-field">${uiText("jelly.field.reminder")}<input class="mw-input" type="number" name="reminder_minutes" min="0" max="10080" step="1" value="${esc(draft.reminder_minutes)}" placeholder="${uiText("jelly.field.no-reminder")}"></label>
      <div class="jelly-field"><span>${uiText("jelly.field.category")}</span>${categoryChips(state, "data-jelly-draft-category", id => draft.category_id === id)}</div>
      <label class="jelly-field"><span>${uiText("jelly.field.notes")}</span><textarea class="mw-textarea" name="notes" rows="3" data-fit placeholder="${uiText("jelly.field.notes-placeholder")}">${esc(draft.notes)}</textarea></label>
    </form>
    <p class="jelly-form-error" role="alert" hidden></p>
    <footer>${existing ? button(uiText.text("jelly.item.delete"), { "data-jelly-act": "delete-item" }, { icon: "trash" }) : ""}${existing && draft.kind === "task" ? button(done ? uiText.text("jelly.item.reopen") : uiText.text("jelly.item.complete"), { "data-jelly-act": "complete-item" }, { icon: "check" }) : ""}<span class="jelly-grow"></span>
      ${button(uiText.text("jelly.action.cancel"), { "data-jelly-act": "cancel" }, { variant: "secondary" })}${button(uiText.text("jelly.action.save"), { "data-jelly-save": true, form: "jelly-item-form" }, { variant: "primary", type: "submit" })}</footer>
  </div>`;
}

export function renderCategories(state: JellyState): string {
  const rows = state.categories.map((category) => {
    const fixed = category.id === "uncategorized";
    const swatches = TONES.map(tone =>
      `<button type="button" class="jelly-swatch" data-tone="${tone}" style="--jelly-c:${TONE_COLORS[tone]}" aria-pressed="${category.color.toLowerCase() === TONE_COLORS[tone].toLowerCase()}" aria-label="${uiText(TONE_KEY[tone])}" data-jelly-colour="${tone}" data-jelly-category="${esc(category.id)}"></button>`).join("");
    return `<li class="jelly-cat-row" data-jelly-category-row="${esc(category.id)}"><i class="jelly-dot" style="--jelly-c:${colour(state, category.id)}"></i>
      ${fixed ? `<span class="jelly-grow">${esc(categoryName(category))}</span>` : `<input class="mw-input jelly-grow" value="${esc(category.name)}" data-jelly-category-name="${esc(category.id)}" aria-label="${uiText("jelly.category.name")}">`}
      <span class="jelly-swatches">${swatches}</span>${fixed ? "" : button(uiText.text("jelly.category.delete"), { "data-jelly-category-delete": category.id }, { icon: "trash", iconOnly: true })}${
        category.other_name ? renderNote({ text: uiText.text("jelly.category.other-edit", { name: category.other_name }), className: "jelly-other-edit jelly-cat-other" }) : ""}</li>`;
  }).join("");
  return `<ul class="jelly-cats">${rows}</ul>`;
}
