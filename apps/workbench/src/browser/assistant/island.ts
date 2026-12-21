import type { AssistantSendInput, AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { PERSONAL_SPACE_PROJECT_ID as personalSpaceId } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_WORK_STATE_TRAITS } from "@molis-ai/molis-work-contracts/services/assistant";
import { afterPress } from "../after-press.js";
import { createBrowserHandback } from "./browser-handback.js";
import { createCatalog } from "./catalog.js";
import { createChoosers } from "./choosers.js";
import { createComposer } from "./composer.js";
import { createConnection } from "./connection.js";
import { createHandoff } from "./handoff.js";
import { createConversation } from "./conversation.js";
import { createDrafts } from "./drafts.js";
import { workRoute } from "./work-stream.js";
import { followWork } from "./follow-work.js";
import { createHead } from "./head.js";
import { createInfo } from "./info.js";
import { createLayout } from "./layout.js";
import { createMaterials } from "./materials.js";
import { createNotices } from "./notices.js";
import { createPageMessages } from "./page-messages.js";
import { createPermissions } from "./permissions.js";
import { readingPlaces } from "./reading.js";
import { createReceipts, requireSendReceipt } from "./receipts.js";
import { createRecipients } from "./recipients.js";
import { createRender, problemOf, viewProblem } from "./render.js";
import { createReview } from "./review.js";
import { createSend } from "./send.js";
import { createSideKit } from "./side-kit.js";
import { createSidePath } from "./side-path.js";
import { createPresentation } from "./maximized.js";
import { conversationDirectory } from "./workspace-directory.js";
import { el, measureDock, typeableOrCap } from "./stage.js";
import { createStarters } from "./starters.js";
import { createStepRow } from "./step-row.js";
import { createStrip } from "./strip.js";
import { createSubtaskEntry, type AssistantTaskPage } from "./subtask-entry.js";
import { taskBoard } from "./task-board.js";
import { taskRecords } from "./task-records.js";
import { createSummary } from "./summary.js";
import { createThreadReply } from "./thread-reply.js";
import type {
  Host, Session, Selection, Display, Editor, Tray, Api, Project, Store, Subject, View, Round, Problem,
} from "./types.js";
import { conversationFlights } from "./flights.js";
import { createWorkItem } from "./work-item.js";
import { createWorks } from "./works.js";
import { createWorkList, requestedWork } from "./work-list.js";

/** The three entry points supply their own route and capabilities. Every mount owns its state. */
export function createAssistant(host: Host) {
  const readText = host.translate;

  const island = document.querySelector<HTMLElement>("[data-assistant-island]");
  if (!island) return null;
  const panel = island.querySelector<HTMLElement>("[data-assistant-panel]")!, compose = island.querySelector<HTMLElement>("[data-assistant-composer]");
  const input = compose?.querySelector<HTMLTextAreaElement>(".mw-composer__input"), thread = island.querySelector<HTMLElement>("[data-assistant-thread]");
  const empty = island.querySelector<HTMLElement>("[data-assistant-empty]"), eventHint = island.querySelector<HTMLElement>("[data-assistant-event-hint]");
  const workNav = island.querySelector<HTMLElement>("[data-assistant-works]"), worksToggle = island.querySelector<HTMLElement>("[data-assistant-works-toggle]")!;
  const titleEl = island.querySelector<HTMLElement>("[data-assistant-work-title]")!, stateEl = island.querySelector<HTMLElement>("[data-assistant-work-state]")!;
  const nowEl = island.querySelector<HTMLElement>("[data-assistant-now]")!, metaEl = island.querySelector<HTMLElement>("[data-assistant-meta]")!;
  const side = island.querySelector<HTMLElement>("[data-assistant-side]")!, sideToggle = island.querySelector<HTMLElement>("[data-assistant-side-toggle]")!, sideDot = island.querySelector<HTMLElement>("[data-assistant-side-dot]")!;
  const blocks = Object.fromEntries([...island.querySelectorAll<HTMLElement>("[data-assistant-block]")].map((node) => [node.dataset.assistantBlock, node]));
  const newButton = island.querySelector<HTMLElement>("[data-assistant-new]");
  if (!compose || !input || !thread) return null;
  const lifetime = new AbortController();
  const session: Session = {
    signal: lifetime.signal,
    project: host.project?.id ? host.project : null, works: [], view: null, curId: null, problem: null,
    eventTabs: [], curEvent: null, currentWorkItem: null, urgentWorks: new Set(), unreadWorks: new Set(), askedIn: null, unseen: false,
  };
  const targeting: Selection = { nextScope: session.project ? "project" : "personal", nextExec: "assistant", nextMode: "", talkDraft: "" };
  const display: Display = { drawerOpen: false, discussionMode: false, discussionThreadId: "" };
  const editorState: Editor = { boundPage: null, declined: null, mountedEditor: null, draftRestoredMount: null, itemScopeDismissed: false, handedOver: false, sending: 0 };
  const tray: Tray = { files: [], sel: null, background: null, materialRevision: 0, joined: new Set(), removed: new Set(), delegatedMaterials: new WeakSet() };
  const keyless = window.matchMedia ? window.matchMedia("(hover: none), (max-width: 600px)") : null;

  const STATE_LABELS: Record<string, string> = { idle: "workbench.assistant-island.not-started", running: "workbench.assistant-island.progress", "waiting-input": "workbench.assistant-island.needs-answer", "waiting-review": "workbench.assistant-island.needs-approval", paused: "workbench.assistant-island.paused",
    pausing: "workbench.assistant-island.pausing", stopping: "workbench.assistant-island.stopping",
    // Only this turn ended. Tasks can still be running or waiting for a decision.
    completed: "workbench.subtask-conversation.phase.completed", failed: "workbench.assistant-island.not-finished", stopped: "workbench.assistant-island.stopped", "needs-check": "workbench.assistant-island.needs-checking",
    queued: "workbench.assistant-line.state-queued", unreadable: "workbench.assistant-island.unreadable" };
  const store: Store = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* per-viewer convenience only */ } },
  };
  // What this viewer has in front of them is remembered per project (proactive-assistant §12.1) and per work item (MLN-16).
  const scoped = (name: string) => "molis.assistant." + name + (session.project ? ":" + session.project.id : "") + (session.currentWorkItem ? ":item:" + session.currentWorkItem.id : "");
  session.curId = store.get(scoped("current"));

  const inPartition = (id: string, path: string) => workRoute(id, session, host.route, path);
  const workAddress = (path: string, body?: unknown) => {
    const full = "/api/assistant" + path;
    const id = path.startsWith("/works/") ? decodeURIComponent(path.slice("/works/".length).split(/[/?]/, 1)[0]!)
      : path === "/send" ? (body as { work_id?: string })?.work_id : undefined;
    if (!id) return host.route(full);
    const work = session.view?.work.work_id === id ? session.view.work : session.works.find(item => item.work_id === id);
    return work ? inPartition(work.scope.project_id, full) : host.route(full);
  };
  const request: Api = (path,method,body,route=workAddress(path, body),signal)=>molisWorkRequest(route,{method:method||"GET", signal,
    ...(path==="/attachments" && body instanceof File ? { file:body, headers:{"x-molis-work-filename":encodeURIComponent(body.name)} } : { body }),
    fallback:readText("workbench.assistant-island.assistant-could-not-finish-right-now")});
  // The stream orders personal work. A plugin's view can also come from a read
  // already on its way when an action returned a newer view at the same revision.
  let count = 0, shownAt = 0;
  const asOf = new WeakMap<object, number>();
  const api: Api = async <T>(...[path, method, body, route, signal]: Parameters<Api>) => {
    const sent = !method || method === "GET" ? ++count : 0;
    const result = await request<T>(path, method, body, route, signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal);
    if (result && typeof result === "object") asOf.set(result, sent || ++count);
    if (path === "/send") requireSendReceipt(result, readText, (body as AssistantSendInput).submission_id);
    return result;
  };
  const receipts = createReceipts({
    readText,
    shared: host.receipts, api,
    work: () => session.curId,
    reload: force => { void (force ? refresh() : reload()); },
    check: (id, key): Promise<"sent" | "not-sent" | "unknown"> => sender.checkCorrection(id, key),
  });
  const confirmMemoryRemoval = (title: string, body: string, confirmLabel: string) => globalThis.molisWorkPageConfirm({ title, body, confirmLabel, tone: "danger" });
  const stateLabel = (state: string) => STATE_LABELS[state] ? readText(STATE_LABELS[state]) : state || ""; const ringState = (state: string) => ({ "waiting-input": "answer", "waiting-review": "approval", "needs-check": "verify", unreadable: "unavailable", completed: "round-ended" } as Record<string, string>)[state] || state;
  const workLabel = (work: AssistantWork) => stateLabel(work.pending_control ?? work.state);
  const SUB_RING: Record<string, string> = { completed: "round-ended", "reconcile-required": "verify", cancelled: "stopped", "awaiting-input": "answer", "awaiting-review": "approval", compacting: "running", pausing: "paused" }; // a sub-agent's states the ring has no name for, as the ring's (one that waits for the person, in amber)
  const scopeLabel = (scope: AssistantWork["scope"], title?: string) => !scope ? "" : scope.project_id === personalSpaceId ? readText("workbench.assistant-island.personal")
    : title || (session.project && scope.project_id === session.project.id ? (session.project.title || readText("workbench.assistant-island.project")) : readText("workbench.assistant-island.another-project"));
  const getWork = () => session.view?.work.work_id === session.curId ? session.view.work
    : session.works.find((work) => work.work_id === session.curId) ?? null;

  const isLive = (state: string) => state === "queued" || state === "running" || state === "waiting-input" || state === "waiting-review" || state === "paused";
  let seeWorksAgain: (() => void) | undefined;
  const setPanel = (open: boolean) => { if (!open) { records.reset(); reading.remember(); display.presentation?.set(false); if (display.discussionMode) globalThis.molisWorkDiscussion?.leaveBottom?.(); } if (panel && panel.hidden === open) { panel.hidden = !open; if (open) { if (display.discussionMode) void globalThis.molisWorkDiscussion?.openInBottom?.(display.discussionThreadId); else { notifications.seeOpenWork(); seeWorksAgain?.(); } } } };
  /* ─── Where the next Send goes: the composer's receiver tag, its controls and the placeholder ─── */
  const paintAim = (sync = true) => {
    if (display.discussionMode) { input.readOnly = false; input.placeholder = readText("workbench.discussion.write-placeholder"); if (sync) composer.syncComposer(); return; }
    const work = getWork();
    if (island.dataset.receiver === "page") { if (sync) composer.syncComposer(); return; }
    input.readOnly = !!work?.reply_target;
    const hint = !work && targeting.nextExec === "assistant" && host.placeholder ? host.placeholder(session.project) : "";
    input.placeholder = work?.reply_target ? readText("workbench.assistant-island.return-original-comment-continue") : session.curEvent ? info.eventPlaceholder() : !work && targeting.nextExec !== "assistant" && choices.executorOffer(targeting.nextExec) ? readText("workbench.assistant-island.ask-name-do-something", { name: choices.executorOffer(targeting.nextExec)!.title })
      : hint || readText(keyless?.matches ? "workbench.assistant-island.say-touch" : "workbench.assistant-island.say");
    if (sync) composer.syncComposer();
  };

  keyless?.addEventListener?.("change", () => paintAim(), { signal: lifetime.signal });
  const remember = () => store.set(scoped("current"), session.curId);

  // Events opened here, and the one the conversation is about (specs/work-line §4.4; see head.ts).
  const WORK_KIND = "assistant_work", MAX_EVENTS = 6;
  // Words not yet sent with no work in front are kept per place: the event, or a new work (WLN-13).
  const newDraftKey = () => scoped(session.curEvent ? "event-draft:" + session.curEvent : targeting.talkDraft ? "talk-draft:" + targeting.talkDraft : "new-draft");

  // No work in front is a new conversation: the next Send starts one (there is no main conversation to fall back to).
  const switchTo = async (id: string | null) => { const to = id || null; if (to !== session.curId || session.curEvent) await showWork(to); else if (!id) heading.drawHead(); };
  // `about`: the event the conversation is about. A work that is the conversation about an opened event is shown as that event's.
  const showWork = async (id: string | null, about: string | null = null) => {
    if (id && !about) about = session.eventTabs.find((one) => heading.aboutEvent(one.subject)?.work_id === id)?.key || null;
    recipients.closeSendTo(false); choices.closeRolePicker(); renderer.resetPages(); records.reset(); reading.leave(); conversation.reset();
    session.curEvent = about; session.curId = id; remember(); session.problem = null; transientProblem = null; session.view = null; targeting.pendingChar = undefined;
    follower.stop();
    if (!layout.spacious()) display.drawerOpen = false;
    thread.querySelectorAll<HTMLElement>(":scope > [data-round], :scope > [data-withdrawn], :scope > .assistant-problem").forEach((node) => node.remove());
    thread.querySelectorAll<HTMLElement>(":scope > [data-review]").forEach(conversation.removeReview);
    renderer.render(); layout.paintLayout();
    if (id) { notifications.seeOpenWork(); await reload(); poll(); }
  };

  /* ─── The side pane: what this work is, how it got here, what it used and what it made ─ */
  const usageBox = island.querySelector<HTMLElement>("[data-assistant-usage]");
  const WAITING = new Set(Object.entries(ASSISTANT_WORK_STATE_TRAITS).flatMap(([state, traits]) => traits.waits_on_person ? [state] : []));
  const when = (iso: string) => { const at = new Date(iso); return Number.isFinite(at.getTime()) ? readText("common.generated.formatted", { value: { kind: "date", at: at.toISOString(), style: "datetime" } }) : ""; };
  let transientProblem: { work: string; rounds: number; problem: Problem } | null = null;
  const showError = (next: unknown) => { if (lifetime.signal.aborted) return; transientProblem = null; session.problem = problemOf(next); renderer.render(); };
  const adoptView = (workId: string, next: View, surfaceProblem = false) => {
    if (session.curId !== workId || lifetime.signal.aborted || next.work.work_id !== workId) return false;
    // A command's HTTP response can arrive after a later stream frame, even
    // at the same work revision. Only the stream orders those projections.
    if (follower.streaming()) {
      // Transient HTTP-only failure reasons (such as afterParkedAnswer) are not
      // persisted in the stream snapshot; surface them while the parked answer waits.
      if (surfaceProblem && next.problem && (!session.view || (
        session.view.work.work_id === workId
        && session.view.work.revision <= next.work.revision
        && session.view.rounds.length <= next.rounds.length
        && (session.view.problem || session.view.rounds.at(-1)?.awaiting_input.some(question => question.parked))
      ))) {
        const problem = viewProblem(next.problem);
        transientProblem = { work: workId, rounds: next.rounds.length, problem };
        session.problem = problem;
        renderer.render();
      }
      return true;
    }
    if (session.view?.work.work_id === workId && session.view.work.revision > next.work.revision) return false;
    const at = asOf.get(next) ?? ++count;
    if (at < shownAt) return false;
    shownAt = at;
    session.view = next;
    snapshot(); follower.sync();
    return true;
  };
  const showWorkError = (workId: string, next: unknown) => { if (session.curId === workId) showError(next); };
  /* A change the Assistant made is announced once, so the surface that owns that data can show it (and not overwrite it). */
  let announced = new Map<string, Set<string>>();
  let announcing = false;
  const flights = conversationFlights({ thread, open: () => Boolean(panel && !panel.hidden) });
  const announceEffects = (work: AssistantWork, rounds: Round[]) => {
    const visible = new Map<string, Set<string>>();
    for (const round of rounds) {
      const previous = announced.get(round.run_id);
      const done = new Set<string>();
      visible.set(round.run_id, done);
      // Old pages and first views are history. A new run can also finish before its first frame arrives.
      const live = previous || (session.justSent?.work === work.work_id && session.justSent.run === round.run_id);
      round.activity.forEach((item, index) => {
        if ((item.verb !== "change" && item.verb !== "read") || item.state !== "completed" || !item.capability_id) return;
        const key = (item.sequence ?? index) + ":" + item.call_id;
        done.add(key);
        if (!announcing || !live || previous?.has(key)) return;
        if (item.verb === "change") window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: work.work_id, capability_id: item.capability_id } }));
        flights.step(round.run_id, item);
      });
    }
    announced = visible;
    flights.tasks(work.work_id, session.view?.delegated ?? [], announcing);
  };

  /* 上下文, 工作环境, 连接与工具 are drawn in assistant-side-context.ts: what the next Send carries and what rounds used; where the work runs and what it can call. */
  const SUBTASK_PHASE: Record<string, string> = {
    "awaiting-input": "workbench.subtask-conversation.phase.awaiting-input",
    "awaiting-review": "workbench.subtask-conversation.phase.awaiting-review",
    cancelled: "workbench.subtask-conversation.phase.stopped",
    compacting: "workbench.subtask-conversation.phase.compacting",
    completed: "workbench.subtask-conversation.phase.completed",
    failed: "workbench.subtask-conversation.phase.failed",
    paused: "workbench.subtask-conversation.phase.paused",
    pausing: "workbench.subtask-conversation.phase.pausing",
    "reconcile-required": "workbench.subtask-conversation.phase.reconcile-required",
    running: "workbench.subtask-conversation.phase.running",
    starting: "workbench.subtask-conversation.phase.starting",
    stopped: "workbench.subtask-conversation.phase.stopped",
  };
  const subtaskPhaseLabel = (state: string) => globalThis.t.text(SUBTASK_PHASE[state]);

  /* ─── Keeping up with a running work ───────────────────────────────────── */
  const offline = el("div", "assistant-muted");
  offline.setAttribute("role", "status");
  offline.append(document.createTextNode(readText("workbench.assistant-stream.offline")));
  const retry = el("button", "mw-btn mw-btn--ghost mw-btn--sm", readText("workbench.assistant-stream.refresh"));
  retry.type = "button";
  retry.onclick = () => follower.refresh();
  offline.append(retry);
  const release = (id: string) => {
    drafts.draftAdapters.delete(id);
    conversation.forgetQuestions(id);
    sender.release(id);
    // The related strip may still hold this work or an in-flight read of it.
    materials.forgetRelated();
    if (!lifetime.signal.aborted) repaintMaterials();
  };
  let handingOff: string | null = null, deferredRemoval: string | null = null;
  const removeNow = (id: string) => {
    if (id !== session.curId || lifetime.signal.aborted) return;
    session.works = session.works.filter(work => work.work_id !== id);
    void showWork(null);
    release(id);
    showError(new Error(readText("workbench.assistant-stream.closed")));
  };
  const removed = (id: string) => {
    if (id !== session.curId || lifetime.signal.aborted) return;
    if (handingOff === id) { deferredRemoval = id; return; }
    removeNow(id);
  };
  const handoffFlight = {
    begin(source: string) { handingOff = source; deferredRemoval = null; },
    end(source: string, succeeded: boolean) {
      if (handingOff !== source) return false;
      handingOff = null;
      if (deferredRemoval !== source) return false;
      deferredRemoval = null;
      if (succeeded || source !== session.curId) {
        session.works = session.works.filter(work => work.work_id !== source);
        release(source);
        return false;
      }
      removeNow(source);
      return true;
    },
  };
  const snapshot = (reopened = false) => {
    if (transientProblem && (
      session.problem !== transientProblem.problem
      || !session.view
      || session.view.work.work_id !== transientProblem.work
      || (!session.view.problem && !session.view.rounds.at(-1)?.awaiting_input.some(question => question.parked))
      || session.view.rounds.length > transientProblem.rounds
    )) {
      if (session.problem === transientProblem.problem) session.problem = null;
      transientProblem = null;
    }
    if (reopened) { reading.reopen(); renderer.resetPages(); }
    void choices.ensureExecutors(); renderer.render(); records.render(); board.draw();
  };
  const follower = followWork({
    route: host.route, session, get: getWork, live: isLive, failed: showError, api, adoptView, snapshot,
    changed: (...args) => renderer.renderLive(...args),
    board: state => {
      session.board = state;
      if (!state) records.reset();
      layout.paintLayout(); records.render(); board.draw();
      const work = session.view?.work;
      if (state && work) { pathPanel.renderAttention(work); pathPanel.renderPath(work); info.paintSideDot(work); }
    },
    subtasks() {
      const view = session.view;
      if (!view || view.work.work_id !== session.curId) return;
      for (const round of view.rounds) {
        if (round.activity.some(item => item.child_run)) conversation.renderRound(view.work, round);
      }
      records.render(); board.draw(); pathPanel.renderPath(view.work); info.paintSum(); info.paintSideDot(view.work);
    },
    offline(lost) { if (lost) thread.append(offline); else offline.remove(); },
    removed,
  });
  const { reload, refresh, sync: poll } = follower;
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) { if (!follower.streaming()) void reload(); void listing.loadWorks(); }
  }, { signal: lifetime.signal });
  window.addEventListener("focus", () => {
    if (!document.hidden && session.curId && !follower.streaming()) void reload();
  }, { signal: lifetime.signal });
  // The works change in the Assistant's store, which says so on the shell's one event stream (an attention frame of no one project);
  // the list is read again then, while the panel shows, or once when it opens next. Nothing is polled.
  let worksStale = false, worksLost = false;
  const worksChanged = () => { if (!document.hidden && panel && !panel.hidden) listing.loadWorks(true); else worksStale = true; };
  const worksStream = globalThis.molisWorkSubscribeShellEvents?.({
    frame: (frame) => { if (frame.kind === "reset" || (frame.kind === "attention" && frame.partition_id === null)) worksChanged(); },
    status: (state) => { if (state === "lost") worksLost = true; else if (state === "open" && worksLost) { worksLost = false; worksChanged(); } },
  });
  seeWorksAgain = () => { if (worksStale) { worksStale = false; listing.loadWorks(); } };

  const nextRow = island.querySelector<HTMLElement>("[data-assistant-next-row]");
  // Callbacks between controllers defer calls until the corresponding view has mounted.
  const choices = createChoosers({
    host, adoptView, showWorkError, showError, readText, island, targeting, getWork, api,
    paintSum: (...args) => info.paintSum(...args), paintAim, session,
  });
  const handback = createBrowserHandback({
    paintSum: (...args) => info.paintSum(...args), session, api, host, getWork, reload, poll,
  });
  const permissions = createPermissions({ readText, reload: refresh, getWork, session, choices, island });
  const layout = createLayout({
    changed() {
      board.draw();
      if (!panel.hidden) restoreList();
    },
    signal: lifetime.signal,
    paintStrip: (...args) => stripPanel.paintStrip(...args),
    syncComposer: (...args) => composer.syncComposer(...args), side, sideToggle, display, island, panel,
  });
  const connection = createConnection({ api, thread, session });
  const kit = createSideKit({ island, host, showObject: (...args) => conversation.showObject(...args), store, session });
  const reviews = createReview({ kit, bindReviewCode: (...args) => conversation.bindReviewCode(...args) });
  const conversation = createConversation({
    paintJump(state) { reading.align(state); heading.paintJump(); },
    reaskQuestion: (...args) => sender.reaskQuestion(...args), showError, reviews, adoptView, poll,
    render: (...args) => renderer.render(...args), reload, input, showWorkError, connection, api, readText,
    redoWithSkills: (...args) => sender.redoWithSkills(...args), when, getWork, host, receipts, thread, kit,
    session,
  });
  const reading = readingPlaces(thread, panel, session, scoped, conversation.scrollOwner, lifetime.signal, (): Promise<void> => renderer.earlierPage());
  const page: AssistantTaskPage = {
    root: el("section", "assistant-task-record"), input: el("div", "assistant-task-input"),
    back: () => records.back(), close: () => records.close(), activityLine: kit.activityLine,
    openSession(open, title, project) {
      if (host.openBeside && session.project?.id === project) {
        if (display.presentation?.on || !layout.spacious()) setPanel(false);
        host.openBeside(open.surface, open.id, title);
      } else conversation.openOnItsPage(open, title, project);
    },
  };
  page.root.hidden = true;
  thread.after(page.root); compose.after(page.input);
  const children = createSubtaskEntry({ readText, side, reviews, permissions, island, host, showError, page,
    base() { const work = getWork(); return work ? inPartition(work.scope.project_id, "/api/assistant") : host.route("/api/assistant"); } });
  const stripPanel = createStrip({
    handback, kit, readText, when, conversation, thread, island, getWork, display, session, isLive, panel, layout,
    WAITING, workLabel, ringState,
  });
  const records = taskRecords({
    island, panel, thread, say: readText, signal: lifetime.signal, session, host, workKind: WORK_KIND, subtasks: children, jump: stripPanel.jumpTo,
    release: reading.read, earlier: () => renderer.earlierPage(), paint: () => board.draw(),
    show() { setPanel(true); if (!layout.spacious()) { display.drawerOpen = false; layout.paintLayout(); } },
  });
  const board = taskBoard({ island, panel, thread, side, host, session, layout, records, say: readText, retry: follower.refresh, signal: lifetime.signal });
  const subtasks = { ...children, openSubtask: records.openChild };
  const pathPanel = createSidePath({
    readText, blocks, switchTo, thread, nextRow, ringState, stateLabel, poll, subtasks, subtaskPhaseLabel,
    reload: refresh, session, api, adoptView, host, kit, WAITING, stripPanel,
  });
  const results = createSummary({
    pickable: (...args) => materials.pickable(...args), api, adoptView, confirmMemoryRemoval, host, reload: refresh,
    session, setPanel, kit, blocks, readText,
  });
  const info = createInfo({
    eventOf: (...args) => heading.eventOf(...args), host,
    stripPending: (...args) => composer.stripPending(...args), layout, setPanel, getWork, titleEl,
    permissions, workLabel, ringState, stateEl, nowEl, island, stripPanel, scopeLabel, isLive, api, adoptView,
    input, showWorkError,
    executorSession: (...args) => materials.executorSession(...args), kit, readText, targeting, choices, paintAim,
    metaEl, WAITING, session, sideDot,
  });
  const heading = createHead({
    WAITING, ringState, display, side, conversation,
    startersFor: (...args) => starters.startersFor(...args),
    useStarter: (...args) => starters.useStarter(...args), workLabel, readText,
    leaveDiscussion: (...args) => composer.leaveDiscussion(...args),
    askAssistant: (...args) => composer.askAssistant(...args), setPanel, MAX_EVENTS, showWork, island, choices,
    targeting, switchTo, paintAim, info, input, thread, host,
    render: (...args) => renderer.render(...args), session, WORK_KIND, reload,
  });
  const select = (id: string | null) => {
    display.presentation?.closeDrawer();
    composer.leaveDiscussion(); composer.askAssistant(); void switchTo(id); typeableOrCap(input, session.signal);
  };
  const directory = conversationDirectory({
    session, api, host, store, scoped, glyph: kit.glyph, say: readText, mark: heading.markOf, select,
    describe: work => workLabel(work) + " · " + scopeLabel(work.scope, work.scope_title),
    start() { display.presentation?.closeDrawer(); heading.startNew(); typeableOrCap(input, session.signal); },
    problem: () => listing.problem(), refresh: () => listing.loadWorks(true),
    draft: id => composer.hasPending(id),
    archive: id => composer.hasPending(id) ? drafts.retainForRestore(id) : undefined,
    restored: id => drafts.restore(id),
  });
  const { paintList: paintFloating, setWorks, restore: restoreList } = createWorkList({
    directory: () => display.presentation?.on ? display.presentation : undefined,
    nav: workNav!, toggle: worksToggle, island, field: input, session, store, scoped, heading, workLabel, scopeLabel, ringState, readText,
    spacious: layout.canRestoreList, problem: () => listing.problem(), refresh: () => listing.loadWorks(),
    select: id => { composer.askAssistant(); void switchTo(id); typeableOrCap(input, session.signal); },
  });
  const paintList = () => { paintFloating(); directory.paint(); };
  const renderer = createRender({
    handoff: createHandoff(api, readText, side, panel, switchTo, reload, showError, lifetime.signal, handoffFlight),
    panel, host, island, pathPanel,
    surroundings: { paint: work => materials.surroundings.paint(work) },
    sideContext: { paint: () => materials.sideContext.paint() }, results,
    usagePane: { paint: work => materials.usagePane.paint(work) }, announceEffects, empty, showError, eventHint,
    receipts, kit, api, adoptView, showWorkError, readText, setPanel, paintAim, paintList, info, conversation,
    thread, session, heading, reading,
  });
  const listing = createWorks({
    api, host, island, input, remember, session, reload, poll, paintList, paintAim, info, heading, removed, release, streaming: follower.streaming,
  });
  const notifications = createNotices({
    conversation, switchTo, setPanel, heading, paintList, panel, api, host, island, session, renderer,
  });
  // The rows above the input come and go on their own, and the conversation stands on them: not while something in it is pressed.
  const settled = afterPress(target => island.contains(target), lifetime.signal);
  const materials = createMaterials({
    getWork, isLive, choices,
    externalMentions: (...args) => composer.externalMentions(...args),
    addFiles: (...args) => composer.addFiles(...args),
    pickFile: (...args) => composer.pickFile(...args), conversation,
    stripPending: (...args) => composer.stripPending(...args), api, blocks, kit, usageBox, panel, input,
    openRelated: id => { composer.askAssistant(); void switchTo(id); setPanel(true); },
    heading, island, readText, session, settled, tray,
  });
  const starters = createStarters({ signal: lifetime.signal, readText, tray, heading, materials, input });
  const catalog = createCatalog({ choices, compose, tray, materials, starters, input, session, readText });
  const drafts = createDrafts({
    // Leaving the page flushes captured edits to their original routes. A view's
    // abort must not cancel those writes. Account transitions await the same saves.
    newDraftKey, store, host, api: request, session, workAddress,
    getDraft: (...args) => composer.getDraft(...args), input,
  });
  const sender = createSend({
    inPartition, drafts, paintList, showError, readText, getWork, choices, materials, targeting, heading, scoped,
    tray, host, editorState, remember, setPanel, conversation, store, api, session, reload, streaming: follower.streaming, renderer, poll,
  });
  const composer = createComposer({
    api, permissions,
    refreshDiscussion: () => recipients.refreshDiscussion(), switchTo, scopeLabel, info, targeting, choices,
    openSendTo: (...args) => recipients.openSendTo(...args), newDraftKey, heading, paintAim, drafts, catalog,
    control,
    closeSendTo: (...args) => recipients.closeSendTo(...args), isLive,
    paintItemPill: (...args) => workItem.paintItemPill(...args), sender, starters,
    showError, host, readText, getWork, reload, poll, session, editorState, compose, workNav, setWorks,
    worksToggle, materials, notifications, layout, sideToggle, panel, display, island, setPanel, input,
  });
  const workItem = createWorkItem({
    display, readText, compose, choices, targeting, store, scoped, showWork, session, editorState, heading, input,
  });
  const recipients = createRecipients({
    island, compose, host, choices, WORK_KIND, heading, switchTo, setPanel, editorState, display, session,
    readText, composer, materials, input,
  });
  const threadReply = createThreadReply({ api, listing, switchTo, setPanel, showError });
  const messages = createPageMessages({
    threadReply, display, editorState, getWork, choices, readText, host, targeting, paintAim, composer, listing,
    switchTo, heading, setPanel, info, input, tray, materials, reload, refresh, poll, api, session, adoptView, showWorkError,
  });
  display.stepRow = nextRow && createStepRow({ row: nextRow, settled, thread, readText, el, drawn: conversation.drawn, jumpTo: stripPanel.jumpTo, bindText: conversation.bindText, setReviewWord: reviews.setReviewWord, view: () => (session.view?.work.work_id === session.curId ? session.view : null), open: () => Boolean(panel && !panel.hidden),
    // A page's words and materials go in the input, in the work it named; nothing is sent.
    reply: (message) => threadReply.replyToThread(message), take: message => messages.take(message, starters.setWords),
    other: (id) => {
      const object = session.view!.objects.find((one) => "open:" + one.subject.kind + ":" + one.subject.id === id), last = session.view!.rounds[session.view!.rounds.length - 1];
      if (object) conversation.showObject(object);
      else if (id === "check") stripPanel.jumpTo(".assistant-problem");
      else if (id.startsWith("work:")) switchTo(id.slice(5));
      else if (id === "retry" && last) {
        // Words and objects belong to the same round. Never put one half on a different draft.
        if (editorState.sending || composer.checkingReceipt()) host.showToast?.(readText("workbench.assistant-send.pending-request"));
        else if (input.value || composer.hasMaterials()) host.showToast?.(readText("workbench.assistant-send.keep-draft"));
        else {
          starters.setWords(last.text);
          messages.bringRound(last);
        }
        input.focus({ preventScroll: true });
      }
    } });
  display.presentation = createPresentation({
    island, panel, signal: lifetime.signal, layout, reading, directory, glyph: kit.glyph, say: readText,
    refresh: () => { void listing.loadWorks(); }, placeReferences: materials.sideContext.placeReferences,
  });
  /* ─── Head controls ────────────────────────────────────────────────────── */
  island.querySelector<HTMLElement>("[data-assistant-panel-close]")?.addEventListener("click", () => setPanel(false));
  island.querySelector<HTMLElement>("[data-assistant-memory]")?.addEventListener("click", (event) => {
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) setPanel(false);
  });
  /** Pause, resume or stop the work in front: the summary's and the strip's buttons, and the composer's stop. */
  async function control(kind: string, extra?: object) {
    const id = session.curId;
    if (!id) return;
    try { const next = await api("/works/" + encodeURIComponent(id) + "/control", "POST", { kind, ...extra }); adoptView(id, next); }
    catch (error) { showWorkError(id, error); }
    finally { if (session.curId === id) poll(); }
  }
  island.querySelectorAll<HTMLButtonElement>("[data-assistant-control]").forEach((btnEl) => btnEl.addEventListener("click", async () => {
    btnEl.disabled = true;
    await control(btnEl.dataset.assistantControl!, btnEl.hasAttribute("data-keep-connections") ? { keep_connections: true } : {});
    btnEl.disabled = false;
  }));
  newButton?.addEventListener("click", () => { heading.startNew(); input.focus(); });
  const watchers: (ResizeObserver | MutationObserver)[] = [];
  // The bar grows with the composer: what sits above it (the panel, the side panel, popovers, toasts) reads the bar's real height
  // from --dock-h, written here; while the bar is hidden the sheets' rest height stands.
  const bar = island.closest<HTMLElement>(".workbench-bar");
  if (bar && "ResizeObserver" in window) {
    const titlebar = bar.closest<HTMLElement>(".immersive-workspace")?.querySelector<HTMLElement>(".immersive-titlebar");
    const watcher = new ResizeObserver(() => measureDock(bar, titlebar));
    watcher.observe(bar);
    watcher.observe(island);
    if (titlebar) watcher.observe(titlebar);
    watchers.push(watcher);
  }
  // A finished work is where the next message goes only while it is fresh: once it has rested a while (and its panel is
  // closed, the input empty) a message starts a new work. It stays in the list, and its notices still open it.
  // Owner decision 2026-09-30, specs/archive/system-assistant/implementation.md (the continuation window).
  const RESTING_MS = 15 * 60 * 1000;
  const restIfStale = () => {
    const work = getWork();
    if (!work || isLive(work.state) || !panel.hidden || input.value || editorState.sending || composer.checkingReceipt() || composer.hasMaterials()) return;
    const at = Date.parse(work.updated_at || "");
    if (Number.isFinite(at) && Date.now() - at > RESTING_MS) void switchTo(null);
  };
  // Opening the panel shows the conversation first; a narrow panel's drawer waits to be asked for.
  if (panel && "MutationObserver" in window) {
    const observer = new MutationObserver(() => {
    if (!panel.hidden && !layout.spacious()) display.drawerOpen = false;
    layout.paintLayout(); board.draw(); materials.paintMats();
    if (panel.hidden) { renderer.clearObjects(); setWorks(false, false); info.setDetails(false); restIfStale(); }
    else { if (workNav?.hidden) restoreList(); reading.show(); void choices.ensureExecutors(); renderer.updateObjects(); heading.updateEventCard(); heading.drawHead(); heading.paintJump(); }
    });
    observer.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
    watchers.push(observer);
    const column = new MutationObserver(() => {
      if (display.presentation?.on && side.dataset.info !== "info" && !layout.sideOpen()) layout.setSide(true);
      board.draw();
    });
    column.observe(side, { attributes: true, attributeFilter: ["data-info"] });
    watchers.push(column);
  }
  // The pill names what the page on show would bring, so it follows the page: another object, another surface.
  let materialsFrame = 0;
  const repaintMaterials = () => { if (!materialsFrame) materialsFrame = requestAnimationFrame(() => { materialsFrame = 0; materials.paintMats(); }); };
  document.addEventListener("molis-work:place-changed", repaintMaterials, { signal: lifetime.signal });
  if ("MutationObserver" in window) {
    const targets = [document.querySelector<HTMLElement>("[data-tab-panes]"), document.getElementById("side-panel"), document.querySelector<HTMLElement>(".chooser")].filter(target => target !== null);
    for (const target of targets) {
      const watcher = new MutationObserver((records) => { if (records.some((record) => !island.contains(record.target))) repaintMaterials(); });
      watcher.observe(target, { subtree: true, attributes: true, attributeFilter: ["data-assistant-context", "hidden"] });
      watchers.push(watcher);
    }
  }

  renderer.render(); layout.paintLayout(); repaintMaterials();
  // A work's own draft is known once the list arrives (the composer puts it back only into an empty box).
  // Changes already done before this page loaded are not news; only ones completing from now on are announced.
  void choices.ensureExecutors();
  // A link cannot interrupt typing or a later navigation while the first list is pending.
  const requested = requestedWork();
  queueMicrotask(() => {
    const initial = session.curId, project = session.project?.id, place = tray.materialRevision;
    void listing.loadWorks().then(() => {
      drafts.worksArrived();
      if (lifetime.signal.aborted || project !== session.project?.id) return;
      const restored = editorState.draftRestoredMount && editorState.draftRestoredMount === editorState.mountedEditor;
      if (requested && place === tray.materialRevision && initial === session.curId && (!input.value || restored) && !session.curEvent) {
        setPanel(true);
        if (listing.problem()) { setWorks(true, false); return; }
        if (!session.works.some(work => work.work_id === requested)) {
          void switchTo(null);
          showError(new Error(readText("workbench.assistant-stream.closed")));
          return;
        }
        composer.askAssistant();
        if (initial !== requested) return switchTo(requested);
      }
      // The saved draft may still be on its way into the editor.
      if (!getWork()?.draft) restIfStale();
      if (session.curId) return reload().then(poll);
    }).finally(() => { announcing = true; });
  });

  const dispose = () => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    unregister?.();
    subtasks.disposeSubtask(); choices.disposeChoosers(); workItem.disposeWorkItemPill();
    document.removeEventListener("molis-work:attention", heading.placedMoved);
    follower.dispose(); conversation.dispose(); kit.retries.stop(); worksStream?.close();
    cancelAnimationFrame(materialsFrame);
    watchers.forEach(watcher => watcher.disconnect());
    composer.destroyComposer();
  };
  // The document has already handed draft writes to the account transition.
  // Nothing mounted by the previous account may outlive its invalidation.
  const unregister = globalThis.molisWorkAccountTransition?.page(island, async () => {}, () => {
    dispose();
    session.view = null; session.works = []; session.curId = null;
    island.replaceChildren();
  }, poll);
  return { isOpen: () => Boolean(panel && !panel.hidden),
    /** Words for the input, as if typed (the project list's prompts); nothing is sent. */
    fill: (text: string) => { starters.setWords(text); input.focus(); },
    /** Search's 问助理: the words go now, to where the next Send goes. */
    ask: (text: string) => composer.say(text, {}),
    /** A press on an event: the conversation about it, opened and in front (specs/work-line §4.4). */
    openEvent: heading.openEvent,
    /** The conversation put away or brought back as it was: the requirement column takes its place while open. */
    dialog: (open: boolean) => setPanel(open),
    /** What is known about this event went to the side panel: the conversation goes back to now and closes (WLN-14). */
    parked: (subject: Subject) => { if (subject.kind === WORK_KIND) { if (session.curId === subject.id) void switchTo(null); } else heading.closeEvent(heading.eventKey(subject)); setPanel(false); },
    /** The objects that want a look (the page's attention read), and their list opened over the key that asked. */
    attention: () => notifications.attentionSubjects,
    openAttention: (from: HTMLElement, only?: Subject[]) => { notifications.openAttention(from, only); },
    /** The steps given to sub-agents that this page knows of: the works another work handed out, and the sub-agents of the work in front. */
    subtasks: () => {
      const sdk = session.view && session.view.work.work_id === session.curId && session.view.sdk_subtasks && session.view.sdk_subtasks.children || [];
      return [...session.works.filter((work) => work.delegated_by && !work.delegated_by.taken_back_at && !work.archived).map((work) => ({ parent: { kind: WORK_KIND, id: work.delegated_by!.work_id }, subject: { kind: WORK_KIND, id: work.work_id },
        key: JSON.stringify([work.work_id]), title: work.title, ring: ringState(work.state), step: workLabel(work) }))
        , ...sdk.map((child) => ({ parent: { kind: WORK_KIND, id: session.curId }, key: JSON.stringify([session.curId, child.parent_run.run_id, child.subagent_id]), title: child.role_name || child.role_id,
          ring: child.queued ? ringState("queued") : SUB_RING[child.state] || child.state,
          step: child.queued ? globalThis.t.text("workbench.assistant-line.state-queued") : subtaskPhaseLabel(child.state) }))];
    },
    openSubtask: (key: string) => { try { const [work, run, child] = JSON.parse(key); if (typeof work === "string") void subtasks.openSubtask(work, run, child); } catch { /* not a key of this page */ } },
    /** Back to now (Esc on the line): no conversation in front (the next words start one), the caret in the input. */
    toNow: (quiet?: boolean) => { void switchTo(null).then(() => { if (!quiet) input.focus(); }); },
    /** Where a new work goes, as the page changes what it is about: a project, or null for the person's own space. */
    setProject: (next: Project | null) => {
      const chosen = next?.id ? next : null;
      if (chosen?.id === session.project?.id) { session.project = chosen; paintAim(); info.paintSum(); return; }
      subtasks.closeSubtask(); session.project = chosen; materials.changeMaterialProject(); session.eventTabs = []; targeting.nextChar = undefined; targeting.talkDraft = ""; targeting.nextScope = session.project ? "project" : "personal";
      targeting.nextExec = "assistant"; targeting.nextMode = ""; choices.resetChoosers();
      catalog.resetCatalog();

      setWorks(false, false);
      void showWork(store.get(scoped("current")));
      void listing.loadWorks();
      if (panel && !panel.hidden) restoreList();
      if (panel && !panel.hidden) void choices.ensureExecutors();
    },
    executors: () => (choices.projectExecutors()),
    dispose };
}
