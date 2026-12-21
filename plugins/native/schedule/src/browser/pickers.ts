import { addLocalDays, escapeHtml, format, localDate, renderCalendar, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

const pad = (value: number) => String(value).padStart(2, "0");
/** The times offered beside a time box, one press each. */
const CHOICES = ["09:00", "12:00", "18:00"];

/** 9, 930, 9:30 and 09:30 are all a time of day (the colon may be a full-width one or a dot); anything else is not. */
export function clock(text: string): string | null {
  const found = /^(\d{1,2})(?:[:：.]?(\d{2}))?$/u.exec(text.trim());
  if (!found) return null;
  const hours = Number(found[1]), minutes = Number(found[2] ?? 0);
  return hours < 24 && minutes < 60 ? `${pad(hours)}:${pad(minutes)}` : null;
}

/**
 * A time of day the page asks for itself, in place of the system's time field (DESIGN.md「Components」): a box that takes what is typed
 * and three times a press away. `attrs` go on the box (its name, id, data attribute and what describes it).
 */
export function renderClock(attrs: string, value: string): string {
  return `<span class="schedule-clock" data-schedule-clock>
    <input class="mw-input schedule-clock__box" ${attrs} inputmode="numeric" autocomplete="off" maxlength="5" placeholder="09:00" value="${escapeHtml(value)}">${CHOICES.map(time =>
    `<button class="mw-toggle${time === value ? " is-current" : ""}" type="button" data-schedule-time-choice="${time}" aria-pressed="${time === value}">${time}</button>`).join("")}
  </span>`;
}

/** Marks the choice that matches what the box holds now. */
export function syncClock(box: HTMLInputElement): void {
  const now = clock(box.value);
  box.closest("[data-schedule-clock]")?.querySelectorAll<HTMLButtonElement>("[data-schedule-time-choice]").forEach(choice => {
    const on = choice.dataset.scheduleTimeChoice === now;
    choice.classList.toggle("is-current", on);
    choice.setAttribute("aria-pressed", String(on));
  });
}

/**
 * The time boxes on the page: a choice pressed fills its box; what is typed is written the usual way (`930` reads `09:30`) once the
 * box is left, and left as typed when it is not a time, for the form or the button to say so.
 */
export function wireClocks(root: HTMLElement, signal: AbortSignal): void {
  const boxOf = (target: EventTarget | null) => target instanceof HTMLInputElement && target.matches(".schedule-clock__box") ? target : null;
  root.addEventListener("click", event => {
    const choice = (event.target as Element).closest<HTMLButtonElement>("[data-schedule-time-choice]");
    const box = choice?.closest("[data-schedule-clock]")?.querySelector<HTMLInputElement>(".schedule-clock__box");
    if (!choice || !box || box.disabled) return;
    box.value = choice.dataset.scheduleTimeChoice ?? "";
    box.setCustomValidity("");
    syncClock(box);
  }, { signal });
  root.addEventListener("input", event => {
    const box = boxOf(event.target);
    if (!box) return;
    box.setCustomValidity("");
    syncClock(box);
  }, { signal });
  root.addEventListener("change", event => {
    const box = boxOf(event.target);
    const time = box && clock(box.value);
    if (!box || !time) return;
    box.value = time;
    syncClock(box);
  }, { signal });
}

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
