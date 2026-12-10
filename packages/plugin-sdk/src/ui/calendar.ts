import { type AttrValue, cx, escapeHtml, renderAttrs } from "./html.js";
import { renderButton } from "./button.js";
import { renderInput } from "./field.js";
import { activeUiIntlLocale, trySharedUiText } from "./text.js";
import { firstDayOfWeek } from "../local-date.js";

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
