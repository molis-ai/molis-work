import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";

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
