import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BackgroundTaskRow } from "@molis-ai/molis-work-contracts/services/mainline";
import { objectLink } from "@molis-ai/molis-work-contracts/platform/object-link";
import { countsOnBadge, type PersonNotification, type PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import type { AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import type { Display, Host, Session } from "../assistant/types.js";
import { loadNotifications } from "./loader.js";
import { systemDelivery } from "./system.js";

type Notice = PersonNotification;
type Open = NonNullable<Notice["open"]>;
type Task = BackgroundTaskRow & { readonly project_id?: string };
interface AttentionDetail { readonly started?: number; readonly notifications?: PersonNotifications | null; readonly tasks?: { readonly tasks: readonly Task[] } | null; readonly background_tasks?: { readonly tasks: readonly Task[] } | null }

export interface NotificationsOptions {
  readonly host: Host; readonly session: Session; readonly display: Display; readonly panel: HTMLElement | null;
  readonly openWork: (work: string) => void; readonly openDiscussion: (thread: string) => void;
  /** Whether the page in front has this open, by the id it is opened with. */
  readonly standsOpen: (id: string) => boolean;
  readonly openOnItsPage: (open: NonNullable<AssistantWorkObject["open"]>, title: string, project: string) => void;
  /** What the conversations' own list marks may have changed. */
  readonly changed: () => void;
  /** Where objects the person put away are taken back, while there are any and none is left to look at. */
  readonly putAway: () => (() => void) | undefined;
}

/** What the list and the banner need of the page. */
export interface NotificationsPage {
  readonly signal: AbortSignal;
  /** The space of this page, by its id. */
  here(): string;
  /** What counts now, newest first, `silent` ones among them. */
  items(): readonly Notice[];
  paused(): PersonNotifications["paused"];
  /** The last read did not get through: what is shown is as of the one before. */
  lost(): boolean;
  inFront(notice: Notice): boolean;
  /** One change of the person's; the page reads again after it. */
  change<T = unknown>(body: object): Promise<T>;
  go(notice: Notice): void;
  /** The list showed these: they light no dot any more, though they are not seen yet. */
  shown(notices: readonly Notice[]): void;
  putAway: NotificationsOptions["putAway"];
}

const API = "/api/notifications", PERSONAL_PLUGINS = `/projects/${PERSONAL_SPACE_PROJECT_ID}/settings/plugins`;
/** Once for each time it arrives. */
const arrival = (notice: Notice) => `${notice.notification_id} ${notice.arrived_at}`;
/** A place of another project that no address of its own opens is named after the `#`, and opened there once that page is up. */
const PLACE_HASH = "#notification-open=";

/** A settings address is opened only when it is one: the Host's word is checked again here, where it is followed. */
export function settingsPathOf(path: string | undefined, projectId: string | undefined): string {
  if (path === PERSONAL_PLUGINS && projectId) return `/projects/${encodeURIComponent(projectId)}/settings/plugins`;
  return path && /^(\/projects\/[A-Za-z0-9][A-Za-z0-9._-]*)?\/settings\/[a-z]/.test(path) ? path : "";
}

/**
 * The page's one hold on the person's notifications: the number, the dots, the marks of the conversations, what counts as seen where it
 * happened, and where each one goes. The list and the banner are their own program, fetched when they are first needed.
 */
export function createNotifications({ host, session, display, panel, openWork, openDiscussion, standsOpen, openOnItsPage, changed, putAway }: NotificationsOptions) {
  const { signal } = session, system = globalThis.molisWorkSystemNotices, you = document.querySelector<HTMLElement>("[data-bar-you]");
  let read: PersonNotifications = { items: [], put_off: [] }, taken: unknown, detail: AttentionDetail = {}, lost = false, changedAt = -1;
  let seeing = false, tried = "", failures = 0, retryAt = 0;
  const listed = new Set<string>(), offered = new Set<string>();
  let pressed: string | null = null;
  let ui: ReturnType<Awaited<ReturnType<typeof loadNotifications>>["createNotificationsView"]> | undefined;
  const here = () => session.project?.id ?? PERSONAL_SPACE_PROJECT_ID;
  const refresh = () => document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
  const view = async () => ui ??= (await loadNotifications()).createNotificationsView(page);

  const discussionShown = () => [...document.querySelectorAll<HTMLElement>("[data-discussion-messages], [data-discussion-dock-messages]")].some(node => node.checkVisibility());
  /** The approval's own card is on the page: a task's, a plugin's or the side browser's. */
  const cardShown = (asks: readonly string[]) => [...document.querySelectorAll<HTMLElement>("[data-agent-review-item], [data-task-decision]")]
    .some(card => asks.includes(card.dataset.agentReviewItem ?? card.dataset.taskDecision!) && card.checkVisibility());
  /** The desktop's window may stand open behind another app: nothing in it is before the person then, and the system tells them. */
  const behind = () => system !== undefined && document.documentElement.dataset.windowActive === "false";
  const inFront = ({ work_id, open: at, settings_path, asks, level }: Notice): boolean => {
    if (behind()) return false;
    if (asks && cardShown(asks)) return true;
    if (settings_path) return document.querySelector<HTMLElement>(`[data-settings-panel="${settings_path.match(/\/settings\/([a-z-]+)/)?.[1] ?? ""}"]`)?.checkVisibility() === true;
    if (work_id) return Boolean(panel && !panel.hidden && !display.discussionMode && session.curId === work_id);
    if (!at || (at.project_id ?? PERSONAL_SPACE_PROJECT_ID) !== here()) return false;
    if (at.surface === "discussion") return discussionShown() && globalThis.molisWorkDiscussion?.target().threadId === (at.id ?? "");
    // One about an object is before the person while they have that object open. A list it stands in says nothing of its time having come.
    if (at.id !== undefined && level !== "silent" && !standsOpen(at.id)) return false;
    const front = document.querySelector<HTMLElement>(".plugin-rail-items [aria-current][data-plugin-id]")?.dataset;
    return front !== undefined && (front.workSurfaceOpen === at.surface || front.pluginId === at.surface);
  };

  const change = async <T>(body: object): Promise<T> => {
    const answer = await molisWorkRequest<T>(API, { body, signal });
    changedAt = performance.now();
    if (!signal.aborted) refresh();
    return answer;
  };
  /** Seen at once here; when it could not be kept, the next read says so. */
  const seen = (notice: Notice) => {
    const same = (one: Notice) => notice.work_id ? one.work_id === notice.work_id : one.notification_id === notice.notification_id;
    const sent = change(notice.work_id ? { state: "seen", work_id: notice.work_id } : { state: "seen", notification_id: notice.notification_id });
    read = { ...read, items: read.items.map(one => same(one) && one.unseen ? { ...one, unseen: false } : one) };
    return sent;
  };
  /**
   * What the person has in front of them is seen there: a conversation that is open, and on a plugin's page the object they have open, what
   * only marks the plugin, and what names nothing narrower. An object they have not opened yet stays unseen. One at a time, and less often
   * while it cannot be kept.
   */
  const seeInFront = () => {
    const notice = read.items.find(one => one.unseen && inFront(one));
    if (!notice || document.hidden) return;
    const key = notice.work_id ?? notice.notification_id;
    if (key !== tried) { tried = key; failures = 0; retryAt = 0; }
    if (seeing || Date.now() < retryAt) return;
    seeing = true;
    void seen(notice).then(() => { failures = 0; }, () => { retryAt = Date.now() + Math.min(30_000, 1000 * 2 ** Math.min(failures++, 5)); }).finally(() => { seeing = false; });
  };

  /** Where an approval waits: the task that asks for it. Without one the plugin's page is opened. */
  const waitingAt = ({ asks, open: at }: Notice): Open | undefined => {
    const to = [...detail.tasks?.tasks ?? [], ...detail.background_tasks?.tasks ?? []].find(one => one.open?.id && one.decisions.some(decision => asks?.includes(decision.id)))?.open;
    return at && to?.id ? { surface: to.surface, id: to.id, title: to.title, project_id: at.project_id } : undefined;
  };
  /** On a page of that project's workbench it opens in place; from anywhere else that page is gone to. */
  const isHere = ({ project_id }: Open) => host.openItem !== undefined && (project_id ?? PERSONAL_SPACE_PROJECT_ID) === here();
  const openPlace = (to: Open) => {
    const { surface, id, title = "", project_id } = to, stays = isHere(to), project = project_id ?? PERSONAL_SPACE_PROJECT_ID;
    if (surface === "market" || surface === "discussion") {
      if (!stays) location.assign(`/projects/${encodeURIComponent(project)}/${PLACE_HASH}` + encodeURIComponent(JSON.stringify([surface, id ?? ""])));
      else if (surface === "discussion") openDiscussion(id ?? "");
      else document.dispatchEvent(new CustomEvent("molis-work:plugin-events-open"));
    } else if (id) {
      if (stays) host.openItem!(surface, id, title); else openOnItsPage({ surface, id }, title, project);
    } else if (stays) globalThis.molisWorkOpenPlugin?.(surface);
    else location.assign(objectLink(project, { surface }));
  };
  const go = (notice: Notice) => {
    const kept = notice.unseen ? seen(notice).catch(() => { /* It stays unseen, and is seen the next time it is looked at. */ }) : Promise.resolve();
    paint();
    const settings = settingsPathOf(notice.settings_path, session.project?.id);
    if (settings) document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href: new URL(settings, location.origin).href } }));
    else if (notice.work_id) openWork(notice.work_id);
    else if (notice.open) {
      const to = notice.open.id === undefined ? waitingAt(notice) ?? notice.open : notice.open;
      // Leaving this page ends its requests: what was seen is kept first.
      if (isHere(to)) openPlace(to); else void kept.then(() => openPlace(to));
    }
  };

  const paint = () => {
    const { items } = read, wanted = items.filter(one => countsOnBadge(one) && !inFront(one)).length;
    const count = document.querySelector<HTMLElement>("[data-bar-notices-count]");
    if (count) { count.hidden = !wanted; count.textContent = wanted ? String(wanted) : ""; }
    const described = (news: boolean) => news ? globalThis.t.text("workbench.notification.has-news") : null;
    const dot = (icon: HTMLElement | null, news: boolean) => { if (!icon) return; if (news) icon.dataset.dot = "news"; else delete icon.dataset.dot; icon.ariaDescription = described(news); };
    const news = items.filter(one => one.unseen && !inFront(one)), local = news.filter(one => one.partition_id === null || one.partition_id === here());
    // The icon of a plugin stands in the plugins' panel and that of the settings in this menu: the circle that opens them tells what nothing else does.
    const settings = news.some(one => one.level === "silent" && one.settings_path !== undefined);
    let behind = false;
    for (const tile of document.querySelectorAll<HTMLElement>(".plugin-rail-item[data-plugin-id]")) {
      const { pluginId, workSurfaceOpen } = tile.dataset, own = local.filter(one => [pluginId, workSurfaceOpen].some(id => id !== undefined && (one.owner_id === id || one.open?.surface === id)));
      tile.toggleAttribute("data-news", own.length > 0); tile.ariaDescription = described(own.length > 0);
      behind ||= own.some(one => one.level === "silent");
    }
    dot(document.querySelector("[data-bar-menu=plugins]"), behind);
    let tucked = false;
    for (const tool of document.querySelectorAll<HTMLElement>("[data-side-tool]")) {
      const lit = local.some(one => one.open?.surface === tool.dataset.sideTool);
      dot(tool, lit); tucked ||= lit && !tool.checkVisibility();
    }
    dot(document.querySelector("[data-side-more]"), tucked);
    // A conversation is behind the key that opens it, unless that opens the discussion; what is louder is told by 你 already.
    dot(document.querySelector("[data-work-keys] [data-dialog-open]"), !display.discussionMode && local.some(one => one.level === "silent" && one.work_id !== undefined));
    dot(document.querySelector(".mw-menu__item[data-plugin-id=settings]"), settings);
    dot(you, settings || news.some(one => one.level !== "silent" && !listed.has(arrival(one))));
    const waits = (one: Notice) => one.waits === true || one.level === "strong" && one.unseen, of = (which: readonly Notice[]) => new Set(which.flatMap(one => one.work_id ? [one.work_id] : []));
    session.urgentWorks = of(items.filter(waits));
    session.unreadWorks = of(items.filter(one => one.unseen && !waits(one)));
    if (!signal.aborted) changed();
    ui?.update();
  };
  /** The conversation, the discussion or the page in front changed. */
  const look = () => { seeInFront(); paint(); };
  /**
   * A banner is for what the person does not have in front of them as it arrives, in a window they can see. What was in front then has none
   * later. Where the system shows them, this window only sees to it that what is in front, or quiet on this page, gets none there either. One
   * that comes while the window is behind another app is the shell's too when the person was never asked: that is when it asks them.
   */
  const offerBanners = async () => {
    if (document.hidden) return;
    const news = read.items.filter(one => one.unseen && !offered.has(arrival(one))), due = news.filter(one => one.banner), held = system && !behind() ? news.filter(one => one.held) : [];
    if (!due.length && !held.length) return;
    const away = due.filter(one => !inFront(one));
    for (const one of due) offered.add(arrival(one));
    try {
      const delivery = await systemDelivery();
      if (delivery === "on") {
        const here = [...due.filter(one => !away.includes(one)), ...held];
        for (const one of held) offered.add(arrival(one));
        if (here.length) await change({ banners: here.map(one => one.notification_id) });
      }
      // Whatever they answer, it is offered again while it is news: the system may not show it after all.
      else if (delivery === "unasked" && behind()) for (const one of away) offered.delete(arrival(one));
      else if (away.length) await (await view()).banners(away);
    } catch { for (const one of [...due, ...held]) offered.delete(arrival(one)); }
  };
  /** Goes to the one the person pressed outside the app, once it is known here. One already seen elsewhere is among the earlier ones. */
  const goToPressed = async () => {
    const id = pressed; pressed = null;
    if (id === null) return;
    const is = (one: Notice) => one.notification_id === id;
    const notice = read.items.find(is) ?? (await molisWorkRequest<{ items: readonly Notice[] }>(API, { signal })).items.find(is);
    if (notice && !signal.aborted) go(notice);
  };
  const askPressed = () => void system?.pressed().then(id => { if (id !== null && !signal.aborted) { pressed = id; refresh(); } }, () => { /* The window is in front, and it is in the list. */ });

  const page: NotificationsPage = {
    signal, here, items: () => read.items, paused: () => read.paused, lost: () => lost, inFront, change, go, putAway,
    shown(notices) { for (const one of notices) listed.add(arrival(one)); },
  };

  document.addEventListener("click", event => {
    if (!(event.target instanceof Element) || !event.target.closest("[data-bar-notices]") || !you) return;
    void view().then(shown => { shown.open(you); paint(); }, failure => { if (!signal.aborted) host.showToast?.(failure, true); });
  }, { signal });
  document.addEventListener("molis-work:attention", event => {
    const next = (event as CustomEvent<AttentionDetail>).detail ?? {}, { notifications } = next;
    detail = { tasks: next.tasks ?? detail.tasks, background_tasks: next.background_tasks ?? detail.background_tasks };
    // Reading the work line again hands on the same answer; one asked for before a change of the person's tells how it was before it.
    const fresh = notifications !== undefined && notifications !== taken && !(Number(next.started) < changedAt);
    if (notifications !== undefined) taken = notifications;
    if (fresh) { lost = notifications === null; if (notifications) read = notifications; }
    seeInFront(); paint(); if (fresh) { void offerBanners(); if (notifications) void goToPressed().catch(() => { /* The same. */ }); }
  }, { signal });
  document.addEventListener("molis-work:place-changed", () => queueMicrotask(look), { signal });
  document.addEventListener("molis-work:attention-unreachable", () => { lost = true; ui?.update(); }, { signal });
  if (system) {
    const active = new MutationObserver(() => { look(); void offerBanners(); });
    active.observe(document.documentElement, { attributes: true, attributeFilter: ["data-window-active"] });
    void system.onPressed(askPressed).then(stop => { if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true }); }, () => { /* The next page asks when it is up. */ });
    signal.addEventListener("abort", () => active.disconnect(), { once: true });
    askPressed();
  }
  signal.addEventListener("abort", () => {
    read = { items: [], put_off: [] }; ui?.destroy(); ui = undefined;
    paint();
  }, { once: true });

  if (location.hash.startsWith(PLACE_HASH)) {
    const asked = location.hash.slice(PLACE_HASH.length);
    history.replaceState(history.state, "", location.pathname + location.search);
    try {
      const [surface, id] = JSON.parse(decodeURIComponent(asked)) as unknown[];
      if (surface === "market" || surface === "discussion") setTimeout(() => { if (!signal.aborted) openPlace({ surface, id: String(id ?? ""), project_id: here() }); });
    } catch { /* not one this page wrote */ }
  }
  return { look };
}
