import { type AttrValue, cx, escapeHtml, renderAttrs } from "./html.js";
import { renderButton, icon, type PluginIconName, renderStateRing } from "./state-ring.js";
import { renderInput, renderChoice } from "./field.js";
import { activeUiIntlLocale, format, trySharedUiText, t, uiTextOrFallback as uiDefault } from "#ui-text";
import { firstDayOfWeek } from "../local-date.js";
import type { InteractionNextStep, StateRingState, InteractionBadge, InteractionAction, InteractionOption, InteractionReference, InteractionReferenceLabels, InteractionCalendar, InteractionControl, InteractionField, InteractionEvidence, InteractionQuestionView, InteractionOperationView } from "@molis-ai/molis-work-contracts/platform/ui";

/** Monday-first (ISO order) narrow weekday names in the active UI language. */
function defaultWeekdays(): readonly string[] {
  const intlLocale = activeUiIntlLocale();
  try {
    const formatter = new Intl.DateTimeFormat(intlLocale, { weekday: "narrow", timeZone: "UTC" });
    // 2024-01-01 is a Monday in UTC.
    return Array.from({ length: 7 }, (_, index) => formatter.format(new Date(Date.UTC(2024, 0, 1 + index))));
  } catch {
    return ["1", "2", "3", "4", "5", "6", "7"];
  }
}

/** The week's first day for the active UI language (1 = Monday … 7 = Sunday), or `requested` when it is a valid day. */
export function calendarFirstDay(requested?: number): number {
  return requested !== undefined && Number.isInteger(requested) && requested >= 1 && requested <= 7 ? requested : firstDayOfWeek(activeUiIntlLocale());
}

/**
 * A calendar's seven column heads: narrow weekday names in the active UI language (or the `weekdays` given, in ISO order,
 * Monday first), starting on `firstDay` (1 = Monday … 7 = Sunday; the language's own first day by default).
 */
export function calendarWeekdays(firstDay = calendarFirstDay(), weekdays: ReadonlyArray<string> = defaultWeekdays()): string[] {
  return Array.from({ length: 7 }, (_, column) => weekdays[(firstDay - 1 + column) % 7] ?? "");
}

function formatCalendarTitle(year: number, month: number): string {
  const intlLocale = activeUiIntlLocale();
  if (intlLocale) {
    try {
      return new Intl.DateTimeFormat(intlLocale, { year: "numeric", month: "long", timeZone: "UTC" }).format(
        new Date(Date.UTC(year, month, 1)),
      );
    } catch {
      // Fall through to neutral ISO year-month when the locale tag is unsupported.
    }
  }
  return `${year}-${String(month + 1).padStart(2, "0")}`;
}

function civilKey(year: number, month: number, date: number): string {
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
}

export function renderCalendar(options: {
  year: number;
  month: number;
  selected?: string;
  today?: string;
  compact?: boolean;
  labelledBy?: string;
  title?: string;
  /** Seven weekday labels in ISO order, Monday first; the calendar turns them to start on the week's first day. */
  weekdays?: ReadonlyArray<string>;
  /** First column, 1 = Monday … 7 = Sunday; defaults to the active UI locale's first day of the week. */
  firstDayOfWeek?: number;
  prevLabel?: string;
  nextLabel?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const firstDay = calendarFirstDay(options.firstDayOfWeek);
  const weekdays = calendarWeekdays(firstDay, options.weekdays ?? defaultWeekdays());
  const start = new Date(options.year, options.month, 1);
  // Date#getDay counts Sunday as 0; the week's first day 7 (Sunday) is the same column.
  const offset = (start.getDay() - (firstDay % 7) + 7) % 7;
  start.setDate(1 - offset);
  const daysInMonth = new Date(options.year, options.month + 1, 0).getDate();
  const rows = Math.ceil((offset + daysInMonth) / 7);
  const cells: string[] = [];
  for (let row = 0; row < rows; row++) {
    let line = "<tr>";
    for (let column = 0; column < 7; column++) {
      const day = new Date(start);
      day.setDate(start.getDate() + row * 7 + column);
      const key = civilKey(day.getFullYear(), day.getMonth(), day.getDate());
      const outside = day.getMonth() !== options.month;
      const current = options.today === key;
      const selected = options.selected === key;
      line += `<td class="${cx(outside && "mw-calendar__outside", selected && "is-selected")}" data-date="${key}"${
        current ? ' aria-current="date"' : ""
      }><button type="button" class="mw-calendar__day">${day.getDate()}</button></td>`;
    }
    line += "</tr>";
    cells.push(line);
  }
  const title = options.title ?? formatCalendarTitle(options.year, options.month);
  const prev = renderButton({
    variant: "ghost",
    size: "icon",
    icon: "back",
    iconOnly: true,
    label: options.prevLabel ?? trySharedUiText("common.pagination.previous") ?? "‹",
    attrs: { "data-calendar-step": "-1" },
  });
  const next = renderButton({
    variant: "ghost",
    size: "icon",
    icon: "chevron-right",
    iconOnly: true,
    label: options.nextLabel ?? trySharedUiText("common.pagination.next") ?? "›",
    attrs: { "data-calendar-step": "1" },
  });
  return `<section class="${cx("mw-calendar", options.compact && "mw-calendar--compact", options.className)}" data-slot="calendar" data-calendar-year="${options.year}" data-calendar-month="${options.month}"${
    options.labelledBy ? ` aria-labelledby="${escapeHtml(options.labelledBy)}"` : ` aria-label="${escapeHtml(title)}"`
  }${renderAttrs(options.attrs)}>
    <header class="mw-calendar__header"><span data-calendar-title>${escapeHtml(title)}</span><div class="mw-group">${prev}${next}</div></header>
    <table class="mw-calendar__grid"><thead><tr>${weekdays.map((day) => `<th>${escapeHtml(day)}</th>`).join("")}</tr></thead><tbody>${cells.join("")}</tbody></table>
  </section>`;
}

export function renderDatePicker(options: {
  name?: string;
  value?: string;
  placeholder?: string;
  openLabel?: string;
  className?: string;
  calendar: Parameters<typeof renderCalendar>[0];
}): string {
  return `<div class="${cx("mw-date-picker", options.className)}" data-slot="date-picker">
    <div class="mw-input-group">${renderInput({
      name: options.name,
      value: options.value,
      placeholder: options.placeholder ?? trySharedUiText("common.interaction.choose-date") ?? "YYYY-MM-DD",
      attrs: { "data-date-picker-input": true, autocomplete: "off" },
    })}${renderButton({
      variant: "ghost",
      size: "icon",
      icon: "calendar",
      iconOnly: true,
      label: options.openLabel ?? trySharedUiText("common.interaction.open-calendar") ?? "…",
      attrs: { "data-date-picker-open": true },
    })}</div>
    ${renderCalendar({ ...options.calendar, className: cx("mw-date-picker__popup", options.calendar.className) })}
  </div>`;
}

export function calendarTitle(year: number, month: number): string {
  return formatCalendarTitle(year, month);
}

export type ChartSeries = {
  name: string;
  /** What was observed, in order; every series of one chart covers the same period. `null`: nothing was recorded there, and the line breaks. */
  values: readonly (number | null)[];
  /** The series' own figure, said with its unit and change: “128 次，比上周多 12%”. */
  summary: string;
};

const round = (value: number) => Math.round(value * 100) / 100;

/** The runs of a series that have no gap in them, each value with its place in the whole. */
function unbroken(values: readonly (number | null)[]): Array<Array<{ at: number; value: number }>> {
  const runs: Array<Array<{ at: number; value: number }>> = [];
  let run: Array<{ at: number; value: number }> | undefined;
  values.forEach((value, at) => {
    if (value === null) { run = undefined; return; }
    if (!run) runs.push(run = []);
    run.push({ at, value });
  });
  return runs;
}

/**
 * How one or two series changed over a period, and where the first crossed a reference. The conclusion is said in words
 * above the plot, each series is named with its figure, the two lines differ by style as well as colour, and a reference
 * is a dotted line named in the legend, with the crossings marked. Nothing here depends on pointing at the chart.
 * A plugin that draws charts or figures declares `ui.style_features: ["charts"]` for their rules.
 */
export function renderTrendChart(options: {
  /** The conclusion, as a sentence: what the chart shows. */
  caption: string;
  series: readonly [ChartSeries] | readonly [ChartSeries, ChartSeries];
  /** The first and last moments of the period, as they are shown under the plot. */
  start: string;
  end: string;
  /** A value the first series is read against, with its name and figure: “预算 100 次”. */
  reference?: { value: number; label: string };
  /** Where each observation stands between the start (0) and the end (1), when they are not evenly spaced. */
  positions?: readonly number[];
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const all = options.series.flatMap(series => series.values.filter(value => value !== null)).concat(options.reference ? [options.reference.value] : []);
  const low = Math.min(...all), high = Math.max(...all), span = high - low || 1;
  // The plot keeps a tenth of its height clear above and below, so a line at an extreme is not drawn on the frame.
  const y = (value: number) => round(90 - ((value - low) / span) * 80);
  const x = (at: number, count: number) => round((options.positions?.[at] ?? (count > 1 ? at / (count - 1) : 0.5)) * 100);
  const lines = options.series.map((series, index) => unbroken(series.values).map(run => {
    const points = run.map(({ at, value }) => `${x(at, series.values.length)},${y(value)}`);
    // One observation between two gaps is a point: a line of no length with a round cap.
    return `<polyline class="mw-chart__line mw-chart__line--${index + 1}" points="${(points.length === 1 ? [points[0], points[0]] : points).join(" ")}"/>`;
  }).join("")).join("");
  const reference = options.reference;
  const first = options.series[0];
  const over = reference
    ? first.values.map((value, at) => value !== null && value > reference.value ? `<i class="mw-chart__over" style="inset-inline-start:${x(at, first.values.length)}%;inset-block-start:${y(value)}%"></i>` : "").join("")
    : "";
  const key = (line: string) => `<svg class="mw-chart__key ${line}" viewBox="0 0 18 2" aria-hidden="true"><line x1="0" y1="1" x2="18" y2="1"/></svg>`;
  const legend = options.series.map((series, index) => `<li>${key(`mw-chart__line--${index + 1}`)}<span>${escapeHtml(series.name)}</span><strong>${escapeHtml(series.summary)}</strong></li>`).join("")
    + (reference ? `<li>${key("mw-chart__ref")}<span>${escapeHtml(reference.label)}</span></li>` : "");
  return `<figure class="${cx("mw-chart", options.className)}"${renderAttrs(options.attrs)}>
    <figcaption>${escapeHtml(options.caption)}</figcaption>
    <ul class="mw-chart__legend">${legend}</ul>
    <div class="mw-chart__plot">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${reference ? `<line class="mw-chart__ref" x1="0" y1="${y(reference.value)}" x2="100" y2="${y(reference.value)}"/>` : ""}${lines}</svg>
      ${over}
    </div>
    <div class="mw-chart__axis"><span>${escapeHtml(options.start)}</span><span>${escapeHtml(options.end)}</span></div>
  </figure>`;
}

/**
 * How a whole is divided among a few kinds that do not overlap: one bar in segments, and under it every kind with its
 * count and its share of the named whole. The rows are in the bar's order, so the reading does not depend on colour.
 */
export function renderShareBar(options: {
  /** The conclusion, as a sentence. */
  caption: string;
  /** What the shares are of, with its figure: “共 240 份回答”. */
  total: string;
  parts: ReadonlyArray<{ name: string; value: string; /** 0–1 */ share: number; shareLabel: string }>;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const segments = options.parts.map((part, index) => part.share > 0 ? `<i class="mw-share__seg mw-share__seg--${(index % 5) + 1}" style="flex-grow:${round(part.share * 100)}"></i>` : "").join("");
  // What the parts leave of the whole is an empty length, so a bar of parts that do not reach it is not read as all of it. A rounding error is not one.
  const left = 1 - options.parts.reduce((sum, part) => sum + part.share, 0), rest = left > 0.005 ? `<i class="mw-share__rest" style="flex-grow:${round(left * 100)}"></i>` : "";
  const rows = options.parts.map((part, index) =>
    `<li><i class="mw-share__key mw-share__seg--${(index % 5) + 1}" aria-hidden="true"></i><span>${escapeHtml(part.name)}</span><span class="mw-num">${escapeHtml(part.value)}</span><strong class="mw-num">${escapeHtml(part.shareLabel)}</strong></li>`).join("");
  return `<figure class="${cx("mw-chart", "mw-share", options.className)}"${renderAttrs(options.attrs)}>
    <figcaption>${escapeHtml(options.caption)}</figcaption>
    <p class="mw-share__total">${escapeHtml(options.total)}</p>
    <div class="mw-share__bar" aria-hidden="true">${segments}${rest}</div>
    <ul class="mw-share__rows">${rows}</ul>
  </figure>`;
}

/**
 * The one figure a page leads with: a number in the largest size the product has, its unit beside it, and how it moved.
 * A page the platform or a plugin lays out has at most one, and every other number on it is a step or more smaller; a block a person
 * places (`renderPresentationBlock`) is drawn smaller, because they may place several.
 */
export function renderFigure(options: {
  value: string;
  unit?: string;
  /** How it moved against a named period: the arrow says which way, the colour whether that is good; without `good` it is neither. */
  change?: { direction: "up" | "down"; good?: boolean; label: string };
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const change = options.change
    ? `<span class="mw-figure__change"${options.change.good === undefined ? "" : ` data-good="${options.change.good}"`}><i aria-hidden="true">${options.change.direction === "up" ? "↑" : "↓"}</i>${escapeHtml(options.change.label)}</span>`
    : "";
  return `<p class="${cx("mw-figure", options.className)}"${renderAttrs(options.attrs)}><strong class="mw-num">${escapeHtml(options.value)}</strong>${options.unit ? `<span>${escapeHtml(options.unit)}</span>` : ""}${change}</p>`;
}

/**
 * A few counts side by side, each against the same moment of an earlier period: flat, thin columns with a rounded head,
 * the current one in ink, and the earlier value as a short line across its column. The highest column and the current
 * one carry their figures; the others show theirs on hover or focus. On touch all figures are visible and a tap shows
 * the comparison. Every column says both in its label.
 */
export function renderColumnChart(options: {
  /** The conclusion, as a sentence. */
  caption: string;
  /** What a column is, and what the short line is: “本周每天”, “上周同一天”. A chart with one kind of column under a title that says it needs no key. */
  series?: string;
  compare?: string;
  /** `null`: nothing was recorded. The column is left out and `valueLabel` says so. */
  columns: ReadonlyArray<{ label: string; value: number | null; valueLabel: string; compare?: number; compareLabel?: string; current?: boolean }>;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const high = Math.max(1, ...options.columns.flatMap(column => [column.value ?? 0, column.compare ?? 0]));
  const peak = options.columns.reduce((best, column, at) => (column.value ?? -1) > (options.columns[best]!.value ?? -1) ? at : best, 0);
  const columns = options.columns.map((column, at) => {
    const parts = [column.label, column.valueLabel, column.compareLabel].filter((part): part is string => Boolean(part));
    const said = uiDefault(new Intl.ListFormat(activeUiIntlLocale() || undefined).format(parts), () => format.list.text(parts));
    const compare = column.compare === undefined ? "" : `<i class="mw-columns__compare" style="inset-block-end:${round((column.compare / high) * 100)}%"></i>`;
    return `<li tabindex="0" aria-label="${escapeHtml(said)}"${column.current ? ' data-current="true"' : ""}${at === peak ? ' data-peak="true"' : ""}${column.value === null ? ' data-missing="true"' : ""}>
      <span class="mw-columns__track"><i class="mw-columns__bar" style="block-size:${round(((column.value ?? 0) / high) * 100)}%"><span class="mw-columns__value mw-num">${escapeHtml(column.valueLabel)}${column.compareLabel ? `<small>${escapeHtml(column.compareLabel)}</small>` : ""}</span></i>${compare}</span>
      <span class="mw-columns__label">${escapeHtml(column.label)}</span></li>`;
  }).join("");
  const legend = `${options.series ? `<li><i class="mw-columns__key" aria-hidden="true"></i><span>${escapeHtml(options.series)}</span></li>` : ""}${options.compare ? `<li><i class="mw-columns__key mw-columns__key--compare" aria-hidden="true"></i><span>${escapeHtml(options.compare)}</span></li>` : ""}`;
  return `<figure class="${cx("mw-chart", "mw-columns", options.className)}"${renderAttrs(options.attrs)}>
    <figcaption>${escapeHtml(options.caption)}</figcaption>
    ${legend ? `<ul class="mw-chart__legend">${legend}</ul>` : ""}
    <ol class="mw-columns__plot">${columns}</ol>
  </figure>`;
}

/** A small line beside a figure that says which way it has been going: the observations joined as they are, the last one marked. */
export function renderSparkline(options: { values: readonly number[]; label: string; className?: string }): string {
  const low = Math.min(...options.values), span = (Math.max(...options.values) - low) || 1, last = options.values.length - 1;
  const point = (value: number, at: number) => `${round(last > 0 ? (at / last) * 80 : 40)},${round(21 - ((value - low) / span) * 18)}`;
  const points = options.values.map(point);
  const end = points.at(-1)?.split(",");
  const mark = end ? `<circle cx="${end[0]}" cy="${end[1]}" r="2.5"/>` : "";
  return `<svg class="${cx("mw-spark", options.className)}" viewBox="0 0 80 24" role="img" aria-label="${escapeHtml(options.label)}"><polyline points="${points.join(" ")}"/>${mark}</svg>`;
}

/**
 * How much happened on each day of several weeks: a grid of flat cells in five steps of one ink, a row a weekday and a
 * column a week. Each cell names its day and figure; the conclusion is the caption.
 */
export function renderHeatGrid(options: {
  caption: string;
  rows: ReadonlyArray<{ label: string; cells: ReadonlyArray<{ level: 0 | 1 | 2 | 3 | 4; label: string }> }>;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const width = Math.max(1, ...options.rows.map(row => row.cells.length));
  const rows = options.rows.map(row => `<span class="mw-heat__label">${escapeHtml(row.label)}</span>${row.cells.map(cell => `<i data-level="${cell.level}" role="img" aria-label="${escapeHtml(cell.label)}" title="${escapeHtml(cell.label)}"></i>`).join("")}`).join("");
  return `<figure class="${cx("mw-chart", "mw-heat", options.className)}"${renderAttrs(options.attrs)}>
    <figcaption>${escapeHtml(options.caption)}</figcaption>
    <div class="mw-heat__grid" style="--mw-heat-columns:${width}">${rows}</div>
  </figure>`;
}

export type {
  InteractionTone, InteractionBadge, InteractionAction, InteractionOption,
  InteractionReference, InteractionReferenceLabels, InteractionCalendar, InteractionControl,
  InteractionField, InteractionEvidence, InteractionQuestionView, InteractionOperationView,
} from "@molis-ai/molis-work-contracts/platform/ui";

/** `max`: draw that many steps in the caller's order and fold the rest into one button whose words `more(n)` gives. */
export interface InteractionNextStepsOptions { max?: number; more?: (count: number) => string }

const esc = escapeHtml;

/** Ids are raw strings here and escaped exactly once, where they are written into an attribute. */
const fieldId = (scope: string, id: string, part = "") => `${scope}-${id}${part ? `-${part}` : ""}`;

export function renderInteractionAction(action: InteractionAction & { icon?: PluginIconName; iconOnly?: boolean }): string {
  return renderButton({
    label: action.label, variant: action.variant === "primary" || action.variant === "ghost" ? action.variant : "secondary",
    type: action.type === "submit" ? "submit" : "button", disabled: action.disabled,
    icon: action.icon, iconOnly: action.iconOnly, href: action.href, attrs: { "data-ix-action": action.href ? undefined : action.id,
      "data-ix-press": action.press, "data-return-setup": action.return_setup },
  });
}

const actionRow = (actions: InteractionAction[] | undefined, hook: string, end = false) =>
  actions?.length ? `<div class="${cx("mw-ix-actions", end && "mw-ix-actions--end")}" ${hook}>${actions.map(renderInteractionAction).join("")}</div>` : "";

export function renderInteractionBadge(badge: InteractionBadge | undefined): string {
  return badge ? `<span class="mw-ix-badge" data-ix-badge data-tone="${esc(badge.tone)}">${badge.state === null ? "" : renderStateRing({ state: badge.state ?? ({ quiet: "idle", waiting: "answer", progress: "doing", done: "done", failed: "failed" } as const)[badge.tone] })}${esc(badge.label)}</span>` : `<span class="mw-ix-badge" data-ix-badge></span>`;
}

function rows(pairs: Array<[string, string]>): string {
  return pairs.map(([label, value]) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`).join("");
}

/**
 * An option group: options with a difference to explain render as option cards, short ones as choices.
 * One pick is a radio group (`role="radio"` + `aria-checked`, so a screen reader hears that the options exclude each
 * other); several picks are toggle buttons (`aria-pressed`) in a plain group. A client moves between radios with the
 * arrow keys (roving focus); see the interaction behaviour module.
 */
export function renderInteractionOptions(options: InteractionOption[], group: { id: string; labelledBy?: string; describedBy?: string; multiple?: boolean; recommendedLabel?: string }): string {
  const described = options.some(option => option.description || option.recommended);
  const radio = !group.multiple;
  const state = (selected: boolean | undefined) => radio ? ` role="radio" aria-checked="${selected ? "true" : "false"}"` : ` aria-pressed="${selected ? "true" : "false"}"`;
  const recommendedLabel = group.recommendedLabel ?? uiDefault("Recommended", () => t.text("common.interaction.recommended"));
  const body = options.map(option => described
    ? `<button type="button" class="mw-ix-option" data-ix-option="${esc(option.value)}"${state(option.selected)}${option.disabled ? " disabled" : ""}>
        <span class="mw-ix-option__top"><span class="mw-ix-option__title">${esc(option.label)}</span>${option.recommended ? `<span class="mw-ix-tag">${esc(recommendedLabel)}</span>` : ""}<span class="mw-ix-option__check" aria-hidden="true">${icon("check")}</span></span>
        ${option.description ? `<span class="mw-ix-option__desc">${esc(option.description)}</span>` : ""}</button>`
    : renderChoice({ label: option.label, role: radio ? "radio" : undefined, selected: option.selected,
        attrs: { "data-ix-option": option.value, disabled: option.disabled } })).join("");
  return `<div class="${described ? "mw-ix-options" : "mw-choice-group mw-ix-choices"}" role="${radio ? "radiogroup" : "group"}" tabindex="-1" id="${esc(group.id)}" data-ix-options${group.multiple ? ` data-ix-multiple` : ""} data-ix-focus${
    renderAttrs({ "aria-labelledby": group.labelledBy, "aria-describedby": group.describedBy })}>${body}</div>`;
}

function calendarPopup(calendar: InteractionCalendar | undefined, selected: string): string {
  if (!calendar?.months.length) return "";
  const pages = calendar.months.map(({ year, month }, index) => renderCalendar({ year, month, today: calendar.today, selected, compact: true,
    attrs: { "data-ix-calendar-page": index, hidden: index > 0 || undefined } })).join("");
  const label = calendar.label ?? uiDefault("Choose date", () => t.text("common.interaction.choose-date"));
  return `<div class="mw-ix-calendar" data-ix-calendar role="dialog" aria-label="${esc(label)}" hidden>${pages}</div>`;
}

function dateControl(control: { value: string; weekday?: string; placeholder?: string; calendar?: InteractionCalendar; calendarLabel?: string }, input: Record<string, AttrValue>): string {
  return `<span class="mw-ix-date" data-ix-date><input class="mw-input mw-ix-date__input" data-slot="input"${renderAttrs({ type: "text", value: control.value, placeholder: control.placeholder ?? "YYYY-MM-DD", autocomplete: "off", inputmode: "numeric", ...input })}>
    <span class="mw-ix-weekday" data-ix-weekday aria-hidden="true">${esc(control.weekday ?? "")}</span>${control.calendar ? renderButton({
      label: control.calendarLabel ?? uiDefault("Open calendar", () => t.text("common.interaction.open-calendar")), icon: "calendar", iconOnly: true, variant: "ghost", attrs: { "data-ix-calendar-open": true, "aria-expanded": "false" } }) : ""}${calendarPopup(control.calendar, control.value)}</span>`;
}

function control(scope: string, field: InteractionField): string {
  const id = fieldId(scope, field.id);
  // The error slot always exists (hidden while empty); the hint only when there is one, so nothing points at a missing id.
  const describedBy = `${field.hint ? `${fieldId(scope, field.id, "hint")} ` : ""}${fieldId(scope, field.id, "error")}`;
  const value = { "data-ix-value": field.id, "data-ix-focus": true, "aria-describedby": describedBy };
  const c = field.control;
  switch (c.kind) {
    case "choice": return renderInteractionOptions(c.options, { id, labelledBy: fieldId(scope, field.id, "label"), describedBy, multiple: c.multiple, recommendedLabel: c.recommendedLabel }) + (c.other
      ? `<label class="mw-ix-other"><span>${esc(c.other.label)}</span><input class="mw-input" data-slot="input"${renderAttrs({ type: "text", value: c.other.value, placeholder: c.other.placeholder, autocomplete: "off", "data-ix-other": field.id, "aria-describedby": describedBy })}></label>` : "");
    case "text": return c.multiline
      ? `<textarea class="mw-textarea mw-ix-text" data-slot="textarea" rows="2"${renderAttrs({ id, placeholder: c.placeholder, ...value })}>${esc(c.value)}</textarea>`
      : `<input class="mw-input mw-ix-text" data-slot="input"${renderAttrs({ id, type: "text", value: c.value, placeholder: c.placeholder, autocomplete: "off", ...value })}>`;
    case "number": {
      const step = c.step ?? 1;
      const [less, more] = c.stepLabels ?? [
        uiDefault(`Decrease by ${step}`, () => t.text("common.interaction.step-decrease", { step })),
        uiDefault(`Increase by ${step}`, () => t.text("common.interaction.step-increase", { step })),
      ];
      const stepper = (sign: 1 | -1) => renderButton({ label: sign > 0 ? more : less, icon: sign > 0 ? "plus" : "minus", iconOnly: true, variant: "ghost", attrs: { "data-ix-step-by": sign * step } });
      // The unit is read with the field (after its label), so a screen reader hears "时长, 分钟", not a bare number.
      const unit = c.unit ? fieldId(scope, field.id, "unit") : "";
      return `<span class="mw-ix-number-row"><span class="mw-number mw-ix-number">${stepper(-1)}<input class="mw-input" data-slot="input"${renderAttrs({ id, type: "text", value: c.value, placeholder: c.placeholder, inputmode: c.integer ? "numeric" : "decimal", autocomplete: "off", "data-ix-min": c.min, "data-ix-max": c.max, ...value, ...(unit ? { "aria-describedby": `${unit} ${describedBy}` } : {}) })}>${stepper(1)}</span>${unit ? `<span class="mw-ix-unit" id="${esc(unit)}">${esc(c.unit!)}</span>` : ""}</span>`;
    }
    case "date": return dateControl(c, { id, ...value });
    case "datetime": return `<span class="mw-ix-when">${dateControl({ ...c, value: c.date }, { id: `${id}-date`, "data-ix-part": "date", "data-ix-focus": true, "aria-label": c.dateLabel ?? uiDefault("Date", () => t.text("common.interaction.date")), "aria-describedby": describedBy })}<span class="mw-ix-clock"><input class="mw-input mw-ix-time" data-slot="input"${
      renderAttrs({ id, type: "text", value: c.time, placeholder: "10:00", inputmode: "numeric", autocomplete: "off", "data-ix-part": "time", "aria-label": c.timeLabel ?? uiDefault("Time (24-hour)", () => t.text("common.interaction.time-24h")), "aria-describedby": describedBy })}><span class="mw-ix-zone">${esc(c.zone)}</span></span></span>`;
    case "reference": return referenceControl(id, c, describedBy);
  }
}

function defaultReferenceLabels(): Required<Omit<InteractionReferenceLabels, "found">> {
  return {
    remove: uiDefault("Remove", () => t.text("common.interaction.ref-remove")),
    empty: uiDefault("No matches found", () => t.text("common.interaction.ref-empty")),
    failed: uiDefault("Search is unavailable right now. Try again shortly.", () => t.text("common.interaction.ref-failed")),
    full: uiDefault("Selection limit reached", () => t.text("common.interaction.ref-full")),
  };
}

/** One picked object; the shared client draws the same when the person picks one. */
export const renderInteractionReferenceChip = (ref: InteractionReference, remove = defaultReferenceLabels().remove): string =>
  `<li class="mw-ix-chip" data-ix-reference="${esc(ref.value)}"><span>${esc(ref.label)}</span><button type="button" data-ix-unpick aria-label="${esc(`${remove} ${ref.label}`)}">${icon("x")}</button></li>`;

/** The picked objects, then a search box whose results (a listbox the client fills) are offered as the person types. */
function referenceControl(id: string, c: Extract<InteractionControl, { kind: "reference" }>, describedBy: string): string {
  const labels = { ...defaultReferenceLabels(), ...c.labels };
  return `<div class="mw-ix-refs"${renderAttrs({ "data-ix-references": true, "data-ix-ref-source": c.source, "data-ix-multiple": c.multiple === true, "data-ix-ref-max": c.multiple ? c.max : 1, "data-ix-ref-labels": JSON.stringify(labels) })}>
    <ul class="mw-ix-picked" data-ix-picked>${c.picked.map(ref => renderInteractionReferenceChip(ref, labels.remove)).join("")}</ul><template data-ix-chip>${renderInteractionReferenceChip({ value: "", label: "" }, labels.remove)}</template>
    <span class="mw-input-group mw-ix-ref-search" data-slot="input-group">${icon("search")}<input class="mw-input" data-slot="input"${renderAttrs({ id, type: "text", role: "combobox", "aria-autocomplete": "list", "aria-expanded": "false",
      "aria-controls": `${id}-results`, autocomplete: "off", placeholder: c.placeholder, "data-ix-ref-query": true, "data-ix-focus": true, "aria-describedby": `${id}-status ${describedBy}` })}></span>
    <ul class="mw-menu mw-ix-ref-results" role="listbox" id="${esc(`${id}-results`)}" hidden></ul><template data-ix-ref-row><li class="mw-menu__item mw-ix-ref" role="option" tabindex="-1" aria-selected="false"><span></span><span class="mw-ix-ref__meta"></span></li></template><p class="mw-ix-ref-status" id="${esc(`${id}-status`)}" data-ix-ref-status aria-live="polite"></p></div>`;
}

/** What a control holds now, as its one-line answer reads it. The shared client (`interactionAnswers`) writes the same from the controls. */
function answerText(c: InteractionControl): string {
  const list = (items: string[]) => items.length > 1 ? format.list.text(items) : items[0] ?? "";
  switch (c.kind) {
    case "choice": {
      const other = c.other?.value.trim();
      return list([...c.options.filter(option => option.selected).map(option => option.label), ...(other ? [other] : [])]);
    }
    case "reference": return list(c.picked.map(ref => ref.label));
    case "number": return [c.value, c.value && c.unit].filter(Boolean).join(" ");
    case "date": return [c.value, c.weekday].filter(Boolean).join(" ");
    case "datetime": return [c.date, c.weekday, c.time].filter(Boolean).join(" ");
    case "text": return c.value;
  }
}

/** One question of an `answers` card: its line, and its control folded under it. */
function renderInteractionAnswer(scope: string, field: InteractionField, optionalLabel?: string, clearLabel?: string): string {
  const more = fieldId(scope, field.id, "more");
  return `<div class="mw-ix-ask" data-ix-asked><button type="button" class="mw-ix-ask__line" data-ix-ask aria-expanded="false" aria-controls="${esc(more)}"><span class="mw-ix-ask__question">${esc(field.label)}</span>
    <span class="mw-ix-ask__answer"><span data-ix-answer data-blank="${esc(uiDefault("No answer yet", () => t.text("common.interaction.no-answer")))}">${esc(answerText(field.control))}</span>${icon("chevron-down")}</span></button>
    <div class="mw-ix-ask__more" id="${esc(more)}" inert><div>${renderInteractionField(scope, field, optionalLabel, clearLabel)}</div></div></div>`;
}

/** An optional single choice can be emptied again before it is sent: a radio alone cannot be unpicked. */
export function renderInteractionField(
  scope: string,
  field: InteractionField,
  optionalLabel = uiDefault("Optional", () => t.text("common.interaction.optional")),
  clearLabel = uiDefault("Clear choice", () => t.text("common.interaction.clear-choice")),
): string {
  const c = field.control, group = c.kind === "choice";
  const labelId = fieldId(scope, field.id, "label");
  const label = group ? `<span id="${esc(labelId)}">${esc(field.label)}</span>` : `<label id="${esc(labelId)}" for="${esc(fieldId(scope, field.id))}">${esc(field.label)}</label>`;
  return `<div class="mw-ix-row" data-ix-field="${esc(field.id)}">
    <div class="mw-ix-label">${label}${field.optional ? `<span class="mw-ix-optional">${esc(optionalLabel)}</span>` : ""}${field.refreshed ? `<span class="mw-ix-refreshed" data-ix-refreshed>${esc(field.refreshed)}</span>` : ""}</div>
    <div class="mw-ix-control">${control(scope, field)}${group && field.optional && !c.multiple
      ? renderButton({ label: clearLabel, variant: "ghost", attrs: { "data-ix-clear": true, "aria-describedby": labelId } }) : ""}${field.notice ? `<div class="mw-ix-notice" data-ix-notice><p data-ix-notice-text>${esc(field.notice.text)}</p>${actionRow(field.notice.actions, "")}</div>` : ""}
      ${field.hint ? `<p class="mw-ix-hint" id="${esc(fieldId(scope, field.id, "hint"))}">${esc(field.hint)}</p>` : ""}<p class="mw-ix-error" id="${esc(fieldId(scope, field.id, "error"))}" data-ix-error${field.error ? "" : " hidden"}>${esc(field.error ?? "")}</p></div>
  </div>`;
}

const heading = (scope: string, view: { kicker: string; title: string; state?: StateRingState; badge?: InteractionBadge; about?: string }, glyph: PluginIconName, extra = "") =>
  `<header class="mw-ix-head"><div class="mw-ix-heading"><span class="mw-ix-kicker">${view.state ? renderStateRing({ state: view.state }) : icon(glyph)}<span data-ix-kicker>${esc(view.kicker)}</span></span><h3 id="${esc(`${scope}-title`)}">${esc(view.title)}</h3>${view.about ? `<p class="mw-ix-about" data-ix-about>${esc(view.about)}</p>` : ""}</div>${renderInteractionBadge(view.badge)}${extra}</header>`;

const targetLine = (t: { prefix: string; label: string; version?: string; changed?: boolean }) =>
  `<p class="mw-ix-target">${icon("target")}<span>${esc(t.prefix)}</span><strong>${esc(t.label)}</strong>${t.version ? `<span class="mw-ix-version" data-ix-version${t.changed ? " data-changed" : ""}>${esc(t.version)}</span>` : ""}</p>`;

const evidenceBlock = (evidence: InteractionEvidence | undefined) => evidence?.rows.length
  ? `<details class="mw-ix-evidence" data-ix-evidence><summary>${esc(evidence.label)}</summary><dl>${rows(evidence.rows)}</dl></details>` : "";

/** The questionnaire card. An answered question shows its summary; its form is kept hidden for reopening. */
export function renderInteractionQuestion(view: InteractionQuestionView): string {
  const scope = view.id;
  const banner = view.banner ? `<div class="mw-ix-banner" data-ix-banner data-tone="${esc(view.banner.tone)}"><p data-ix-banner-text>${esc(view.banner.text)}</p>${actionRow(view.banner.actions, "")}</div>` : "";
  const form = `<form class="mw-ix-form" novalidate data-ix-form${view.answered ? " hidden" : ""}>${view.intro ? `<p class="mw-ix-intro">${esc(view.intro)}</p>` : ""}
    <fieldset class="mw-ix-fields" data-ix-fields><legend class="mw-sr-only">${esc(view.title)}</legend>${view.fields.map(field => (view.layout === "answers" ? renderInteractionAnswer : renderInteractionField)(scope, field, view.optionalLabel, view.clearLabel)).join("")}</fieldset>
    <footer class="mw-ix-foot"><p class="mw-ix-note" data-ix-note role="status"${view.footer.error ? ' data-tone="error"' : ""}>${esc(view.footer.note)}</p>${view.footer.keys ? `<kbd class="mw-ix-keys">${esc(view.footer.keys)}</kbd>` : ""}${actionRow(view.footer.actions, "")}</footer></form>`;
  const answered = view.answered ? `<div class="mw-ix-answered" data-ix-answered><dl data-ix-summary>${rows(view.answered.rows)}</dl>${actionRow(view.answered.actions, "")}</div>` : "";
  return `<article class="mw-ix-card mw-ix-question" data-ix-question="${esc(scope)}" aria-labelledby="${esc(`${scope}-title`)}">${heading(scope, view, "question", view.collapse ? renderInteractionAction({ variant: "ghost", iconOnly: true, icon: "chevron-up", ...view.collapse }) : "")}${view.target ? targetLine(view.target) : ""}${banner}${form}${answered}${evidenceBlock(view.evidence)}</article>`;
}

/** The operation card: target and version first, then exactly the parameters that would run, its status and result. */
export function renderInteractionOperation(view: InteractionOperationView): string {
  const scope = view.id;
  const target = targetLine(view.target);
  const preview = view.preview ? `<section class="mw-ix-preview" data-ix-preview tabindex="-1" aria-labelledby="${esc(`${scope}-preview`)}"><h4 id="${esc(`${scope}-preview`)}">${esc(view.preview.title)}</h4><dl data-ix-summary>${rows(view.preview.rows)}</dl>${
    view.preview.note ? `<p class="mw-ix-hint" data-ix-preview-note>${esc(view.preview.note)}</p>` : ""}${actionRow(view.preview.actions, "data-ix-preview-actions", true)}</section>` : "";
  const status = view.status ? `<p class="mw-ix-status" data-ix-status role="status"${view.status.tone ? ` data-tone="${esc(view.status.tone)}"` : ""}>${view.status.busy ? '<span class="mw-spinner" aria-hidden="true"></span>' : ""}${esc(view.status.text)}</p>` : "";
  const result = view.result ? `<section class="mw-ix-result" data-ix-result tabindex="-1" aria-labelledby="${esc(`${scope}-result`)}"><span class="mw-ix-result__mark">${renderStateRing({ state: "done" })}</span><div class="mw-ix-result__body"><h4 id="${esc(`${scope}-result`)}">${esc(view.result.title)}</h4><p>${esc(view.result.body)}</p>${view.result.note ? `<p class="mw-ix-result__note" data-ix-result-note>${esc(view.result.note)}</p>` : ""}${
    actionRow(view.result.actions, "")}${view.result.details ? `<div class="mw-ix-result__details" data-ix-result-details><h5>${esc(view.result.details.title)}</h5><p data-ix-result-text>${esc(view.result.details.body)}</p></div>` : ""}</div></section>` : "";
  return `<article class="mw-ix-card mw-ix-operation" data-ix-operation="${esc(scope)}" tabindex="-1" aria-labelledby="${esc(`${scope}-title`)}">${heading(scope, view, "zap")}<div class="mw-ix-meta">${target}${
    view.impact ? `<p class="mw-ix-impact">${icon("info")}<span>${esc(view.impact)}</span></p>` : ""}</div>${view.fields?.length ? `<div class="mw-ix-fields" data-ix-fields>${view.fields.map(field => renderInteractionField(scope, field, view.optionalLabel, view.clearLabel)).join("")}</div>` : ""}${actionRow(view.actions, "data-ix-actions")}${preview}${status}${actionRow(view.recovery, "data-ix-recovery")}${result}${evidenceBlock(view.evidence)}</article>`;
}

/** Next steps beside a composer: at most one primary and one secondary; a busy step shows its progress. */
export function renderInteractionNextSteps(
  steps: InteractionNextStep[],
  label = uiDefault("Next steps", () => t.text("common.interaction.next-steps")),
  options?: InteractionNextStepsOptions,
): string {
  const max = options?.max;
  // Without a limit: one primary and one secondary, as beside a composer with a single next step.
  const shown = max === undefined ? [...steps.filter(step => step.primary !== false).slice(0, 1), ...steps.filter(step => step.primary === false).slice(0, 1)] : steps.slice(0, Math.max(0, max));
  const rest = max === undefined ? 0 : steps.length - shown.length;
  const more = rest > 0 && options?.more ? `<button type="button" class="mw-ix-step mw-ix-steps__more" data-ix-steps-more="${rest}" data-secondary>${esc(options.more(rest))}</button>` : "";
  return `<div class="mw-ix-steps" data-ix-steps data-overflow-fade role="group" aria-label="${esc(label)}">${shown.map((step, index) => `<button type="button" class="mw-ix-step" data-ix-step="${index}" data-ix-step-id="${esc(step.id)}" title="${esc(step.source)}"${
    step.primary === false ? " data-secondary" : ""}${step.waiting ? " data-waiting" : ""}${step.busy ? ' data-busy aria-busy="true"' : ""}${step.disabled || step.busy ? " disabled" : ""}><span class="mw-ix-step__glyph" aria-hidden="true">${icon("arrow")}</span><span class="mw-spinner mw-ix-step__spin" aria-hidden="true"></span>${
    step.waiting && step.waitingLabel ? `<span class="mw-sr-only">${esc(step.waitingLabel)}</span>` : ""}<span data-ix-step-label>${esc(step.label)}</span></button>`).join("")}${more}</div>`;
}

/** The mark inside a composer saying where its words go while a question waits. */
export function renderInteractionComposerTarget(label: string): string {
  return `<span class="mw-ix-into" data-ix-into>${icon("note")}${esc(label)}</span>`;
}
