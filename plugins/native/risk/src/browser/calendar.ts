import { parseClockTime } from "@molis-ai/molis-work-plugin-sdk/browser";
import { addLocalDays, localDate, renderCalendar } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ReviewPick, RiskPage, RiskReview } from "./views.js";

const pad = (value: number) => String(value).padStart(2, "0");
const DEFAULT_TIME = "09:00";

/** 9, 930, 9:30 and 09:30 are all a time of day; anything else is not. */
export function clock(text: string): string | null {
  return parseClockTime(text);
}

const localClock = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;

/** Reject a skipped hour instead of silently scheduling later. Keep the original instant if the same clock time occurs twice. */
export function customAt(day: string, time: string, previous?: string | null): string | null {
  if (!day || !time) return null;
  const matches = (at: Date) => Number.isFinite(at.getTime()) && localDate(at) === day && localClock(at) === time;
  if (previous && matches(new Date(previous))) return previous;
  const at = new Date(`${day}T${time}:00`);
  return matches(at) ? at.toISOString() : null;
}

/** Where the picker opens: on the review's own day and time while it is still ahead, else on this month with no day picked. */
export function reviewPick(review: RiskReview | null, now = new Date()): ReviewPick {
  const ahead = review?.at && Date.parse(review.at) > now.getTime() ? new Date(review.at) : null;
  const shown = ahead ?? now;
  return { focus: review?.focus ?? "", day: ahead ? localDate(ahead) : "", year: shown.getFullYear(), month: shown.getMonth(),
    time: ahead ? localClock(ahead) : DEFAULT_TIME };
}

/** A day already gone by, which Schedule would refuse. */
const pastDay = (day: string) => day < localDate();

/** The day `step` days from `day`, and the month it falls in. */
function stepDay(day: string, step: number): { day: string; year: number; month: number } {
  const next = addLocalDays(day, step);
  return { day: next, year: Number(next.slice(0, 4)), month: Number(next.slice(5, 7)) - 1 };
}

/** The month the picker shows; the page's own calendar in place of the system's date field (DESIGN.md「Components」). */
export function reviewCalendar(pick: ReviewPick): string {
  return renderCalendar({ year: pick.year, month: pick.month, selected: pick.day, today: localDate(), labelledBy: "rk-review-custom", className: "rk-calendar",
    prevLabel: globalThis.t.text("risk.review.month-previous"), nextLabel: globalThis.t.text("risk.review.month-next"), attrs: { "data-rk-calendar": "" } });
}

/**
 * What the drawn calendar cannot say by itself: each day's full name, which day is picked, that days already past cannot be picked
 * (Schedule refuses a time gone by), and one day that takes Tab (the picked one, else today, else the month's first open day).
 */
function settleCalendar(calendar: HTMLElement, pick: ReviewPick): void {
  const today = localDate();
  const days = [...calendar.querySelectorAll<HTMLTableCellElement>("td[data-date]")];
  for (const cell of days) {
    const day = cell.dataset.date ?? "", button = cell.querySelector<HTMLButtonElement>(".mw-calendar__day");
    if (!button) continue;
    button.setAttribute("aria-label", globalThis.format.date(day, "date"));
    button.setAttribute("aria-pressed", String(day === pick.day));
    button.disabled = pastDay(day);
    button.tabIndex = -1;
  }
  const open = days.filter(cell => !cell.querySelector<HTMLButtonElement>(".mw-calendar__day")?.disabled && !cell.classList.contains("mw-calendar__outside"));
  const stop = (open.find(cell => cell.dataset.date === pick.day) ?? open.find(cell => cell.dataset.date === today) ?? open[0])?.querySelector<HTMLButtonElement>(".mw-calendar__day");
  if (stop) stop.tabIndex = 0;
}

export function settleShownCalendar(page: RiskPage): void {
  const calendar = page.body.querySelector<HTMLElement>("[data-rk-calendar]");
  if (calendar && page.state.reviewPick) settleCalendar(calendar, page.state.reviewPick);
}

function focusCalendarDay(calendar: ParentNode, target: HTMLButtonElement): void {
  for (const day of calendar.querySelectorAll<HTMLButtonElement>(".mw-calendar__day")) day.tabIndex = day === target ? 0 : -1;
  target.focus();
}

/** The review picker's calendar is redrawn in place, so what is typed in the rest of the popover stays as it is. */
function repaintCalendar(page: RiskPage, pick: ReviewPick, focus?: string): void {
  const calendar = page.body.querySelector<HTMLElement>("[data-rk-calendar]");
  if (!calendar) return;
  calendar.outerHTML = reviewCalendar(pick);
  const next = page.body.querySelector<HTMLElement>("[data-rk-calendar]");
  if (!next) return;
  settleCalendar(next, pick);
  const day = focus ? next.querySelector<HTMLButtonElement>(`td[data-date="${CSS.escape(focus)}"] .mw-calendar__day`) : null;
  if (day) focusCalendarDay(next, day);
}

/** A preset only fills the form. Even a change of date needs an explicit save. */
export function pickPreset(pick: ReviewPick, days: number): void {
  if (days) {
    Object.assign(pick, stepDay(localDate(), days), { time: DEFAULT_TIME, preset: days });
  } else delete pick.preset;
}

/** A click in the calendar: a month back or forward, or a day picked (a day of the next or last month shows that month). */
export function onCalendar(page: RiskPage, target: Element): void {
  const pick = page.state.reviewPick;
  if (!pick) return;
  const step = target.closest<HTMLElement>("[data-calendar-step]");
  if (step) {
    const to = new Date(pick.year, pick.month + Number(step.dataset.calendarStep), 1);
    Object.assign(pick, { year: to.getFullYear(), month: to.getMonth() });
    repaintCalendar(page, pick);
    page.body.querySelector<HTMLElement>(`[data-rk-calendar] [data-calendar-step="${step.dataset.calendarStep === "1" ? "1" : "-1"}"]`)?.focus();
    return;
  }
  const button = target.closest<HTMLButtonElement>(".mw-calendar__day"), day = button?.closest<HTMLElement>("td[data-date]")?.dataset.date;
  if (!button || button.disabled || !day) return;
  delete pick.preset;
  for (const choice of page.body.querySelectorAll<HTMLElement>("[data-rk-act=preset]")) {
    const custom = !choice.dataset.rkValue;
    choice.setAttribute("aria-pressed", String(custom));
    choice.classList.toggle("is-current", custom);
  }
  Object.assign(pick, stepDay(day, 0));
  repaintCalendar(page, pick, day);
}

/**
 * Arrow keys walk the days (a week up or down), into the month before or after as they need to; the day reached takes the Tab stop.
 * A day gone by is not walked onto. With a modifier held the key is not the calendar's.
 */
export function onCalendarKey(page: RiskPage, key: KeyboardEvent): boolean {
  const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
  const pick = page.state.reviewPick, from = (key.target as Element).closest<HTMLElement>("[data-rk-calendar] td[data-date]")?.dataset.date;
  if (!pick || !from || !(key.key in steps) || key.altKey || key.ctrlKey || key.metaKey || key.shiftKey) return false;
  key.preventDefault();
  const to = stepDay(from, steps[key.key]!);
  if (pastDay(to.day)) return true;
  const calendar = page.body.querySelector<HTMLElement>("[data-rk-calendar]");
  const shown = calendar?.querySelector<HTMLButtonElement>(`td[data-date="${CSS.escape(to.day)}"]:not(.mw-calendar__outside) .mw-calendar__day`);
  if (calendar && shown) { focusCalendarDay(calendar, shown); return true; }
  Object.assign(pick, { year: to.year, month: to.month });
  repaintCalendar(page, pick, to.day);
  return true;
}
