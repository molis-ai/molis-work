import type { AssistantWork, AssistantCharacter } from "@molis-ai/molis-work-contracts/services/assistant";
import type { createChoosers } from "./choosers.js";
import type { createConversation } from "./conversation.js";
import type { createInfo } from "./info.js";
import { el, keyed, typeableOrCap } from "./stage.js";
import { workLink } from "./work-list.js";
import type { Starter } from "./starters.js";
import type {
  ReadText, Host, Session, Selection, Display, Subject, LineEvent, View, Round, Put, WaitingRow,
} from "./types.js";

interface Options {
  WAITING: Set<string>;
  ringState: (state: string) => string;
  display: Display;
  side: HTMLElement;
  conversation: ReturnType<typeof createConversation>;
  startersFor: () => Starter[];
  useStarter: (starter: Starter) => boolean;
  stateLabel: (state: string) => string;
  readText: ReadText;
  leaveDiscussion: () => void;
  askAssistant: () => void;
  setPanel: (open: boolean) => void;
  MAX_EVENTS: number;
  showWork: (id: string | null, about?: string | null) => Promise<void>;
  island: HTMLElement;
  choices: ReturnType<typeof createChoosers>;
  targeting: Selection;
  switchTo: (id: string | null) => Promise<void>;
  paintAim: (sync?: boolean) => void;
  info: ReturnType<typeof createInfo>;
  input: HTMLTextAreaElement;
  thread: HTMLElement;
  host: Host;
  render: () => void;
  session: Session;
  WORK_KIND: string;
  reload: () => Promise<void>;
}

export function createHead({
  WAITING, ringState, display, side, conversation, startersFor, useStarter, stateLabel, readText, leaveDiscussion,
  askAssistant, setPanel, MAX_EVENTS, showWork, island, choices, targeting, switchTo, paintAim, info, input,
  thread, host, render, session, WORK_KIND, reload,
}: Options) {
  /* ─── What the conversation is about ───────────────────────────────────── */
  // Every conversation is alike (user decision 2026-12-01: there is no main conversation). With no work in front the column is a
  // new conversation: the next Send starts one.
  function startNew() { leaveDiscussion(); askAssistant(); targeting.nextChar = undefined; targeting.talkDraft = ""; if (session.curId || session.curEvent) return showWork(null); drawHead(); render(); }
  // A work's mark says at a glance which waits on the person, which runs, and which has news not yet seen (the list of works).
  const markOf = (work: AssistantWork) => !work ? "" : WAITING.has(work.state) || session.urgentWorks.has(work.work_id) ? "waiting" : work.state === "running" ? "running"
    : session.unreadWorks.has(work.work_id) ? "unread" : work.state === "failed" ? "failed" : "";
  const tabMark = (mark: string, work?: AssistantWork | null) => { const node = el("span", "assistant-tab-mark"); if (mark) node.dataset.mwState = mark === "waiting" ? (work && WAITING.has(work.state) ? ringState(work.state) : "answer") : mark; node.setAttribute("aria-hidden", "true"); return node; };
  const workById = (id: string | null) => session.works.find((work) => work.work_id === id) || (session.view && session.view.work.work_id === id ? session.view.work : null);
  // The one line over the conversation (§4「底栏第十三版」第 3 条, POLISH-66): what the words are said to — the event (its owner's
  // mark, its name, who registered it), a work of the Assistant's own, or a new conversation with the Assistant or a Character in
  // this place. It stays while the words scroll, and names the same thing as the input's hint and the page in front.
  const headMark = island.querySelector<HTMLElement>("[data-assistant-head-mark]")!, headTitle = island.querySelector<HTMLElement>("[data-assistant-head-title]"), headNote = island.querySelector<HTMLElement>("[data-assistant-head-note]")!;
  const pageTakes = island.querySelector<HTMLElement>("[data-assistant-page-takes]");
  const sparkle = island.querySelector<HTMLTemplateElement>("[data-assistant-glyphs]")?.content.querySelector<HTMLElement>('[data-glyph="sparkles"]')?.innerHTML || "";
  const messageGlyph = island.querySelector<HTMLTemplateElement>("[data-assistant-glyphs]")?.content.querySelector<HTMLElement>('[data-glyph="message"]')?.innerHTML || "";
  const discBottomEl = island.querySelector<HTMLElement>("[data-discussion-bottom]");
  const discSideEl = island.querySelector<HTMLElement>("[data-discussion-side]");
  const discDockRightBtn = island.querySelector<HTMLElement>("[data-discussion-dock-right]");
  const infoTabsEl = island.querySelector<HTMLElement>("[data-info-tabs]");
  const infoPaneEl = island.querySelector<HTMLElement>("[data-info-pane]");
  const infoListsEl = island.querySelector<HTMLElement>("#work-lists");
  const stripEl = island.querySelector<HTMLElement>("[data-assistant-strip]");
  let headShown = "";
  function drawHead() {
    if (display.discussionMode) {
      const disc = globalThis.molisWorkDiscussion;
      const title = disc?.activeTitle?.() || readText("workbench.discussion.main-title");
      const count = disc?.memberCount?.() || 0;
      const note = count ? readText("workbench.discussion.member-count", { count }) : (session.project?.title || readText("workbench.assistant-island.project"));
      const next = JSON.stringify({ disc: true, title, note });
      if (headTitle) headTitle.parentElement!.dataset.about = "discussion:" + (display.discussionThreadId || "main");
      if (headTitle && next !== headShown) {
        headShown = next;
        if (headMark) headMark.innerHTML = messageGlyph || sparkle;
        headTitle.textContent = title; headTitle.title = title;
        headNote.textContent = note; headNote.title = note;
      }
      if (pageTakes) pageTakes.hidden = true;
      island.querySelector<HTMLElement>(".assistant-main")?.removeAttribute("data-page-takes");
      if (thread) thread.hidden = true;
      if (stripEl) stripEl.hidden = true;
      if (discBottomEl) discBottomEl.hidden = false;
      if (discSideEl) discSideEl.hidden = false;
      if (discDockRightBtn) discDockRightBtn.hidden = false;
      if (infoTabsEl) infoTabsEl.hidden = true;
      if (infoPaneEl) infoPaneEl.hidden = true;
      if (infoListsEl) infoListsEl.hidden = true;
      disc?.syncPrimaryYield?.();
      return;
    }
    if (thread) thread.hidden = false;
    if (discBottomEl) discBottomEl.hidden = true;
    if (discSideEl) discSideEl.hidden = true;
    if (discDockRightBtn) discDockRightBtn.hidden = true;
    if (infoTabsEl) infoTabsEl.hidden = false;
    if (infoPaneEl && side?.dataset.info === "info") infoPaneEl.hidden = false;
    const work = session.curId ? workById(session.curId) : null, about = eventOf(), talk = !session.curId && !session.curEvent && targeting.nextChar ? targeting.nextChar : null;
    const own = !about && work ? host.lineEvent?.({ kind: WORK_KIND, id: session.curId! }) : null;
    const projectLabel = session.project ? session.project.title || readText("workbench.assistant-island.project") : readText("workbench.assistant-island.personal");
    const wi = session.currentWorkItem;
    const place = wi ? wi.name + " · " + projectLabel : projectLabel;
    // An event: its state mark as the lists draw it now, its name, then who registered it and where it is kept.
    const live = about ? host.lineEvent?.(about.subject) : null;
    // (An event put back from the side panel after a reload comes without its name, WLN-28: the line names it.)
    const said = about ? { mark: (live || about).mark, title: live?.title || about.title, note: [live?.owner || about.owner, place].filter(Boolean).join(" · ") }
      : own ? { mark: own.mark, title: own.title, note: stateLabel(work!.state) }
      : work ? { mark: sparkle, title: work.title, note: stateLabel(work!.state) }
      : talk ? { mark: "", who: talk.title, title: talk.title, note: place }
      : { mark: sparkle, title: readText("workbench.assistant-tabs.new-work"), note: place };
    const next = JSON.stringify(said);
    // Which conversation this is, for whoever reads the page (the event's key, the work's id, or a new work).
    if (headTitle) headTitle.parentElement!.dataset.about = session.curEvent ? "event:" + session.curEvent : session.curId || "new";
    if (headTitle && next !== headShown) {
      headShown = next;
      if (said.who) { headMark.replaceChildren(el("span", "work-reply-who", Array.from(said.who)[0] || "")); } else headMark.innerHTML = said.mark;
      headTitle.textContent = said.title; headTitle.title = said.title; headNote.textContent = said.note; headNote.title = said.note;
    }
    // The page in front takes the words itself (a Coding session): its conversation is not repeated here; 改成问助理 makes the Assistant the receiver.
    const page = island.dataset.receiver === "page";
    if (pageTakes) pageTakes.hidden = !page;
    island.querySelector<HTMLElement>(".assistant-main")?.toggleAttribute("data-page-takes", page);
    // The foot marks the event the conversation is about; a new conversation marks none.
    host.lineFocus?.(session.curEvent ? eventOf()?.subject || null : session.curId ? { kind: WORK_KIND, id: session.curId! } : null);
    host.lineConversation?.({ unread: false });
  }
  // The conversation column's 「…」: 另起一件 and 全部工作.
  const moreKey = island.querySelector<HTMLElement>("[data-assistant-more]")!, moreMenu = island.querySelector<HTMLElement>("[data-assistant-more-menu]")!;
  const setMore = (open: boolean, back?: boolean) => { if (!moreMenu || moreMenu.hidden === !open) return; moreMenu.hidden = !open; moreKey.setAttribute("aria-expanded", String(open)); if (open) moreMenu.querySelector<HTMLElement>("[role=menuitem]")?.focus(); else if (back) moreKey.focus(); };
  moreKey?.addEventListener("click", () => setMore(moreMenu.hidden));
  moreMenu?.addEventListener("click", () => setMore(false));
  moreMenu?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setMore(false, true); return; }
    if (event.key === "Tab") { setMore(false); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...moreMenu.querySelectorAll<HTMLElement>("[role=menuitem]:not([hidden]):not(:disabled)")], at = items.indexOf(document.activeElement as HTMLElement);
    event.preventDefault(); items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  });
  document.addEventListener("pointerdown", (event) => { if (moreMenu && !moreMenu.hidden && event.target instanceof Element && !moreMenu.contains(event.target) && !moreKey.contains(event.target)) setMore(false); }, { capture: true, signal: session.signal });
  island.querySelector<HTMLElement>("[data-assistant-ask-assistant]")?.addEventListener("click", () => { leaveDiscussion(); askAssistant(); input.focus(); });
  discDockRightBtn?.addEventListener("click", () => {
    leaveDiscussion();
    void globalThis.molisWorkDiscussion?.dockRight?.();
    input.focus();
  });

  /* A pill at the foot of the conversation: news that arrived while reading above. What waits is in the row above the input. */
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
  /* A new work's conversation is where to begin: this page's starting points and the works to go back to. */
  const emptyList = island.querySelector<HTMLElement>("[data-assistant-empty-list]");
  function paintEmpty() {
    if (!emptyList) return;
    // With a work or an event in front the details are about it: the starting points go (an empty list is not drawn), not left
    // standing with the works' states of when they were painted. They are painted afresh on the way back to a new conversation.
    if (session.curId || session.curEvent) { if (emptyList.dataset.signature !== undefined) { delete emptyList.dataset.signature; emptyList.replaceChildren(); } return; }
    const starters = startersFor();
    const recent = session.works.filter((work) => !work.archived && !work.delegated_by).slice().sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || ""))).slice(0, 3);
    const signature = JSON.stringify([session.project?.id || "", starters.map((one) => [one.label, one.key || "", one.kind || ""]), recent.map((work) => [work.work_id, work.title, work.state, markOf(work)])]);
    if (emptyList.dataset.signature === signature) return;
    emptyList.dataset.signature = signature;
    const parts = [];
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
    if (session.project?.id) {
      const auto = el("button", "assistant-start"); auto.type = "button"; auto.dataset.automationOpen = session.project.id;
      auto.append(el("span", "assistant-start-title", readText("workbench.automation.title")));
      parts.push(auto);
    }
    if (recent.length) {
      parts.push(el("p", "assistant-empty-title", readText("workbench.assistant-tabs.continue-recent-work")));
      recent.forEach((work) => {
        const btnEl = workLink(work.work_id, "assistant-start assistant-start--work", () => {
          void switchTo(work.work_id);
          typeableOrCap(input, session.signal);
        });
        const mark = markOf(work); if (mark) btnEl.dataset.mark = mark;
        btnEl.append(el("span", "assistant-tab-mark"), el("span", "assistant-start-title", work.title), el("span", "assistant-start-state", stateLabel(work.state)));
        parts.push(btnEl);
      });
    }
    parts.push(el("p", "assistant-empty-hint", readText("workbench.assistant-tabs.type-bring-project-content-use-capability-method-drop")));
    emptyList.replaceChildren(...parts);
  }

  /* ─── The event the conversation is about (specs/work-line §4.4) ──────── */
  // With an event in front the conversation column is the conversation about it — the latest work the person said about it (it
  // `serves` the event), or none yet — and the information column says what is known about it. Which events were opened is this
  // page's own. An event that is one of the Assistant's own works is that work.
  function eventKey(subject: Subject) { return subject.kind + ":" + subject.id; }
  function eventOf(key = session.curEvent) { return session.eventTabs.find((one) => one.key === key) || null; }
  function aboutEvent(subject: Subject) {
    return session.works.filter((work) => !work.archived && !work.delegated_by && (work.serves || []).some((one) => one.kind === subject.kind && one.id === subject.id))
      .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")))[0] || null;
  }
  function showEvent(key: string) { if (session.curEvent !== key) targeting.nextChar = undefined; return showWork(aboutEvent(eventOf(key)!.subject)?.work_id || null, key); }
  // `quiet`: its page came in front (a tab pressed), so the conversation follows without opening or taking the words from that page.
  function openEvent(event: LineEvent, quiet?: boolean) {
    if (!quiet) { leaveDiscussion(); askAssistant(); setPanel(true); }
    if (event.subject.kind === WORK_KIND) return switchTo(event.subject.id);
    const key = eventKey(event.subject), had = eventOf(key);
    if (had) Object.assign(had, event); else session.eventTabs.push({ key, ...event });
    while (session.eventTabs.length > MAX_EVENTS) session.eventTabs.splice(session.eventTabs.findIndex((one) => one.key !== key && one.key !== session.curEvent), 1);
    return showEvent(key);
  }
  // Putting an event away (its information was parked in the side panel) goes back to now: a new conversation.
  function closeEvent(key: string) { session.eventTabs = session.eventTabs.filter((one) => one.key !== key); if (session.curEvent === key) void showWork(null); else drawHead(); }
  // What a page hands over is about its object (WLN-33): the object's event when the line shows it (the conversation already
  // about it), a new conversation otherwise — which is then an event of its own.
  function aboutObject(object?: Subject | null) {
    const event = object ? host.lineEvent?.({ kind: object.kind, id: object.id }) : null;
    return event ? openEvent(event) : startNew();
  }
  // What is known about the event in front (WLN-08, WLN-09), at the head of the information column: an event, or a work of the
  // Assistant's own that is an event. The foot draws it — what is asked of the person, who registered it, the display the platform
  // composes from what its owner declared, the tasks done for it — as it draws the same parked in the side panel. Nothing here
  // knows a kind of event or a plugin.
  const eventCard = island.querySelector<HTMLElement>("[data-assistant-event-card]");
  let cardFor: string | null = null, cardHandle: ReturnType<NonNullable<Host["lineCard"]>> | null = null;
  function eventSurface() {
    const front = host.lineCard && eventCard ? eventOf() : null, work = !front && host.lineCard && eventCard && session.curId ? workById(session.curId) : null;
    const own = work ? host.lineEvent?.({ kind: WORK_KIND, id: session.curId! }) : null;
    const about = front ? { subject: front.subject, title: front.title, mark: front.mark, composed: true } : own ? { ...own, composed: false } : null, key = about ? eventKey(about.subject) : null;
    if (key !== cardFor) { cardHandle?.destroy(); cardHandle = null; cardFor = key; if (about) cardHandle = host.lineCard!(eventCard!, about); }
  }
  // 「发给」 a counterpart (WLN-40): the Assistant (null) or a Character. With a conversation in front, that same conversation goes
  // on with it from its next round, its history kept (user decision 2026-12-01); with an event in front, or nothing, the next
  // Send starts a new conversation with it, with a draft of its own.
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
  /* ─── Where a handed-out task went (WLN-32) ────────────────────────────── */
  // Under the reply that handed a task to the background: which event it is done for, with 「改」. The foot draws the row
  // (the event's name is the line's) and 「改」 opens the task's card in the information column's place, where it can go elsewhere.
  const ownKeys = (child: NonNullable<View["delegated"]>[number]) => child.line_event ? [WORK_KIND + ":" + child.work_id] : (child.serves || []).map(eventKey).sort();
  function placedRows(work: AssistantWork | null, rounds: Round[], at: number, put?: Put) {
    const handed = host.linePlaced && work && session.view!.delegated ? session.view!.delegated.filter((child) => !child.taken_back) : [];
    // (at -1: before the rounds are drawn, the rows of tasks this conversation no longer hands out go.)
    if (at < 0) { [...thread.children as HTMLCollectionOf<HTMLElement>].forEach((node) => { if (node.dataset.placedTask && !handed.some((child) => child.work_id === node.dataset.placedTask)) node.remove(); }); return; }
    const from = rounds[at].started_at, until = rounds[at + 1]?.started_at;
    handed.filter((child) => child.created_at >= from && (!until || child.created_at < until)).forEach((child) => {
      const row: HTMLElement & { shown?: string } = keyed(thread, "data-placed-task", child.work_id, () => el("div", "assistant-placed"));
      const html = host.linePlaced!({ subject: { kind: WORK_KIND, id: child.work_id }, title: child.title, serves: child.serves || [], own: Boolean(child.line_event) });
      if (row.shown !== html) { row.innerHTML = html; row.shown = html; }
      put!(row);
    });
  }
  /* ─── A task waits on the person (WLN-06) ──────────────────────────────── */
  // In the conversation in front (not one about an event, nor a comment's reply), the platform's own row for each task done for an
  // event on the line that waits on the person: written at once, with no model, where the conversation stood when this page first
  // heard it wait; folded once it no longer waits. 「去处理」 opens the event; nothing opens or takes the caret by itself. The
  // conversation's own work waiting is not one of these rows: what it asks is already in front, on its own card.
  let waitingNow: WaitingRow[] = [], waitingShown = "";
  const waitingHere = () => Boolean(host.lineWaiting) && !session.board && !session.curEvent && !workById(session.curId)?.reply_target;
  const waitingOthers = () => { const own = session.curId ? eventKey({ kind: WORK_KIND, id: session.curId! }) + "|" : null; return host.lineWaiting!().filter((row) => !own || !row.key.startsWith(own)); };
  function waitingRows(_work: AssistantWork | null, rounds: Round[], at = -1, put?: Put) {
    // (Without a placer: the rows are read again, and those of tasks this page no longer shows here go.)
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
  // The task table says a task of this conversation stands somewhere else now (changed here or anywhere): read the work again.
  function placedMoved(event: Event) {
    // (A work of the Assistant's own gets its information once the line has read it.)
    if (!cardFor && session.curId && !session.curEvent) { eventSurface(); drawHead(); }
    // A task came to wait on the person, or no longer does: the line takes the table first, then the rows are drawn again.
    if (host.lineWaiting) setTimeout(() => {
      if (waitingHere() && JSON.stringify(waitingOthers().map((row) => [row.key, row.settled])) !== waitingShown) render();
    }, 0);
    const table = (event as CustomEvent<{ tasks?: { tasks: { subject: Subject; serves: Subject[] }[] } }>).detail?.tasks, handed = session.curId && session.view?.delegated;
    if (!table || !handed) return;
    if (handed.some((child) => { const task = table.tasks.find((one) => one.subject.kind === WORK_KIND && one.subject.id === child.work_id); return task && String(task.serves.map(eventKey).sort()) !== String(ownKeys(child)); })) void reload();
  }
  document.addEventListener("molis-work:attention", placedMoved);
  const updateEventCard = () => cardHandle?.update();

  return { drawHead, aboutEvent, startNew, markOf, tabMark, paintJump, eventOf, paintEmpty, eventSurface, placedRows, waitingRows, talkTo, eventKey, openEvent, aboutObject, updateEventCard, closeEvent, placedMoved };
}
