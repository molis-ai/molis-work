import { requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { Translate } from "./types.js";

export const required = requiredQuery(selector => `Schedule page: ${selector} is missing`);

/** The detail on show for a row, by the id its `data-schedule-detail` carries. */
export const detailOf = (workbench: ParentNode, id: string): HTMLElement | undefined =>
  [...workbench.querySelectorAll<HTMLElement>("[data-schedule-detail]")].find(item => item.dataset.scheduleDetail === id);

const DAY = 24 * 60 * 60 * 1000;
const minute = (time: number) => { const d = new Date(time), two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`; };
/** Bounds a skipped reminder's new-time box to what Schedule accepts: from now, within a year (local time, as the box reads it). */
export function boundRescheduleTime(detail: ParentNode | undefined, now = Date.now()): void {
  const box = detail?.querySelector<HTMLInputElement>("[data-schedule-reschedule-at]");
  if (!box) return;
  box.min = minute(now);
  box.max = minute(now + 365 * DAY);
}

/** Says why an action on a detail did not happen, under that detail's buttons. */
export function showActionStatus(from: Element | null | undefined, message: string): void {
  const status = from?.closest("[data-schedule-detail]")?.querySelector<HTMLElement>("[data-schedule-action-status]");
  if (!status) return;
  status.hidden = false;
  status.textContent = message;
}

/** A one-line message in a dialog's error slot; an empty message hides it. */
export function showMessage(slot: HTMLElement, message: string): void {
  slot.textContent = message;
  slot.hidden = !message;
}

export type { Translate };
