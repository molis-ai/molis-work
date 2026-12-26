import { NOTIFICATION_LATER_CHANGED, type NotificationLater } from "@molis-ai/molis-work-contracts/services/notifications";
import { addLocalDays, localDate, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { backAt, type ChoiceView, renderChoices } from "../../notification-parts.js";

/** `stays`: picking it goes on inside the menu. */
export interface Choice extends ChoiceView { readonly stays?: true; pick(): void }
export interface OpenChoices { close(giveBack?: boolean): void }

const HOUR_MS = 3_600_000, EVENING = "18:00", MORNING = "09:00", EDGE = 10;

/**
 * A menu from its button, in the layer above everything but inside `within`, so that a press in it is a press in what it belongs to.
 * It takes every key while it is open: arrows move, a digit picks when `numbered`, Escape gives the focus back to the button.
 * `inPlace`: it stands in `within` as part of it, under the button that asked for it.
 */
export function openChoices({ from, within, title, groups, numbered = false, inPlace = false, closed }: {
  readonly from: HTMLElement; readonly within: HTMLElement; readonly title: string; readonly groups: readonly (readonly Choice[])[];
  readonly numbered?: boolean; readonly inPlace?: boolean; closed?(): void;
}): OpenChoices & { readonly menu: HTMLElement } {
  const holder = document.createElement("div");
  holder.innerHTML = renderChoices(title, groups, numbered);
  const menu = holder.firstElementChild as HTMLElement, choices = groups.flat(), ended = new AbortController(), { signal } = ended;
  const items = () => [...menu.querySelectorAll<HTMLElement>("[data-choice]")];
  const close = (giveBack = false) => {
    if (signal.aborted) return;
    ended.abort(); menu.remove(); from.setAttribute("aria-expanded", "false");
    if (giveBack && from.isConnected) from.focus({ preventScroll: true });
    closed?.();
  };
  const pick = (at: number) => { const choice = choices[at]; if (!choice) return; if (!choice.stays) close(true); choice.pick(); };
  menu.addEventListener("click", event => { const at = (event.target as Element).closest<HTMLElement>("[data-choice]")?.dataset.choice; if (at !== undefined) pick(Number(at)); });
  menu.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const all = items(), at = all.indexOf(document.activeElement as HTMLElement), { key } = event;
    const to = key === "ArrowDown" ? at + 1 : key === "ArrowUp" ? at - 1 : key === "Home" ? 0 : key === "End" ? all.length - 1 : undefined;
    if (key === "Escape") { event.preventDefault(); close(true); }
    else if (!all.length) return;
    else if (key === "Tab") close(true);
    else if (to !== undefined) { event.preventDefault(); all[(to + all.length) % all.length]?.focus(); }
    else if (numbered && /^[1-9]$/.test(key)) { event.preventDefault(); pick(Number(key) - 1); }
  });
  document.addEventListener("pointerdown", event => { const path = event.composedPath(); if (!path.includes(menu) && !path.includes(from)) close(); }, { capture: true, signal });
  within.append(menu);
  if (inPlace) { menu.removeAttribute("popover"); menu.dataset.inPlace = ""; }
  else {
    // It stands at its button, which may be elsewhere now.
    window.addEventListener("resize", () => close(), { signal });
    menu.showPopover();
    const at = from.getBoundingClientRect(), below = at.bottom + 4 + menu.offsetHeight <= innerHeight - EDGE;
    menu.style.left = `${Math.max(EDGE, Math.min(at.left, innerWidth - menu.offsetWidth - EDGE))}px`;
    if (below) menu.style.top = `${at.bottom + 4}px`; else menu.style.bottom = `${Math.min(innerHeight - at.top + 4, innerHeight - menu.offsetHeight - EDGE)}px`;
  }
  from.setAttribute("aria-expanded", "true");
  items()[0]?.focus({ preventScroll: !inPlace });
  return { menu, close };
}

const at = (day: string, time: string) => new Date(`${day}T${time}`);
type Put = (until: NotificationLater) => void;
/** Tomorrow morning, as every "until the morning" means it. */
export const nextMorning = (now = new Date()): Date => at(addLocalDays(localDate(now), 1), MORNING);
const until = (when: Date, label: string, put: Put): Choice => ({ label, note: backAt(when.toISOString()), pick: () => put(when.toISOString()) });
const inAnHour = (now: Date, put: Put) => until(new Date(now.getTime() + HOUR_MS), t.text("workbench.notification.later-hour"), put);
const tomorrow = (now: Date, put: Put) => until(nextMorning(now), t.text("workbench.notification.later-morning"), put);

/** For a notification: 一小时后, 明早. */
export const noticeLater = (put: Put, now = new Date()): Choice[] => [inAnHour(now, put), tomorrow(now, put)];

/** For something that waits on the person where they are: also this evening while there is one, when there is something new about it, or a time of their own. */
export function waitingLater(put: Put, pickTime: () => void, now = new Date()): Choice[] {
  const evening = at(localDate(now), EVENING);
  return [
    inAnHour(now, put), ...(evening > now ? [until(evening, t.text("workbench.notification.later-evening"), put)] : []), tomorrow(now, put),
    { label: t.text("workbench.notification.later-changed"), note: t.text("workbench.notification.later-changed-about"), pick: () => put(NOTIFICATION_LATER_CHANGED) },
    { label: t.text("workbench.notification.later-pick"), stays: true, pick: pickTime },
  ];
}

/** Opens the choices for what waits, with a time of the person's own written in the same menu. */
export function openWaitingLater(from: HTMLElement, within: HTMLElement, put: Put, closed?: () => void, inPlace = false): OpenChoices {
  const pickTime = () => {
    const soon = new Date(Date.now() + HOUR_MS), form = document.createElement("form");
    form.className = "notice-pick";
    form.innerHTML = `<label>${t("workbench.notification.later-pick-at")}<input class="mw-input" type="datetime-local" data-mw-date required></label><button type="submit" class="mw-btn mw-btn--primary mw-btn--sm">${t("workbench.notification.later-pick-set")}</button>`;
    const input = form.querySelector("input")!, local = (when: Date) => `${localDate(when)}T${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
    input.min = local(new Date()); input.value = local(soon);
    form.addEventListener("submit", event => {
      event.preventDefault();
      const when = new Date(input.value);
      if (!(when.getTime() > Date.now())) { input.setCustomValidity(t.text("workbench.notification.error-later-past")); input.reportValidity(); return; }
      open.close(true); put(when.toISOString());
    });
    input.addEventListener("input", () => input.setCustomValidity(""));
    open.menu.replaceChildren(form);
    window.molisEnhanceDateInputs?.(form);
    input.focus();
  };
  const open = openChoices({ from, within, title: t.text("workbench.notification.later-when"), groups: [waitingLater(put, pickTime)], numbered: true, inPlace, closed });
  return open;
}

/** How the page says when it comes back. */
export const laterSaid = (when: NotificationLater): string => when === NOTIFICATION_LATER_CHANGED ? t.text("workbench.notification.back-changed") : t.text("workbench.notification.back-at", { at: backAt(when) });
