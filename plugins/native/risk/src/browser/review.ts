import { addLocalDays, escapeHtml as esc, localDate, renderAlert, renderBadge, renderButton, renderCalendar, renderPopover, renderStatusMark }
  from "@molis-ai/molis-work-plugin-sdk/ui";
import { act, loading, prose, section, when } from "./parts.js";
import type { ReviewPick, RiskPage, RiskRecord, RiskReview } from "./types.js";

/**
 * The review on a risk's record (specs/risk-plugin/implementation.md §4.5): a one-off Schedule task about this risk. The page shows what
 * Schedule says (when, on or paused, the last round's result or why it did not finish) and asks Schedule, through
 * the risk's review actions, to schedule, pause, resume or cancel it.
 */

const REVIEW_WORD = { scheduled: "risk.review.scheduled", paused: "risk.review.paused", done: "risk.review.done" } as const;
const PRESET_WORD = { 3: "risk.review.in-3", 7: "risk.review.in-7", 14: "risk.review.in-14" } as const;
/** A scheduled review waits for its time, as an enabled task does in Schedule: a still ring (`ready`), never a running one. */
const REVIEW_MARK: Record<RiskReview["state"], { tone: "progress" | "hold" | "done"; state: "ready" | "paused" | "done" }> = {
  scheduled: { tone: "progress", state: "ready" }, paused: { tone: "hold", state: "paused" }, done: { tone: "done", state: "done" },
};

/** The presets the schedule popover offers, in days from now; the round runs at nine in the morning, local time. */
const REVIEW_PRESETS = [3, 7, 14] as const;

export function reviewAt(days: number, now = new Date()): string {
  const at = new Date(now);
  at.setDate(at.getDate() + days);
  at.setHours(9, 0, 0, 0);
  return at.toISOString();
}

const pad = (value: number) => String(value).padStart(2, "0");
const DEFAULT_TIME = "09:00";

/** 9, 930, 9:30 and 09:30 are all a time of day; anything else is not. */
export function clock(text: string): string | null {
  const found = /^(\d{1,2})(?:[:：.]?(\d{2}))?$/u.exec(text.trim());
  if (!found) return null;
  const hours = Number(found[1]), minutes = Number(found[2] ?? 0);
  return hours < 24 && minutes < 60 ? `${pad(hours)}:${pad(minutes)}` : null;
}

/** A picked day (`YYYY-MM-DD`) and time of day (`HH:MM`) on this computer, as an instant with its zone; none gives null. */
export function customAt(day: string, time: string): string | null {
  if (!day || !time) return null;
  const at = new Date(`${day}T${time}:00`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** Where the picker opens: on the review's own day and time while it is still ahead, else on this month with no day picked. */
export function reviewPick(review: RiskReview | null, now = new Date()): ReviewPick {
  const ahead = review?.at && Date.parse(review.at) > now.getTime() ? new Date(review.at) : null;
  const shown = ahead ?? now;
  return { day: ahead ? localDate(ahead) : "", year: shown.getFullYear(), month: shown.getMonth(),
    time: ahead ? `${pad(ahead.getHours())}:${pad(ahead.getMinutes())}` : DEFAULT_TIME };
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
export function settleCalendar(calendar: HTMLElement, pick: ReviewPick): void {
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
  const first = open.find(cell => cell.dataset.date === pick.day) ?? open.find(cell => cell.dataset.date === today) ?? open[0];
  const stop = first?.querySelector<HTMLButtonElement>(".mw-calendar__day");
  if (stop) stop.tabIndex = 0;
}

/** A day already gone by, which Schedule would refuse. */
export const pastDay = (day: string) => day < localDate();

/** The day `step` days from `day`, and the month it falls in. */
export function stepDay(day: string, step: number): { day: string; year: number; month: number } {
  const next = addLocalDays(day, step);
  return { day: next, year: Number(next.slice(0, 4)), month: Number(next.slice(5, 7)) - 1 };
}

function picker(page: RiskPage, review: RiskReview | null): string {
  const pick = page.state.reviewPick ?? reviewPick(review);
  const presets = REVIEW_PRESETS.map(days => `<button type="submit" class="mw-btn mw-btn--secondary mw-btn--sm" data-slot="button" name="days" value="${days}">${
    esc(globalThis.t.text(PRESET_WORD[days]))}</button>`).join("");
  return renderPopover({ preview: true, className: "rk-pop rk-pop--form", body: `<form class="rk-review-form" data-rk-form="review" novalidate>
    <label class="rk-label" for="rk-review-focus">${esc(globalThis.t.text("risk.review.focus"))}</label>
    <input class="mw-input mw-input--sm" id="rk-review-focus" name="focus" autocomplete="off" value="${esc(review?.focus ?? "")}"
      placeholder="${esc(globalThis.t.text("risk.review.focus-hint"))}">
    <span class="rk-label">${esc(globalThis.t.text("risk.review.when"))}</span><div class="rk-actions">${presets}</div>
    <span class="rk-label" id="rk-review-custom">${esc(globalThis.t.text("risk.review.custom"))}</span>${reviewCalendar(pick)}
    <div class="rk-review-time"><label class="rk-label" for="rk-review-time">${esc(globalThis.t.text("risk.review.time"))}</label>
      <input class="mw-input mw-input--sm" id="rk-review-time" name="time" inputmode="numeric" autocomplete="off" maxlength="5" value="${esc(pick.time)}" placeholder="${DEFAULT_TIME}">${
      renderButton({ label: globalThis.t.text("risk.review.schedule"), variant: "primary", size: "sm", type: "submit", attrs: { name: "days", value: "custom" } })}</div>
  </form>` });
}

function outcome(review: RiskReview): string {
  // A round that did not finish is said apart from one that found nothing new (RISK-08).
  if (review.failure) return renderAlert({ tone: "danger", title: globalThis.t.text("risk.review.failed"), body: review.failure });
  if (!review.result) return review.last_run_at ? `<p class="rk-muted">${esc(globalThis.t.text("risk.review.no-result"))}</p>` : "";
  const mark = review.result.important ? renderBadge({ label: globalThis.t.text("risk.review.important"), tone: "warning" }) : renderBadge({ label: globalThis.t.text("risk.review.quiet"), tone: "neutral" });
  return `<div class="rk-result" data-rk-result><div class="rk-result__head"><span class="rk-label">${esc(globalThis.t.text("risk.review.result", { when: when(review.result.at) }))}</span>${mark}</div>${prose(review.result.text)}</div>`;
}

function controls(page: RiskPage, review: RiskReview | null, risk: RiskRecord): string {
  if (risk.status === "closed") return "";
  const open = page.state.pop === "review";
  const busy = { disabled: page.state.busy };
  const schedule = `<span class="rk-anchor">${act(globalThis.t.text(review ? (review.state === "done" ? "risk.review.again" : "risk.review.reschedule") : "risk.review.add"), "pop",
    { value: "review", variant: review ? "ghost" : "secondary", icon: "calendar", ...busy, attrs: { "aria-expanded": String(open), "aria-haspopup": "dialog" } })}${open ? picker(page, review) : ""}</span>`;
  if (!review) return schedule;
  const future = review.at !== null && Date.parse(review.at) > Date.now();
  const toggle = review.state === "scheduled" ? act(globalThis.t.text("risk.review.pause"), "review-enabled", { value: "false", variant: "ghost", icon: "pause", ...busy })
    : review.state === "paused" && future ? act(globalThis.t.text("risk.review.resume"), "review-enabled", { value: "true", variant: "ghost", icon: "play", ...busy }) : "";
  return `${schedule}${toggle}${review.state === "done" ? "" : act(globalThis.t.text("risk.review.cancel"), "review-cancel", { variant: "ghost", icon: "x", ...busy })}`;
}

function reviewBody(page: RiskPage, risk: RiskRecord): string {
  const { review: answer, reviewError } = page.state;
  if (reviewError) {
    return renderAlert({ tone: "danger", title: globalThis.t.text("risk.review.read-failed"), attrs: { "data-rk-failure": "review" } });
  }
  if (!answer) return loading();
  if (answer.state === "unavailable") return renderAlert({ tone: "info", title: globalThis.t.text("risk.review.unavailable"), body: globalThis.t.text("risk.review.unavailable-body") });
  const review = answer.review;
  if (!review) {
    const none = risk.status === "closed" ? globalThis.t.text("risk.review.none-closed") : globalThis.t.text("risk.review.none");
    return `<p class="rk-muted">${esc(none)}</p><div class="rk-actions">${controls(page, null, risk)}</div>`;
  }
  const mark = renderStatusMark({ label: globalThis.t.text(REVIEW_WORD[review.state]), plain: true, ...REVIEW_MARK[review.state] });
  const at = review.at ? `<span class="rk-review-at">${esc(when(review.at))}</span>` : "";
  const focus = review.focus.trim() ? `<p class="rk-review-focus"><span class="rk-label">${esc(globalThis.t.text("risk.review.focus"))}</span>${esc(review.focus)}</p>` : "";
  return `<div class="rk-review"><div class="rk-review__line">${mark}${at}</div>${focus}${outcome(review)}
    <div class="rk-actions">${controls(page, review, risk)}</div></div>`;
}

export function renderReview(page: RiskPage, risk: RiskRecord): string {
  return section(globalThis.t.text("risk.review.title"), reviewBody(page, risk), "", "review");
}
