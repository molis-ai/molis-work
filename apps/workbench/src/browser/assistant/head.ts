import { PERSONAL_SPACE_PROJECT_ID as personalSpaceId } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantCharacter, AssistantHandover, AssistantMaterial, AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryConversation } from "@molis-ai/molis-work-contracts/services/memory";
import { renderSwitch } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { createChoosers } from "./choosers.js";
import type { createConversation } from "./conversation.js";
import type { createPermissions } from "./permissions.js";
import type { createSideKit } from "./side-kit.js";
import { el, keyed, moveFocusByArrow, placer, setText, subjectKey, typeableOrCap, workApiPath } from "./stage.js";
import type { createLayout, createStrip } from "./strip.js";
import type {
  Api, Display, Host, LineEvent, Put, ReadText, Round, Selection, Session, Starter, Store, Subject, View, WaitingRow,
} from "./types.js";
import { represented } from "./work-stream.js";

// Keep the destination in the fragment, out of request logs and referrers.
// Only a work found in the receiving page's own authorized list may open.
const WORK_HASH = "#assistant-work=";
export function requestedWork() {
  if (!location.hash.startsWith(WORK_HASH)) return;
  const id = new URLSearchParams(location.hash.slice(1)).get("assistant-work");
  history.replaceState(history.state, "", location.pathname + location.search);
  return id;
}

export function workLink(id: string, styles: string, pick: () => void) {
  const link = el("a", styles);
  link.href = location.pathname + WORK_HASH + encodeURIComponent(id);
  link.rel = "noopener";
  link.addEventListener("click", event => {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    pick();
  });
  return link;
}

interface InfoOptions {
  eventOf: () => LineEvent | null; host: Host;
  stripPending: () => { kind: AssistantMaterial["kind"]; title: string }[];
  layout: ReturnType<typeof createLayout>; setPanel: (open: boolean) => void;
  getWork: () => AssistantWork | null; titleEl: HTMLElement;
  permissions: ReturnType<typeof createPermissions>;
  workLabel: (work: AssistantWork) => string; ringState: (state: string) => string;
  stateEl: HTMLElement; nowEl: HTMLElement; island: HTMLElement;
  stripPanel: ReturnType<typeof createStrip>;
  scopeLabel: (scope: AssistantWork["scope"], title?: string) => string;
  isLive: (state: string) => boolean; api: Api; adoptView: (id: string, view: View) => boolean;
  input: HTMLTextAreaElement; showWorkError: (id: string, error: unknown) => void;
  executorSession: (id: string) => string | null; kit: ReturnType<typeof createSideKit>;
  readText: ReadText; targeting: Selection; choices: ReturnType<typeof createChoosers>;
  paintAim: (sync?: boolean) => void; metaEl: HTMLElement; WAITING: Set<string>;
  session: Session; sideDot: HTMLElement;
}

const metaRow = (label: string, ...content: (string | Node)[]) => {
  const term = el("dt", "", label), detail = el("dd");
  detail.append(...content);
  return [term, detail];
};

export function createInfo({
  eventOf, host, stripPending, layout, setPanel, getWork, titleEl, permissions, workLabel, ringState,
  stateEl, nowEl, island, stripPanel, scopeLabel, isLive, api, adoptView, input, showWorkError, executorSession,
  kit, readText, targeting, choices, paintAim, metaEl, WAITING, session, sideDot,
}: InfoOptions) {
  const contextCard = island.querySelector<HTMLElement>("[data-info-context]");
  const eventPlaceholder = () => {
    const about = eventOf(), live = about ? host.lineEvent?.(about.subject) : null, name = live?.title || about?.title || "";
    return readText(live?.group === "you" ? "workbench.assistant-island.reply-to-event" : live?.group === "now" ? "workbench.assistant-island.add-to-event" : "workbench.assistant-island.say-to-event", { name });
  };
  const paintContext = (work: AssistantWork | null) => {
    if (!contextCard) return;
    const offer = choices.modeOffer(), mode = offer && offer.modes.length ? choices.modeRows(offer).find((row) => row.id === ((work?.executor.kind === "plugin" ? work.executor.mode : targeting.nextMode) || offer.default_mode)) : null;
    const leave = island.querySelector<HTMLElement>("[data-assistant-permission-summary]");
    const who = work ? (work.executor.kind === "plugin" ? work.executor.title : work.character?.title || readText("workbench.common.assistant"))
      : targeting.nextExec !== "assistant" ? choices.executorChoices().find((one) => one.id === targeting.nextExec)?.label || "" : targeting.nextChar?.title || readText("workbench.common.assistant");
    const carried = stripPending().map((one) => one.title || ("name" in one ? String(one.name) : "") || "").filter(Boolean);
    const place = work ? scopeLabel(work.scope, work.scope_title) : targeting.nextScope === "personal" ? readText("workbench.assistant-island.personal") : session.project ? session.project.title || readText("workbench.assistant-island.project") : readText("workbench.assistant-island.personal");
    const values = { who, way: mode ? mode.label : leave && !leave.hidden ? leave.textContent.trim() : "", carry: carried.length ? globalThis.format.list.text(carried) : readText("workbench.work-line.context-carry-none"), place };
    for (const row of contextCard.querySelectorAll<HTMLElement>("[data-context-row]")) {
      const value = values[row.dataset.contextRow as keyof typeof values] || "", cell = row.querySelector<HTMLElement>("[data-context-value]")!;
      row.hidden = !value; if (cell.textContent !== value) { cell.textContent = value; cell.title = value; }
    }
  };
  const detailsPane = island.querySelector<HTMLElement>("[data-info-details]"), infoColumn = island.querySelector<HTMLElement>("[data-assistant-side]");
  const setDetails = (open: boolean, back?: boolean) => {
    if (!detailsPane) return;
    if (open && !layout.sideOpen()) layout.setSide(true);
    if (detailsPane.hidden === !open) return; detailsPane.hidden = !open; infoColumn?.toggleAttribute("data-details", open);
    if (open) { setPanel(true); detailsPane.querySelector<HTMLElement>("[data-info-details-close]")?.focus(); }
    else if (back) island.querySelector<HTMLElement>("[data-assistant-more]")?.focus();
  };
  island.querySelector<HTMLElement>("[data-info-details-open]")?.addEventListener("click", () => setDetails(true));
  detailsPane?.querySelector<HTMLElement>("[data-info-details-close]")?.addEventListener("click", () => setDetails(false, true));
  detailsPane?.addEventListener("keydown", (event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); setDetails(false, true); } });
  if (infoColumn && "MutationObserver" in window) {
    const observer = new MutationObserver(() => setDetails(false));
    observer.observe(infoColumn, { attributes: true, attributeFilter: ["data-info"] });
    session.signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  }
  const paintMeta = (work: AssistantWork | null) => {
    if (!metaEl) return;
    const signature = JSON.stringify([work?.work_id, work?.executor, work?.scope, work && isLive(work.state), choices.roleButtonLabel(),
      targeting.nextExec, targeting.nextScope, targeting.nextMode, choices.executors, choices.executorIssue(), executorSession(targeting.nextExec), choices.conversation()]);
    if (metaEl.dataset.signature === signature) return;
    metaEl.dataset.signature = signature;
    kit.keepFocus(metaEl, () => {
      const rows: Node[] = [];
      const characterPicker = () => {
        const button = el("button", "mw-btn mw-btn--secondary mw-btn--sm", choices.roleButtonLabel());
        button.type = "button"; button.addEventListener("click", choices.openRolePicker);
        button.setAttribute("aria-haspopup", "dialog"); button.dataset.assistantRolePicker = "";
        return button;
      };
      if (work) {
        rows.push(...metaRow(readText("workbench.assistant-island.part"), document.createTextNode(scopeLabel(work.scope, work.scope_title))));
        if (work.executor.kind === "plugin") {
          const offer = choices.modeOffer()!;
          rows.push(...metaRow(readText("workbench.assistant-island.who-will-do"), document.createTextNode(work.executor.title)));
          if (offer && offer.modes.length) rows.push(...metaRow(readText("workbench.assistant-island.mode"), kit.segmented(readText("workbench.assistant-island.mode-next-turn-same-setting-plugin-s-own"), choices.modeRows(offer), work.executor.mode || offer.default_mode, (id) => void choices.applyMode(id))));
        } else rows.push(...metaRow(readText("workbench.assistant-island.who-will-do"), characterPicker()));
        const toPlugins = work.executor.kind === "assistant" ? choices.executors.filter((one) => !one.problem) : [];
        if (!isLive(work.state) && (toPlugins.length || work.executor.kind === "plugin")) {
          const handOver = (label: string, to: AssistantHandover["to"]) => {
            const hand = el("button", "assistant-side-action", label); hand.type = "button";
            hand.addEventListener("click", async () => { hand.disabled = true;
              try { const next = await api(workApiPath(work.work_id, "/handover"), "POST", { to }); if (adoptView(work.work_id, next)) input.focus(); }
              catch (error) { showWorkError(work.work_id, error); } finally { if (hand.isConnected) hand.disabled = false; } });
            rows.push(...metaRow("", hand));
          };
          toPlugins.forEach((one) => handOver(readText("workbench.assistant-island.hand-name", { name: one.title }), { kind: "plugin", plugin_id: one.plugin_id }));
          if (work.executor.kind === "plugin") handOver(readText("workbench.assistant-island.back-assistant"), { kind: "assistant" });
        }
      } else {
        rows.push(...metaRow(readText("workbench.assistant-island.who-will-do"), kit.segmented(readText("workbench.assistant-island.who-does"), choices.executorChoices(), targeting.nextExec, (id) => { if (id === targeting.nextExec) return; targeting.nextExec = id; targeting.nextMode = ""; if (id !== "assistant") targeting.nextChar = undefined; paintAim(); paintSum(); })));
        if (choices.allowsCharacter()) rows.push(...metaRow(readText("workbench.assistant-island.role"), characterPicker()));
        if (targeting.nextExec !== "assistant" && choices.modeOffer()) {
          const offer = choices.modeOffer()!;
          if (executorSession(targeting.nextExec)) rows.push(...metaRow(readText("workbench.assistant-island.mode"), document.createTextNode(readText("workbench.assistant-island.continues-session-that-open"))));
          else if (offer.modes.length) rows.push(...metaRow(readText("workbench.assistant-island.mode"), kit.segmented(readText("workbench.assistant-island.mode-first-turn"), choices.modeRows(offer), targeting.nextMode || offer.default_mode, (id) => void choices.applyMode(id))));
        }
        if (session.project && session.project.id !== personalSpaceId) {
          rows.push(...metaRow(readText("workbench.assistant-island.put"), kit.segmented(readText("workbench.assistant-island.new-work-goes"), [{ id: "project", label: session.project.title || readText("workbench.assistant-island.project") }, { id: "personal", label: readText("workbench.assistant-island.personal") }], targeting.nextScope,
            (id) => { if (id === targeting.nextScope) return; targeting.nextChar = undefined; targeting.nextExec = "assistant"; targeting.nextMode = ""; targeting.nextScope = id as Selection["nextScope"]; void choices.ensureExecutors(); paintAim(); paintSum(); })));
        }
      }
      const conversation = choices.conversation();
      if (conversation) {
        // Not the page's to guess at: the switch shows what is so once the conversation has it.
        const choice = (label: string, on: boolean, next: (on: boolean) => MemoryConversation) => {
          const holder = el("span"); holder.innerHTML = renderSwitch({ checked: on, attrs: { "aria-label": label } });
          const box = holder.querySelector("input")!;
          box.addEventListener("change", async () => { const wanted = box.checked; box.disabled = true;
            try { await choices.keepConversation(next(wanted)); } catch (error) { box.checked = !wanted; host.showToast?.(error); } finally { box.disabled = false; } });
          return metaRow(label, holder);
        };
        rows.push(...choice(readText("workbench.memory-page.incognito"), conversation.incognito, (incognito) => ({ incognito, no_earlier: false })));
        if (conversation.incognito) rows.push(...choice(readText("workbench.memory-page.no-earlier"), conversation.no_earlier, (no_earlier) => ({ incognito: true, no_earlier })));
      }
      metaEl.replaceChildren(...rows);
    });
  };
  function paintSum() {
    const work = session.view && session.view.work.work_id === session.curId ? session.view.work : getWork();
    titleEl.textContent = work ? work.title : readText("workbench.assistant-island.new-work");
    permissions.paintPermissionSummary(work);
    stateEl.textContent = work ? workLabel(work) : "";
    stateEl.dataset.state = work ? work.state : ""; if (work) stateEl.dataset.mwState = ringState(work.state); else stateEl.removeAttribute("data-mw-state");
    const summary = island.querySelector<HTMLElement>(".assistant-summary");
    if (summary) summary.dataset.tone = !work ? "" : WAITING.has(work.state) ? "waiting" : work.state === "running" ? "running" : work.state === "failed" || work.state === "stopped" ? "failed" : "";
    const now = stripPanel.nowLine(work);
    if (nowEl) { nowEl.textContent = now; nowEl.hidden = !now; }
    const state = work ? work.state : "idle";
    const controls = (kind: string) => island.querySelectorAll<HTMLElement>('[data-assistant-control="' + kind + '"]');
    controls("pause").forEach((btnEl) => { btnEl.hidden = state !== "running" || !!work?.pending_control; });
    controls("resume").forEach((btnEl) => { btnEl.hidden = state !== "paused" || !!work?.pending_control; });
    const liveChildren = work && session.view?.delegated ? session.view.delegated.filter((child) => isLive(child.state)).length : 0;
    controls("stop").forEach((btnEl) => { btnEl.hidden = btnEl.hasAttribute("data-keep-connections") ? state !== "waiting-input" || work!.executor.kind !== "assistant" : !isLive(state) && !liveChildren; });
    stripPanel.paintStrip(); paintContext(work); paintMeta(work);
  }
  const paintSideDot = (work: AssistantWork | null) => {
    if (!sideDot) return;
    const objects = work && session.view!.objects ? session.view!.objects : [];
    const children = work && session.view!.delegated ? session.view!.delegated : [];
    const look = objects.some((o) => o.state !== "current") || children.some((child) => WAITING.has(child.state) && !represented(session, child.work_id))
      || Boolean(work && (session.view!.memory_candidates === null || session.view!.memory_candidates?.length));
    sideDot.hidden = !look; document.body.toggleAttribute("data-assistant-attention", look);
  };
  return { eventPlaceholder, paintSum, paintSideDot, detailsPane, setDetails };
}

interface WorkListOptions {
  nav: HTMLElement; spacious(): boolean; directory(): { showDirectory(): void } | undefined;
  toggle: HTMLElement; island: HTMLElement; field: HTMLTextAreaElement;
  heading: ReturnType<typeof createHead>; readText: ReadText; session: Session; store: Store;
  scoped(key: string): string; workLabel(work: AssistantWork): string;
  scopeLabel(scope: AssistantWork["scope"], title?: string): string;
  ringState(state: string): string; problem(): unknown; refresh(): Promise<void>; select(id: string): void;
}

export function createWorkList({
  nav, toggle, island, spacious, directory, field, heading, readText, session, store, scoped, workLabel, scopeLabel, ringState, problem, refresh, select,
}: WorkListOptions) {
  const more = island.querySelector<HTMLElement>("[data-assistant-more]");
  let fromAdd = false, previous = "", lastProblem: unknown;
  const fresh = el("button", "assistant-works-item assistant-works-new");
  fresh.type = "button"; fresh.dataset.workId = "new";
  fresh.addEventListener("click", () => { setWorks(false); heading.startNew(); typeableOrCap(field, session.signal); });
  const error = el("div", "assistant-muted"), message = el("p");
  const retry = el("button", "mw-btn mw-btn--secondary mw-btn--sm");
  retry.type = "button";
  retry.addEventListener("click", async () => { retry.disabled = true; try { await refresh(); } finally { retry.disabled = false; } });
  error.setAttribute("role", "alert"); error.append(message, retry);
  function paintList() {
    if (nav.hidden) return;
    const labels = [readText("workbench.assistant-island.group-waiting"), readText("workbench.assistant-island.group-in-progress"), readText("workbench.assistant-island.group-recent")];
    const rows = session.works.map(work => {
      const mark = heading.markOf(work);
      return { work, group: mark === "waiting" ? 0 : work.state === "running" || work.state === "paused" ? 1 : 2, mark, meta: workLabel(work) + " · " + scopeLabel(work.scope, work.scope_title) };
    });
    const start = readText("workbench.assistant-island.new-work-2"), empty = readText("workbench.assistant-island.no-work-yet-send-message-start-first-one"), failed = problem();
    const signature = JSON.stringify([start, empty, session.curId, labels, rows.map(({ work, mark, meta }) => [work.work_id, work.title, work.state, mark, meta])]);
    if (signature === previous && lastProblem === failed) return;
    previous = signature; lastProblem = failed;
    const focused = nav.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const put = placer(nav), kept = new Set<Element>(), place = (item: HTMLElement) => kept.add(put(item));
    setText(fresh, start); place(fresh);
    if (failed) { molisWorkRequest.show(message, failed, readText("workbench.assistant-list.failed")); setText(retry, readText("workbench.assistant-stream.refresh")); place(error); }
    else if (!rows.length) { const note = keyed(nav, "data-empty", "", () => el("p", "assistant-muted")); setText(note, empty); place(note); }
    const byId = new Map([...nav.querySelectorAll<HTMLAnchorElement>("a[data-work-id]")].map(item => [item.dataset.workId, item]));
    labels.forEach((label, index) => {
      const group = rows.filter(row => row.group === index);
      if (!group.length) return;
      const name = keyed(nav, "data-group", String(index), () => el("p", "assistant-works-group"));
      setText(name, label); place(name);
      for (const { work, mark, meta: note } of group) {
        const id = work.work_id;
        let item = byId.get(id);
        if (!item) {
          item = workLink(id, "assistant-works-item", () => { setWorks(false); select(id); });
          item.dataset.workId = id;
          const head = el("span", "assistant-works-head");
          head.append(heading.tabMark(mark, work), el("span", "assistant-works-title"));
          item.append(head, el("span", "assistant-works-meta"));
        } else if (item.dataset.mark !== mark || item.lastElementChild!.getAttribute("data-state") !== work.state) {
          item.firstElementChild!.firstElementChild!.replaceWith(heading.tabMark(mark, work));
        }
        const head = item.firstElementChild!, meta = item.lastElementChild! as HTMLElement;
        item.dataset.mark = mark;
        if (id === session.curId) item.setAttribute("aria-current", "true"); else item.removeAttribute("aria-current");
        setText(head.lastElementChild!, work.title); setText(meta, note);
        meta.dataset.state = work.state; meta.dataset.mwState = ringState(work.state);
        place(item);
      }
    });
    for (const item of [...nav.children]) if (!kept.has(item)) item.remove();
    if (focused && document.activeElement !== focused) (focused.isConnected ? focused : fresh).focus({ preventScroll: true });
  }
  function setWorks(open: boolean, explicit: boolean | "add" = true) {
    const workspace = open && directory();
    if (workspace) return workspace.showDirectory();
    if (open) fromAdd = explicit === "add";
    nav.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (explicit && spacious()) store.set(scoped("works-open"), open ? "1" : null);
    if (!open) { if (previous) { nav.replaceChildren(); previous = ""; lastProblem = undefined; } return; }
    paintList();
    if (explicit) { (nav.querySelector<HTMLElement>("[aria-current]") ?? fresh).focus(); void refresh(); }
  }
  const restore = () => setWorks(spacious() && store.get(scoped("works-open")) === "1", false);
  toggle.addEventListener("click", () => setWorks(nav.hidden), { signal: session.signal });
  nav.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setWorks(false); (fromAdd ? island.querySelector<HTMLElement>("[data-composer-add]") : more)?.focus({ preventScroll: true }); return; }
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && moveFocusByArrow([...nav.querySelectorAll<HTMLElement>("a,button:enabled")], document.activeElement, event.key)) event.preventDefault();
  }, { signal: session.signal });
  return { paintList, setWorks, restore };
}

interface Options {
  WAITING: Set<string>; ringState: (state: string) => string; display: Display; side: HTMLElement;
  conversation: ReturnType<typeof createConversation>; startersFor: () => Starter[];
  useStarter: (starter: Starter) => boolean; workLabel: (work: AssistantWork) => string;
  readText: ReadText; leaveDiscussion: () => void; askAssistant: () => void;
  setPanel: (open: boolean) => void; MAX_EVENTS: number;
  showWork: (id: string | null, about?: string | null) => Promise<void>;
  island: HTMLElement; choices: ReturnType<typeof createChoosers>; targeting: Selection;
  switchTo: (id: string | null) => Promise<void>; paintAim: (sync?: boolean) => void;
  info: ReturnType<typeof createInfo>; input: HTMLTextAreaElement; thread: HTMLElement;
  host: Host; render: () => void; session: Session; WORK_KIND: string; reload: () => Promise<void>;
}

function bindMoreMenu(island: HTMLElement, signal: AbortSignal) {
  const moreKey = island.querySelector<HTMLElement>("[data-assistant-more]")!, moreMenu = island.querySelector<HTMLElement>("[data-assistant-more-menu]")!;
  const setMore = (open: boolean, back?: boolean) => { if (!moreMenu || moreMenu.hidden === !open) return; moreMenu.hidden = !open; moreKey.setAttribute("aria-expanded", String(open)); if (open) moreMenu.querySelector<HTMLElement>("[role=menuitem]")?.focus(); else if (back) moreKey.focus(); };
  moreKey?.addEventListener("click", () => setMore(moreMenu.hidden));
  moreMenu?.addEventListener("click", () => setMore(false));
  moreMenu?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setMore(false, true); return; }
    if (event.key === "Tab") { setMore(false); return; }
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && moveFocusByArrow([...moreMenu.querySelectorAll<HTMLElement>("[role=menuitem]:not([hidden]):not(:disabled)")], document.activeElement, event.key)) event.preventDefault();
  });
  document.addEventListener("pointerdown", (event) => { if (moreMenu && !moreMenu.hidden && event.target instanceof Element && !moreMenu.contains(event.target) && !moreKey.contains(event.target)) setMore(false); }, { capture: true, signal });
}

function createHeadBar(options: Pick<Options, "display" | "side" | "island" | "readText" | "session" | "host" | "WORK_KIND" | "workLabel" | "targeting" | "thread">,
  workById: (id: string | null) => AssistantWork | null, eventOf: (key?: string | null) => LineEvent | null) {
  const { display, side, island, readText, session, host, WORK_KIND, workLabel, targeting, thread } = options;
  const headMark = island.querySelector<HTMLElement>("[data-assistant-head-mark]")!, headTitle = island.querySelector<HTMLElement>("[data-assistant-head-title]"), headNote = island.querySelector<HTMLElement>("[data-assistant-head-note]")!;
  const pageTakes = island.querySelector<HTMLElement>("[data-assistant-page-takes]");
  const sparkle = island.querySelector<HTMLTemplateElement>("[data-assistant-glyphs]")?.content.querySelector<HTMLElement>('[data-glyph="sparkles"]')?.innerHTML || "";
  const messageGlyph = island.querySelector<HTMLTemplateElement>("[data-assistant-glyphs]")?.content.querySelector<HTMLElement>('[data-glyph="message"]')?.innerHTML || "";
  const discBottomEl = island.querySelector<HTMLElement>("[data-discussion-bottom]"), discSideEl = island.querySelector<HTMLElement>("[data-discussion-side]");
  const discDockRightBtn = island.querySelector<HTMLElement>("[data-discussion-dock-right]"), infoTabsEl = island.querySelector<HTMLElement>("[data-info-tabs]");
  const infoPaneEl = island.querySelector<HTMLElement>("[data-info-pane]"), infoListsEl = island.querySelector<HTMLElement>("#work-lists"), stripEl = island.querySelector<HTMLElement>("[data-assistant-strip]");
  let headShown = "";
  const drawHead = () => {
    display.presentation?.paint();
    if (display.discussionMode) {
      const disc = globalThis.molisWorkDiscussion, { title, note } = disc?.head() ?? { title: readText("workbench.discussion.main-title"), note: session.project?.title || readText("workbench.assistant-island.project") };
      const next = JSON.stringify({ disc: true, title, note });
      if (headTitle) headTitle.parentElement!.dataset.about = "discussion:" + (display.discussionThreadId || "main");
      if (headTitle && next !== headShown) { headShown = next; if (headMark) headMark.innerHTML = messageGlyph || sparkle; headTitle.textContent = title; headTitle.title = title; headNote.textContent = note; headNote.title = note; }
      if (pageTakes) pageTakes.hidden = true; island.querySelector<HTMLElement>(".assistant-main")?.removeAttribute("data-page-takes");
      if (thread) thread.hidden = true; if (stripEl) stripEl.hidden = true;
      if (discBottomEl) discBottomEl.hidden = false; if (discSideEl) discSideEl.hidden = false; if (discDockRightBtn) discDockRightBtn.hidden = !document.querySelector("[data-discussion-dock]");
      if (infoTabsEl) infoTabsEl.hidden = true; if (infoPaneEl) infoPaneEl.hidden = true; if (infoListsEl) infoListsEl.hidden = true;
      disc?.syncPrimaryYield?.();
      host.lineConversation?.({ discussion: Boolean(disc?.unread()[display.discussionThreadId]) });
      return;
    }
    if (thread) thread.hidden = false;
    if (discBottomEl) discBottomEl.hidden = true; if (discSideEl) discSideEl.hidden = true; if (discDockRightBtn) discDockRightBtn.hidden = true;
    if (infoTabsEl) infoTabsEl.hidden = false; if (infoPaneEl && side?.dataset.info === "info") infoPaneEl.hidden = false;
    const work = session.curId ? workById(session.curId) : null, about = eventOf(), talk = !session.curId && !session.curEvent && targeting.nextChar ? targeting.nextChar : null;
    const own = !about && work ? host.lineEvent?.({ kind: WORK_KIND, id: session.curId! }) : null;
    const projectLabel = session.project ? session.project.title || readText("workbench.assistant-island.project") : readText("workbench.assistant-island.personal");
    const place = session.currentWorkItem ? session.currentWorkItem.name + " · " + projectLabel : projectLabel;
    const live = about ? host.lineEvent?.(about.subject) : null;
    // Answered and nothing left to do: the words themselves say so.
    const stands = !work || work.state === "completed" && !work.pending_control ? "" : workLabel(work);
    const said = about ? { mark: (live || about).mark, title: live?.title || about.title, note: [live?.owner || about.owner, place].filter(Boolean).join(" · ") }
      : own ? { mark: own.mark, title: own.title, note: stands } : work ? { mark: sparkle, title: work.title, note: stands }
      : talk ? { mark: "", who: talk.title, title: talk.title, note: place } : { mark: sparkle, title: readText("workbench.assistant-tabs.new-work"), note: place };
    const next = JSON.stringify(said);
    if (headTitle) headTitle.parentElement!.dataset.about = session.curEvent ? "event:" + session.curEvent : session.curId || "new";
    if (headTitle && next !== headShown) {
      headShown = next;
      if (said.who) headMark.replaceChildren(el("span", "work-reply-who", Array.from(said.who)[0] || "")); else headMark.innerHTML = said.mark;
      headTitle.textContent = said.title; headTitle.title = said.title; headNote.textContent = said.note; headNote.title = said.note;
    }
    const page = island.dataset.receiver === "page";
    if (pageTakes) pageTakes.hidden = !page;
    island.querySelector<HTMLElement>(".assistant-main")?.toggleAttribute("data-page-takes", page);
    host.lineFocus?.(session.curEvent ? eventOf()?.subject || null : session.curId ? { kind: WORK_KIND, id: session.curId! } : null);
    host.lineConversation?.({ discussion: null });
  };
  return { drawHead, discDockRightBtn };
}

export function createHead(options: Options) {
  const {
    WAITING, ringState, conversation, startersFor, useStarter, workLabel, readText, leaveDiscussion,
    askAssistant, setPanel, MAX_EVENTS, showWork, island, choices, targeting, switchTo, paintAim, info, input,
    thread, host, render, session, WORK_KIND, reload,
  } = options;
  const eventKey = (subject: Subject) => subjectKey(subject);
  const eventOf = (key = session.curEvent) => session.eventTabs.find((one) => one.key === key) || null;
  const workById = (id: string | null) => session.works.find((work) => work.work_id === id) || (session.view && session.view.work.work_id === id ? session.view.work : null);
  const { drawHead, discDockRightBtn } = createHeadBar(options, workById, eventOf);
  function startNew() { leaveDiscussion(); askAssistant(); targeting.nextChar = undefined; targeting.nextConversation = undefined; targeting.talkDraft = ""; if (session.curId || session.curEvent) return showWork(null); drawHead(); render(); }
  const markOf = (work: AssistantWork) => !work ? "" : WAITING.has(work.state) || session.urgentWorks.has(work.work_id) ? "waiting" : work.state === "running" ? "running"
    : session.unreadWorks.has(work.work_id) ? "unread" : work.state === "failed" ? "failed" : "";
  const tabMark = (mark: string, work?: AssistantWork | null) => { const node = el("span", "assistant-tab-mark"); if (mark) node.dataset.mwState = mark === "waiting" ? (work && WAITING.has(work.state) ? ringState(work.state) : "answer") : mark; node.setAttribute("aria-hidden", "true"); return node; };
  bindMoreMenu(island, session.signal);
  island.querySelector<HTMLElement>("[data-assistant-ask-assistant]")?.addEventListener("click", () => { leaveDiscussion(); askAssistant(); input.focus(); });
  discDockRightBtn?.addEventListener("click", () => { void globalThis.molisWorkDiscussion?.dockRight?.(); });
  const jump = island.querySelector<HTMLElement>("[data-assistant-jump]");
  const paintJump = () => {
    if (!jump) return;
    if (session.unseen && !conversation.nearBottom()) {
      jump.textContent = "↓ " + readText("workbench.assistant-tabs.new-messages");
      jump.onclick = () => { session.unseen = false; conversation.scrollOwner()?.toLatest(); paintJump(); }; jump.hidden = false; return;
    }
    session.unseen = false; jump.hidden = true;
  };
  thread.addEventListener("scroll", () => { if (conversation.nearBottom()) session.unseen = false; paintJump(); }, { passive: true });
  const emptyList = island.querySelector<HTMLElement>("[data-assistant-empty-list]");
  function paintEmpty() {
    options.display.presentation?.paint();
    if (!emptyList) return;
    if (session.curId || session.curEvent) { if (emptyList.dataset.signature !== undefined) { delete emptyList.dataset.signature; emptyList.replaceChildren(); } return; }
    const starters = startersFor();
    const recent = session.works.filter((work) => !work.archived && !work.delegated_by).slice().sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || ""))).slice(0, 3);
    const signature = JSON.stringify([session.project?.id || "", starters.map((one) => [one.label, one.key || "", one.kind || ""]), recent.map((work) => [work.work_id, work.title, work.state, work.pending_control, markOf(work)])]);
    if (emptyList.dataset.signature === signature) return;
    emptyList.dataset.signature = signature;
    const parts: Node[] = [];
    if (starters.length) {
      parts.push(el("p", "assistant-empty-title", readText("workbench.assistant-tabs.start-page")));
      starters.forEach((starter) => {
        const btnEl = el("button", "assistant-start"); btnEl.type = "button";
        btnEl.append(el("span", "assistant-start-title", starter.label));
        if (starter.kind) btnEl.append(el("span", "assistant-start-state", starter.kind));
        if (starter.hint) btnEl.title = starter.hint;
        btnEl.addEventListener("click", () => { if (useStarter(starter)) input.focus(); });
        parts.push(btnEl);
      });
    }
    if (recent.length) {
      parts.push(el("p", "assistant-empty-title", readText("workbench.assistant-tabs.continue-recent-work")));
      recent.forEach((work) => {
        const btnEl = workLink(work.work_id, "assistant-start assistant-start--work", () => { void switchTo(work.work_id); typeableOrCap(input, session.signal); });
        const mark = markOf(work); if (mark) btnEl.dataset.mark = mark;
        btnEl.append(el("span", "assistant-tab-mark"), el("span", "assistant-start-title", work.title), el("span", "assistant-start-state", workLabel(work)));
        parts.push(btnEl);
      });
    }
    parts.push(el("p", "assistant-empty-hint", readText("workbench.assistant-tabs.type-bring-project-content-use-capability-method-drop")));
    emptyList.replaceChildren(...parts);
  }
  const aboutEvent = (subject: Subject) => session.works.filter((work) => !work.archived && !work.delegated_by && (work.serves || []).some((one) => one.kind === subject.kind && one.id === subject.id))
    .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")))[0] || null;
  const showEvent = (key: string) => { if (session.curEvent !== key) targeting.nextChar = undefined; return showWork(aboutEvent(eventOf(key)!.subject)?.work_id || null, key); };
  const openEvent = (event: LineEvent, quiet?: boolean) => {
    if (!quiet) { leaveDiscussion(); askAssistant(); setPanel(true); }
    if (event.subject.kind === WORK_KIND) return switchTo(event.subject.id);
    const key = eventKey(event.subject), had = eventOf(key);
    if (had) Object.assign(had, event); else session.eventTabs.push({ key, ...event });
    while (session.eventTabs.length > MAX_EVENTS) session.eventTabs.splice(session.eventTabs.findIndex((one) => one.key !== key && one.key !== session.curEvent), 1);
    return showEvent(key);
  };
  const closeEvent = (key: string) => { session.eventTabs = session.eventTabs.filter((one) => one.key !== key); if (session.curEvent === key) void showWork(null); else drawHead(); };
  const aboutObject = (object?: Subject | null) => { const event = object ? host.lineEvent?.({ kind: object.kind, id: object.id }) : null; return event ? openEvent(event) : startNew(); };
  const eventCard = island.querySelector<HTMLElement>("[data-assistant-event-card]");
  let cardFor: string | null = null, cardHandle: ReturnType<NonNullable<Host["lineCard"]>> | null = null;
  const eventSurface = () => {
    const front = host.lineCard && eventCard ? eventOf() : null, work = !front && host.lineCard && eventCard && session.curId ? workById(session.curId) : null;
    const own = work ? host.lineEvent?.({ kind: WORK_KIND, id: session.curId! }) : null;
    const about = front ? { subject: front.subject, title: front.title, mark: front.mark, composed: true } : own ? { ...own, composed: false } : null, key = about ? eventKey(about.subject) : null;
    if (key !== cardFor) { cardHandle?.destroy(); cardHandle = null; cardFor = key; if (about) cardHandle = host.lineCard!(eventCard!, about); }
  };
  async function talkTo(ref: AssistantCharacter | null) {
    if (session.curId && !session.curEvent) targeting.pendingChar = ref || null;
    else {
      targeting.nextChar = ref || null; targeting.talkDraft = choices.roleKey(targeting.nextChar?.ref);
      targeting.nextExec = "assistant"; targeting.nextMode = "";
      if (targeting.nextChar) targeting.nextScope = session.project ? "project" : "personal";
      if (session.curEvent) await switchTo(null);
    }
    drawHead(); paintAim(); info.paintSum(); input.focus();
  }
  const ownKeys = (child: NonNullable<View["delegated"]>[number]) => child.line_event ? [WORK_KIND + ":" + child.work_id] : (child.serves || []).map(eventKey).sort();
  function placedRows(work: AssistantWork | null, rounds: Round[], at: number, put?: Put) {
    const handed = host.linePlaced && work && session.view!.delegated ? session.view!.delegated.filter((child) => !child.taken_back) : [];
    if (at < 0) { [...thread.children as HTMLCollectionOf<HTMLElement>].forEach((node) => { if (node.dataset.placedTask && !handed.some((child) => child.work_id === node.dataset.placedTask)) node.remove(); }); return; }
    const from = rounds[at].started_at, until = rounds[at + 1]?.started_at;
    handed.filter((child) => child.created_at >= from && (!until || child.created_at < until)).forEach((child) => {
      const row: HTMLElement & { shown?: string } = keyed(thread, "data-placed-task", child.work_id, () => el("div", "assistant-placed"));
      const html = host.linePlaced!({ subject: { kind: WORK_KIND, id: child.work_id }, title: child.title, serves: child.serves || [], own: Boolean(child.line_event) });
      if (row.shown !== html) { row.innerHTML = html; row.shown = html; }
      put!(row);
    });
  }
  let waitingNow: WaitingRow[] = [], waitingShown = "";
  const waitingHere = () => Boolean(host.lineWaiting) && !session.board && !session.curEvent && !workById(session.curId)?.reply_target;
  const waitingOthers = () => { const own = session.curId ? eventKey({ kind: WORK_KIND, id: session.curId! }) + "|" : null; return host.lineWaiting!().filter((row) => !own || !row.key.startsWith(own)); };
  function waitingRows(_work: AssistantWork | null, rounds: Round[], at = -1, put?: Put) {
    if (!put) {
      waitingNow = waitingHere() ? waitingOthers() : [];
      waitingShown = JSON.stringify(waitingNow.map((row) => [row.key, row.settled]));
      [...thread.children as HTMLCollectionOf<HTMLElement>].forEach((node) => { if (node.dataset.waitingTask && !waitingNow.some((row) => row.key === node.dataset.waitingTask)) node.remove(); });
      return;
    }
    const from = at < 0 ? "" : rounds[at].started_at, until = rounds[at + 1]?.started_at;
    waitingNow.filter((row) => row.at >= from && (!until || row.at < until)).forEach((one) => {
      const row: HTMLElement & { shown?: string } = keyed(thread, "data-waiting-task", one.key, () => el("div", "assistant-waiting"));
      if (row.shown !== one.html) { row.innerHTML = one.html; row.shown = one.html; }
      put!(row);
    });
  }
  thread.addEventListener("click", (event) => {
    const row = (event.target as Element).closest<HTMLElement>("[data-place-change]")?.closest<HTMLElement>("[data-placed-task]");
    if (row) { event.stopPropagation(); host.linePlace?.({ kind: WORK_KIND, id: row.dataset.placedTask! }); return; }
    const go = (event.target as Element).closest<HTMLElement>("[data-waiting-go]");
    if (go) { event.stopPropagation(); host.lineWaitingGo?.(go.dataset.waitingGo!); }
  });
  function placedMoved(event: Event) {
    if (!cardFor && session.curId && !session.curEvent) { eventSurface(); drawHead(); }
    if (host.lineWaiting) setTimeout(() => { if (waitingHere() && JSON.stringify(waitingOthers().map((row) => [row.key, row.settled])) !== waitingShown) render(); }, 0);
    const table = (event as CustomEvent<{ tasks?: { tasks: { subject: Subject; serves: Subject[] }[] } }>).detail?.tasks, handed = session.curId && session.view?.delegated;
    if (!table || !handed) return;
    if (handed.some((child) => { const task = table.tasks.find((one) => one.subject.kind === WORK_KIND && one.subject.id === child.work_id); return task && String(task.serves.map(eventKey).sort()) !== String(ownKeys(child)); })) void reload();
  }
  document.addEventListener("molis-work:attention", placedMoved);
  return { drawHead, aboutEvent, startNew, markOf, tabMark, paintJump, eventOf, paintEmpty, eventSurface, placedRows, waitingRows, talkTo, eventKey, openEvent, aboutObject, updateEventCard: () => cardHandle?.update(), closeEvent, placedMoved };
}
