import { ASSISTANT_SHOWN_EVENT } from "../assistant-shown.js";
import { runStateRing, runStateText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ASSISTANT_WENT_ON_EVENT } from "@molis-ai/molis-work-contracts/platform/dom-events";
import { PERSONAL_SPACE_PROJECT_ID as personalSpaceId } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_PLUGIN_ID, ASSISTANT_WORK_STATE_TRAITS, assistantCanStop, assistantRoundOpen, type AssistantSendInput, type AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { afterPress } from "@molis-ai/molis-work-plugin-sdk/browser";
import { changedElsewhere, notedAnswers } from "../memory/noted.js";
import { nightLine } from "../memory/night-line.js";
import { followSide as followMemory, openSide as openMemory } from "../memory/open.js";
import { createNotifications } from "../notifications/state.js";
import { createAttentionObjects } from "./attention-objects.js";
import { watchAutomationOffers } from "./automation-offers.js";
import { roomForCard } from "./card-room.js";
import { createCatalog, createStarters } from "./catalog.js";
import { createChoosers } from "./choosers.js";
import { createComposer } from "./composer.js";
import { createConnection } from "./connection.js";
import { mountTurnIndex } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { createConversation } from "./conversation.js";
import { createConversationMaterials } from "./conversation-materials.js";
import { createDrafts, type OpenWindows } from "./drafts.js";
import { conversationFlights } from "./flights.js";
import { followWork } from "./follow.js";
import { createDoneWhen, createNextDoneWhen } from "./done-when.js";
import { createHandoff } from "./handoff.js";
import { createHead, createInfo, createWorkList, requestedWork } from "./head.js";
import { createMaterials } from "./materials.js";
import { createPageMessages } from "./page-messages.js";
import { createReceipts, requireSendReceipt } from "./receipts.js";
import { createRecipients } from "./recipients.js";
import { createRender, createSidePath, createSummary, problemOf, viewProblem } from "./render.js";
import { createReview } from "./review.js";
import { createSend } from "./send.js";
import { createSideKit } from "./side-kit.js";
import { el, measureDock, typeableOrCap, workApiPath } from "./stage.js";
import { createStepRow } from "./step-row.js";
import { createLayout, createStrip } from "./strip.js";
import { createSubtaskEntry, type AssistantTaskPage } from "./subtask-entry.js";
import { createTerminalPane } from "./terminal.js";
import { createThreadReply } from "./thread-reply.js";
import { createPartLooks } from "./part-looks.js";
import { createTurnActs } from "./turn-acts.js";
import type { Api, Display, Editor, Host, Problem, Project, Round, Selection, Session, Store, Subject, Tray, View } from "./types.js";
import { hasTasks, taskBoard, taskRecords } from "./work-objects.js";
import { openWindows } from "./windows.js";
import { boardOf, readingPlaces, workRoute } from "./work-stream.js";
import { conversationDirectory, createPresentation, createWorkItem, createWorks } from "./works.js";
import { forgetFirstTask } from "../first-task.js";
import { createHomeStart } from "./home-start.js";
import { createSetupCard } from "./setup-card.js";

/** One for the document: the assistant may be made again in it. */
let windows: OpenWindows | undefined;
const WORK_KIND = "assistant_work", MAX_EVENTS = 6;
const WAITING = new Set(Object.entries(ASSISTANT_WORK_STATE_TRAITS).flatMap(([state, traits]) => traits.waits_on_person ? [state] : []));
const ringState = (state: string): string => runStateRing(state), subtaskPhaseLabel = (state: string) => runStateText(state);

function createIslandStore(): Store {
  return {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* per-viewer convenience only */ } },
  };
}

function createIslandApi(host: Host, session: Session, readText: Host["translate"]) {
  const inPartition = (id: string, path: string) => workRoute(id, session, host.route, path);
  const workAddress = (path: string, body?: unknown) => {
    const full = "/api/assistant" + path;
    const id = path.startsWith("/works/") ? decodeURIComponent(path.slice("/works/".length).split(/[/?]/, 1)[0]!) : path === "/send" ? (body as { work_id?: string })?.work_id : undefined;
    if (!id) return host.route(full);
    const work = session.view?.work.work_id === id ? session.view.work : session.works.find(item => item.work_id === id);
    return work ? inPartition(work.scope.project_id, full) : host.route(full);
  };
  const request: Api = (path, method, body, route = workAddress(path, body), signal) => molisWorkRequest(route, {
    method: method || "GET", signal,
    ...(path === "/attachments" && body instanceof File ? { file: body, headers: { "x-molis-work-filename": encodeURIComponent(body.name) } } : { body }),
    fallback: readText("workbench.assistant-island.assistant-could-not-finish-right-now"),
  });
  let count = 0, shownAt = 0;
  const asOf = new WeakMap<object, number>();
  const api: Api = async <T>(...[path, method, body, route, signal]: Parameters<Api>) => {
    const sent = !method || method === "GET" ? ++count : 0;
    const result = await request<T>(path, method, body, route, signal ? AbortSignal.any([signal, session.signal]) : session.signal);
    if (result && typeof result === "object") asOf.set(result, sent || ++count);
    if (path === "/send") requireSendReceipt(result, readText, (body as AssistantSendInput).submission_id);
    return result;
  };
  return { inPartition, workAddress, request, api, claimOrder: (next: View) => { const at = asOf.get(next) ?? ++count; if (at < shownAt) return false; shownAt = at; return true; } };
}

function queryIslandNodes() {
  const island = document.querySelector<HTMLElement>("[data-assistant-island]");
  if (!island) return null;
  const panel = island.querySelector<HTMLElement>("[data-assistant-panel]")!, compose = island.querySelector<HTMLElement>("[data-assistant-composer]");
  const input = compose?.querySelector<HTMLTextAreaElement>(".mw-composer__input"), thread = island.querySelector<HTMLElement>("[data-assistant-thread]");
  if (!compose || !input || !thread) return null;
  return {
    island, panel, compose, input, thread,
    empty: island.querySelector<HTMLElement>("[data-assistant-empty]"),
    eventHint: island.querySelector<HTMLElement>("[data-assistant-event-hint]"),
    workNav: island.querySelector<HTMLElement>("[data-assistant-works]"),
    worksToggle: island.querySelector<HTMLElement>("[data-assistant-works-toggle]")!,
    titleEl: island.querySelector<HTMLElement>("[data-assistant-work-title]")!,
    stateEl: island.querySelector<HTMLElement>("[data-assistant-work-state]")!,
    nowEl: island.querySelector<HTMLElement>("[data-assistant-now]")!,
    metaEl: island.querySelector<HTMLElement>("[data-assistant-meta]")!,
    side: island.querySelector<HTMLElement>("[data-assistant-side]")!,
    sideToggle: island.querySelector<HTMLElement>("[data-assistant-side-toggle]")!,
    sideDot: island.querySelector<HTMLElement>("[data-assistant-side-dot]")!,
    blocks: Object.fromEntries([...island.querySelectorAll<HTMLElement>("[data-assistant-block]")].map((node) => [node.dataset.assistantBlock, node])),
    newButton: island.querySelector<HTMLElement>("[data-assistant-new]"),
    usageBox: island.querySelector<HTMLElement>("[data-assistant-usage]"),
    nextRow: island.querySelector<HTMLElement>("[data-assistant-next-row]"),
  };
}

function createEffectAnnouncer(thread: HTMLElement, panel: HTMLElement, session: Session) {
  let announced = new Map<string, Set<string>>(), announcing = false;
  const flights = conversationFlights({ thread, open: () => Boolean(panel && !panel.hidden) });
  return {
    start() { announcing = true; },
    announce(work: AssistantWork, rounds: Round[]) {
      const visible = new Map<string, Set<string>>();
      for (const round of rounds) {
        const previous = announced.get(round.run_id), done = new Set<string>(); visible.set(round.run_id, done);
        const live = previous || (session.justSent?.work === work.work_id && session.justSent.run === round.run_id);
        round.activity.forEach((item, index) => {
          if ((item.verb !== "change" && item.verb !== "read") || item.state !== "completed" || !item.capability_id) return;
          const key = (item.sequence ?? index) + ":" + item.call_id; done.add(key);
          if (!announcing || !live || previous?.has(key)) return;
          if (item.verb === "change") window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: work.work_id, capability_id: item.capability_id } }));
          flights.step(round.run_id, item);
        });
      }
      announced = visible;
      flights.tasks(work.work_id, session.view?.delegated ?? [], announcing);
    },
  };
}

function createViewLifecycle(
  session: Session, readText: Host["translate"], claimOrder: (next: View) => boolean,
  callbacks: { render(): void; syncFollower(): void; streaming(): boolean; resetPages(): void; reopenReading(): void; readRole(): void; renderRecords(): void; drawBoard(): void; showWork(id: string | null): Promise<void>; release(id: string): void },
) {
  let transientProblem: { work: string; rounds: number; problem: Problem } | null = null;
  let handingOff: string | null = null, deferredRemoval: string | null = null;
  const clearTransient = () => { transientProblem = null; };
  const showError = (next: unknown) => { if (session.signal.aborted) return; transientProblem = null; session.problem = problemOf(next); callbacks.render(); };
  const removeNow = (id: string) => { if (id !== session.curId || session.signal.aborted) return; session.works = session.works.filter(work => work.work_id !== id); void callbacks.showWork(null); callbacks.release(id); showError(new Error(readText("workbench.assistant-stream.closed"))); };
  const removed = (id: string) => { if (id !== session.curId || session.signal.aborted) return; if (handingOff === id) { deferredRemoval = id; return; } removeNow(id); };
  const snapshot = (reopened = false) => {
    if (transientProblem && (session.problem !== transientProblem.problem || !session.view || session.view.work.work_id !== transientProblem.work || (!session.view.problem && !session.view.rounds.at(-1)?.awaiting_input.some(q => q.parked)) || session.view.rounds.length > transientProblem.rounds)) {
      if (session.problem === transientProblem.problem) session.problem = null; transientProblem = null;
    }
    if (reopened) { callbacks.reopenReading(); callbacks.resetPages(); }
    callbacks.readRole(); callbacks.render(); callbacks.renderRecords(); callbacks.drawBoard();
  };
  const adoptView = (workId: string, next: View, surfaceProblem = false) => {
    if (session.curId !== workId || session.signal.aborted || next.work.work_id !== workId) return false;
    if (callbacks.streaming()) {
      const shown = session.view, parked = shown?.rounds.at(-1)?.awaiting_input.some(q => q.parked);
      // The stream can be ahead of the answer to the person's own press. It only says that the next round has not begun; why comes with
      // that answer, and holds until one begins.
      const waits = shown && (shown.work.revision <= next.work.revision ? shown.problem || parked : shown.problem && !parked);
      if (surfaceProblem && next.problem && (!shown || (shown.work.work_id === workId && shown.rounds.length <= next.rounds.length && waits))) {
        const problem = viewProblem(next.problem); transientProblem = { work: workId, rounds: next.rounds.length, problem }; session.problem = problem; callbacks.render();
      }
      return true;
    }
    if (session.view?.work.work_id === workId && session.view.work.revision > next.work.revision) return false;
    if (!claimOrder(next)) return false;
    session.view = next; snapshot(); callbacks.syncFollower(); return true;
  };
  const handoffFlight = {
    begin(source: string) { handingOff = source; deferredRemoval = null; },
    end(source: string, succeeded: boolean) {
      if (handingOff !== source) return false; handingOff = null;
      if (deferredRemoval !== source) return false; deferredRemoval = null;
      if (succeeded || source !== session.curId) { session.works = session.works.filter(work => work.work_id !== source); callbacks.release(source); return false; }
      removeNow(source); return true;
    },
  };
  return { clearTransient, showError, showWorkError: (id: string, next: unknown) => { if (session.curId === id) showError(next); }, removed, snapshot, adoptView, handoffFlight };
}

function createIslandObservers(
  nodes: NonNullable<ReturnType<typeof queryIslandNodes>>,
  signal: AbortSignal,
  cbs: { layout(): void; drawBoard(): void; paintMats(): void; /** What the page has open may be another thing now. */ look(): void; clearObjects(): void; setWorks(open: boolean, explicit?: boolean | "add"): void; setDetails(open: boolean): void; restoreList(): void; showReading(): void; readRole(): void; updateEventCard(): void; drawHead(): void; paintJump(): void; isSpacious(): boolean; isSideOpen(): boolean; setSide(open: boolean): void; setDrawer(open: boolean): void; isMax(): boolean },
) {
  const watchers: (ResizeObserver | MutationObserver)[] = [];
  const bar = nodes.island.closest<HTMLElement>(".workbench-bar");
  if (bar && "ResizeObserver" in window) {
    const titlebar = bar.closest<HTMLElement>(".immersive-workspace")?.querySelector<HTMLElement>(".immersive-titlebar");
    const watcher = new ResizeObserver(() => measureDock(bar, titlebar));
    watcher.observe(bar); watcher.observe(nodes.island); if (titlebar) watcher.observe(titlebar); watchers.push(watcher);
  }
  if ("MutationObserver" in window) {
    const panelObs = new MutationObserver(() => {
      if (!nodes.panel.hidden && !cbs.isSpacious()) cbs.setDrawer(false);
      cbs.layout(); cbs.drawBoard(); cbs.paintMats();
      if (nodes.panel.hidden) { cbs.clearObjects(); cbs.setWorks(false, false); cbs.setDetails(false); }
      else { if (nodes.workNav?.hidden) cbs.restoreList(); cbs.showReading(); cbs.readRole(); cbs.updateEventCard(); cbs.drawHead(); cbs.paintJump(); }
    });
    panelObs.observe(nodes.panel, { attributes: true, attributeFilter: ["hidden"] }); watchers.push(panelObs);
    const colObs = new MutationObserver(() => { if (cbs.isMax() && nodes.side.dataset.info !== "info" && !cbs.isSideOpen()) cbs.setSide(true); cbs.drawBoard(); });
    colObs.observe(nodes.side, { attributes: true, attributeFilter: ["data-info"] }); watchers.push(colObs);
  }
  let materialsFrame = 0;
  const repaintMaterials = () => { if (!materialsFrame) materialsFrame = requestAnimationFrame(() => { materialsFrame = 0; cbs.paintMats(); cbs.look(); }); };
  document.addEventListener("molis-work:place-changed", repaintMaterials, { signal });
  if ("MutationObserver" in window) {
    for (const target of [document.querySelector<HTMLElement>("[data-tab-panes]"), document.getElementById("side-panel"), document.querySelector<HTMLElement>(".chooser")].filter(t => t !== null)) {
      const watcher = new MutationObserver((recs) => { if (recs.some(r => !nodes.island.contains(r.target))) repaintMaterials(); });
      watcher.observe(target, { subtree: true, attributes: true, attributeFilter: ["data-assistant-context", "hidden"] }); watchers.push(watcher);
    }
  }
  return { repaintMaterials, stop: () => { cancelAnimationFrame(materialsFrame); watchers.forEach(w => w.disconnect()); } };
}

function wireIslandPanels(nodes: NonNullable<ReturnType<typeof queryIslandNodes>>, host: Host, session: Session, readText: Host["translate"], store: Store, scoped: (name: string) => string, lifetime: AbortController) {
  const { island, panel, compose, input, thread, side, sideToggle, sideDot, blocks, titleEl, stateEl, nowEl, metaEl, empty, eventHint, usageBox, nextRow, workNav, worksToggle } = nodes;
  const newDraftKey = () => scoped(session.curEvent ? "event-drafts:" + session.curEvent : "new-drafts");
  const targeting: Selection = { nextScope: session.project ? "project" : "personal", nextDoneWhen: createNextDoneWhen(newDraftKey) };
  const display: Display = { drawerOpen: false };
  const editorState: Editor = { boundPage: null, declined: null, mountedEditor: null, draftRestoredMount: null, itemScopeDismissed: false, sending: 0 };
  const tray: Tray = { files: [], sel: null, background: null, materialRevision: 0, joined: new Set(), removed: new Set(), delegatedMaterials: new WeakSet() };
  const keyless = window.matchMedia ? window.matchMedia("(hover: none), (max-width: 600px)") : null;
  const { inPartition, workAddress, request, api, claimOrder } = createIslandApi(host, session, readText);
  const stateLabel = subtaskPhaseLabel;
  const workLabel = (work: AssistantWork) => stateLabel(work.pending_control ?? work.state);
  const scopeLabel = (scope: AssistantWork["scope"], title?: string) => !scope ? "" : scope.project_id === personalSpaceId ? readText("workbench.assistant-island.personal")
    : title || (session.project && scope.project_id === session.project.id ? (session.project.title || readText("workbench.assistant-island.project")) : readText("workbench.assistant-island.another-project"));
  const getWork = () => session.view?.work.work_id === session.curId ? session.view.work : session.works.find((work) => work.work_id === session.curId) ?? null;
  const when = (iso: string) => {
    const at = new Date(iso), today = at.toDateString() === new Date().toDateString();
    if (!Number.isFinite(at.getTime())) return "";
    const value = { kind: "date" as const, at: at.toISOString(), style: today ? "time" as const : "datetime" as const };
    return today ? readText("workbench.assistant-reading.today", { time: value }) : readText("common.generated.formatted", { value });
  };
  // One in no list is not where the person left off.
  const remember = () => store.set(scoped("current"), session.works.some(work => work.work_id === session.curId && work.unlisted) ? null : session.curId);
  const effects = createEffectAnnouncer(thread, panel, session);
  const offline = el("div", "assistant-muted"); offline.setAttribute("role", "status"); offline.append(document.createTextNode(readText("workbench.assistant-stream.offline")));
  const retry = el("button", "mw-btn mw-btn--ghost mw-btn--sm", readText("workbench.assistant-stream.refresh")); retry.type = "button"; retry.onclick = () => follower.refresh(); offline.append(retry);
  const release = (id: string) => { drafts.draftAdapters.delete(id); conversation.forgetQuestions(id); setup.forget(id); sender.release(id); materials.forgetRelated(); if (!lifetime.signal.aborted) observers.repaintMaterials(); };
  let seeWorksAgain: (() => void) | undefined;
  const setPanel = (open: boolean) => { if (!open) { records.reset(); reading.remember(); display.presentation?.set(false); } if (panel && panel.hidden === open) { panel.hidden = !open; if (open) { seeWorksAgain?.(); } notifications.look(); } };
  const switchTo = async (id: string | null) => { const to = id || null; if (to !== session.curId || session.curEvent) await showWork(to); else if (!id) heading.drawHead(); };
  const showWork = async (id: string | null, about: string | null = null) => {
    if (id && !about) about = session.eventTabs.find((one) => heading.aboutEvent(one.subject)?.work_id === id)?.key || null;
    recipients.closeSendTo(false); renderer.resetPages(); records.reset(); cardRoom.leave(); reading.leave(); conversation.reset();
    session.curEvent = about; session.curId = id; followMemory(id ? { view: "round", work_id: id } : { view: "round", none: "assistant" }); remember(); session.problem = null; lifecycle.clearTransient(); session.view = null; targeting.pendingChar = undefined;
    follower.stop(); if (!layout.spacious()) display.drawerOpen = false;
    thread.querySelectorAll<HTMLElement>(":scope > [data-round], :scope > [data-withdrawn], :scope > .assistant-problem").forEach((node) => node.remove());
    thread.querySelectorAll<HTMLElement>(":scope > [data-review]").forEach(conversation.removeReview);
    renderer.render(); layout.paintLayout(); notifications.look(); if (panel && !panel.hidden) void choices.readUsual(); if (id) { await reload(); poll(); }
  };
  const lifecycle = createViewLifecycle(session, readText, claimOrder, {
    render: () => renderer.render(), syncFollower: () => follower.sync(), streaming: () => follower.streaming(),
    resetPages: () => renderer.resetPages(), reopenReading: () => reading.reopen(), readRole: () => { void choices.readUsual(false); },
    renderRecords: () => records.render(), drawBoard: () => board.draw(), showWork, release,
  });
  const { showError, showWorkError, adoptView, removed, snapshot, handoffFlight } = lifecycle;
  const follower = followWork({
    route: host.route, session, get: getWork, live: assistantCanStop, failed: showError, api, adoptView, snapshot,
    reconnected: id => drafts.draftAdapters.get(id)?.reconnected?.(),
    changed: (...args) => renderer.renderLive(...args),
    board: state => { session.board = state; if (!state) records.reset(); layout.paintLayout(); records.render(); receipts.redraw(thread); board.draw(); const work = session.view?.work; if (state && work) { pathPanel.renderAttention(work); pathPanel.renderPath(work); info.paintSideDot(work); } },
    subtasks: () => { const view = session.view; if (!view || view.work.work_id !== session.curId) return; for (const round of view.rounds) if (round.activity.some(item => item.child_run)) conversation.renderRound(view.work, round); records.render(); board.draw(); pathPanel.renderPath(view.work); info.paintSum(); info.paintSideDot(view.work); },
    offline: lost => { if (lost) thread.append(offline); else offline.remove(); }, removed,
  });
  const { reload, refresh, sync: poll } = follower;
  const receipts = createReceipts({ readText, shared: host.receipts, api, work: () => session.curId, tasks: () => boardOf(session.board)?.tasks, openStep: id => board.openStep(id), drawBoard: () => board.draw(), reload: force => { void (force ? refresh() : reload()); }, check: (id, key) => sender.checkCorrection(id, key) });
  const paintAim = (sync = true) => {
    const work = getWork(); if (island.dataset.receiver === "page") { if (sync) composer.syncComposer(); return; }
    const quiet = choices.remembering()?.incognito === true;
    island.toggleAttribute("data-incognito", quiet);
    input.readOnly = !!work?.reply_target;
    const hint = !work && host.placeholder ? host.placeholder(session.project) : "";
    input.placeholder = work?.reply_target ? readText("workbench.assistant-island.return-original-comment-continue") : quiet ? readText("workbench.memory-page.incognito-say") : session.curEvent ? info.eventPlaceholder() : hint || (work && !composer.handsOn() ? readText("workbench.assistant-island.say-plain") : readText(keyless?.matches ? "workbench.assistant-island.say-touch" : "workbench.assistant-island.say"));
    if (sync) composer.syncComposer();
  };
  keyless?.addEventListener?.("change", () => paintAim(), { signal: lifetime.signal });
  let worksStale = false, worksLost = false;
  const worksChanged = () => { if (!document.hidden && panel && !panel.hidden) listing.loadWorks(true); else worksStale = true; };
  const worksStream = globalThis.molisWorkSubscribeShellEvents?.({ frame: (f) => { if (f.kind === "reset" || (f.kind === "attention" && f.partition_id === null)) worksChanged(); }, status: (s) => { if (s === "lost") worksLost = true; else if (s === "open" && worksLost) { worksLost = false; worksChanged(); } } });
  seeWorksAgain = () => { if (worksStale) { worksStale = false; listing.loadWorks(); } };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { if (!follower.streaming()) void reload(); void listing.loadWorks(); } }, { signal: lifetime.signal });
  // Somewhere else on the page they let it go on.
  window.addEventListener(ASSISTANT_WENT_ON_EVENT, event => { if (session.curId && (event as CustomEvent<{ work_id: string }>).detail.work_id === session.curId) void reload().then(poll); }, { signal: lifetime.signal });
  window.addEventListener("focus", () => { if (!document.hidden && session.curId && !follower.streaming()) void reload(); }, { signal: lifetime.signal });
  const choices = createChoosers({ adoptView, targeting, getWork, api, paintSum: () => info.paintSum(), paintAim, session });
  // A surface says the person changed something there that this work may show: read the work again.
  window.addEventListener("molis:assistant-surface-changed", (event) => {
    const { object } = (event as CustomEvent<{ object?: { id: string } }>).detail ?? {}, work = getWork();
    if (object?.id && work?.executor.kind === "plugin" && work.executor.session_id === object.id) void reload().then(poll).catch(() => {});
  }, { signal: session.signal });
  const layout = createLayout({ wide: () => terminal.front(), conversation: () => ({ id: session.curEvent ? "event:" + session.curEvent : session.curId ?? "", begun: Boolean(session.curId && session.justSent?.work === session.curId), tasks: hasTasks(session) }), changed: () => { board.draw(); if (!panel.hidden) restoreList(); }, signal: lifetime.signal, paintStrip: () => stripPanel.paintStrip(), syncComposer: () => composer.syncComposer(), side, sideToggle, display, island, panel });
  const connection = createConnection({ api, thread, session });
  const kit = createSideKit({ island, host, showObject: (...args) => conversation.showObject(...args), store });
  const terminal = createTerminalPane({ island, session, host, api, say: readText, signal: lifetime.signal, getWork, adoptView, kit, showError, reload: refresh, input,
    draw: () => { board.draw(); display.stepRow?.paint(); }, render: () => renderer.render(), writing: () => Boolean(input.value) || composer.hasMaterials(), fold: () => setPanel(false),
    reveal: () => { if (layout.spacious() && !layout.sideOpen()) layout.setSide(true); } });
  const reviews = createReview({ kit, bindReviewCode: (...args) => conversation.bindReviewCode(...args) });
  /** Only a panel over the page needs to make way for what is opened. */
  const makeWay = () => { if (!panel.hasAttribute("data-paired")) setPanel(false); };
  const nightly = nightLine({ drawn: () => renderer.render(), signal: lifetime.signal });
  const looks = createPartLooks({ session, api, thread, isLive: assistantRoundOpen, refresh, showWorkError, say: (text, extra) => { if (editorState.sending || composer.checkingReceipt()) host.showToast?.(readText("workbench.assistant-send.pending-request")); else void composer.say(text, extra); } });
  const conversation = createConversation({ nightly, looks, terminal, paintJump: (state) => { reading.align(state); heading.paintJump(); }, reaskQuestion: (...args) => sender.reaskQuestion(...args), showError, reviews, adoptView, poll, render: () => renderer.render(), reload, refresh, input, showWorkError, connection, api, readText, reading: reports => acts.reading(reports), openGiven: (subject, trigger) => acts.open(subject, trigger, "given"),
    // What the person is writing, and what waits with it, stays in the box.
    readAgain: (material, title) => { if (editorState.sending || composer.checkingReceipt()) host.showToast?.(readText("workbench.assistant-send.pending-request")); else void composer.say(globalThis.t.text("workbench.assistant-source.read-this-message", { title }), { written_by: "page", materials: [{ ...material, explicit: true }] }); },
    objects: { row: (subject) => acts.row(subject), peek: (subject, trigger) => acts.peek(subject, trigger), here: () => acts.canPeek() }, inPartition, fold: () => makeWay(),
    redoWithSkills: (...args) => sender.redoWithSkills(...args), when, getWork, host, receipts, thread, kit, session });
  session.signal.addEventListener("abort", mountTurnIndex(thread, {
    label: readText("common.conversation.index"),
    name: n => session.view?.earlier_rounds ? readText("workbench.assistant-island.loaded-turn", { n }) : readText("common.conversation.index-turn", { n }),
    round: ":scope > [data-round]", prompt: ":scope > :is(.assistant-msg--user,.assistant-msg--host)", reply: ":scope > .assistant-msg--assistant",
    go(top) { const owner = conversation.scrollOwner(); if (owner) owner.restore(top); else thread.scrollTop = top; },
  }), { once: true });
  const acts = createTurnActs({ thread, panel, session, api, host, readText, kit, showObject: conversation.showObject, objectsChanged: () => conversation.refreshWorkCards(),
    fold: () => makeWay(),
    openThere: (open, title, project) => { setPanel(false); if (host.openItem && session.project?.id === project) host.openItem(open.surface, open.id, title); else conversation.openOnItsPage(open, title, project); },
    adoptView, reload, render: () => renderer.render(), release: () => conversation.scrollOwner()?.release() });
  const library = createConversationMaterials({ island, thread, session, readText, when, kit, acts, conversation, beside: () => panel.dataset.side === "open", loadMore: () => renderer.moreObjects() });
  const reading = readingPlaces(thread, panel, session, scoped, conversation.scrollOwner, lifetime.signal, () => renderer.earlierPage());
  const page: AssistantTaskPage = { root: el("section", "assistant-task-record"), input: el("div", "assistant-task-input"), back: () => records.back(), close: () => records.close(), activityLine: kit.activityLine,
    openSession(open, title, project) { if (host.openBeside && session.project?.id === project) { if (display.presentation?.on || !layout.spacious()) setPanel(false); host.openBeside(open.surface, open.id, title); } else conversation.openOnItsPage(open, title, project); } };
  page.root.hidden = true; thread.after(page.root); compose.after(page.input);
  const children = createSubtaskEntry({ readText, side, reviews, island, host, showError, page, base: () => { const work = getWork(); return work ? inPartition(work.scope.project_id, "/api/assistant") : host.route("/api/assistant"); } });
  const cardRoom = roomForCard(panel, lifetime.signal);
  const stripPanel = createStrip({ arrive: cardRoom.arrive, kit, readText, when, conversation, thread, island, getWork, display, session, isLive: assistantRoundOpen, panel, layout, WAITING, workLabel, ringState });
  const records = taskRecords({ api, endTerminal: () => { void terminal.end(); }, island, panel, thread, say: readText, signal: lifetime.signal, session, host, workKind: WORK_KIND, subtasks: children, jump: stripPanel.jumpTo, release: reading.read, earlier: () => renderer.earlierPage(), paint: () => board.draw(), show: () => { setPanel(true); if (!layout.spacious()) { display.drawerOpen = false; layout.paintLayout(); } } });
  const doneWhen = createDoneWhen({ island, session, targeting, newDraftKey, api, readText, adoptView, layout, signal: lifetime.signal });
  const board = taskBoard({ openDoneWhen: doneWhen.open, showWait: id => conversation.waits.show(id), source: task => receipts.source(thread, task), api, terminal, island, panel, thread, side, host, session, layout, records, say: readText, retry: follower.refresh, signal: lifetime.signal });
  const subtasks = { ...children, openSubtask: records.openChild };
  const pathPanel = createSidePath({ terminal, readText, blocks, switchTo, ringState, stateLabel, poll, subtasks, subtaskPhaseLabel, reload: refresh, session, api, adoptView, host, kit, WAITING });
  const memories = notedAnswers({ reload: async () => { await nightly.reload(); await refresh(); }, find: id => [...session.view?.memory_changes ?? [], ...nightly.kept()].find(one => one.change_id === id),
    post: (path, body) => molisWorkRequest(workRoute(session.view!.work.scope.project_id, session, host.route, "/api/memory" + path), { body }) });
  memories.listen(thread, lifetime.signal);
  // The memories an answer was given are read once its line is opened.
  thread.addEventListener("toggle", event => {
    const opened = event.target as HTMLDetailsElement;
    for (const past of opened.open ? opened.querySelectorAll<HTMLElement>("[data-past-found-by]:not([data-past-mounted])") : []) {
      if (!past.checkVisibility()) continue;
      const [words = "", ...ids] = JSON.parse(past.dataset.pastFoundBy!) as string[];
      past.dataset.pastMounted = "";
      globalThis.molisPastFound?.(past, { words, ids }, (surface, id, title = "", _view, asked) => host.openItem?.(surface, id, title, asked), lifetime.signal);
    }
    const place = opened.open ? opened.querySelector<HTMLElement>("[data-memory-looked]:not([data-memory-mounted])") : null, work = session.view?.work;
    if (!place?.checkVisibility() || !work) return;
    place.dataset.memoryMounted = "";
    globalThis.molisLookedMemories?.(place, { session: { kind: "assistant", id: work.work_id, project_id: work.scope.project_id } }, lifetime.signal);
  }, { signal: lifetime.signal, capture: true });
  // Changed on the memory page, in the block beside the conversation or where else it is on show, the line under the answer says what is so now.
  document.addEventListener("molis-work:memory-changed", event => { if (!changedElsewhere(event, memories.mine)) return; if (nightly.kept().length) void nightly.reload().catch(() => undefined); if (session.view?.memory_changes?.length) void refresh(); }, { signal: lifetime.signal });
  const results = createSummary({ pickable: (...args) => materials.pickable(...args), api, adoptView, takeBackMemory: memories.takeBack, keepMemoryAfterAll: memories.keepAfterAll, session, kit, blocks, readText });
  const info = createInfo({ eventOf: (...args) => heading.eventOf(...args), host, stripPending: () => composer.stripPending(), layout, setPanel, getWork, titleEl, workLabel, ringState, stateEl, nowEl, island, stripPanel, scopeLabel, isLive: assistantRoundOpen, kit, readText, targeting, choices, paintAim, metaEl, WAITING, session, sideDot, doneWhen });
  const heading = createHead({ WAITING, ringState, display, conversation, startersFor: () => starters.startersFor(), useStarter: (...args) => starters.useStarter(...args), workLabel, readText, askAssistant: () => composer.askAssistant(), setPanel, MAX_EVENTS, showWork, island, targeting, switchTo, input, thread, host, render: () => renderer.render(), session, WORK_KIND, reload });
  const select = (id: string | null) => { display.presentation?.closeDrawer(); composer.askAssistant(); void switchTo(id); typeableOrCap(input, session.signal); };
  const directory = conversationDirectory({ session, api, host, store, scoped, glyph: kit.glyph, say: readText, mark: heading.markOf, select, describe: work => workLabel(work) + " · " + scopeLabel(work.scope, work.scope_title), start() { display.presentation?.closeDrawer(); heading.startNew(); typeableOrCap(input, session.signal); }, problem: () => listing.problem(), refresh: () => listing.loadWorks(true), draft: id => composer.hasPending(id), archive: id => composer.hasPending(id) ? drafts.retainForRestore(id) : undefined, restored: id => drafts.restore(id) });
  const { paintList: paintFloating, setWorks, restore: restoreList } = createWorkList({ directory: () => display.presentation?.on ? display.presentation : undefined, nav: workNav!, toggle: worksToggle, island, field: input, session, store, scoped, heading, workLabel, scopeLabel, ringState, readText, spacious: layout.canRestoreList, problem: () => listing.problem(), refresh: () => listing.loadWorks(), select: id => { composer.askAssistant(); void switchTo(id); typeableOrCap(input, session.signal); } });
  const paintList = () => { paintFloating(); directory.paint(); };
  const renderer = createRender({ acts, library, handoff: createHandoff(api, readText, side, panel, switchTo, reload, showError, lifetime.signal, handoffFlight, () => { if (!display.presentation?.on || layout.sideOpen()) return; const id = session.curId; layout.setSide(true); return () => { if (session.curId === id && display.presentation?.on) layout.setSide(false); }; }), panel, host, island, pathPanel, surroundings: { paint: work => materials.surroundings.paint(work) }, sideContext: { paint: () => materials.sideContext.paint() }, results, usagePane: { paint: work => materials.usagePane.paint(work) }, announceEffects: effects.announce, empty, showError, eventHint, receipts, kit, api, adoptView, showWorkError, readText, setPanel, paintAim, paintList, info, conversation, thread, session, heading, reading, besideInput: shown => Boolean(display.presentation?.problem(shown)) });
  const listing = createWorks({ api, host, island, input, remember, session, reload, poll, paintList, paintAim, info, heading, removed, release, streaming: follower.streaming });
  const attention = createAttentionObjects({ host, island, session, you: document.querySelector<HTMLElement>("[data-bar-you]"), changed: () => { host.lineAttention?.(); } });
  const notifications = createNotifications({ host, session, panel, standsOpen: id => materials.standsOpen(id), openWork: id => { composer.askAssistant(); void switchTo(id).then(() => setPanel(true)); }, openDiscussion: place => void globalThis.molisWorkDiscussion?.openPlace(place), openOnItsPage: conversation.openOnItsPage,
    changed: () => { heading.drawHead(); paintList(); host.lineAttention?.(); }, putAway: () => attention.restorable ? () => attention.open(null) : undefined });
  document.addEventListener(ASSISTANT_SHOWN_EVENT, () => { paintAim(); paintList(); heading.drawHead(); board.draw(); }, { signal: lifetime.signal });
  if (session.project) watchAutomationOffers(host, island, session.signal);
  document.addEventListener("molis-work:model-ready", () => { if (session.problem?.recovery === "open_model_settings") { session.problem = null; renderer.render(); } }, { signal: session.signal });
  const settled = afterPress(target => island.contains(target), lifetime.signal);
  const materials = createMaterials({ getWork, isLive: assistantRoundOpen, externalMentions: () => composer.externalMentions(), addFiles: (...args) => composer.addFiles(...args), pickFile: () => composer.pickFile(), conversation, stripPending: () => composer.stripPending(), api, blocks, kit, usageBox, panel, input, openRelated: id => { composer.askAssistant(); void switchTo(id); setPanel(true); }, heading, island, readText, session, settled, tray });
  const starters = createStarters({ signal: lifetime.signal, readText, tray, heading, materials, input,
    unavailable: () => host.showToast?.(readText("workbench.context-bus.action-no-longer-offered-what-have-open"), true),
    addQuestion: text => void composer.offer(text, "append") });
  const catalog = createCatalog({ choices, compose, tray, materials, starters, input, session, readText });
  const drafts = createDrafts({ newDraftKey, store, windows: windows ??= openWindows(), host, api: request, session, workAddress, getDraft: () => composer.getDraft(), input });
  const needsSetup = createHomeStart({ island, panel, session, signal: lifetime.signal, say: readText, maximized: () => Boolean(display.presentation?.on) });
  const initialMethod = async (project: string) => {
    if (host.firstTask || document.body.dataset.desktopSurface !== "home") return null;
    await host.homeReady?.();
    return await listing.firstConversation(project) && await needsSetup() ? catalog.named(ASSISTANT_PLUGIN_ID, "space-setup") : null;
  };
  const sender = createSend({ initialMethod, leaveCard: cardRoom.leave, entered: () => composer.syncComposer(), said: () => terminal.said(layout.spacious()), writeDoneWhen: (work, words) => { void doneWhen.write(work, words); }, inPartition, drafts, paintList, showError, readText, getWork, choices, materials, targeting, heading, scoped, tray, host, editorState, remember, setPanel, conversation, store, api, session, reload, streaming: follower.streaming, renderer, poll });
  const control = async (kind: string, extra?: object) => { const id = session.curId; if (!id) return; try { adoptView(id, await api(workApiPath(id, "/control"), "POST", { kind, ...extra })); } catch (error) { showWorkError(id, error); } finally { if (session.curId === id) poll(); } };
  const composer = createComposer({ api, switchTo, scopeLabel, info, targeting, choices, openSendTo: (...args) => recipients.openSendTo(...args), newDraftKey, heading, paintAim, drafts, catalog, control, closeSendTo: (...args) => recipients.closeSendTo(...args), isLive: assistantRoundOpen, paintItemPill: () => workItem.paintItemPill(), sender, starters, showError, host, readText, getWork, reload, poll, session, store, editorState, compose, workNav, setWorks, worksToggle, materials, attention, layout, sideToggle, panel, display, island, setPanel, input });
  const workItem = createWorkItem({ readText, compose, targeting, store, scoped, showWork, session, editorState, heading, input });
  /** What is in the box goes along to another space: a new conversation's words do; a conversation's own draft, and a message whose fate is not known yet stay where they are. */
  const carries = () => !session.curId && !drafts.draftFor(null).sending;
  /** Turns the input to another space (the project list); words that go along come after what was already written there. */
  const carryTo = async (id: string) => {
    if (!carries()) { host.moveTo?.(id); input.focus({ preventScroll: true }); return; }
    const words = await composer.unsent();
    if (words === null) { composer.toastUnread(); return; }
    if (!words.trim()) { host.moveTo?.(id); input.focus({ preventScroll: true }); return; }
    const origin = host.spaces?.().find(one => one.current)?.id;
    starters.setWords("");
    host.moveTo?.(id);
    await switchTo(null);
    const kept = await composer.unsent();
    if (kept === null) {
      composer.toastUnread();
      if (origin) {
        host.moveTo?.(origin);
        await switchTo(null);
        starters.setWords(words);
      }
      input.focus({ preventScroll: true });
      return;
    }
    starters.setWords(kept.trim() ? kept + "\n" + words : words);
    input.focus({ preventScroll: true });
  };
  const recipients = createRecipients({ island, compose, host, WORK_KIND, heading, switchTo, setPanel, editorState, session, readText, composer, materials, input, carries, carryTo: id => { void carryTo(id); } });
  const threadReply = createThreadReply({ api, listing, switchTo, setPanel, showError });
  const messages = createPageMessages({ threadReply, display, editorState, readText, host, targeting, setWords: starters.setWords, composer, listing, switchTo, heading, setPanel, info, input, tray, materials, reload, refresh, poll, api, session, adoptView, showWorkError, showRound: reading.at, readRole: () => { void choices.readUsual(); } });
  /** Asks the same again in the assistant's box, unless the person has something of their own waiting there. */
  const askAgain = (last: Round) => {
    if (input.value || composer.hasMaterials()) host.showToast?.(readText("workbench.assistant-send.keep-draft"));
    else { starters.setWords(last.text); messages.bringRound(last); }
    input.focus({ preventScroll: true });
  };
  display.stepRow = nextRow && createStepRow({ sending: () => thread.hasAttribute("data-sending"), hints: terminal.hints, hint: text => { if (Boolean(input.value) || composer.hasMaterials()) input.focus(); else void composer.say(text, {}); }, row: nextRow, settled, thread, readText, el, drawn: conversation.drawn,
    // A card the open step does not show stands in the conversation.
    jumpTo: node => { if (!node.checkVisibility()) records.back(); stripPanel.jumpTo(node); }, bindText: conversation.bindText, setReviewWord: reviews.setReviewWord, view: () => (session.view?.work.work_id === session.curId ? session.view : null), open: () => Boolean(panel && !panel.hidden), reply: (message) => threadReply.replyToThread(message), take: (message, unconfirmed) => messages.take(message, starters.setWords, unconfirmed),
    other: (id) => { const object = session.view!.objects.find((one) => "open:" + one.subject.kind + ":" + one.subject.id === id), last = session.view!.rounds[session.view!.rounds.length - 1]; if (object) conversation.showObject(object); else if (id === "check") stripPanel.jumpTo("[data-unsettled], .assistant-problem"); else if (id.startsWith("work:")) switchTo(id.slice(5)); else if (id === "retry" && last) { if (editorState.sending || composer.checkingReceipt()) { host.showToast?.(readText("workbench.assistant-send.pending-request")); input.focus({ preventScroll: true }); } else void askAgain(last); } } });
  // The row hears of a message on its way when the conversation does, not at its next reading.
  const posting = new MutationObserver(() => display.stepRow?.paint());
  posting.observe(thread, { attributes: true, attributeFilter: ["data-sending"] });
  lifetime.signal.addEventListener("abort", () => posting.disconnect(), { once: true });
  display.presentation = createPresentation({ island, panel, session, starters, input, signal: lifetime.signal, layout, reading, directory, glyph: kit.glyph, say: readText, refresh: () => { void listing.loadWorks(); }, render: () => renderer.render(), placeReferences: materials.sideContext.placeReferences });
  // The setup a conversation proposed for its project stands at the end of that conversation, drawn again with it.
  const setup = createSetupCard({ thread, session, readText, signal: lifetime.signal, api, inPartition }), drawConversation = renderer.render;
  renderer.render = () => { drawConversation(); setup.sync(); };
  island.querySelector<HTMLElement>("[data-assistant-panel-close]")?.addEventListener("click", () => setPanel(false));
  island.querySelector<HTMLElement>("[data-assistant-memory]")?.addEventListener("click", () => { if (session.curId) openMemory({ view: "round", work_id: session.curId }); });
  island.querySelectorAll<HTMLButtonElement>("[data-assistant-control]").forEach((btnEl) => btnEl.addEventListener("click", async () => { btnEl.disabled = true; await control(btnEl.dataset.assistantControl!, btnEl.hasAttribute("data-keep-connections") ? { keep_connections: true } : {}); btnEl.disabled = false; }));
  nodes.newButton?.addEventListener("click", () => { heading.startNew(); input.focus(); });
  const observers = createIslandObservers(nodes, lifetime.signal, { layout: () => layout.paintLayout(), drawBoard: () => board.draw(), paintMats: () => materials.paintMats(), look: () => notifications.look(), clearObjects: () => renderer.clearObjects(), setWorks, setDetails: open => info.setDetails(open), restoreList, showReading: () => reading.show(), readRole: () => { void choices.readUsual(); }, updateEventCard: () => heading.updateEventCard(), drawHead: () => heading.drawHead(), paintJump: () => heading.paintJump(), isSpacious: () => layout.spacious(), isSideOpen: () => layout.sideOpen(), setSide: open => layout.setSide(open), setDrawer: open => { display.drawerOpen = open; }, isMax: () => Boolean(display.presentation?.on) });
  renderer.render(); layout.paintLayout(); observers.repaintMaterials(); if (!panel.hidden) void choices.readUsual();
  const requested = requestedWork();
  queueMicrotask(() => {
    const initial = session.curId, project = session.project?.id, place = tray.materialRevision;
    void listing.loadWorks().then(() => {
      drafts.worksArrived(); if (lifetime.signal.aborted || project !== session.project?.id) return;
      const restored = editorState.draftRestoredMount && editorState.draftRestoredMount === editorState.mountedEditor;
      if (requested && place === tray.materialRevision && initial === session.curId && (!input.value || restored) && !session.curEvent) {
        setPanel(true); if (listing.problem()) { setWorks(true, false); return; }
        if (!session.works.some(work => work.work_id === requested.id)) { void switchTo(null); showError(new Error(readText("workbench.assistant-stream.closed"))); return; }
        if (requested.alongside) layout.pairWithPage(true);
        composer.askAssistant();
        const { id, round } = requested, show = () => { if (round && session.curId === id) reading.at(round); };
        return (initial !== id ? switchTo(id) : reload().then(poll)).then(show);
      }
      if (session.curId) return reload().then(poll);
    }).finally(() => { effects.start(); });
  });
  return {
    targeting, display, session, materials, choices, catalog, composer, heading, info, attention, subtasks,
    starters, listing, poll, setPanel, setWorks, restoreList, switchTo, showWork, paintAim,
    dispose: () => { if (lifetime.signal.aborted) return; lifetime.abort(); subtasks.disposeSubtask(); choices.disposeChoosers(); workItem.disposeWorkItemPill(); document.removeEventListener("molis-work:attention", heading.placedMoved); follower.dispose(); conversation.dispose(); kit.retries.stop(); worksStream?.close(); observers.stop(); composer.destroyComposer(); },
  };
}

/** The three entry points supply their own route and capabilities. Every mount owns its state. */
export function createAssistant(host: Host) {
  const readText = host.translate, nodes = queryIslandNodes();
  if (!nodes) return null;
  const lifetime = new AbortController(), store = createIslandStore();
  const session: Session = {
    signal: lifetime.signal, project: host.project?.id ? host.project : null, works: [], view: null, curId: null,
    problem: null, eventTabs: [], curEvent: null, currentWorkItem: null, urgentWorks: new Set(), unreadWorks: new Set(), askedIn: null, unseen: false,
  };
  const scoped = (name: string) => "molis.assistant." + name + (session.project ? ":" + session.project.id : "") + (session.currentWorkItem ? ":item:" + session.currentWorkItem.id : "");
  session.curId = store.get(scoped("current"));
  const mounted = wireIslandPanels(nodes, host, session, readText, store, scoped, lifetime);
  // A task from a setup the person already accepted is ready to send. Keep their own draft if there is one.
  if (host.firstTask) void mounted.composer.offer(host.firstTask, "if-empty").then(settled => { if (settled) forgetFirstTask(); });
  const unregister = globalThis.molisWorkAccountTransition?.page(nodes.island, async () => {}, () => {
    dispose(); session.view = null; session.works = []; session.curId = null; nodes.island.replaceChildren();
  }, mounted.poll);
  const dispose = () => { unregister?.(); mounted.dispose(); };
  return {
    isOpen: () => Boolean(nodes.panel && !nodes.panel.hidden),
    fill: (text: string) => { mounted.starters.setWords(text); nodes.input.focus(); },
    ask: (text: string) => mounted.composer.say(text, {}),
    /** A matter handed over from its page: a new conversation that belongs to it, whatever is open here. */
    matter: async (words: string, itemId: string) => {
      const project = session.project?.id;
      mounted.composer.askAssistant();
      await mounted.switchTo(null);
      if (!project || session.project?.id !== project || session.signal.aborted) return false;
      mounted.setPanel(true);
      const sent = await mounted.composer.say(words, { work_item_id: itemId });
      return !!sent && sent.consumed;
    },
    openEvent: mounted.heading.openEvent,
    openWork: (id: string) => { mounted.composer.askAssistant(); void mounted.switchTo(id).then(() => mounted.setPanel(true)); },
    dialog: (open: boolean) => mounted.setPanel(open),
    parked: (subject: Subject) => { if (subject.kind === WORK_KIND) { if (session.curId === subject.id) void mounted.switchTo(null); } else mounted.heading.closeEvent(mounted.heading.eventKey(subject)); mounted.setPanel(false); },
    attention: () => mounted.attention.subjects,
    openAttention: (from: HTMLElement, only?: Subject[]) => { mounted.attention.open(from, only || []); },
    subtasks: () => {
      const sdk = session.view && session.view.work.work_id === session.curId && session.view.sdk_subtasks && session.view.sdk_subtasks.children || [];
      return [...session.works.filter((work) => work.delegated_by && !work.delegated_by.taken_back_at && !work.archived).map((work) => ({ parent: { kind: WORK_KIND, id: work.delegated_by!.work_id }, subject: { kind: WORK_KIND, id: work.work_id },
        key: JSON.stringify([work.work_id]), title: work.title, ring: ringState(work.state), step: subtaskPhaseLabel(work.pending_control ?? work.state) })),
        ...sdk.map((child) => ({ parent: { kind: WORK_KIND, id: session.curId }, key: JSON.stringify([session.curId, child.parent_run.run_id, child.subagent_id]), title: child.role_name || child.role_id, 
          ring: ringState(child.queued ? "queued" : child.state), step: subtaskPhaseLabel(child.queued ? "queued" : child.state) }))];
    },
    openSubtask: (key: string) => { try { const [work, run, child] = JSON.parse(key); if (typeof work === "string") void mounted.subtasks.openSubtask(work, run, child); } catch { /* not a key of this page */ } },
    toNow: (quiet?: boolean) => { void mounted.switchTo(null).then(() => { if (!quiet) nodes.input.focus(); }); },
    setProject: (next: Project | null) => {
      const chosen = next?.id ? next : null;
      if (chosen?.id === session.project?.id) { session.project = chosen; mounted.paintAim(); mounted.info.paintSum(); return; }
      mounted.subtasks.closeSubtask(); session.project = chosen; mounted.materials.changeMaterialProject(); session.eventTabs = [];
      mounted.targeting.nextChar = undefined; mounted.targeting.nextRemembering = undefined; mounted.targeting.nextScope = session.project ? "project" : "personal";
      mounted.choices.resetChoosers(); mounted.catalog.resetCatalog();
      mounted.setWorks(false, false); void mounted.showWork(store.get(scoped("current"))); void mounted.listing.loadWorks();
      if (nodes.panel && !nodes.panel.hidden) { mounted.restoreList(); void mounted.choices.readUsual(); }
    },
    dispose,
  };
}
