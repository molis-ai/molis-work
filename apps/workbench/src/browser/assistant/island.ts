import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { PERSONAL_SPACE_PROJECT_ID as personalSpaceId } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_WORK_STATE_TRAITS } from "@molis-ai/molis-work-contracts/services/assistant";
import { createBrowserHandback } from "./browser-handback.js";
import { createCatalog } from "./catalog.js";
import { createChoosers } from "./choosers.js";
import { createComposer } from "./composer.js";
import { createConnection } from "./connection.js";
import { createHandoff } from "./handoff.js";
import { createConversation } from "./conversation.js";
import { createDrafts } from "./drafts.js";
import { createFollower } from "./follow.js";
import { createHead } from "./head.js";
import { createInfo } from "./info.js";
import { createLayout } from "./layout.js";
import { createMaterials } from "./materials.js";
import { createNotices } from "./notices.js";
import { createPageMessages } from "./page-messages.js";
import { createPermissions } from "./permissions.js";
import { createReceipts } from "./receipts.js";
import { createRecipients } from "./recipients.js";
import { createRender, problemOf } from "./render.js";
import { createReview } from "./review.js";
import { createSend } from "./send.js";
import { createSideKit } from "./side-kit.js";
import { createSidePath } from "./side-path.js";
import { el, createPresentation, measureDock } from "./stage.js";
import { createStarters } from "./starters.js";
import { createStepRow } from "./step-row.js";
import { createStrip } from "./strip.js";
import { createSubtaskEntry } from "./subtask-entry.js";
import { createSummary } from "./summary.js";
import { createThreadReply } from "./thread-reply.js";
import type {
  Host, Session, Selection, Display, Editor, Tray, Api, Project, Store, Subject, View, Problem, Round,
} from "./types.js";
import { createWorkItem } from "./work-item.js";
import { createWorks } from "./works.js";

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
  const session: Session = {
    project: host.project?.id ? host.project : null, works: [], view: null, curId: null, problem: null,
    eventTabs: [], curEvent: null, currentWorkItem: null, urgentWorks: new Set(), unreadWorks: new Set(), askedIn: null, unseen: false,
  };
  const targeting: Selection = { nextScope: session.project ? "project" : "personal", nextExec: "assistant", nextMode: "", talkDraft: "" };
  const display: Display = { drawerOpen: false, discussionMode: false, discussionThreadId: "" };
  const editorState: Editor = { boundPage: null, declined: null, mountedEditor: null, draftRestoredMount: null, itemScopeDismissed: false, handedOver: false, sending: 0 };
  const tray: Tray = { files: [], sel: null, background: null, materialRevision: 0, joined: new Set(), removed: new Set(), delegatedMaterials: new WeakSet() };
  const keyless = window.matchMedia ? window.matchMedia("(hover: none), (max-width: 600px)") : null;

  const STATE_LABELS: Record<string, string> = { idle: "workbench.assistant-island.not-started", running: "workbench.assistant-island.progress", "waiting-input": "workbench.assistant-island.needs-answer", "waiting-review": "workbench.assistant-island.needs-approval", paused: "workbench.assistant-island.paused",
    completed: "workbench.assistant-island.done", failed: "workbench.assistant-island.not-finished", stopped: "workbench.assistant-island.stopped", "needs-check": "workbench.assistant-island.needs-checking",
    unreadable: "workbench.assistant-island.unreadable" };
  const store: Store = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* per-viewer convenience only */ } },
  };
  // What this viewer has in front of them is remembered per project (proactive-assistant §12.1) and per work item (MLN-16).
  const scoped = (name: string) => "molis.assistant." + name + (session.project ? ":" + session.project.id : "") + (session.currentWorkItem ? ":item:" + session.currentWorkItem.id : "");
  session.curId = store.get(scoped("current"));

  // Views of a work come back from reads, the follower and every action that answers with the work, and they can arrive in any order.
  // Each is numbered by how new it is at least: a read by when it was sent (it read the work no earlier), an action's answer by when it
  // came (its effect is in it). A view is shown only if nothing newer has been shown (`adoptView`), so an answer that was on its way
  // while the work changed (a task moved to another event, say) never puts the older state back.
  let count = 0, shownAt = 0;
  const asOf = new WeakMap<object, number>();
  const numbered = <T>(request: Promise<T>, read: boolean): Promise<T> => {
    const sent = read ? ++count : 0;
    return request.then((result) => { if (result && typeof result === "object") asOf.set(result, read ? sent : ++count); return result; });
  };
  const api: Api = (path,method,body,route=host.route("/api/assistant"+path))=>numbered(molisWorkRequest(route,{method:method||"GET",
    ...(path==="/attachments" && body instanceof File ? { file:body, headers:{"x-molis-work-filename":encodeURIComponent(body.name)} } : { body }),
    fallback:readText("workbench.assistant-island.assistant-could-not-finish-right-now")}), !method || method === "GET");
  const receipts = createReceipts({
    readText,
    shared: host.receipts,
    chip: compose.querySelector<HTMLElement>("[data-assistant-answer]")!, api,
    work: () => session.curId,
    reload: () => reload(),
  });
  const confirmMemoryRemoval = (title: string, body: string, confirmLabel: string) => globalThis.molisWorkPageConfirm({ title, body, confirmLabel, tone: "danger" });
  const stateLabel = (state: string) => STATE_LABELS[state] ? readText(STATE_LABELS[state]) : state || ""; const ringState = (state: string) => ({ "waiting-input": "answer", "waiting-review": "approval", "needs-check": "verify", unreadable: "unavailable", completed: "round-ended" } as Record<string, string>)[state] || state;
  const SUB_RING: Record<string, string> = { completed: "round-ended", "reconcile-required": "verify", cancelled: "stopped", "awaiting-input": "answer", "awaiting-review": "approval", compacting: "running", pausing: "paused" }; // a sub-agent's states the ring has no name for, as the ring's (one that waits for the person, in amber)
  const scopeLabel = (scope: AssistantWork["scope"], title?: string) => !scope ? "" : scope.project_id === personalSpaceId ? readText("workbench.assistant-island.personal")
    : title || (session.project && scope.project_id === session.project.id ? (session.project.title || readText("workbench.assistant-island.project")) : readText("workbench.assistant-island.another-project"));
  const getWork = () => session.works.find((work) => work.work_id === session.curId) || (session.view && session.view.work.work_id === session.curId ? session.view.work : null);

  const isLive = (state: string) => state === "running" || state === "waiting-input" || state === "waiting-review" || state === "paused";
  let seeWorksAgain: (() => void) | undefined;
  const setPanel = (open: boolean) => { if (!open) { subtasks.closeSubtask(); display.presentation?.set(false); if (display.discussionMode) globalThis.molisWorkDiscussion?.leaveBottom?.(); } if (panel && panel.hidden === open) { panel.hidden = !open; if (open) { if (display.discussionMode) void globalThis.molisWorkDiscussion?.openInBottom?.(display.discussionThreadId); else { notifications.seeOpenWork(); seeWorksAgain?.(); } } } };
  /* ─── Where the next Send goes: the composer's receiver tag, its controls and the placeholder ─── */
  const paintAim = (sync = true) => {
    if (display.discussionMode) { input.readOnly = false; input.placeholder = readText("workbench.discussion.write-placeholder"); if (sync) composer.syncComposer(); return; }
    const work = getWork();
    if (island.dataset.receiver === "page") { if (sync) composer.syncComposer(); return; }
    input.readOnly = !!work?.reply_target;
    if (!choices.executorsHere() && targeting.nextExec !== "assistant") targeting.nextExec = "assistant";
    const hint = !work && targeting.nextExec === "assistant" && host.placeholder ? host.placeholder(session.project) : "";
    input.placeholder = work?.reply_target ? readText("workbench.assistant-island.return-original-comment-continue") : session.curEvent ? info.eventPlaceholder() : work ? readText("workbench.assistant-island.add-answer-correct") : targeting.nextExec !== "assistant" && choices.executorOffer(targeting.nextExec) ? readText("workbench.assistant-island.ask-name-do-something", { name: choices.executorOffer(targeting.nextExec)!.title })
      : hint || readText(keyless?.matches ? "workbench.assistant-island.say-touch" : "workbench.assistant-island.say");
    if (sync) composer.syncComposer();
  };

  keyless?.addEventListener?.("change", () => paintAim());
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
    session.curEvent = about; session.curId = id; remember(); session.problem = null; session.view = null; targeting.pendingChar = undefined;
    follower.stop();
    if (!layout.spacious()) display.drawerOpen = false;
    thread.querySelectorAll<HTMLElement>(":scope > [data-round], :scope > .assistant-problem").forEach((node) => node.remove());
    thread.querySelectorAll<HTMLElement>(":scope > [data-review]").forEach(conversation.removeReview);
    renderer.render(); layout.paintLayout();
    if (panel) { panel.removeAttribute("data-arrive"); void panel.offsetWidth; panel.setAttribute("data-arrive", ""); }
    if (id) { notifications.seeOpenWork(); await reload(); poll(); }
  };

  /* ─── The side pane: what this work is, how it got here, what it used and what it made ─ */
  const usageBox = island.querySelector<HTMLElement>("[data-assistant-usage]");
  const WAITING = new Set(Object.entries(ASSISTANT_WORK_STATE_TRAITS).flatMap(([state, traits]) => traits.waits_on_person ? [state] : []));
  const when = (iso: string) => { const at = new Date(iso); return Number.isFinite(at.getTime()) ? readText("common.generated.formatted", { value: { kind: "date", at: at.toISOString(), style: "datetime" } }) : ""; };
  const showError = (next: unknown) => { session.problem = problemOf(next); renderer.render(); };
  const adoptView = (workId: string, next: View) => {
    const at = asOf.get(next) ?? ++count;
    if (session.curId !== workId || at < shownAt) return false;
    shownAt = at; session.view = next; renderer.render(); return true;
  };
  const showWorkError = (workId: string, next: unknown) => { if (session.curId === workId) showError(next); };
  /* A change the Assistant made is announced once, so the surface that owns that data can show it (and not overwrite it). */
  const announced = new Set();
  let announcing = false;
  const announceEffects = (work: AssistantWork, rounds: Round[]) => {
    rounds.forEach((round) => round.activity.forEach((item) => {
      if (item.verb !== "change" || item.state !== "completed" || !item.capability_id || announced.has(item.call_id)) return;
      announced.add(item.call_id);
      if (announcing) window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: work.work_id, capability_id: item.capability_id } }));
    }));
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

  /* ─── All works ────────────────────────────────────────────────────────── */
  const paintList = () => {
    if (!workNav || workNav.hidden) return;
    const focused = document.activeElement && workNav.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.workId || "new" : null;
    workNav.replaceChildren();
    const fresh = el("button", "assistant-works-item assistant-works-new", readText("workbench.assistant-island.new-work-2")); fresh.type = "button"; fresh.dataset.workId = "new";
    fresh.addEventListener("click", () => { setWorks(false); heading.startNew(); input.focus(); });
    workNav.append(fresh);
    if (!session.works.length) workNav.append(el("p", "assistant-muted", readText("workbench.assistant-island.no-work-yet-send-message-start-first-one")));
    // Grouped the way the person looks for them: what waits on them, what is running, then the rest by recency.
    const groups: [string, (work: AssistantWork) => boolean][] = [[readText("workbench.assistant-island.group-waiting"), (work) => heading.markOf(work) === "waiting"], [readText("workbench.assistant-island.group-in-progress"), (work) => work.state === "running" || work.state === "paused"], [readText("workbench.assistant-island.group-recent"), () => true]];
    const placed = new Set();
    groups.forEach(([label, fits]) => {
      const rows = session.works.filter((work) => !placed.has(work.work_id) && fits(work));
      if (!rows.length) return;
      workNav.append(el("p", "assistant-works-group", label));
      rows.forEach((work) => {
        placed.add(work.work_id);
        const item = el("button", "assistant-works-item"); item.type = "button"; item.dataset.workId = work.work_id;
        const mark = heading.markOf(work);
        if (mark) item.dataset.mark = mark;
        if (work.work_id === session.curId) item.setAttribute("aria-current", "true");
        const meta = el("span", "assistant-works-meta", stateLabel(work.state) + " · " + scopeLabel(work.scope, work.scope_title));
        meta.dataset.state = work.state; meta.dataset.mwState = ringState(work.state);
        const head = el("span", "assistant-works-head");
        head.append(heading.tabMark(mark, work), el("span", "assistant-works-title", work.title));
        item.append(head, meta);
        item.addEventListener("click", () => { setWorks(false); composer.askAssistant(); switchTo(work.work_id); });
        workNav.append(item);
      });
    });
    if (focused) [...workNav.querySelectorAll("button")].find((btnEl) => btnEl.dataset.workId === focused)?.focus();
  };
  const setWorks = (open: boolean) => {
    if (!workNav) return;
    workNav.hidden = !open;
    worksToggle?.setAttribute("aria-expanded", String(open));
    if (open) { paintList(); (workNav.querySelector<HTMLElement>("[aria-current]") || workNav.querySelector("button"))?.focus(); listing.loadWorks(); }
  };
  /* ─── Keeping up with a running work ───────────────────────────────────── */
  const reload = async () => {
    if (!session.curId) return;
    const id = session.curId;
    try { const next = await api("/works/" + encodeURIComponent(id)); if (adoptView(id, next)) void choices.ensureExecutors(); }
    catch (error) {
      if (id !== session.curId) return;
      if ((error as Problem).code === "assistant.not_found") { session.curId = null; remember(); session.view = null; renderer.render(); return; }
      showError(error);
    }
  };
  // A work is followed while it, its last round (stopped, the work answers before the round has ended) or a sub-task it handed out is live.
  const followed = (seen: View) => isLive(seen.work.state) || /^(starting|running|compacting)$/.test(seen.rounds?.at(-1)?.phase || "") || (seen.delegated || []).some((child) => !child.taken_back && isLive(child.state)) || (seen.sdk_subtasks?.children || []).some(child => child.state === "running");
  const follower = createFollower({ read: (id, signal) => numbered(molisWorkRequest<View>(host.route("/api/assistant/works/" + encodeURIComponent(id)), { signal }), true), followed,
    current: () => session.curId, show: (next) => { adoptView(next.work.work_id, next); },
    onMissing: (id) => { if (session.curId === id) { session.curId = null; remember(); session.view = null; renderer.render(); } } });
  const poll = () => { if (session.curId && session.view && session.view.work.work_id === session.curId && followed(session.view)) follower.follow(session.curId); else follower.stop(); };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { reload().then(poll); listing.loadWorks(); } });
  // Another window may have changed this work (a mode, a new round): coming back to this one reads it again.
  window.addEventListener("focus", () => { if (!document.hidden && session.curId) reload().then(poll); });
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
    paintSum: (...args) => info.paintSum(...args), paintAim,
    sendToOpen: (...args) => recipients.sendToOpen(...args),
    paintSendTo: (...args) => recipients.paintSendTo(...args), session,
  });
  const handback = createBrowserHandback({
    paintSum: (...args) => info.paintSum(...args), session, api, host, getWork, reload, poll,
  });
  const permissions = createPermissions({ readText, reload, getWork, session, choices, island });
  const layout = createLayout({
    paintStrip: (...args) => stripPanel.paintStrip(...args),
    syncComposer: (...args) => composer.syncComposer(...args), side, sideToggle, display, island, panel,
  });
  const connection = createConnection({ api, thread, session });
  const kit = createSideKit({ island, host, showObject: (...args) => conversation.showObject(...args), store, session });
  const reviews = createReview({ kit, bindReviewCode: (...args) => conversation.bindReviewCode(...args) });
  const conversation = createConversation({
    paintJump: (...args) => heading.paintJump(...args),
    reaskQuestion: (...args) => sender.reaskQuestion(...args), showError, reviews, adoptView, poll,
    render: (...args) => renderer.render(...args), reload, input, showWorkError, connection, api, readText,
    redoWithSkills: (...args) => sender.redoWithSkills(...args), when, getWork, host, receipts, thread, kit,
    session,
  });
  const subtasks = createSubtaskEntry({ readText, side, reviews, permissions, island, host, showError });
  const stripPanel = createStrip({
    handback, kit, readText, when, conversation, thread, island, getWork, display, session, isLive, panel, layout,
    WAITING, stateLabel, ringState,
  });
  const pathPanel = createSidePath({
    readText, blocks, switchTo, thread, nextRow, ringState, stateLabel, isLive, poll, subtasks, subtaskPhaseLabel,
    reload, session, api, adoptView, host, kit, WAITING, stripPanel,
  });
  const results = createSummary({
    pickable: (...args) => materials.pickable(...args), api, adoptView, confirmMemoryRemoval, host, reload,
    session, setPanel, kit, blocks, readText,
  });
  const info = createInfo({
    eventOf: (...args) => heading.eventOf(...args), host,
    stripPending: (...args) => composer.stripPending(...args), display, layout, setPanel, getWork, titleEl,
    permissions, stateLabel, ringState, stateEl, nowEl, island, stripPanel, scopeLabel, isLive, api, adoptView,
    input, showWorkError,
    executorSession: (...args) => materials.executorSession(...args), kit, readText, targeting, choices, paintAim,
    metaEl, WAITING, session, sideDot,
  });
  const heading = createHead({
    WAITING, ringState, display, side, conversation,
    startersFor: (...args) => starters.startersFor(...args),
    useStarter: (...args) => starters.useStarter(...args), stateLabel, readText,
    leaveDiscussion: (...args) => composer.leaveDiscussion(...args),
    askAssistant: (...args) => composer.askAssistant(...args), setPanel, MAX_EVENTS, showWork, island, choices,
    targeting, switchTo, paintAim, info, input, thread, host,
    render: (...args) => renderer.render(...args), session, WORK_KIND, reload,
  });
  const renderer = createRender({
    handoff: createHandoff(api, readText, side, panel, switchTo, reload, showError),
    panel, host, island, pathPanel,
    surroundings: { paint: work => materials.surroundings.paint(work) },
    sideContext: { paint: () => materials.sideContext.paint() }, results,
    usagePane: { paint: work => materials.usagePane.paint(work) }, announceEffects, empty, showError, eventHint,
    receipts, kit, api, adoptView, showWorkError, readText, setPanel, paintAim, paintList, info, conversation,
    thread, session, heading,
  });
  const listing = createWorks({
    api, host, island, input, remember, session, reload, poll, paintList, paintAim, info, heading,
  });
  const notifications = createNotices({
    conversation, switchTo, setPanel, heading, paintList, panel, api, host, island, session, renderer,
  });
  const materials = createMaterials({
    getWork, isLive, choices,
    externalMentions: (...args) => composer.externalMentions(...args),
    addFiles: (...args) => composer.addFiles(...args),
    pickFile: (...args) => composer.pickFile(...args), conversation,
    stripPending: (...args) => composer.stripPending(...args), api, blocks, kit, usageBox, panel, switchTo, input,
    heading, island, readText, session, tray,
  });
  const starters = createStarters({ readText, tray, heading, materials, input });
  const catalog = createCatalog({ choices, compose, tray, materials, starters, input, session, readText });
  const drafts = createDrafts({
    newDraftKey, store, host, api, session,
    getDraft: (...args) => composer.getDraft(...args), input,
  });
  const sender = createSend({
    drafts, paintList, showError, readText, getWork, receipts, choices, materials, targeting, heading, scoped,
    tray, host, editorState, remember, setPanel, conversation, store, api, session, reload, renderer, poll,
  });
  const composer = createComposer({
    api,
    sendToOpen: (...args) => recipients.sendToOpen(...args),
    paintSendTo: (...args) => recipients.paintSendTo(...args), switchTo, scopeLabel, info, targeting, choices,
    openSendTo: (...args) => recipients.openSendTo(...args), newDraftKey, heading, paintAim, drafts, catalog,
    control,
    closeSendTo: (...args) => recipients.closeSendTo(...args), isLive,
    paintItemPill: (...args) => workItem.paintItemPill(...args), receipts, conversation, sender, starters,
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
    switchTo, heading, setPanel, info, input, tray, materials, reload, poll, api, adoptView, session, showError,
  });
  display.stepRow = nextRow && createStepRow({ row: nextRow, thread, readText, el, drawn: conversation.drawn, jumpTo: stripPanel.jumpTo, bindText: conversation.bindText, setReviewWord: reviews.setReviewWord, view: () => (session.view?.work.work_id === session.curId ? session.view : null), open: () => Boolean(panel && !panel.hidden),
    // A page's words and materials go in the input, in the work it named; nothing is sent.
    reply: (message) => threadReply.replyToThread(message), take: async (message) => { if (message.work_id && session.works.some((work) => work.work_id === message.work_id)) await switchTo(message.work_id); messages.bring(message); if (message.text) starters.setWords(message.text); setPanel(true); input.focus(); },
    other: (id) => {
      const object = session.view!.objects.find((one) => "open:" + one.subject.kind + ":" + one.subject.id === id), last = session.view!.rounds[session.view!.rounds.length - 1];
      if (object) conversation.showObject(object);
      else if (id === "check") stripPanel.jumpTo(".assistant-problem");
      else if (id.startsWith("work:")) switchTo(id.slice(5));
      else if (id === "retry" && last) {
        // What the person typed since stays: only an empty box takes the round's words back. Its materials that name an object go
        // back on the tray; nothing is sent until the person sends.
        if (!String(input.value || "").trim()) starters.setWords(last.text);
        messages.bringRound(last);
        input.focus();
      }
    } });
  display.presentation = createPresentation({island,panel});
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
  worksToggle?.addEventListener("click", () => setWorks(workNav!.hidden));
  workNav?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setWorks(false); worksToggle?.focus(); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...workNav.querySelectorAll("button")];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    event.preventDefault();
    items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  });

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
  const RESTING_MS = 15 * 60 * 1000;
  const restIfStale = () => {
    const work = getWork();
    if (!work || isLive(work.state) || (panel && !panel.hidden) || String(input.value || "").trim()) return;
    const at = Date.parse(work.updated_at || "");
    if (Number.isFinite(at) && Date.now() - at > RESTING_MS) void switchTo(null);
  };
  // Opening the panel shows the conversation first; a narrow panel's drawer waits to be asked for.
  if (panel && "MutationObserver" in window) new MutationObserver(() => {
    if (!panel.hidden && !layout.spacious()) display.drawerOpen = false;
    layout.paintLayout();
    // What goes with the next message stands over the input while the conversation is open: drawn as it opens, not at the next
    // focus, or the first press in the conversation would push its head out from under the pointer.
    materials.paintMats();
    if (panel.hidden) { renderer.clearObjects(); setWorks(false); info.setDetails(false); restIfStale(); }
    else { void choices.ensureExecutors(); renderer.updateObjects(); heading.updateEventCard(); heading.drawHead(); heading.paintJump(); }
  }).observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  // The list of works is a dropdown under the conversation's head: a click anywhere else in the panel puts it away.
  panel?.addEventListener("pointerdown", (event) => {
    if (workNav && !workNav.hidden && event.target instanceof Element && !workNav.contains(event.target) && !worksToggle?.contains(event.target)) setWorks(false);
  });

  // The pill names what the page on show would bring, so it follows the page: another object, another surface.
  let materialsFrame = 0;
  const repaintMaterials = () => { if (!materialsFrame) materialsFrame = requestAnimationFrame(() => { materialsFrame = 0; materials.paintMats(); }); };
  document.addEventListener("molis-work:place-changed", repaintMaterials);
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
  listing.loadWorks().then(() => { drafts.worksArrived(); restIfStale(); if (session.curId) return reload().then(poll); }).finally(() => { drafts.worksArrived(); announcing = true; });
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
        key: JSON.stringify([work.work_id]), title: work.title, ring: ringState(work.state), step: stateLabel(work.state) }))
        , ...sdk.map((child) => ({ parent: { kind: WORK_KIND, id: session.curId }, key: JSON.stringify([session.curId, child.parent_run.run_id, child.subagent_id]), title: child.role_name || child.role_id,
          ring: SUB_RING[child.state] || child.state,
          step: subtaskPhaseLabel(child.state) }))];
    },
    openSubtask: (key: string) => { try { const [work, run, child] = JSON.parse(key); if (typeof work === "string") void subtasks.openSubtask(work, run, child); } catch { /* not a key of this page */ } },
    /** Back to now (Esc on the line): no conversation in front (the next words start one), the caret in the input. */
    toNow: (quiet?: boolean) => { void switchTo(null).then(() => { if (!quiet) input.focus(); }); },
    /** Where a new work goes, as the page changes what it is about: a project, or null for the person's own space. */
    setProject: (next: Project | null) => {
      const chosen = next?.id ? next : null;
      if (chosen?.id === session.project?.id) { session.project = chosen; paintAim(); info.paintSum(); return; }
      subtasks.closeSubtask(); materials.changeMaterialProject(chosen); session.project = chosen; session.eventTabs = []; targeting.nextChar = undefined; targeting.talkDraft = ""; targeting.nextScope = session.project ? "project" : "personal";
      targeting.nextExec = "assistant"; targeting.nextMode = ""; choices.resetChoosers();
      catalog.resetCatalog();

      void showWork(store.get(scoped("current")));
      if (panel && !panel.hidden) void choices.ensureExecutors();
    },
    executors: () => (choices.projectExecutors()),
    dispose: () => { subtasks.disposeSubtask(); choices.disposeChoosers(); workItem.disposeWorkItemPill(); document.removeEventListener("molis-work:attention", heading.placedMoved); follower.stop(); kit.retries.stop(); worksStream?.close(); cancelAnimationFrame(materialsFrame); watchers.forEach((watcher) => watcher.disconnect()); composer.destroyComposer(); } };
}
