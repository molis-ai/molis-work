import type { NotificationLevel } from "@molis-ai/molis-work-contracts/platform/notifications";
import type { PersonNotification } from "@molis-ai/molis-work-contracts/services/notifications";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { addLocalDays, escapeHtml, format, icon, localDate, renderButton, renderMenu, say, t, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The markup of the person's notifications (125-3a; docs/design/whole-product `time-125`): the list behind the 你 circle, the banner and
 * the choices of 以后再说. Drawn from plain values, so the page, the settings and the component board show the same thing.
 */

export const LEVEL_WORD = {
  strong: "workbench.notification.level-strong", gentle: "workbench.notification.level-gentle",
  silent: "workbench.notification.level-silent", off: "workbench.notification.level-off",
} as const satisfies Record<NotificationLevel, string>;

/** The platform's kinds by their id; a plugin's notification shows the plugin's own glyph. */
const KIND_GLYPH: Readonly<Record<string, PluginIconName>> = {
  confirm: "clipboard", done: "check", stuck: "alert", upkeep: "link", "directory-read": "folder", related: "sparkles", message: "message",
};

/** A moment as short as it can be said: the time today, else the day. */
export function shortTime(at: string): string {
  const day = localDate(new Date(at)), today = localDate();
  if (day === today) return format.date(at, "time");
  return day === addLocalDays(today, -1) ? format.date(day, "relative") : format.date(at, "month-day");
}

/** When something comes back: the time today, else the day with its time. */
export const backAt = (until: string): string => format.date(until, localDate(new Date(until)) === localDate() ? "time" : "month-day-time");

/** Words someone wrote are shown as they are, on as many lines as the row has; the whole of them is in its title. */
function words(ref: OwnedTextRef, className: string): string {
  const text = escapeHtml(say.text(ref));
  return `<span class="${className}" title="${text}"${"literal" in ref ? ' translate="no"' : ""}>${text}</span>`;
}

export const noticeFrom = ({ from, kind }: Pick<PersonNotification, "from" | "kind">): string => [from, kind].filter(Boolean).join(" · ");
/** The same with the project before it, where that is not the one the person is in: pressing it takes them there. */
export const noticePlace = (notice: Pick<PersonNotification, "from" | "kind" | "space" | "partition_id">, here?: string): string =>
  [notice.partition_id === here ? undefined : notice.space, noticeFrom(notice)].filter(Boolean).join(" · ");

/** One notification: what it says, who says it and when. `glyph` is the plugin's own, when it comes from one; `here` is the project of the page it is shown on. */
export function renderNoticeRow(notice: PersonNotification, glyph = icon(KIND_GLYPH[notice.channel_id] ?? "bell"), here?: string): string {
  return `<div class="notice-row" role="listitem" data-notice="${escapeHtml(notice.notification_id)}"${notice.unseen ? " data-unseen" : ""}><button type="button" class="notice-row__main" data-notice-open>${glyph}<span class="notice-row__words">${
    words(notice.text, "notice-row__text")}${notice.detail ? words(notice.detail, "notice-row__detail") : ""}<span class="notice-row__from">${escapeHtml(noticePlace(notice, here))}</span></span><time datetime="${
    escapeHtml(notice.arrived_at)}">${escapeHtml(shortTime(notice.arrived_at))}</time>${notice.unseen ? `<span class="mw-sr-only">${t("workbench.notification.unseen")}</span>` : ""}</button><button type="button" class="notice-row__more" data-notice-more aria-haspopup="menu" aria-label="${
    t("workbench.notification.row-more", { title: say.text(notice.text) })}">${icon("more")}</button></div>`;
}

const quietButton = (label: string, attrs: Record<string, string | boolean>) => renderButton({ variant: "ghost", size: "sm", label, attrs });

/** The list's frame; its rows are put into it one by one, so that what is being read stays where it is. */
export function renderNoticeList(rows: { readonly fresh?: string; readonly earlier?: string } = {}): string {
  const group = (id: "fresh" | "earlier", label: string, inner = "") => `<div data-notice-group="${id}"${inner ? "" : " hidden"}><h3>${label}</h3><div role="list" data-notice-rows>${inner}</div></div>`;
  return `<header class="notice-head"><h2 id="notice-title">${t("workbench.account-bar.notices")}</h2>${quietButton(t.text("workbench.notification.mute-hour"), { "data-notice-mute": true })}${
    renderButton({ variant: "ghost", size: "sm", icon: "settings", iconOnly: true, label: t.text("workbench.notification.settings"), attrs: { "data-notice-settings": true } })}</header>
    <div class="notice-lost" role="status" data-notice-lost hidden><span>${t("workbench.notification.lost")}</span>${quietButton(t.text("common.control.retry"), { "data-notice-retry": true })}</div>
    <div class="notice-body" data-notice-body>${group("fresh", t("workbench.notification.group-new"), rows.fresh)}${group("earlier", t("workbench.notification.group-earlier"), rows.earlier)}
      <div class="notice-none" data-notice-none${rows.fresh || rows.earlier ? " hidden" : ""}><strong>${t("workbench.notification.none")}</strong><p>${t("workbench.notification.none-about")}</p></div>
      <p class="notice-problem" role="alert" data-notice-problem hidden></p><button type="button" class="notice-older" data-notice-older hidden>${t("workbench.notification.older")}</button><button type="button" class="notice-older" data-notice-restore hidden>${t("workbench.notification.put-away")}</button></div>
    <footer class="notice-foot"><span class="notice-said" role="status" data-notice-said></span>${quietButton(t.text("common.control.undo"), { "data-notice-undo": true, hidden: true })}<small data-notice-keys>${t("workbench.notification.keys")}</small></footer>`;
}

/** A banner: pressing its words goes where the row in the list goes. `sample` marks one shown from the settings. */
export function renderNoticeBanner(banner: { readonly from: string; readonly text: OwnedTextRef; readonly detail?: OwnedTextRef; readonly sample?: true }, glyph = icon("bell")): string {
  const head = `<span class="notice-banner__from">${glyph}<span>${escapeHtml(banner.from)}</span>${banner.sample ? `<small>${t("workbench.notification.sample")}</small>` : ""}</span>`;
  const said = `${head}${words(banner.text, "notice-banner__text")}${banner.detail ? words(banner.detail, "notice-banner__detail") : ""}`;
  return `${banner.sample ? `<div class="notice-banner__main">${said}</div>` : `<button type="button" class="notice-banner__main" data-banner-open>${said}</button>`}<button type="button" class="notice-banner__close" data-banner-close aria-label="${t("common.control.close")}">${icon("x")}</button>`;
}

export interface ChoiceView {
  readonly label: string; readonly note?: string; readonly glyph?: PluginIconName;
  /** One of a set of which one holds now. */
  readonly checked?: boolean;
}
/** A short menu of choices in groups; a digit picks the one it stands before when `numbered`. */
export function renderChoices(title: string, groups: readonly (readonly ChoiceView[])[], numbered = false): string {
  let at = 0;
  return renderMenu({ className: "notice-menu", attrs: { popover: "manual", "aria-label": title }, items: `<div class="mw-menu__label" aria-hidden="true">${escapeHtml(title)}</div>${
    groups.filter(group => group.length).map(group => group.map(({ label, note, glyph, checked }) => `<button type="button" class="mw-menu__item" ${checked === undefined ? 'role="menuitem"' : `role="menuitemradio" aria-checked="${checked}"`} tabindex="-1" data-choice="${at++}"${numbered ? ` aria-keyshortcuts="${at}"` : ""}>${
      checked !== undefined ? `<span class="notice-menu__mark"${checked ? "" : " data-empty"}>${icon("check")}</span>` : glyph ? icon(glyph) : ""}<span data-slot="menu-item-label">${escapeHtml(label)}</span>${note ? `<small>${escapeHtml(note)}</small>` : ""}${numbered ? `<kbd aria-hidden="true">${at}</kbd>` : ""}</button>`).join("")).join("<hr>")}` });
}
