import { addLocalDays, format, localDate, renderCalendar, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { clock, renderClock, syncClock } from "./clock.js";

/**
 * A skipped reminder's new time, picked on the page's own calendar and time box rather than the system's date field (DESIGN.md
 * 「Components」). The day picked is kept on the group (`data-day`); the month shown is the calendar's.
 */
const GROUP = "[data-schedule-reschedule-at]";
const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/** The days it can be set for: from today to a year out, the bounds Schedule keeps (a time gone by, or more than a year away, is refused). */
function bounds(now = new Date()): { first: string; last: string } {
  const first = localDate(now);
  return { first, last: addLocalDays(first, 365) };
}

function calendar(year: number, month: number, picked: string): string {
  return renderCalendar({ year, month, ...picked ? { selected: picked } : {}, today: localDate(), compact: true, className: "schedule-calendar",
    prevLabel: uiText.text("schedule.calendar.previous"), nextLabel: uiText.text("schedule.calendar.next"), attrs: { "data-schedule-calendar": "" } });
}

/** The group under a skipped reminder's note (`noteId`), which it is read with: this month, no day picked yet, nine in the morning. */
export function renderReschedule(noteId: string, jobId: string): string {
  const now = new Date(), timeId = `schedule-reschedule-time-${jobId}`;
  return `<div class="schedule-reschedule" data-schedule-reschedule-at data-day="" role="group" aria-label="${uiText("schedule.field.reschedule-at")}" aria-describedby="${noteId}">
    ${calendar(now.getFullYear(), now.getMonth(), "")}
    <div class="schedule-reschedule__time"><label class="mw-field__label" for="${timeId}">${uiText("schedule.field.reschedule-time")}</label>${renderClock(`id="${timeId}" data-schedule-reschedule-time`, "09:00")}</div>
  </div>`;
}

/**
 * Draws the group's calendar on a month (the one shown when none is given) with today as it is now, and says what the drawn calendar
 * cannot: each day's full name, which day is picked, that days out of bounds cannot be picked, the month steps that would leave the
 * bounds, and the one day that takes Tab (the picked one, else today, else the month's first open day).
 */
function paint(group: HTMLElement, year?: number, month?: number): HTMLElement | null {
  const shown = group.querySelector<HTMLElement>("[data-schedule-calendar]");
  if (!shown) return null;
  const picked = group.dataset.day ?? "", { first, last } = bounds();
  shown.outerHTML = calendar(year ?? Number(shown.dataset.calendarYear), month ?? Number(shown.dataset.calendarMonth), picked);
  const drawn = group.querySelector<HTMLElement>("[data-schedule-calendar]")!;
  const days = [...drawn.querySelectorAll<HTMLElement>("td[data-date]")];
  for (const cell of days) {
    const day = cell.dataset.date ?? "", button = cell.querySelector<HTMLButtonElement>(".mw-calendar__day");
    if (!button) continue;
    button.setAttribute("aria-label", format.date(day, "date"));
    button.setAttribute("aria-pressed", String(day === picked));
    button.disabled = day < first || day > last;
    button.tabIndex = -1;
  }
  const monthOf = (day: string) => day.slice(0, 7), here = `${drawn.dataset.calendarYear}-${String(Number(drawn.dataset.calendarMonth) + 1).padStart(2, "0")}`;
  drawn.querySelectorAll<HTMLButtonElement>("[data-calendar-step]").forEach(step => {
    step.disabled = step.dataset.calendarStep === "-1" ? here <= monthOf(first) : here >= monthOf(last);
  });
  const open = days.filter(cell => !cell.classList.contains("mw-calendar__outside") && !cell.querySelector<HTMLButtonElement>(".mw-calendar__day")?.disabled);
  const stop = (open.find(cell => cell.dataset.date === picked) ?? open.find(cell => cell.dataset.date === first) ?? open[0])?.querySelector<HTMLButtonElement>(".mw-calendar__day");
  if (stop) stop.tabIndex = 0;
  return drawn;
}

/** A detail opened again: its calendar is drawn afresh, so today and the bounds are today's. */
export function settleReschedule(detail: ParentNode | undefined): void {
  const group = detail?.querySelector<HTMLElement>(GROUP);
  if (group) paint(group);
}

/** Shows the day the arrows reached, the month before or after when it is not on this one; the day takes the Tab stop. */
function reach(group: HTMLElement, day: string): void {
  let drawn = group.querySelector<HTMLElement>("[data-schedule-calendar]");
  const shown = (from: HTMLElement | null) => from?.querySelector<HTMLButtonElement>(`td[data-date="${day}"]:not(.mw-calendar__outside) .mw-calendar__day`);
  if (!shown(drawn)) drawn = paint(group, Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1);
  const target = shown(drawn);
  if (!drawn || !target) return;
  drawn.querySelectorAll<HTMLButtonElement>(".mw-calendar__day").forEach(other => { other.tabIndex = other === target ? 0 : -1; });
  target.focus();
}

/** The calendar's clicks (a month back or forward, a day picked) and its arrow keys, for every skipped reminder on the page. */
export function wireReschedule(root: HTMLElement, signal: AbortSignal): void {
  root.addEventListener("click", event => {
    const target = event.target as Element, group = target.closest<HTMLElement>(GROUP), shown = target.closest<HTMLElement>("[data-schedule-calendar]");
    if (!group || !shown) return;
    const step = target.closest<HTMLButtonElement>("[data-calendar-step]");
    if (step) {
      const by = Number(step.dataset.calendarStep), to = new Date(Number(shown.dataset.calendarYear), Number(shown.dataset.calendarMonth) + by, 1);
      const drawn = paint(group, to.getFullYear(), to.getMonth());
      const again = drawn?.querySelector<HTMLButtonElement>(`[data-calendar-step="${by}"]`);
      (again && !again.disabled ? again : drawn?.querySelector<HTMLButtonElement>('.mw-calendar__day[tabindex="0"]'))?.focus();
      window.molisCraft?.turn(drawn?.querySelector(".mw-calendar__grid") ?? null, by < 0);
      return;
    }
    const day = target.closest<HTMLButtonElement>(".mw-calendar__day");
    const picked = day && !day.disabled ? day.closest<HTMLElement>("td[data-date]")?.dataset.date : undefined;
    if (!picked) return;
    // Picked on its own month (a day of the month before or after shows that month).
    group.dataset.day = picked;
    paint(group, Number(picked.slice(0, 4)), Number(picked.slice(5, 7)) - 1);
    reach(group, picked);
  }, { signal });
  root.addEventListener("keydown", event => {
    const from = (event.target as Element).closest?.<HTMLElement>(`${GROUP} [data-schedule-calendar] td[data-date]`)?.dataset.date;
    const group = (event.target as Element).closest<HTMLElement>(GROUP);
    if (!from || !group || !(event.key in STEPS) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const to = addLocalDays(from, STEPS[event.key]!), { first, last } = bounds();
    if (to >= first && to <= last) reach(group, to);
  }, { signal });
}

/** The new time asked for on a skipped reminder's detail, or what is missing: a day, or a time of day that reads as one. */
export function rescheduleAt(detail: ParentNode | null | undefined): { readonly at: Date } | { readonly missing: "day" | "time"; readonly box?: HTMLInputElement } {
  const group = detail?.querySelector<HTMLElement>(GROUP), box = group?.querySelector<HTMLInputElement>("[data-schedule-reschedule-time]") ?? undefined;
  const day = group?.dataset.day ?? "", time = box ? clock(box.value) : null;
  if (!day) return { missing: "day" };
  if (!time) return { missing: "time", ...box ? { box } : {} };
  return { at: new Date(`${day}T${time}:00`) };
}

/**
 * The page read again redraws every detail; a new time half picked on a skipped reminder (its day, the month shown, what is in its
 * time box) is carried onto the redrawn detail rather than lost.
 */
export function keepReschedule(from: ParentNode, to: ParentNode): void {
  for (const group of from.querySelectorAll<HTMLElement>(`[data-schedule-detail] ${GROUP}`)) {
    const id = group.closest<HTMLElement>("[data-schedule-detail]")?.dataset.scheduleDetail;
    const next = [...to.querySelectorAll<HTMLElement>("[data-schedule-detail]")].find(detail => detail.dataset.scheduleDetail === id)?.querySelector<HTMLElement>(GROUP);
    const shown = group.querySelector<HTMLElement>("[data-schedule-calendar]");
    if (!next || !shown) continue;
    next.dataset.day = group.dataset.day ?? "";
    const box = group.querySelector<HTMLInputElement>("[data-schedule-reschedule-time]"), nextBox = next.querySelector<HTMLInputElement>("[data-schedule-reschedule-time]");
    if (box && nextBox) { nextBox.value = box.value; syncClock(nextBox); }
    paint(next, Number(shown.dataset.calendarYear), Number(shown.dataset.calendarMonth));
  }
}
