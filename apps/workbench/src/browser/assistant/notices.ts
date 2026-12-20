import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantNotice } from "@molis-ai/molis-work-contracts/services/assistant";
import { DIRECTORY_NOTICE_KEYS } from "@molis-ai/molis-work-contracts/services/assistant";
import { AUTOMATION_OFFER_INTERVAL_MS } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { renderAssistantNoticeText, renderAssistantSavedText } from "../../assistant-text-html.js";
import type { createConversation } from "./conversation.js";
import type { createHead } from "./head.js";
import type { createRender } from "./render.js";
import { el } from "./stage.js";
import type { Host, Session, Api, Subject } from "./types.js";

interface Attention {
  board_cursor?: string; started: number; plugin_events_pending?: number; notices?: AssistantNotice[];
}
interface Options {
  conversation: ReturnType<typeof createConversation>;
  switchTo: (id: string | null) => Promise<void>;
  setPanel: (open: boolean) => void;
  heading: ReturnType<typeof createHead>;
  paintList: () => void;
  panel: HTMLElement;
  api: Api;
  host: Host;
  island: HTMLElement;
  session: Session;
  renderer: ReturnType<typeof createRender>;
}

export function createNotices({
  conversation, switchTo, setPanel, heading, paintList, panel, api, host, island, session, renderer,
}: Options) {
  /* ─── What deserves the person's attention (their rules decide where it stays quiet) ─────────────────────── */
  const noticeText = (notice: AssistantNotice) => renderAssistantNoticeText(notice, globalThis.say.text, renderAssistantSavedText, DIRECTORY_NOTICE_KEYS);
  const noticePop = island.querySelector<HTMLElement>("[data-assistant-notices]");
  const objectList = el("div", "assistant-attention-objects"), noticeList = el("div", "assistant-notice-list");
  objectList.dataset.attentionObjects = "";
  // One popover, two things (方案第九节「等你的有哪几种」; 用户 2026-11-17 第 19 条): the objects that want a look open from their card
  // in the stack; the notices (a connection lost, a model not ready, plugin deliveries, news of a work) from the account bar's key.
  const noticeTitle = el("p", "assistant-popover-title", "");
  noticePop?.append(noticeTitle, objectList, noticeList);
  const attentionRead = (body: unknown, signal: AbortSignal) => host.positionRead!("/api/host/surface-attention", body, signal);
  const attentionObjects = noticePop && host.positions?.mount(objectList, attentionRead, { source: () => ({}), onNavigate: () => setNotices(false) });
  let attentionObjectsCount = 0, attentionSubjects: Subject[] = [], canRestoreAttention = false, badgeRead: AbortController | null = null, badgeAt: string | null | undefined = null;
  const readBadge = (cursor?: string) => {
    if (!attentionObjects || document.hidden || cursor !== undefined && cursor === badgeAt) return;
    badgeAt = cursor; badgeRead?.abort();
    const pending = badgeRead = new AbortController();
    attentionRead({ count: true }, pending.signal).then(result => {
      if (!pending.signal.aborted && pending === badgeRead) { attentionObjectsCount = result.count; attentionSubjects = Array.isArray(result.subjects) ? result.subjects : []; canRestoreAttention = result.can_restore === true; paintAttention(); }
    }, () => {
      if (!pending.signal.aborted && pending === badgeRead) { badgeAt = null; }
    });
  };
  let notices: AssistantNotice[] = [];
  // Plugin notifications waiting for a decision in the market: counted by the attention read, and by the market's list,
  // which is newer than a read that started before it.
  let pluginWaiting = 0, pluginHeldSince = -1;
  const URGENT = new Set(["needs-decision", "failed", "reminder", "connection", "plugin"]);
  // A connection's or a plugin's notice opens its settings: only a path of this origin under /settings/ or /projects/<id>/settings/,
  // handed to the settings' own listener, which checks the address again and keeps only what that page reads (settings-address-params.ts, S-47).
  // Any other value offers no way to open it.
  const PERSONAL_PLUGINS_PATH = `/projects/${PERSONAL_SPACE_PROJECT_ID}/settings/plugins`;
  const settingsPathOf = (notice: AssistantNotice) => {
    if ((notice.kind !== "connection" && notice.kind !== "plugin") || typeof notice.settings_path !== "string") return "";
    if (/^\/settings\/[a-z]/.test(notice.settings_path)) return notice.settings_path;
    if (/^\/projects\/[A-Za-z0-9][A-Za-z0-9._-]*\/settings\/[a-z]/.test(notice.settings_path)) {
      return notice.settings_path === PERSONAL_PLUGINS_PATH && session.project?.id
        ? `/projects/${encodeURIComponent(session.project.id)}/settings/plugins`
        : notice.settings_path;
    }
    return "";
  };
  const paintNotices = (force?: boolean) => {
    if (!noticePop) return;
    // Polling repaints only what changed, and keeps focus on the same button: a list rebuilt under the person's
    // finger or keyboard focus loses the tap or drops focus to the page.
    const signature = JSON.stringify([pluginWaiting, attentionObjectsCount, notices.map((notice) => [notice.notice_id, notice.reminder_source ? null : notice.text, notice.directory_origin, notice.additional_count, notice.held && [notice.held.kind, notice.held.label]])]);
    if (!force && noticePop.dataset.signature === signature) {
      for (const item of noticeList.querySelectorAll<HTMLElement>("[data-reminder-source]")) {
        const go = item.querySelector<HTMLElement>('[data-notice-action="open"]')!, done = item.querySelector<HTMLElement>('[data-notice-action="dismiss"]')!;
        const notice = notices.find(n => n.notice_id === go.dataset.noticeId);
        if (!notice || item.dataset.reminderSource === notice.work_title) continue;
        item.dataset.reminderSource = notice.work_title;
        (item.querySelector<HTMLElement>(".assistant-notice-text")!.firstChild as Text).data = noticeText(notice);
        go.setAttribute("aria-label", globalThis.t.text("workbench.assistant-notice.open-named", { title: notice.work_title }));
        done.setAttribute("aria-label", globalThis.t.text("workbench.assistant-notice.dismiss-named", { title: notice.work_title }));
      }
      return;
    }
    noticePop.dataset.signature = signature;
    const focused = noticeList.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const focusKey = focused ? [focused.dataset.noticeId, focused.dataset.noticeAction] : null;
    noticeList.replaceChildren();
    const open = notices.filter((notice) => !notice.held && URGENT.has(notice.kind)), news = notices.filter((notice) => !notice.held && !URGENT.has(notice.kind)), held = notices.filter((notice) => notice.held);
    const row = (notice: AssistantNotice) => {
      const item = el("div", "assistant-notice"), text = noticeText(notice);
      if (notice.reminder_source) item.dataset.reminderSource = notice.work_title;
      if ("original" in notice.text && typeof notice.text.original === "string") {
        if (notice.text.label) item.append(el("p", "assistant-notice-text", globalThis.say.text(notice.text.label)));
        const original = el("p", "assistant-notice-text", notice.text.original);
        original.translate = false; original.style.whiteSpace = "pre-wrap";
        item.append(original);
      } else item.append(el("p", "assistant-notice-text", text));
      // The rule in the person's own words when they gave some; otherwise named by its kind.
      const heldReason = (held: NonNullable<AssistantNotice["held"]>) => held.label || globalThis.t.text(held.kind === "pause" ? "workbench.settings-assistant.pause-notices" : "workbench.settings-assistant.quiet-places");
      if (notice.held) item.append(el("p", "assistant-material-origin", globalThis.t.text("workbench.assistant-notice.held", { reason: heldReason(notice.held) })));
      const actions = el("div", "assistant-notice-actions");
      const go = el("button", "mw-btn mw-btn--secondary", globalThis.t.text("workbench.assistant-notice.open")); go.type = "button";
      go.dataset.noticeId = notice.notice_id; go.dataset.noticeAction = "open";
      go.setAttribute("aria-label", globalThis.t.text("workbench.assistant-notice.open-named", { title: notice.work_title }));
      go.addEventListener("click", async () => {
        setNotices(false);
        if (settingsPathOf(notice)) {
          void settleNotice({ notice_id: notice.notice_id }, "seen");
          document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href: new URL(settingsPathOf(notice), location.origin).href } }));
          return;
        }
        if (notice.open) {
          void settleNotice({ notice_id: notice.notice_id }, "seen");
          const where = notice.open.project_id || "personal", here = session.project ? session.project.id : "personal";
          if (where === here && host.openItem) { host.openItem(notice.open.surface, notice.open.id, notice.open.title); return; }
          conversation.openOnItsPage(notice.open, notice.open.title, where);
          return;
        }
        await switchTo(notice.work_id!); setPanel(true); void settleNotice({ work_id: notice.work_id }, "seen");
      });
      // Nothing to open: no conversation, no object and no settings page (a reminder, a report told only by notice whose task has no page).
      if ((notice.kind === "reminder" || notice.kind === "directory-read") && !notice.open || (notice.kind === "connection" || notice.kind === "plugin") && !settingsPathOf(notice)
        || !notice.work_id && !notice.open && !settingsPathOf(notice)) go.hidden = true;
      const done = el("button", "mw-btn mw-btn--ghost", globalThis.t.text("workbench.assistant-notice.dismiss")); done.type = "button";
      done.dataset.noticeId = notice.notice_id; done.dataset.noticeAction = "dismiss";
      done.setAttribute("aria-label", globalThis.t.text("workbench.assistant-notice.dismiss-named", { title: notice.work_title }));
      done.addEventListener("click", () => settleNotice({ notice_id: notice.notice_id }, "dismissed"));
      actions.append(go, done);
      item.append(actions);
      return item;
    };
    if (pluginWaiting) {
      // Settled only in the market's review, so this row has no "知道了": it goes when the notifications are handled.
      const item = el("div", "assistant-notice");
      const text = globalThis.t.text("workbench.assistant-notice.plugin-review", { count: pluginWaiting });
      item.append(el("p", "assistant-notice-text", text));
      const actions = el("div", "assistant-notice-actions");
      const go = el("button", "mw-btn mw-btn--secondary mw-btn--sm", globalThis.t.text("workbench.assistant-notice.review")); go.type = "button";
      go.dataset.noticeId = "plugin-events"; go.dataset.noticeAction = "open";
      go.setAttribute("aria-label", globalThis.t.text("workbench.assistant-notice.review-count", { count: pluginWaiting }));
      go.addEventListener("click", () => { setNotices(false); document.dispatchEvent(new CustomEvent("molis-work:plugin-events-open")); });
      actions.append(go); item.append(actions); noticeList.append(item);
    }
    open.forEach((notice) => noticeList.append(row(notice)));
    if (news.length) {
      const fresh = el("details", "assistant-notices-held");
      fresh.append(el("summary", "", globalThis.t.text("workbench.assistant-notice.results", { count: news.length })));
      news.forEach((notice) => fresh.append(row(notice)));
      noticeList.append(fresh);
    }
    if (held.length) {
      const quiet = el("details", "assistant-notices-held");
      quiet.append(el("summary", "", globalThis.t.text("workbench.assistant-notice.held-count", { count: held.length })));
      held.forEach((notice) => quiet.append(row(notice)));
      noticeList.append(quiet);
    }
    if (!notices.length && !pluginWaiting) noticeList.append(el("p", "assistant-material-origin", globalThis.t.text("workbench.assistant-notice.none")));
    if (focusKey) (noticePop.querySelector<HTMLElement>('[data-notice-id="' + focusKey[0] + '"][data-notice-action="' + focusKey[1] + '"]') || noticePop.querySelector("button"))?.focus();
  };
  // Only what needs the person (a decision, a failure, a reminder that is due) shows before the input; news about a work
  // is a mark on that work's tab and in the list of works, gone once it is seen.
  // 通知 is a row of the 你 circle's menu and says how many want a hand; the circle carries a blue dot while the list holds something
  // not seen (decision 104). The objects that want a look are a card behind the input's own circle. The menu is made after this.
  const barNotices = () => document.querySelector<HTMLElement>("[data-bar-notices]");
  const you = document.querySelector<HTMLElement>("[data-bar-you]");
  let seen = "";
  const paintAttention = () => {
    const open = notices.filter((notice) => !notice.held);
    const wanted = open.filter((notice) => URGENT.has(notice.kind)).length + pluginWaiting;
    const count = barNotices()?.querySelector<HTMLElement>("[data-bar-notices-count]");
    if (count) { count.hidden = !wanted; count.textContent = String(wanted); }
    const listedNow = [...open.map(notice => notice.notice_id), pluginWaiting].join(" ");
    if ((noticePop && !noticePop.hidden && !noticeList.hidden) || (!open.length && !pluginWaiting)) seen = listedNow;
    if (you && you.dataset.dot !== "wait") { if (listedNow !== seen) you.dataset.dot = "news"; else delete you.dataset.dot; }
    session.unreadWorks = new Set(open.filter((notice) => notice.work_id && !URGENT.has(notice.kind)).map((notice) => notice.work_id!));
    session.urgentWorks = new Set(open.filter((notice) => notice.work_id && URGENT.has(notice.kind)).map((notice) => notice.work_id!));
    heading.drawHead(); paintList(); host.lineAttention?.();
    if (noticePop && !noticePop!.hidden) paintNotices();
  };
  // `what`: "objects" (from the stack's card) or "notices" (from the account bar's key); the bell beside the input shows both.
  let noticeTrigger: HTMLElement | null = null, noticeWhat = "both", lookOnly: Set<string> | null = null;
  // Opened from the stack's card, the list is what that card counted: an object that already has a card there is not said twice.
  const paintLook = () => {
    for (const row of objectList.querySelectorAll<HTMLElement>("[data-home-row]")) row.hidden = noticeWhat === "objects" && lookOnly !== null && !lookOnly.has(row.dataset.homeSubjectKind + ":" + row.dataset.homeSubjectId);
    for (const group of objectList.querySelectorAll<HTMLElement>("[data-home-group]")) group.hidden = [...group.querySelectorAll<HTMLElement>("[data-home-row]")].length > 0 && ![...group.querySelectorAll<HTMLElement>("[data-home-row]")].some(row => !row.hidden);
  };
  const observer = new MutationObserver(paintLook);
  observer.observe(objectList, { childList: true, subtree: true });
  session.signal.addEventListener("abort", () => {
    badgeRead?.abort();
    attentionSubjects = [];
    notices = [];
    lookOnly = null;
    observer.disconnect();
    attentionObjects?.destroy();
    if (noticePop) noticePop.hidden = true;
    // The account bar lives outside this island. Its next owner starts with a clean button.
    const count = barNotices()?.querySelector<HTMLElement>("[data-bar-notices-count]");
    if (count) { count.hidden = true; count.textContent = ""; }
    if (you?.dataset.dot === "news") delete you.dataset.dot;
  }, { once: true });
  const setNotices = (open: boolean, what?: string, trigger?: HTMLElement) => {
    if (!noticePop || session.signal.aborted) return;
    if (open) {
      noticeWhat = what || "notices"; if (noticeWhat !== "objects") lookOnly = null;
      noticeTrigger = trigger || you;
      // With nothing that wants a look, the way to bring back what was put away stays with the notices.
      const objects = noticeWhat !== "notices" || !attentionObjectsCount && canRestoreAttention;
      noticePop.dataset.what = noticeWhat; objectList.hidden = !objects; noticeList.hidden = noticeWhat === "objects";
      noticeTitle.textContent = globalThis.t.text(noticeWhat === "objects" ? "workbench.assistant-notice.to-look-at" : noticeWhat === "notices" ? "workbench.account-bar.notices" : "workbench.assistant-notice.attention");
      // It opens over the key that opened it: the account bar's at the left, the stack's card at the right.
      const at = noticeTrigger?.isConnected ? noticeTrigger.getBoundingClientRect() : null, frame = (noticePop.offsetParent || island).getBoundingClientRect();
      noticePop.style.left = at && noticeWhat === "notices" ? Math.round(Math.max(8 - frame.left, at.left - frame.left)) + "px" : "";
      noticePop.style.right = at && noticeWhat === "notices" ? "auto" : at ? Math.round(Math.max(8 - (innerWidth - frame.right), frame.right - at.right)) + "px" : "";
    }
    noticePop!.hidden = !open;
    if (open) {
      paintNotices(true); (noticeList.hidden ? null : noticeList.querySelector("button"))?.focus();
      if (!objectList.hidden) void attentionObjects?.update().then(() => {
        if (!noticePop!.hidden && (document.activeElement === noticeTrigger || document.activeElement === document.body || noticeList.hidden)) {
          const first = [...objectList.querySelectorAll<HTMLElement>("[data-home-row] [tabindex], [data-home-row] button, .surface-correction-default summary")]
            .find(node => node.closest<HTMLElement>("[data-home-row]") && node.checkVisibility() && !(node as HTMLButtonElement).disabled);
          (first || objectList.querySelector<HTMLElement>(".surface-correction-default summary"))?.focus();
        }
      });
      else attentionObjects?.clear();
    }
    else attentionObjects?.clear();
  };
  document.addEventListener("click", event => {
    if ((event.target as Element | null)?.closest?.("[data-bar-notices]")) setNotices(true, "notices", you ?? undefined);
  }, { signal: session.signal });
  // Notices come with the page's attention read (attention.ts).
  const loadNotices = () => {
    if (!session.signal.aborted) document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
  };
  let autoSeenPending: string | null = null, autoSeenFor: string | null = null, autoSeenFailures = 0, autoSeenRetryAfter = 0;
  const seeOpenWork = () => {
    if (autoSeenFor !== session.curId) { autoSeenFor = session.curId; autoSeenFailures = 0; autoSeenRetryAfter = 0; }
    if (!panel || panel.hidden || !session.curId || autoSeenPending || Date.now() < autoSeenRetryAfter) return false;
    if (!notices.some(notice => notice.work_id === session.curId && !notice.held)) return false;
    void settleNotice({ work_id: session.curId }, "seen", true);
    return autoSeenFailures === 0;
  };
  let onProjectAttention: ((cursor?: string) => void) | null = null;
  document.addEventListener("molis-work:attention", (event) => {
    const detail = (event as CustomEvent<Attention>).detail || {};
    readBadge(detail.board_cursor);
    if (typeof detail.plugin_events_pending === "number" && detail.started > pluginHeldSince) pluginWaiting = detail.plugin_events_pending;
    if (Array.isArray(detail.notices)) {
      notices = detail.notices;
      if (seeOpenWork()) return;
    }
    paintAttention();
    onProjectAttention?.(detail.board_cursor);
  }, { signal: session.signal });
  const settleNotice = async (target: { notice_id?: string; work_id?: string }, state: "seen" | "dismissed", auto = false) => {
    if (auto) {
      if (autoSeenPending || Date.now() < autoSeenRetryAfter) return;
      autoSeenPending = target.work_id || "";
    }
    try {
      await api("/notices", "POST", Object.assign({ state }, target));
      if (auto && autoSeenFor === (target.work_id || "")) { autoSeenFailures = 0; autoSeenRetryAfter = 0; }
      loadNotices();
    } catch {
      if (!session.signal.aborted && auto && autoSeenFor === (target.work_id || "")) {
        autoSeenFailures += 1;
        autoSeenRetryAfter = Date.now() + Math.min(30000, 1000 * (2 ** Math.min(autoSeenFailures - 1, 5)));
        paintAttention();
      }
    } finally {
      if (auto && autoSeenPending === (target.work_id || "")) autoSeenPending = null;
    }
  };
  if (session.project) {
    let looking = false, lastLookAt = 0, lastOfferCursor: string | undefined;
    const look = async (force = false) => {
      if (looking || document.hidden || !island.isConnected) return;
      if (!force && lastLookAt && Date.now() - lastLookAt < AUTOMATION_OFFER_INTERVAL_MS) return;
      looking = true;
      lastLookAt = Date.now();
      try {
        const result = await molisWorkRequest<{offered: boolean}>(host.route("/api/automation/recommendations/offer"), { method: "POST", body: {}, signal: session.signal });
        if (result?.offered) loadNotices();
      } catch { /* The next look can retry without interrupting the project. */ }
      finally { looking = false; }
    };
    const bootTimer = setTimeout(() => void look(true), 1500);
    const onVisible = () => { if (!island.isConnected) { stopOfferWatch(); return; } if (!document.hidden) void look(); };
    const stopOfferWatch = () => { clearTimeout(bootTimer); document.removeEventListener("visibilitychange", onVisible); onProjectAttention = null; };
    onProjectAttention = (cursor) => {
      if (!island.isConnected) { stopOfferWatch(); return; }
      if (cursor === undefined || cursor === lastOfferCursor) return;
      lastOfferCursor = cursor;
      if (lastLookAt > 0) void look();
    };
    document.addEventListener("visibilitychange", onVisible);
    session.signal.addEventListener("abort", stopOfferWatch, { once: true });
    window.addEventListener("pagehide", stopOfferWatch, { once: true, signal: session.signal });
  }
  document.addEventListener("molis-work:attention-refresh", () => readBadge(), { signal: session.signal });
  document.addEventListener("molis-work:model-ready", () => { if (session.problem && session.problem.recovery === "open_model_settings") { session.problem = null; renderer.render(); } }, { signal: session.signal });
  document.addEventListener("molis-work:plugin-events", (event) => { pluginHeldSince = performance.now(); pluginWaiting = Number((event as CustomEvent<{ pending?: number }>).detail?.pending) || 0; paintAttention(); }, { signal: session.signal });
  const openAttention = (from: HTMLElement, only?: Subject[]) => {
    lookOnly = new Set((only || []).map(one => one.kind + ":" + one.id));
    setNotices(true, "objects", from);
  };

  return { seeOpenWork, noticePop, setNotices, get noticeTrigger() { return noticeTrigger; }, you, get attentionSubjects() { return attentionSubjects; }, openAttention };
}
