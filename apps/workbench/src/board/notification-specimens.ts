import type { NotificationSettings } from "@molis-ai/molis-work-contracts/services/notifications";
import { escapeHtml, icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  NOTIFICATION_STYLES, renderChoices, renderNoticeBanner, renderNoticeList, renderNoticeRow, renderNotificationSettings, renderSystemNoticesOff, renderSystemQuiet,
} from "@molis-ai/molis-work-app-workbench/board-parts";
import type { CatalogSay } from "@molis-ai/molis-work-design-board";
import { boardNotifications } from "./assistant-board-frame.js";

/**
 * The component board's 通知 section (125-3a): the list behind the 你 circle and its states, a row's menu, the banner and
 * Settings › Notifications, drawn with the product's own renderers from fixed samples. The card stack's 稍后 is with the stack, in the work line's frame. Nothing here is sent or kept.
 */
export const NOTIFICATION_SECTION_STYLES = `${NOTIFICATION_STYLES}
.mw-notice-board :is(.notice-list,.notice-menu,.notice-banner){position:static;display:flex;animation:none}
.mw-notice-board .notice-menu{display:block;width:300px}
.mw-notice-board :is(.notice-list,.notice-banner){width:min(372px,100%)}
.mw-catalog__specimen:has(.mw-notice-settings){grid-column:1/-1}
.mw-notice-settings{box-sizing:border-box;width:760px;max-width:100%}`;

function sampleSettings(say: CatalogSay): NotificationSettings {
  const kind = (channel_id: string, name: string, description: string, recommended: "strong" | "gentle" | "silent") => ({ channel_id, name, description, recommended });
  return {
    groups: [
      { owner_id: "system.platform", name: t.text("workbench.notification.owner-platform"), kinds: [
        kind("confirm", t.text("workbench.notification.kind-confirm"), t.text("workbench.notification.kind-confirm-about"), "strong"),
        kind("done", t.text("workbench.notification.kind-done"), t.text("workbench.notification.kind-done-about"), "gentle"),
        kind("stuck", t.text("workbench.notification.kind-stuck"), t.text("workbench.notification.kind-stuck-about"), "gentle")] },
      { owner_id: "system.discussions", name: t.text("workbench.notification.owner-discussions"), kinds: [kind("message", t.text("workbench.notification.kind-message"), t.text("workbench.notification.kind-message-about"), "silent")] },
      { owner_id: "example-todo", name: "Checklist", plugin: "on", added: true, kinds: [kind("reminder", t.text("workbench.notification.kind-reminder"), t.text("workbench.notification.kind-reminder-about"), "strong")] },
      { owner_id: "example-branch", name: "Branches", plugin: "off", kinds: [kind("reminder", t.text("workbench.notification.kind-reminder"), t.text("workbench.notification.kind-reminder-about"), "strong")] },
    ],
    choices: [{ owner_id: "system.platform", channel_id: "done", level: "silent" }],
    quiet: [{ rule_id: "board-focus", kind: "places", surfaces: ["home"], except: [{ owner_id: "system.platform", channel_id: "confirm" }], label: say("workbench.catalog.assistant.focus"), enabled: true, created_at: "2026-12-01T00:00:00.000Z" }],
    pages: [{ page_id: "home", label: t.text("workbench.project-home.project-home") }, { page_id: "example-todo", label: "Checklist" }],
  };
}

export function renderNotificationSection(say: CatalogSay): string {
  const figure = (caption: string, body: string) => `<figure class="mw-catalog__specimen mw-notice-board"><figcaption>${escapeHtml(say(caption))}</figcaption>${body}</figure>`;
  const { items, earlier } = boardNotifications(key => say(key)), rows = (list: typeof items) => list.map(notice => renderNoticeRow(notice)).join("");
  const list = (inner: string) => `<section class="notice-list" aria-label="${t("workbench.account-bar.notices")}">${inner.replace(' id="notice-title"', "")}</section>`;
  const menu = (html: string) => html.replace(' popover="manual"', "");
  return `<section class="mw-catalog__section" id="notifications" data-primitive="notifications"><h2>${t("workbench.account-bar.notices")}</h2><div class="mw-catalog__specimens">
    ${figure("workbench.catalog.notifications.list", list(renderNoticeList({ fresh: rows(items), earlier: rows(earlier) })))}
    ${figure("workbench.catalog.notifications.none", list(renderNoticeList()))}
    ${figure("workbench.catalog.notifications.lost", list(renderNoticeList({ earlier: rows(earlier) }).replace("data-notice-lost hidden", "data-notice-lost")))}
    ${figure("workbench.catalog.notifications.menu", menu(renderChoices(t.text("workbench.notification.later"), [
      [{ label: t.text("workbench.notification.later-hour"), note: "11:20" }, { label: t.text("workbench.notification.later-morning"), note: "09:00" }],
      [{ label: t.text("workbench.notification.fewer"), note: t.text("workbench.notification.fewer-to", { level: t.text("workbench.notification.level-gentle") }), glyph: "bell" }, { label: t.text("workbench.notification.remove"), glyph: "x" }],
    ])))}
    ${figure("workbench.catalog.notifications.banner", `<div class="notice-banner">${renderNoticeBanner({ from: `Checklist · ${t.text("workbench.notification.kind-reminder")}`, text: items[0]!.text }, icon("check"))}</div>`)}
    ${figure("workbench.catalog.notifications.system", `<div class="mw-notice-settings">${renderSystemNoticesOff()}${renderSystemQuiet()}</div>`)}
    ${figure("workbench.catalog.notifications.settings", `<div class="mw-notice-settings">${renderNotificationSettings(sampleSettings(say)).replace(' id="settings-title"', "").replace("data-notification-settings", "data-notification-sample").replace(/<script[\s\S]*?<\/script>/, "")}</div>`)}
  </div></section>`;
}
