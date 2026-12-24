import { CODING_PLUGIN_ID } from "../../contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sessionTitle, el, planKey } from "../dom.js";
import { renderArtifacts, renderGoalFace } from "./goals.js";
import { noteCreatedSession, refreshState, drawEnvironmentReadiness } from "./configuration.js";
import { controls, resetWindow, showReviews, api, sessionPath, status, following, holdPlace, changesBlock, changesRow } from "./helpers.js";
import { renderDirectory, renderChanged, readChangeTally } from "./workspace.js";
import { stopLive, readCurrent } from "./read.js";
import { stopBoard } from "./board.js";
import { talkPlace, forgetRecords } from "./records.js";
import type { Page } from "./page.js";
import { closeReport, showReport, renderCommandRows, renderNextSteps, renderOutcomes, renderPill, offerApproval } from "./report.js";
import type { ArtifactRow, SessionData, SessionRecord, RunView, ActivityView } from "./shapes.js";
import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { subtaskDescription } from "../subagents.js";
import { shownChildStep } from "../../shown-round.js";
import { renderFacts } from "./run-facts.js";
import { runPrep } from "./prep-fold.js";
import { groupEntries, replyInHand, type Group } from "./run-entries.js";
import { turnNode } from "./run-turn.js";
import { planProposalCard } from "../plans.js";

/** Forgets what the last session on show was holding, so the next one is read from nothing. */
export function leaveSession(page: Page, flush = true) {
  const { q, s, turns } = page, { cooperationUi, draft } = page.refs;
  // A choice open in a dialog belongs to the session it was opened on: switching closes it unsaved.
  s.materialTicket++;
  s.goalTicket++;
  s.goalReading++;
  // Materials are picked in the page's one knowledge picker, not a dialog here: the ticket above drops its answer.
  for (const name of s.choiceDialogs) q<HTMLDialogElement>("[data-coding-" + name + "-dialog]").close();
  closeReport(page);
  page.refs.citations.leave();
  page.refs.historyFolds.reset();
  s.freshRuns.clear();
  s.freshSentText.clear();
  // Only a session that was drawn has a place of its own to keep: chosen and left again before its first read drew, the
  // conversation still stands where the one before it was, and the place this session was left at last time is kept.
  if (s.current && s.drawn === s.current) {
    // Left while it followed its newest line, it follows again; else it comes back to what was being read, a record over it or not.
    const at = talkPlace(page);
    if (at === null) s.offsets.delete(s.current); else s.offsets.set(s.current, at);
  }
  if (s.current && flush) void draft.flush().catch(error => status(page, { error }));
  s.drawn = "";
  void showReviews(page, q("[data-coding-host-reviews]"), []);
  s.recoveryLoading = false;
  s.recoveryBusy = false;
  s.recoveryKey = "";
  q("[data-coding-recovery-list]").replaceChildren();
  q("[data-coding-recovery]").hidden = true;
  // Tear down the outgoing session's interactive question cards immediately so switching sessions never leaves the previous
  // session's card visible or clickable while the next session's first read is still in flight (AC-05).
  for (const form of turns.querySelectorAll<HTMLElement & { ix?: { destroy(): void } }>("[data-coding-question]")) {
    form.ix?.destroy();
    form.remove();
  }
  stopLive(page);
  stopBoard(page);
  forgetRecords(page);
  resetWindow(page);
  cooperationUi.reset();
}

/** Puts the page on a session: everything shown belongs to the one before until the first read of this one draws. */
export async function select(page: Page, id: string) {
  const { host, q, root, s } = page, { changeReview, draft } = page.refs;
  host.revealTask?.();
  root.dataset.codingResults = "false";
  root.dataset.codingDetail = "true";
  s.sessionOnShow = true;
  // The same session back on show (its tab reopened): the directory's faces read from what is already held.
  if (id === s.current) {
    renderGoalFace(page);
    return s.selectionTask;
  }
  if (changeReview.active()) changeReview.close();
  q("[data-coding-outcome-list]").replaceChildren();
  q("[data-coding-outcomes]").hidden = true;
  leaveSession(page);
  s.current = id;
  draft.release();
  s.generation++;
  s.loading = false;
  s.lastRun = null;
  s.recovery = false;
  s.checkpointBusy = false;
  s.checkpointLoading = false;
  s.checkpointKey = "";
  s.statusKey = "";
  q("[data-coding-checkpoints-list]").replaceChildren();
  q("[data-coding-checkpoints-status]").textContent = uiText.text("coding.checkpoints.loading");
  q("[data-coding-commands]").querySelectorAll(":scope > .coding-command").forEach(node => node.remove());
  q("[data-coding-commands]").hidden = true;
  renderDirectory(page);
  controls(page);
  s.selectionTask = readCurrent(page, true);
  await s.selectionTask;
}

/** Opens an item of this plugin: a session, or a fixed report or change review of one of its rounds. */
export async function openCodingItem(page: Page, itemId: string) {
  const { s } = page, { changeReview } = page.refs, ticket = ++s.itemTicket;
  s.reportItem = "";
  s.changeItem = "";
  const prefix = "/artifacts/versions/";
  if (!itemId.startsWith(prefix)) {
    await select(page, itemId);
    if (ticket === s.itemTicket) {
      closeReport(page);
      changeReview.close();
      renderArtifacts(page);
      // Whoever opened this tab may have known the session by an older name. The list has the newest one: both reads write it there.
      const listed = s.state.sessions.find(item => item.session_id === itemId), title = listed ? sessionTitle(listed) : s.read?.id === itemId ? s.read.title : "";
      if (title) page.host.recordSelected?.(itemId, title);
    }
    return;
  }
  const uuid = itemId.slice(prefix.length);
  const item = s.artifactRows.find(row => row.reference.version_uuid === uuid)
    ?? (await api<{ artifacts: ArtifactRow[] }>(page, "/artifacts?version_uuid=" + encodeURIComponent(uuid))).artifacts.find(row => row.reference.version_uuid === uuid);
  if (ticket !== s.itemTicket) return;
  if (!item) throw new Error(uiText.text("coding.error.artifact-reference"));
  const { session_id: id, run_id: runId } = item;
  await select(page, id);
  if (ticket !== s.itemTicket || s.current !== id) return;
  if (item.kind === "changeset") {
    s.changeItem = uuid;
    await changeReview.openFixed(runId, uuid);
  } else {
    s.reportItem = uuid;
    await showReport(page, runId);
  }
  if (ticket === s.itemTicket) renderArtifacts(page);
}

/**
 * A new session is only worth keeping once something is written in it: an untouched empty one is reused instead of piling up.
 * Anything with a draft, a Goal or a past run is left alone.
 */
async function untouched(page: Page): Promise<SessionRecord | null> {
  const { s } = page, { draft } = page.refs;
  for (const session of s.state.sessions.filter(item => item.state === "idle" && item.untitled && !item.goal_id)) {
    if (draft.local(session.session_id)) continue;
    try {
      const data = await api<SessionData>(page, sessionPath(session.session_id) + "?window=1");
      if (data.session.untitled && !data.saved_history?.total && !data.runs.length && !(String(data.draft || "")).trim() && !data.character && !(data.materials || []).length) return session;
    } catch {
      // A session that cannot be read is not reused; the next one is looked at.
    }
  }
  return null;
}

/** Starts a session, or reuses an untouched one, and puts the page on it. */
export async function create(page: Page) {
  const { host, s } = page, reuse = await untouched(page);
  // No title: the session stores `untitled: true` with an empty title (the first round replaces it),
  // so nothing localized is ever stored and the title renders in whichever language is active.
  const session = reuse || (await api<{ session: SessionRecord }>(page, "/sessions", "POST")).session;
  if (!reuse) {
    noteCreatedSession(page, session);
    if (s.stateLoaded && !s.state.sessions.some(item => item.session_id === session.session_id)) {
      s.state = { ...s.state, sessions: [session, ...s.state.sessions] };
    }
  }
  host.openItem(CODING_PLUGIN_ID, session.session_id, sessionTitle(session));
  await Promise.all([reuse ? Promise.resolve() : refreshState(page), select(page, session.session_id)]);
}

/** Tells the bottom Assistant this session changed here (its mode, a new round), so a work it shows reads it again. */
export function surfaceChanged(page: Page, id: string) {
  if (page.lifetime.alive && id) window.dispatchEvent(new CustomEvent("molis:assistant-surface-changed", { detail: { plugin_id: CODING_PLUGIN_ID, object: { kind: "coding-session", id } } }));
}

// Merged from browser/main/runs.ts
/** The words of a round asked for stand last in the conversation, in a block like the round's own, until the round has them. */
function placeOpening(page: Page, all: readonly RunView[]): boolean {
  const { refs, s, turns } = page, words = refs.inputReceipts.opening(s.current, all, Boolean(s.lastData?.session.queued));
  let block = turns.querySelector<HTMLElement>(":scope > [data-coding-opening]");
  if (!words) { block?.remove(); return false; }
  if (!block) { block = document.createElement("section"); block.dataset.codingOpening = ""; }
  if (block.firstElementChild !== words) block.replaceChildren(words);
  if (turns.lastElementChild !== block) turns.append(block);
  return true;
}

/** An empty session shows the welcome with its suggestions and current workspace readiness; the first words sent take it away. */
function welcome(page: Page, all: readonly RunView[], opening: boolean) {
  const { input, q, root, s, turns } = page;
  // One whose rounds could not be read is not an empty one.
  const showWelcome = !all.length && !opening && !s.lastData?.unreadable && !turns.querySelector("[data-coding-saved-history]");
  // Start at the welcome heading even when the input grows. Follow the tail once the first round arrives.
  if (showWelcome && !turns.hasAttribute("data-coding-welcoming")) {
    s.follow.release();
    turns.scrollTop = 0;
  } else if (!showWelcome && turns.hasAttribute("data-coding-welcoming") && (opening || all.length)) s.follow.resume();
  turns.toggleAttribute("data-coding-welcoming", showWelcome);
  if (!showWelcome) {
    root.querySelector("[data-coding-welcome]")?.remove();
    turns.querySelector(":scope > [data-coding-prep]")?.remove();
  } else {
    if (!root.querySelector("[data-coding-welcome]")) {
      turns.append(q<HTMLTemplateElement>("[data-coding-welcome-template]").content.cloneNode(true));
      const name = root.dataset.codingWorkspaceName;
      if (name) turns.querySelectorAll("[data-coding-welcome-workspace]").forEach(node => { node.textContent = name; });
    }
  }
  turns.querySelectorAll<HTMLButtonElement>("[data-coding-prompt]").forEach(button => { button.disabled = Boolean(input.value.trim()); });
}

/** The block of a round in the conversation, made at its place when it is new. */
function blockOf(page: Page, run: RunView, all: readonly RunView[]): HTMLElement {
  const { turns } = page, blocks = [...turns.children] as HTMLElement[];
  let block = blocks.find(node => node.dataset.run === run.ref.run_id);
  if (block) return block;
  block = document.createElement("section");
  block.dataset.run = run.ref.run_id;
  block.dataset.runIndex = String(all.indexOf(run));
  page.s.roundSizes.observe(block);
  const after = ([...turns.querySelectorAll(":scope > [data-run]")] as HTMLElement[]).find(node => Number(node.dataset.runIndex) > all.indexOf(run));
  turns.insertBefore(block, after || null);
  return block;
}

/**
 * runs: the rounds to (re)draw, a contiguous stretch. all: the whole session in order, where rounds that are not
 * loaded are summaries. Numbering and "latest" are always read against the whole session.
 */
export function renderRuns(page: Page, runs: readonly RunView[], all: readonly RunView[] = runs) {
  const { q, s } = page;
  holdPlace(page, () => {
    welcome(page, all, placeOpening(page, all));
    for (const run of runs) drawRun(page, blockOf(page, run, all), run, all);
    renderCommandRows(page, all);
    renderNextSteps(page, all);
    renderOutcomes(page, all);
    s.lastRun = all.at(-1) || null;
    renderChanged(page);
    drawEnvironmentReadiness(page, s.state.environment_readiness, new Set(runs.map(run => run.ref.run_id)));
    renderFacts(page, all);
    renderPill(page);
    if (s.records.length) page.refs.hooks.drawRecords(page);
  });
  q("[data-coding-latest]").hidden = Boolean(s.reportRun) || following(page);
  controls(page);
}

// Merged from browser/main/run-block.ts
/** Where a round's plan stands among the rounds that came after it. */
interface GraphStand {
  readonly entry: Page["s"]["planEntries"][number] | undefined;
  /** A later round works on the same plan: it names it, this one does not. */
  readonly laterOnSameGraph: boolean;
  /** The latest plan round keeps its plan open to change when only ended conversation rounds came after it. */
  readonly latest: boolean;
}

function graphStand(page: Page, run: RunView, all: readonly RunView[]): GraphStand {
  const { s } = page, entryOf = (item: RunView) => s.planEntries.find(entry => entry.run_id === item.ref.run_id);
  const entry = entryOf(run), plan = planKey(entry?.board), later = all.slice(all.indexOf(run) + 1);
  return {
    entry,
    laterOnSameGraph: Boolean(plan) && later.some(item => planKey(entryOf(item)?.board) === plan),
    latest: Boolean(entry?.board) && later.every(item => isTerminalOrReconcilingAgentPhase(item.phase) && !entryOf(item)),
  };
}

/** The round's one fold of a kind, made once. */
function foldOf(block: HTMLElement, className: string, mark: "codingActivity" | "codingThinking", run: RunView): HTMLDetailsElement {
  let fold = [...block.children].find((node): node is HTMLDetailsElement => node instanceof HTMLDetailsElement && node.dataset[mark] !== undefined);
  if (!fold) {
    fold = el("details", "", className);
    fold.dataset[mark] = run.ref.run_id + ":" + mark;
  }
  return fold;
}

/** A subtask's step leads to its conversation: the way in, right under it. */
function childLink(list: HTMLElement, child: string): HTMLElement {
  const known = [...list.children].find((node): node is HTMLElement => node instanceof HTMLElement && node.dataset.codingHanded === child);
  if (known) return known;
  const line = el("p", "", "coding-round-line");
  line.dataset.codingHanded = child;
  line.append(lineLink(uiText.text("coding.subtask.open-result"), { codingChildConversation: child }));
  return line;
}

/**
 * The round's steps under their one line. The way to each subtask's conversation and, once the session is
 * idle, what can be taken back of each turn's writes stand among them: until then the writes' own rows have said which files. A subtask's step is named by what it was asked, never by its internal id.
 */
function stepsNode(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[], group: Extract<Group, { kind: "steps" }>): HTMLElement {
  const { s } = page, { timeline, turnChanges } = page.refs, fold = foldOf(block, "coding-activity", "codingActivity", run), last = run === all.at(-1);
  const list = fold.querySelector<HTMLElement>(":scope > .coding-tool-list") ?? fold, children = s.subagentGroups.find(found => found.run_id === run.ref.run_id)?.children ?? [];
  const childOf = (item: ActivityView) => item.name === "subagent" ? children.find(child => item.call_id === "subagent-" + child.subagent_id) : undefined;
  const steps = group.values.map(item => {
    if (item.name !== "subagent") return item;
    const child = childOf(item);
    return { ...item, ...shownChildStep(item, child), target: subtaskDescription(child?.task).trim().split("\n")[0]! };
  });
  const rewindable = isTerminalOrReconcilingAgentPhase(run.phase) && last && !s.recovery && !s.checkpointBusy;
  timeline.renderProcess(fold, steps, run, last, [
    ...(rewindable ? group.changes : []).map(changes => ({ sequence: changes.sequence, node: changesRow(turnChanges.place(changesBlock(list), changes, run)) })),
    ...group.values.flatMap((item, at) => { const child = childOf(item); return child ? [{ sequence: item.sequence ?? at, node: childLink(list, child.subagent_id) }] : []; }),
  ]);
  return fold;
}

/** The node of each entry of a round, in the order they are shown. */
function entryNodes(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[], groups: readonly Group[]): HTMLElement[] {
  const ordered: HTMLElement[] = [];
  for (const entry of groups) {
    if (entry.kind === "turn") {
      ordered.push(turnNode(page, block, entry.value, run, all));
      const more = [...block.children].find((node): node is HTMLElement => node instanceof HTMLElement && node.dataset.codingMsgMore === entry.value.turn_id);
      if (more) ordered.push(more);
    } else if (entry.kind === "steps") ordered.push(stepsNode(page, block, run, all, entry));
    else if (entry.kind === "thinking") {
      const fold = foldOf(block, "coding-activity coding-thinking", "codingThinking", run);
      page.refs.timeline.renderThinking(fold, entry.values, run);
      ordered.push(fold);
    } else {
      const key = JSON.stringify([run.ref.run_id, entry.value.pending_id, entry.value.pending_revision]);
      const form = [...block.querySelectorAll<HTMLElement>("[data-coding-question]")].find(node => node.dataset.questionKey === key);
      if (form) ordered.push(form);
    }
  }
  return ordered;
}

/** What the round was prepared with sits right under the task, folded to one line once the answer starts (prep-fold.ts). */
function placePrep(page: Page, block: HTMLElement, run: RunView, ordered: HTMLElement[], last: boolean) {
  const fold = runPrep(page, block, run, last);
  if (!fold) return;
  const userIdx = ordered.findIndex(node => node.dataset.kind === "user");
  ordered.splice(userIdx >= 0 ? userIdx + 1 : 0, 0, fold);
}

/** One quiet line of the round that leads to a record of it; kept while it says the same. */
function placeLine(block: HTMLElement, ordered: HTMLElement[], attr: string, at: number, parts: readonly (string | HTMLElement)[], said: string) {
  let line = block.querySelector<HTMLElement>(`:scope > [${attr}]`);
  if (!parts.length) { line?.remove(); return; }
  if (!line) { line = el("p", "", "coding-round-line"); line.setAttribute(attr, ""); }
  if (line.dataset.said !== said) { line.dataset.said = said; line.replaceChildren(...parts); }
  ordered.splice(at, 0, line);
}

/** A control in such a line. */
function lineLink(label: string, data: Record<string, string>) {
  const link = el("button", label, "mw-btn mw-btn--link");
  link.type = "button";
  Object.assign(link.dataset, data);
  return link;
}

/**
 * The plan a round carries out is named under its task. How far it has got is on the task board alone; a plan's own version that cannot
 * be read says so here, and the draft never stands in for it. So do subtasks that cannot be read: those that can are on the board too.
 */
function placeCards(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[], ordered: HTMLElement[], stand: GraphStand) {
  const { s } = page, entry = stand.laterOnSameGraph ? undefined : stand.entry;
  placePrep(page, block, run, ordered, run === all.at(-1));
  const title = entry?.plan?.content.title ?? "", problem = entry?.error || entry?.board_error || "";
  const under = Math.max(ordered.findIndex(node => node.dataset.kind === "user"), ordered.findIndex(node => node.hasAttribute("data-coding-prep"))) + 1;
  placeLine(block, ordered, "data-coding-round-plan", under, !entry ? [] : problem ? [problem] : [uiText.text("coding.records.plan"), lineLink(title, { codingPlanRecord: run.ref.run_id, title })], problem || title);
  const goal = run.round?.goal_changed ? uiText.text("coding.turn.goal-changed") : "";
  placeLine(block, ordered, "data-coding-goal-changed", under, goal ? [goal] : [], goal);
  const unread = s.subagentGroups.find(found => found.run_id === run.ref.run_id)?.error || "";
  placeLine(block, ordered, "data-coding-subtasks-unread", ordered.length, unread ? [unread] : [], unread);
}

/** The supplement on its way shows after the round it goes to, until the round's own record has it; after that, the tray of what is still open. */
function placeTray(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[], ordered: HTMLElement[]) {
  const { host, s, turns } = page, { inputReceipts } = page.refs, last = run === all.at(-1);
  const sending = last ? inputReceipts.bubble(s.current, run) : null;
  const waiting = last ? host.receipts.tray(turns, s.queuedInputs, { run_id: run.ref.run_id }, inputReceipts.act(s.current, run.ref.run_id)) : null;
  for (const node of [sending, waiting]) if (node) ordered.push(node);
  for (const node of block.querySelectorAll(":scope > .is-sending,:scope > .mw-tray")) if (node !== sending && node !== waiting) node.remove();
}

/** Puts in only the entries that are missing or misplaced: polling keeps open tools and a focused question form intact. */
function settle(block: HTMLElement, ordered: readonly HTMLElement[]) {
  let cursor = block.firstElementChild;
  for (const node of ordered) {
    if (node !== cursor) block.insertBefore(node, cursor);
    cursor = node.nextElementSibling;
  }
}

/** The pending decision sits where the work stopped; the Host renders it and owns the decision. */
function placeReview(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[]) {
  const { s } = page;
  let inline = block.querySelector<HTMLElement>(":scope > [data-coding-inline-review]");
  if (run !== all.at(-1) || run.phase !== "awaiting-review") {
    inline?.remove();
    return;
  }
  // Asked again when the round waits on something else, or the session was read again; not for every redraw of the round.
  const asked = JSON.stringify([run.ref.run_id, run.activity.filter(item => item.state === "started").map(item => item.call_id)]);
  const known = Boolean(inline) && s.reviewsOf === asked;
  s.reviewsOf = asked;
  if (!inline) {
    inline = el("div", "", "coding-inline-review");
    inline.dataset.codingInlineReview = "";
  }
  const footer = block.querySelector(":scope > .coding-run-footer");
  if (inline.nextElementSibling !== footer || inline.parentElement !== block) block.insertBefore(inline, footer);
  if (known) return;
  const signal = s.viewSignal, target = inline;
  // What the round has settled is told by its steps. Under the card it would be the conversation's end, and push the card's head out of view.
  void Promise.resolve(showReviews(page, target, [run.ref], s.runtimeSessionId, undefined, { limit: 0 })).then(() => {
    if (!signal?.aborted) offerApproval(page, target);
  });
}

/** While the model is still writing its latest reply, a caret marks the end of that text — and only that text. */
function markWriting(run: RunView, all: readonly RunView[], ordered: readonly HTMLElement[]) {
  const reply = run === all.at(-1) && ["starting", "running"].includes(run.phase) ? replyInHand(run) : undefined;
  for (const node of ordered) if (node.classList.contains("coding-turn")) node.classList.toggle("is-writing", reply !== undefined && node.dataset.turn === reply.turn_id);
}

/** A finished round's sources hang after its last words (CUI-11); while it is written its markers already preview. */
function placeSources(page: Page, block: HTMLElement, run: RunView, ordered: HTMLElement[]) {
  const answers = isTerminalOrReconcilingAgentPhase(run.phase) ? ordered.filter(node => node.dataset.kind === "assistant") : [];
  page.refs.citations.refresh();
  const list = page.refs.citations.list(block, answers, run);
  if (list) ordered.splice(ordered.indexOf(answers.at(-1)!) + 1, 0, list);
}

/** Draws one round in its block: the entries in their order, then what hangs off them. */
export function drawRun(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[]) {
  const { s } = page, { renderCards, timeline } = page.refs;
  block.toggleAttribute("data-live", !isTerminalOrReconcilingAgentPhase(run.phase));
  page.refs.hooks.renderQuestions(page, block, run);
  const groups = groupEntries(run), ordered = entryNodes(page, block, run, all, groups), stand = graphStand(page, run, all);
  placeCards(page, block, run, all, ordered, stand);
  const cards = renderCards(block, run);
  if (cards) ordered.push(cards);
  markWriting(run, all, ordered);
  placeSources(page, block, run, ordered);
  const proposal = planProposalCard(run, block.querySelector(":scope > .coding-plan-proposal"));
  if (proposal) ordered.push(proposal);
  for (const fold of block.querySelectorAll<HTMLElement>(":scope > :is([data-coding-activity],[data-coding-thinking])")) if (!ordered.includes(fold)) fold.remove();
  placeTray(page, block, run, all, ordered);
  settle(block, ordered);
  placeReview(page, block, run, all);
  const settled = !s.recovery && !s.checkpointBusy, last = run === all.at(-1);
  // Only the revision recorded when the round started names what it tested; the current HEAD may have moved.
  const drawFooter = (targetBlock: HTMLElement, targetRun: RunView, runs: readonly RunView[], isSettled: boolean) => {
    const rev = targetRun.code_revision ?? null, isLast = targetRun === runs.at(-1);
    timeline.renderFooter(targetBlock, rev ? { ...targetRun, code_revision: rev } : targetRun, runs.indexOf(targetRun), isLast && (targetRun.phase === "reconcile-required" || isSettled), !isLast && stand.latest && isSettled);
  };
  drawFooter(block, run, all, settled);
  // The newest round's line also says how many lines it added and removed; the count is read once and the line drawn again.
  if (last) readChangeTally(page, run, () => {
    const runs = page.s.allRuns, live = runs.at(-1);
    if (!live || live.ref.run_id !== run.ref.run_id) return;
    const liveBlock = block.isConnected ? block : page.turns.querySelector<HTMLElement>(`:scope > [data-run="${CSS.escape(live.ref.run_id)}"]`);
    if (liveBlock) drawFooter(liveBlock, live, runs, !page.s.recovery && !page.s.checkpointBusy);
    renderChanged(page);
  });
}
