import type { PersonNotification } from "@molis-ai/molis-work-contracts/services/notifications";
import { NOTIFICATION_STYLES } from "../../styles/notifications.js";
import { createBanners } from "./banner.js";
import { createNoticeList } from "./list.js";
import { openWaitingLater as openLater } from "./later.js";
import type { NotificationsPage } from "./state.js";

/** The styles come with the program; nothing of it is on the page before one of its parts is needed. */
export function addNotificationStyles(): void {
  if (document.querySelector("style[data-notification-styles]")) return;
  const style = document.createElement("style");
  style.dataset.notificationStyles = ""; style.textContent = NOTIFICATION_STYLES;
  document.head.append(style);
}

export function createNotificationsView(page: NotificationsPage) {
  addNotificationStyles();
  const list = createNoticeList(page), banners = createBanners(page);
  return { ...list, banners: (due: readonly PersonNotification[]) => banners(due) };
}

export const openWaitingLater: typeof openLater = (...args) => { addNotificationStyles(); return openLater(...args); };
