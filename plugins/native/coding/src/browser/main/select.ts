import { CHECK_PAGE_SKILL, CODING_PLUGIN_ID } from "../../contract.js";
import { spokenSince } from "../../shown-round.js";
import { waitsForCommit } from "../../round-checks.js";
import { setAside } from "../../round-reminded.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sessionTitle, el, planKey } from "../dom.js";
import { drawEnvironmentReadiness } from "./configuration.js";
import { drawWelcome, renderHome, showTalk } from "./home.js";
import { controls, followMemory, keptPlace, resetWindow, showReviews, api, status, following, holdPlace } from "./helpers.js";
import { renderChanged, readChangeTally } from "./workspace.js";
import { drawGoal } from "./goals.js";
import { stopLive, readCurrent, renderPriority, renderQueued, tellAssistant } from "./read.js";
import { stopBoard } from "./board.js";
import { talkPlace, forgetRecords } from "./records.js";
import type { Page } from "./page.js";
import { closeReport, showReport, renderCommandRows, renderNextSteps, renderOutcomes, offerApproval } from "./report.js";
import type { ArtifactRow, RunView } from "./shapes.js";
import { standingCheckRuns, isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { renderFacts } from "./run-facts.js";
import { runPrep } from "./prep-fold.js";
import { openingOf, replyInHand, roundEntries } from "./run-entries.js";
import { roundGiven, turnNode } from "./run-turn.js";
import { roundPictures } from "./run-pictures.js";
import { planProposalCard } from "../plans.js";
import { forkLine } from "./forks.js";
import { sendBeside } from "./composer-mount.js";

/** Forgets what the last session on show was holding, so the next one is read from nothing. */
export function leaveSession(page: Page, flush = true) {
  const { q, s, turns } = page, { draft, mail } = page.refs;
  // A name being written is kept for the conversation it was written on.
  q("[data-coding-title-place]").querySelector<HTMLInputElement>("input")?.blur();
  // A choice open in a dialog belongs to the session it was opened on: switching closes it unsaved.
  s.leaveOverlap?.();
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
  s.removeTurnIndex?.();
  delete s.removeTurnIndex;
  void showReviews(page, q("[data-coding-host-reviews]"), []);
  s.recoveryLoading = false;
  s.recoveryBusy = false;
  s.recoveryKey = "";
  q("[data-coding-recovery-list]").replaceChildren();
  q("[data-coding-recovery]").hidden = true;
  keptPlace(page);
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
  // The conversation can stay in sight until the next read lands. Its results and commands cannot.
  s.lastData = null;
  s.lastRun = null;
  s.read = null;
  tellAssistant(page);
  s.queuedInputs = undefined;
  renderQueued(page, "", null);
  renderPriority(page, "", false);
  page.refs.subagents.update("", []);
  s.planEntries = [];
  page.refs.plans.update("", null, [], 0);
  const label = uiText.text("coding.results.title");
  q("[data-coding-results-label]").textContent = label;
  q("[data-coding-results-open]").title = label;
  renderChanged(page);
  renderFacts(page, []);
  mail.reset();
}

/** Opens a conversation. */
export async function select(page: Page, id: string) {
  page.host.revealTask?.();
  page.root.dataset.codingResults = "false";
  showTalk(page, true);
  await load(page, id);
}

/** Puts the page on a session, on show or behind the front page, until the first read draws its conversation. */
export async function load(page: Page, id: string) {
  const { q, s } = page, { changeReview, draft } = page.refs;
  if (id === s.current) return s.selectionTask;
  if (changeReview.active()) changeReview.close();
  q("[data-coding-outcome-list]").replaceChildren();
  q("[data-coding-outcomes]").hidden = true;
  leaveSession(page);
  s.current = id;
  const listed = s.state.sessions.find(session => session.session_id === id);
  q("[data-coding-title]").textContent = sessionTitle(listed) || uiText.text("coding.session.untitled");
  drawGoal(page, listed?.goal_id, listed?.goal_title);
  page.host.showNetwork(q("[data-coding-network]"), null);
  draft.release();
  s.generation++;
  s.loading = false;
  s.recovery = false;
  s.checkpointBusy = false;
  s.unsettledWrite = false;
  s.answeredAfter = "";
  s.checkpointLoading = false;
  s.checkpointKey = "";
  s.statusKey = "";
  followMemory(page);
  q("[data-coding-checkpoints-list]").replaceChildren();
  q("[data-coding-checkpoints-status]").textContent = uiText.text("coding.checkpoints.loading");
  q("[data-coding-commands]").querySelectorAll(":scope > .coding-command").forEach(node => node.remove());
  q("[data-coding-commands]").hidden = true;
  renderHome(page);
  controls(page);
  s.selectionTask = readCurrent(page, true);
  await s.selectionTask;
}

/** Whoever opened this tab may have known the conversation by an older name. The list has the newest one: both reads write it there. */
export function sayName({ s, host }: Page, id: string): void {
  const listed = s.state.sessions.find(item => item.session_id === id), title = listed ? sessionTitle(listed) : s.read?.id === id ? s.read.title : "";
  if (title) host.recordSelected?.(id, title);
}

/** Opens an item of this plugin: a session, or a fixed report or change review of one of its rounds. */
export async function openCodingItem(page: Page, itemId: string) {
  const { s } = page, { changeReview } = page.refs, ticket = ++s.itemTicket;
  s.reportItem = "";
  s.changeItem = "";
  const prefix = "/artifacts/versions/";
  if (!itemId.startsWith(prefix)) {
    // Switching sessions closes the old readers in load. On the same tab, close them before
    // waiting too: the person can already be looking at a new change when the read finishes.
    if (itemId === s.current) {
      closeReport(page);
      changeReview.close();
    }
    await select(page, itemId);
    if (ticket === s.itemTicket) sayName(page, itemId);
    return;
  }
  const uuid = itemId.slice(prefix.length);
  const item = s.artifactRows?.find(row => row.reference.version_uuid === uuid)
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

/** A conversation with no round yet, opened in a tab of its own, says where it would work and offers a few ways in; the first words sent take that away. */
function welcome(page: Page, all: readonly RunView[], opening: boolean) {
  const { root, s, turns } = page;
  // One whose rounds could not be read is not an empty one.
  const showWelcome = !all.length && !opening && !s.lastData?.unreadable && !turns.querySelector("[data-coding-saved-history]");
  // Start at the welcome heading even when the input grows. Follow the tail once the first round arrives.
  if (showWelcome && !turns.hasAttribute("data-coding-welcoming")) {
    s.follow.release();
    turns.scrollTop = 0;
  } else if (!showWelcome && turns.hasAttribute("data-coding-welcoming") && (opening || all.length)) s.follow.resume();
  turns.toggleAttribute("data-coding-welcoming", showWelcome);
  if (!showWelcome) {
    root.querySelector("[data-coding-turns] > [data-coding-welcome]")?.remove();
    turns.querySelector(":scope > [data-coding-prep]")?.remove();
  } else {
    drawWelcome(page);
  }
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
    page.refs.refreshFileChecks(runs);
    renderCommandRows(page, all);
    renderNextSteps(page, all);
    renderOutcomes(page, all);
    s.lastRun = all.at(-1) || null;
    renderChanged(page);
    drawEnvironmentReadiness(page, s.state.environment_readiness, new Set(runs.map(run => run.ref.run_id)));
    renderFacts(page, all);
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

/** The node of each entry of a round, in the order they are shown. */
function entryNodes(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[]): HTMLElement[] {
  // While it went on they stood in the conversation; once it is over they are read among its steps (`setAside`).
  const aside = new Set(setAside(run).flatMap(({ notice, reply }) => [notice.turn_id, ...(reply ? [reply.turn_id] : [])]));
  for (const node of [...block.children] as HTMLElement[]) if (aside.has(node.dataset.turn ?? node.dataset.codingMsgMore ?? "")) {
    // The keyboard was in it: it stays in the conversation.
    if (node.contains(document.activeElement)) page.turns.focus({ preventScroll: true });
    node.remove();
  }
  return roundEntries(run).flatMap(entry => {
    if (entry.kind === "turn") {
      const node = turnNode(page, block, entry.value, run, all), more = [...block.children].find((other): other is HTMLElement => other instanceof HTMLElement && other.dataset.codingMsgMore === entry.value.turn_id);
      return more ? [node, more] : [node];
    }
    const key = JSON.stringify([run.ref.run_id, entry.value.pending_id, entry.value.pending_revision]);
    const form = [...block.querySelectorAll<HTMLElement>("[data-coding-question]")].find(node => node.dataset.questionKey === key);
    return form ? [form] : [];
  });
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
 * What stands between the person's words and the answer: what came with them, a preparation that waits on the person, the plan the round
 * carries out, a goal that changed, then how the round goes in one line. How far a plan has got is on the task board alone; a plan's own
 * version that cannot be read says so here, and the draft never stands in for it.
 */
function placeOpeningLines(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[], ordered: HTMLElement[], stand: GraphStand, process: HTMLElement) {
  const entry = stand.laterOnSameGraph ? undefined : stand.entry, opening = openingOf(run)?.turn_id;
  const under = opening === undefined ? 0 : ordered.filter(node => node.dataset.turn === opening || node.dataset.codingMsgMore === opening).length;
  const title = entry?.plan?.content.title ?? "", problem = entry?.error || entry?.board_error || "";
  ordered.splice(under, 0, ...[roundGiven(page, block, run), runPrep(page, block, run, run === all.at(-1))].filter(node => node !== null), process);
  placeLine(block, ordered, "data-coding-round-plan", ordered.indexOf(process), !entry ? [] : problem ? [problem] : [uiText.text("coding.records.plan"), lineLink(title, { codingPlanRecord: run.ref.run_id, title })], problem || title);
  const goal = run.round?.goal_changed ? uiText.text("coding.turn.goal-changed") : run.round?.goal_passed_over ? uiText.text("coding.turn.goal-passed-over") : "";
  placeLine(block, ordered, "data-coding-goal-changed", ordered.indexOf(process), goal ? [goal] : [], goal);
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

/**
 * The pending decision sits where the work stopped; the Host renders it and owns the decision. So does what only the person can say of a
 * write nobody knows the outcome of, a sub-task's included: it waits at the end of the conversation while no round runs.
 */
function placeReview(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[], end: HTMLElement) {
  const { s } = page;
  let inline = block.querySelector<HTMLElement>(":scope > [data-coding-inline-review]");
  const asksWord = s.unsettledWrite && isTerminalOrReconcilingAgentPhase(run.phase);
  if (run !== all.at(-1) || run.phase !== "awaiting-review" && !asksWord) {
    inline?.remove();
    return;
  }
  // Asked again when the round waits on something else, or the session was read again; not for every redraw of the round.
  const asked = JSON.stringify([run.ref.run_id, asksWord, run.activity.filter(item => item.state === "started").map(item => item.call_id)]);
  const known = Boolean(inline) && s.reviewsOf === asked;
  s.reviewsOf = asked;
  if (!inline) {
    inline = el("div", "", "coding-inline-review");
    inline.dataset.codingInlineReview = "";
  }
  if (inline.nextElementSibling !== end) block.insertBefore(inline, end);
  if (known) return;
  const signal = s.viewSignal, target = inline;
  // What the round has settled is told by its steps. Under the card it would be the conversation's end, and push the card's head out of view.
  void Promise.resolve(showReviews(page, target, [run.ref], s.runtimeSessionId, undefined, { limit: 0, ...(asksWord && s.runtimeSessionId ? { runSession: s.runtimeSessionId } : {}) })).then(() => {
    if (!signal?.aborted && !asksWord) offerApproval(page, target);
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

/** The pictures it took hang after a finished round's last words and their sources; while it goes on, after all it has said and done so far. */
function placePictures(page: Page, block: HTMLElement, run: RunView, ordered: HTMLElement[]) {
  const rows = roundPictures(page, block, run);
  if (!rows.length) return;
  const said = isTerminalOrReconcilingAgentPhase(run.phase) ? ordered.filter(node => node.dataset.kind === "assistant" || node.classList.contains("coding-sources")).at(-1) : undefined;
  ordered.splice(said ? ordered.indexOf(said) + 1 : ordered.length, 0, ...rows);
}

/**
 * What the folder's checks wait to be told after the newest round: whether to run the repository's, or how to go on past a step one of them held
 * back. The platform draws the card and turns them on or off (S-42); the page says which round, and goes on from what was decided.
 */
function placeChecks(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[], end: HTMLElement) {
  const { s } = page, over = isTerminalOrReconcilingAgentPhase(run.phase), held = [...standingCheckRuns(run.checks?.runs ?? [], "before-step").values()].flat().some(one => one.state === "not-run");
  let place = block.querySelector<HTMLElement>(":scope > [data-coding-checks]");
  if (run !== all.at(-1) || !over || !s.runtimeSessionId || !run.checks?.unseen && !held || s.checksAnswered === run.ref.run_id) { place?.remove(); return; }
  if (place) { if (place.nextElementSibling !== end) block.insertBefore(place, end); return; }
  place = el("div", "", "coding-checks-place");
  place.dataset.codingChecks = "";
  block.insertBefore(place, end);
  const spot = place, id = s.current;
  void page.host.checksCard(spot, { session_id: s.runtimeSessionId, run_id: run.ref.run_id }, { ...(s.viewSignal ? { signal: s.viewSignal } : {}) }).then(async ({ status: decided }) => {
    spot.remove();
    if (s.current !== id) return;
    // Only a decision that settled the held step (or a round with no held step) closes the card for this round.
    const answered = !held || decided === "go-on" || decided === "none";
    if (answered) s.checksAnswered = run.ref.run_id;
    // None: it was settled elsewhere meanwhile, and what came of it is not in what this page last read.
    if (decided === "on" || decided === "none" || !answered) await readCurrent(page);
    else if (decided === "go-on") await sendBeside(page, id, uiText.text("coding.checks.go-on-prompt"), () => undefined);
  }).catch(error => { spot.remove(); if (s.current === id && (error as Error).name !== "AbortError") status(page, { error }); });
}

/**
 * What the person can do about the page or the computer where the newest round stands: give back what they took while it waits for it, or, once it is
 * over, turn on what kept it from a look at the page it changed. That it meant to look is known by the Skill it read for that. The platform reads
 * which it is, draws the card and takes the press; the page says which round, and has its AI look once nothing keeps it out.
 */
function placeSurface(page: Page, block: HTMLElement, run: RunView, last: boolean, settled: boolean, end: HTMLElement) {
  const { s } = page, waits = run.surface_wait?.for === "person" ? run.surface_wait.surface : "";
  const missed = run.phase === "completed" && settled && s.lookAsked !== run.ref.run_id && run.no_browser !== undefined && run.skill_reads?.some(({ ref }) => ref.skill_id === CHECK_PAGE_SKILL);
  const about = !last || !s.runtimeSessionId ? "" : waits || (missed ? "missed" : "");
  let place = block.querySelector<HTMLElement>(":scope > [data-coding-surface]");
  if (place && place.dataset.codingSurface !== about) { place.remove(); place = null; }
  if (!about) return;
  if (place) { if (place.nextElementSibling !== end) block.insertBefore(place, end); return; }
  place = el("div", "", "coding-surface-place");
  place.dataset.codingSurface = about;
  block.insertBefore(place, end);
  const spot = place, id = s.current;
  void page.host.surfaceCard(spot, { session_id: s.runtimeSessionId!, run_id: run.ref.run_id }, { ...(s.viewSignal ? { signal: s.viewSignal } : {}) }).then(async ({ status: came }) => {
    // It keeps its place, empty, until the round stands otherwise: drawn again meanwhile, the card would come back.
    spot.hidden = true;
    if (came !== "on" || s.current !== id) return;
    s.lookAsked = run.ref.run_id;
    await sendBeside(page, id, uiText.text("coding.round.look-prompt"), () => undefined).catch((error: unknown) => { s.lookAsked = undefined; throw error; });
    // Not shown, put away with the page, or the look not asked for: it comes back with the next drawing.
  }).catch(error => { spot.remove(); if (s.current === id && (error as Error).name !== "AbortError") status(page, { error }); });
}

/** Draws one round in its block: the entries in their order, what the round did in one line before the answer, and under it what it came to. */
export function drawRun(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[]) {
  const { s } = page, { renderCards, roundView } = page.refs, last = run === all.at(-1), over = isTerminalOrReconcilingAgentPhase(run.phase);
  block.toggleAttribute("data-live", !over);
  page.refs.hooks.renderQuestions(page, block, run);
  const ordered = entryNodes(page, block, run, all), stand = graphStand(page, run, all), settled = !s.recovery && !s.checkpointBusy && !s.unsettledWrite;
  const { process, after, now } = roundView.draw(block, run, ordered, { last, goesOn: last && (run.phase === "reconcile-required" && !s.unsettledWrite || settled), planOpen: !last && stand.latest && settled, commits: settled && waitsForCommit(run, all),
    asked: s.unsettledWrite && run.stop_category === "outcome-unknown", answered: s.answeredAfter === run.ref.run_id && !run.awaiting_input?.length });
  placeOpeningLines(page, block, run, all, ordered, stand, process);
  markWriting(run, all, ordered);
  placeSources(page, block, run, ordered);
  placePictures(page, block, run, ordered);
  const branch = forkLine(page, block, run), cards = renderCards(block, run), proposal = planProposalCard(run, block.querySelector(":scope > .coding-plan-proposal"));
  ordered.push(...[cards, proposal].filter(node => node instanceof HTMLElement), after);
  if (branch) ordered.push(branch);
  if (last) ordered.push(...keptPlace(page, block, over && s.current ? spokenSince(all) : undefined));
  const unread = s.subagentGroups.find(found => found.run_id === run.ref.run_id)?.error || "";
  placeLine(block, ordered, "data-coding-subtasks-unread", ordered.length, unread ? [unread] : [], unread);
  placeTray(page, block, run, all, ordered);
  settle(block, ordered);
  // Its place is the block's end, whatever stands there: a review card with the focus in it is never moved for it.
  if (block.lastElementChild !== now) block.append(now);
  placeReview(page, block, run, all, now);
  placeChecks(page, block, run, all, now);
  placeSurface(page, block, run, last, settled, now);
  // Its files are known; how many lines they gained and lost is read once, and the round drawn again with it.
  if (last) readChangeTally(page, run, () => { drawRounds(page, page.s.allRuns.filter(one => one.ref.run_id === run.ref.run_id)); renderChanged(page); });
}

/** Draws rounds already on show again, and nothing else of the page. */
export function drawRounds(page: Page, runs: readonly RunView[]) {
  const { s, turns } = page;
  holdPlace(page, () => {
    for (const run of runs) {
      const block = turns.querySelector<HTMLElement>(`:scope > [data-run="${CSS.escape(run.ref.run_id)}"]`);
      if (block && !run.light) drawRun(page, block, run, s.allRuns);
    }
  });
}
