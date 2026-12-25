import type { PersonNotification } from "@molis-ai/molis-work-contracts/services/notifications";
import { noticePlace, renderNoticeBanner } from "../../notification-parts.js";
import { glyphOf } from "./glyph.js";

const SHOWN_MS = 6000, LOOK_MS = 300;
type Banner = Parameters<typeof renderNoticeBanner>[0];

/** The banner at the top right: one at a time, away after a few seconds unless it is being read. */
export function createBannerPlace(signal?: AbortSignal) {
  const place = document.createElement("div");
  place.className = "notice-banners"; place.setAttribute("role", "status");
  document.body.append(place);
  let timer = 0, over: (() => void) | undefined;
  const close = () => { clearTimeout(timer); place.replaceChildren(); const next = over; over = undefined; next?.(); };
  signal?.addEventListener("abort", () => { over = undefined; close(); place.remove(); }, { once: true });
  return {
    get shown() { return place.childElementCount > 0; },
    close,
    show(banner: Banner, glyph?: string, open?: () => void, ended?: () => void) {
      close(); over = ended;
      const node = document.createElement("div");
      node.className = "notice-banner"; node.innerHTML = renderNoticeBanner(banner, glyph);
      const wait = () => { clearTimeout(timer); timer = window.setTimeout(close, SHOWN_MS); }, hold = () => clearTimeout(timer);
      node.addEventListener("pointerenter", hold); node.addEventListener("focusin", hold);
      node.addEventListener("pointerleave", () => { if (!node.contains(document.activeElement)) wait(); });
      node.addEventListener("focusout", () => { if (!node.matches(":hover")) wait(); });
      node.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } });
      node.addEventListener("click", event => {
        const target = event.target as Element;
        if (target.closest("[data-banner-close]")) close();
        else if (target.closest("[data-banner-open]")) { close(); open?.(); }
      });
      place.append(node); wait();
    },
  };
}

/** Banners of notifications: each is shown by the one window that claimed it, and only while it is still news there. */
export function createBanners(page: {
  readonly signal: AbortSignal; here(): string; items(): readonly PersonNotification[]; inFront(notice: PersonNotification): boolean;
  change<T>(body: object): Promise<T>; go(notice: PersonNotification): void;
}) {
  const place = createBannerPlace(page.signal);
  let waiting: PersonNotification[] = [], looking = 0;
  page.signal.addEventListener("abort", () => clearInterval(looking), { once: true });
  const news = ({ notification_id }: PersonNotification) => page.items().find(one => one.notification_id === notification_id && one.unseen && !page.inFront(one));
  const next = () => {
    if (place.shown) return;
    const notice = waiting.shift();
    if (!notice) return;
    const now = news(notice);
    if (!now) { next(); return; }
    // It may be dealt with, or come into view, while the banner is up: then it stands in the way of the very thing it is about.
    looking = window.setInterval(() => { if (!news(now)) place.close(); }, LOOK_MS);
    place.show({ from: noticePlace(now, page.here()), text: now.text, detail: now.detail }, glyphOf(now), () => page.go(now), () => { clearInterval(looking); next(); });
  };
  return async (due: readonly PersonNotification[]) => {
    if (document.hidden) return;
    const { banners } = await page.change<{ banners: readonly string[] }>({ banners: due.map(one => one.notification_id) });
    waiting = [...waiting, ...due.filter(one => banners.includes(one.notification_id))];
    next();
  };
}
