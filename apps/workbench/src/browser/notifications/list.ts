import { NOTIFICATION_LEVELS } from "@molis-ai/molis-work-contracts/platform/notifications";
import type { NotificationQuietRule, PersonNotification } from "@molis-ai/molis-work-contracts/services/notifications";
import { format, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { LEVEL_WORD, noticeFrom, renderNoticeList, renderNoticeRow } from "../../notification-parts.js";
import { glyphOf } from "./glyph.js";
import { type Choice, laterSaid, noticeLater, openChoices, type OpenChoices } from "./later.js";
import type { NotificationsPage } from "./state.js";

type Notice = PersonNotification;
interface EarlierPage { readonly items: readonly Notice[]; readonly next_cursor: string | null }

const HOUR_MS = 3_600_000, TALLEST = 560;

/** The list behind the 你 circle: what is new, and what came earlier once it is open. */
export function createNoticeList(page: NotificationsPage) {
  const root = document.createElement("section");
  root.className = "notice-list"; root.dataset.notifications = ""; root.setAttribute("role", "dialog"); root.setAttribute("aria-labelledby", "notice-title"); root.hidden = true;
  root.innerHTML = renderNoticeList();
  document.body.append(root);
  const part = <E extends HTMLElement = HTMLElement>(name: string) => root.querySelector<E>(`[data-notice-${name}]`)!;
  const body = part("body"), mute = part<HTMLButtonElement>("mute"), older = part<HTMLButtonElement>("older"), problem = part("problem"), said = part("said"), undo = part<HTMLButtonElement>("undo");
  let from: HTMLElement | null = null, menu: OpenChoices | undefined, takeBack: (() => Promise<unknown>) | undefined;
  let earlier: readonly Notice[] = [], cursor: string | null = null, known = false, reading: AbortController | undefined, again: (() => void) | undefined, fresh: readonly Notice[] = [];
  /** Taken away here and not yet out of what the page read. */
  const away = new Set<string>();

  const rows = () => [...body.querySelectorAll<HTMLElement>("[data-notice-open]")];
  const paused = () => { const now = page.paused(); return now && Date.parse(now.until) > Date.now() ? now : undefined; };

  /** Draws a group row by row: one that did not change keeps its node, with the focus in it. */
  const drawGroup = (id: "fresh" | "earlier", notices: readonly Notice[]) => {
    const group = body.querySelector<HTMLElement>(`[data-notice-group="${id}"]`)!, box = group.querySelector<HTMLElement>("[data-notice-rows]")!;
    const kept = new Map([...box.children].map(node => [(node as HTMLElement).dataset.notice!, node as HTMLElement]));
    for (const [at, notice] of notices.entries()) {
      const html = renderNoticeRow(notice, glyphOf(notice), page.here());
      let node = kept.get(notice.notification_id);
      kept.delete(notice.notification_id);
      if (!node || node.dataset.drawn !== html) {
        const holder = document.createElement("div"); holder.innerHTML = html;
        const next = holder.firstElementChild as HTMLElement, held = node?.contains(document.activeElement) ? document.activeElement!.matches("[data-notice-more]") ? "more" : "open" : "";
        next.dataset.drawn = html; node?.replaceWith(next); node = next;
        if (held) node.querySelector<HTMLElement>(`[data-notice-${held}]`)?.focus({ preventScroll: true });
      }
      if (box.children[at] !== node) box.insertBefore(node, box.children[at] ?? null);
    }
    for (const node of kept.values()) node.remove();
    group.hidden = !notices.length;
  };
  /** What is being read stays where it is on the screen, whatever comes in above it. A row that goes hands its focus to the one after it. */
  const steadily = (draw: () => void) => {
    const held = document.activeElement?.closest<HTMLElement>("[data-notice]"), top = body.getBoundingClientRect().top;
    const anchor = held && body.contains(held) ? held : [...body.querySelectorAll<HTMLElement>("[data-notice]")].find(row => row.matches(":hover") || row.getBoundingClientRect().bottom > top);
    const id = anchor?.dataset.notice, was = anchor?.getBoundingClientRect().top ?? 0, at = held ? rows().findIndex(row => held.contains(row)) : -1;
    draw();
    if (at >= 0 && !held!.isConnected && !body.contains(document.activeElement)) { const left = rows(); (left[Math.min(at, left.length - 1)] ?? mute).focus({ preventScroll: true }); }
    const now = id && body.querySelector<HTMLElement>(`[data-notice="${CSS.escape(id)}"]`);
    if (now) body.scrollTop += now.getBoundingClientRect().top - was;
  };
  const draw = () => {
    // A menu stands on a row: nothing under it is drawn again until it is closed.
    if (root.hidden || menu) return;
    const pause = paused();
    mute.textContent = pause ? t.text("workbench.notification.muted-end", { until: format.date(pause.until, "time") }) : t.text("workbench.notification.mute-hour");
    part("lost").hidden = !page.lost();
    fresh = page.items().filter(one => one.level !== "silent" && !away.has(one.notification_id));
    const old = earlier.filter(one => !away.has(one.notification_id) && !fresh.some(now => now.notification_id === one.notification_id));
    steadily(() => { drawGroup("fresh", fresh); drawGroup("earlier", old); });
    part("none").hidden = fresh.length + old.length > 0 || !known;
    older.hidden = cursor === null && !again;
    older.textContent = t.text(again ? "common.control.retry" : "workbench.notification.older");
    part("restore").hidden = !page.putAway();
    page.shown(fresh);
  };

  /** The first page again, or the one after what is here. */
  const readEarlier = async (after: string | null = null) => {
    reading?.abort(); const run = reading = new AbortController();
    problem.hidden = true; again = undefined; older.ariaBusy = "true";
    try {
      const { items, next_cursor } = await molisWorkRequest<EarlierPage>("/api/notifications" + (after ? "?cursor=" + encodeURIComponent(after) : ""), { signal: AbortSignal.any([run.signal, page.signal]) });
      if (reading !== run) return;
      const last = items.at(-1), rest = after ? [] : earlier.filter(one => last && one.arrived_at < last.arrived_at && !items.some(now => now.notification_id === one.notification_id));
      earlier = after ? [...earlier, ...items] : [...items, ...rest];
      if (after || !rest.length) cursor = next_cursor;
      known = true;
    } catch (failure) {
      if (reading !== run || page.signal.aborted) return;
      molisWorkRequest.show(problem, failure); problem.hidden = false;
      again = () => void readEarlier(after);
    }
    reading = undefined; older.ariaBusy = "false"; draw();
    // The end came into view while this was being read.
    if (!older.hidden && older.getBoundingClientRect().top < body.getBoundingClientRect().bottom) readOlder();
    if (!root.hidden && document.activeElement === document.body) focusFirst();
  };
  const readOlder = () => { if (cursor !== null && !reading && !again) void readEarlier(cursor); };

  const tell = (words: string, back?: () => Promise<unknown>) => { said.textContent = words; takeBack = back; undo.hidden = !back; };
  /** Makes one change of the person's. When it cannot be kept, what was taken away is back and why is said. */
  const make = async (work: () => Promise<unknown>, words?: string, back?: () => Promise<unknown>) => {
    try { await work(); if (words !== undefined) tell(words, back); }
    catch (failure) { if (page.signal.aborted) return; away.clear(); tell(""); molisWorkRequest.show(said, failure); draw(); }
  };
  const take = (notice: Notice, change: object, words: string, back: object) => {
    away.add(notice.notification_id); draw();
    void make(() => page.change(change), words, async () => { await page.change(back); away.delete(notice.notification_id); await readEarlier(); });
  };
  const later = (notice: Notice, until: string) => {
    const { notification_id, partition_id } = notice;
    take(notice, { until, notification_id, partition_id }, laterSaid(until), { until: null, notification_id, partition_id });
  };
  const remove = (notice: Notice) => take(notice, { state: "removed", notification_id: notice.notification_id }, t.text("workbench.notification.removed"), { state: "back", notification_id: notice.notification_id });
  /** One level down, and no further: turning a kind off is done where all of them are seen, in the settings. */
  const fewer = (notice: Notice): Choice[] => {
    const lower = NOTIFICATION_LEVELS[NOTIFICATION_LEVELS.indexOf(notice.level) + 1], { owner_id, channel_id } = notice;
    if (!notice.kind || !lower || lower === "off") return [];
    const set = (level: string) => page.change({ levels: [{ owner_id, channel_id, level }] }), level = t.text(LEVEL_WORD[lower]);
    return [{ label: t.text("workbench.notification.fewer"), note: t.text("workbench.notification.fewer-to", { level }), glyph: "bell",
      pick: () => void make(() => set(lower), t.text("workbench.notification.level-changed", { kind: noticeFrom(notice), level }), () => set(notice.level)) }];
  };
  const more = (notice: Notice, button: HTMLElement) => {
    menu?.close();
    menu = openChoices({ from: button, within: root, title: t.text("workbench.notification.later"), closed: () => { menu = undefined; draw(); },
      groups: [noticeLater(until => later(notice, until)), [...fewer(notice), { label: t.text("workbench.notification.remove"), glyph: "x", pick: () => remove(notice) }]] });
  };
  const muteOrNot = () => {
    const pause = paused();
    if (pause) { void make(() => page.change({ rule_id: pause.rule_id }), t.text("workbench.notification.unmuted")); return; }
    const until = new Date(Date.now() + HOUR_MS).toISOString();
    let rule = "";
    void make(async () => { rule = (await page.change<{ quiet: readonly NotificationQuietRule[] }>({ quiet: { kind: "pause", until } })).quiet.find(one => one.until === until)?.rule_id ?? ""; },
      t.text("workbench.notification.muted", { until: format.date(until, "time") }), () => page.change({ rule_id: rule }));
  };

  const place = () => {
    if (root.hidden || !from) return;
    const at = from.getBoundingClientRect();
    root.style.left = `${Math.round(Math.max(10, Math.min(at.left, innerWidth - root.offsetWidth - 10)))}px`;
    root.style.bottom = `${Math.round(innerHeight - at.top + 9)}px`;
    root.style.maxHeight = `${Math.round(Math.min(TALLEST, at.top - 21))}px`;
  };
  const focusFirst = () => (rows()[0] ?? mute).focus({ preventScroll: true });
  const close = (giveBack = false) => {
    if (root.hidden) return;
    menu?.close(); reading?.abort(); reading = undefined; root.hidden = true; tell(""); away.clear();
    earlier = []; cursor = null; known = false; again = undefined;
    if (giveBack) from?.focus({ preventScroll: true });
  };
  const noticeAt = (target: Element | null): Notice | undefined => {
    const id = target?.closest<HTMLElement>("[data-notice]")?.dataset.notice;
    return id === undefined ? undefined : [...fresh, ...earlier].find(one => one.notification_id === id);
  };

  root.addEventListener("click", event => {
    const target = event.target as Element, notice = noticeAt(target);
    if (target.closest("[data-choice]")) return;
    if (notice && target.closest("[data-notice-more]")) more(notice, target.closest<HTMLElement>("[data-notice-more]")!);
    else if (notice && target.closest("[data-notice-open]")) {
      // One that only tells something has nowhere to go: it is seen, and the list stays.
      if (notice.work_id || notice.open || notice.settings_path) close();
      page.go(notice);
    }
    else if (target.closest("[data-notice-mute]")) muteOrNot();
    else if (target.closest("[data-notice-older]")) (again ?? readOlder)();
    else if (target.closest("[data-notice-undo]")) { const back = takeBack; tell(""); focusFirst(); if (back) void make(back); }
    else if (target.closest("[data-notice-restore]")) { const open = page.putAway(); close(); open?.(); }
    else if (target.closest("[data-notice-retry]")) document.dispatchEvent(new CustomEvent("molis-work:attention-refresh", { detail: { reconnected: true } }));
    else if (target.closest("[data-notice-settings]")) { close(); document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href: new URL("/settings/notifications", location.origin).href } })); }
  });
  root.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as Element, notice = noticeAt(target);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const all = [...rows(), ...(older.hidden ? [] : [older])], at = all.findIndex(one => one === target || one.parentElement === target.closest("[data-notice]"));
      event.preventDefault(); all[Math.max(0, Math.min(all.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
    } else if (notice && event.key.toLowerCase() === "l") { event.preventDefault(); more(notice, target.closest("[data-notice]")!.querySelector<HTMLElement>("[data-notice-more]")!); }
    else if (notice && (event.key === "Backspace" || event.key === "Delete")) { event.preventDefault(); remove(notice); }
  });
  const { signal } = page;
  document.addEventListener("pointerdown", event => { const path = event.composedPath(); if (!root.hidden && !path.includes(root)) close(); }, { signal });
  document.addEventListener("keydown", event => { if (event.key === "Escape" && !root.hidden && !event.defaultPrevented) { event.preventDefault(); close(true); } }, { signal });
  for (const [on, name] of [[document, "molis-work:place-changed"], [window, "molis:surface-interaction"]] as const) on.addEventListener(name, () => close(), { signal });
  window.addEventListener("resize", place, { signal });
  const moreRows = new IntersectionObserver(entries => { if (entries.at(-1)?.isIntersecting) readOlder(); }, { root: body });
  moreRows.observe(older);

  return {
    open(trigger: HTMLElement) {
      from = trigger; root.hidden = false; draw(); place(); focusFirst(); void readEarlier();
    },
    update() {
      if (root.hidden) return;
      const now = new Set(page.items().map(one => one.notification_id)), left = fresh.some(one => !now.has(one.notification_id) && !away.has(one.notification_id));
      for (const id of away) if (!now.has(id) && !earlier.some(one => one.notification_id === id)) away.delete(id);
      draw();
      // One that is no longer among the new ones was seen or is over: the earlier ones say which.
      if (left && !reading) void readEarlier();
    },
    destroy() { moreRows.disconnect(); close(); root.remove(); },
  };
}
