import { isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase, type AgentBoardChange, type AgentBoardChangeResult, type AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { UI_ITEM_TITLE_LIMIT, type UiPageMessage, type UiSideContext } from "@molis-ai/molis-work-contracts/platform/ui";
import { boardGoesOn, followConversationBoard, t as uiText, type BoardHand, type BoardNow, type ConversationBoardState } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { BoardAnswer, BoardAsk } from "../workbench.js";
import { stepOfTask } from "../../active-steps.js";
import { subtaskDescription } from "../subagents.js";
import { sessionTitle } from "../dom.js";
import { boardActions, childIdOf, drawTasks, glanceHtml, type OpenedStages } from "../task-lines.js";
import { loadEarlier, readCurrent } from "./read.js";
import type { Page } from "./page.js";
import { api, focusWhenHere, roundActive, sessionPath, status, untilHand } from "./helpers.js";
import { continueRound } from "./configuration.js";
import { uncoverConversation } from "./report.js";
import type { SessionData } from "./shapes.js";

/** The conversation's task board as the page follows it (91-2T), and the right column that shows it. */
export interface BoardFollow {
  readonly session: { readonly runtime_id: string; readonly session_id: string };
  state: ConversationBoardState;
  readonly opened: OpenedStages;
  /** Where the person's hand is on the board where it has the conversation's tab. */
  readonly hand: BoardHand;
  /** Nothing was being worked on when the page last looked: work seen now began while the person is here. */
  quiet: boolean;
  readAgain: () => void;
  stop: () => void;
}

/** From this width on the board goes beside the conversation; below it, it opens in a tab of the conversation. */
const ROOM_BESIDE = 720;

/** The board's tasks as last read; undefined while the board is not read yet. */
export const listedOf = (page: Page): readonly AgentBoardTask[] | undefined => { const state = page.s.board?.state; return state && state.kind !== "loading" ? state.view?.tasks : undefined; };
export const tasksOf = (page: Page): readonly AgentBoardTask[] => listedOf(page) ?? [];
/** Whether the board on show is freshly read from the Host (neither loading, unreadable, nor kept from before a cut). */
export const boardVerified = (page: Page): boolean => page.s.board?.state.kind === "board" && !page.s.board.state.offline;

/** The words of the person a step was added on (120-3), and the way back to them, while the conversation shows the round that read them. */
export function sourceOf(page: Page, { added_in }: AgentBoardTask): { readonly text: string; open(): void } | undefined {
  const source = added_in && page.host.receipts.source(page.turns, added_in.run_id, added_in.model_call_id);
  return source && { text: source.text, open: () => { page.s.taskPress?.abort(); clearWay(page); source.open(); } };
}

function openSource(page: Page, id: string) {
  const task = tasksOf(page).find(one => one.id === id);
  if (task) sourceOf(page, task)?.open();
}

/** The presses that let the AI go on outside the board: under the conversation's last round, and at a change made on a plan's own card. */
const WAY_ON = "[data-coding-continue],[data-coding-recover-continue],[data-coding-answered-go-on],[data-coding-plan-progress] [data-board-go-on]";
/** How the conversation stands, for its board: what is in its place, the conversation or a record, may have a press of its own in view. */
function boardNow(page: Page): BoardNow {
  const { root, s } = page, { lastRun } = s;
  if (roundActive(page)) return { round: lastRun!.ref.run_id };
  if ([...root.querySelectorAll(WAY_ON)].some(press => press.checkVisibility())) return { goesOn: "there" };
  return lastRun && isTerminalAgentPhase(lastRun.phase) && !s.recovery && !s.checkpointBusy && !s.unsettledWrite ? { goesOn: "here" } : {};
}
/** The same for a plan's own card, a record in the conversation's place: it has a press of its own once the person changed a step on it. */
export const planNow = (page: Page): BoardNow => roundActive(page) ? { round: page.s.lastRun!.ref.run_id } : {};

/** Answers what the column waits for once it is news: whose board, whose record is open, and how the conversation stands. */
export function tellColumn(page: Page) {
  const { host, s } = page, asked = s.boardAsk;
  if (!asked) return;
  const answer: BoardAnswer = { session: s.board?.session ?? null, current: s.records.find(tab => tab.key === s.record)?.task ?? null, now: boardNow(page),
    sources: Object.fromEntries(tasksOf(page).flatMap(task => { const from = sourceOf(page, task); return from ? [[task.id, from.text]] : []; })) };
  if (JSON.stringify(answer) === asked.known) return;
  s.boardAsk = null;
  host.messages.send({ type: "molis:side-context-result", object_id: s.current, request_id: asked.request_id, answer });
}

/** The line at the conversation's end while the board is not beside it; the board itself where it has the conversation's tab. */
function drawBoard(page: Page) {
  const { host, q, root, s } = page, state = s.board?.state, view = state && state.kind !== "loading" ? state.view : undefined, place = q("[data-coding-tasks-line]");
  const html = !state || state.kind === "loading" || s.boardBeside ? "" : glanceHtml(state);
  if (place.dataset.drawn !== html) {
    const held = place.contains(document.activeElement);
    place.dataset.drawn = html;
    place.innerHTML = html;
    place.hidden = !html;
    if (held) place.querySelector("button")?.focus({ preventScroll: true });
  }
  // Work that begins while the person is here shows itself beside the conversation, once; putting the column away is theirs.
  if (view && s.board) {
    // Work handed to a sub-task has begun, also while that waits in line for its turn.
    const working = view.tasks.some(task => task.state === "running" || task.state === "waiting"
      || task.state === "queued" && task.holder?.kind === "session" && task.holder.relation === "subtask");
    if (working && s.board.quiet && !s.boardOffered.has(s.current) && root.clientWidth >= ROOM_BESIDE) {
      s.boardOffered.add(s.current);
      host.messages.send({ type: "molis:side-open", tab: "plugin", view: host.pluginId + "/tasks" });
    }
    s.board.quiet = !working;
  }
  if (s.records.length) page.refs.hooks.drawRecords(page);
}

/** The board where the conversation has no room beside it: in a tab of its own. */
export function drawBoardTab(page: Page) {
  const { board } = page.s, place = page.q("[data-coding-record-tasks]");
  if (board) drawTasks(place, board.state, board.opened, board.hand, boardNow(page), undefined, task => sourceOf(page, task)?.text);
}

export function stopBoard(page: Page) {
  const { s } = page;
  s.board?.stop();
  s.board = null;
}

/** After a reply ends its stream no longer carries child results. A handback can leave the task
 * running under the parent, so compare the holder and generation too. Only a session read can
 * confirm how the child ended. A title edit or another command receipt needs no such read. */
function childSteps(state: ConversationBoardState) {
  return state.kind === "loading" ? undefined : state.view?.tasks.flatMap(task => {
    const child = childIdOf(task);
    return child ? [[task.id, child, task.generation, task.state, task.attempt?.run_id, !!task.returned_by]] : [];
  });
}

/** Follows the board of the session on show; asked again for the same session it goes on as it is. */
export function followBoard(page: Page, { runtime_id, runtime_session_id: session_id }: SessionData["session"]) {
  const { host, lifetime, s } = page;
  if (!lifetime.visible || !runtime_id || !session_id || s.board?.session.session_id === session_id) return;
  stopBoard(page);
  const board: BoardFollow = { session: { runtime_id, session_id }, state: { kind: "loading" }, opened: {}, hand: {}, quiet: false, readAgain: () => undefined, stop: () => undefined };
  s.board = board;
  const followed = followConversationBoard(host.boards, board.session, state => {
    if (s.board !== board) return;
    const before = board.state;
    board.state = state;
    host.receipts.redraw(page.turns);
    drawBoard(page);
    tellColumn(page);
    if (state.kind === "board" && !state.offline && s.subagentGroups.some(group => group.children.some(child => child.state === "running"))
      && JSON.stringify(childSteps(before) ?? []) !== JSON.stringify(childSteps(state))) void readCurrent(page);
    // A running round brings its plan along. With none, a step changed on the board is on an open plan only once the session is read again.
    else if (state.kind === "board" && before.kind === "board" && before.view.version !== state.view.version && !roundActive(page)
      && s.records.some(tab => tab.key === s.record && tab.target.kind === "plan")) void readCurrent(page);
  });
  Object.assign(board, followed);
  tellColumn(page);
}

/** The plan a task is a step of, and the step: its cell is named by the plan and the step (`AgentStepBoard.plan`, its nodes), and no other is. */
export function planOf(page: Page, id: string) {
  const step = stepOfTask(id);
  for (const entry of [...page.s.planEntries].reverse()) {
    const { run_id: run, board } = entry, node = board?.nodes.find(node => `plan-${board.plan}.${node.id}` === step);
    if (node) return { run, entry, node };
  }
  return undefined;
}

/** A round not loaded yet is brought in a page at a time, as scrolling back would, before its record takes the conversation's place. */
async function loadRound(page: Page, run: string) {
  const { lifetime, s, turns } = page, id = s.current;
  for (let held = -1; !turns.querySelector(`:scope > [data-run="${CSS.escape(run)}"]`);) {
    // A page already on its way, as from scrolling, is waited for: until it is drawn, asking again brings nothing.
    while (s.current === id && s.pageLoading) await lifetime.nextFrame();
    if (s.current !== id || held === s.olderViews.size || !s.allRuns.find(item => item.ref.run_id === run)?.light) return;
    held = s.olderViews.size;
    await loadEarlier(page);
  }
}

/** A press that leads into the conversation begins, in place of the one before it; the answer says whether the person has gone on since. */
function pressed(page: Page): () => boolean {
  const { s } = page, session = s.current;
  s.taskPress?.abort();
  const press = s.taskPress = untilHand(page);
  return () => press.signal.aborted || s.current !== session;
}

/**
 * Where a task's record is: its subtask's conversation, its card where it waits for the person, what was done at it in the round doing it, the
 * plan it is a step of, or the other conversation it was handed to. `asks`: the round the column showed waiting for the person, whatever this page's board
 * says yet.
 */
export async function openTask(page: Page, id: string, asks?: string): Promise<void> {
  const { s } = page, gone = pressed(page);
  // What waits for the person is decided on its own card in the conversation.
  if (asks && await reachCard(page, asks, gone)) return;
  const task = tasksOf(page).find(one => one.id === id);
  if (!boardVerified(page)) { status(page, uiText.text("coding.records.offline"), true); return; }
  if (!task) return;
  // A session of another tool is on the platform's page for those; the board only says where it stands.
  // Neither is a plugin's background work: it opens in its own plugin.
  const elsewhere = task.holder?.kind === "external" || task.holder?.kind === "job" ? task.holder.open : undefined;
  if (elsewhere) { page.host.openItem(elsewhere.surface, elsewhere.id, task.title.length <= UI_ITEM_TITLE_LIMIT ? task.title : undefined); return; }
  const { holder, attempt } = task, child = childIdOf(task);
  const parentOf = () => s.subagentGroups.find(group => group.children.some(one => one.subagent_id === child))?.run_id;
  if (child) {
    // The board hears of a subtask before the page's last read of its session can: read again, then look in the rounds not loaded yet.
    if (!parentOf()) await readCurrent(page);
    // The subtasks of a round not loaded yet come with it.
    for (let held = -1; !parentOf() && !gone() && held !== s.olderViews.size;) { held = s.olderViews.size; await loadEarlier(page); }
    const run = parentOf();
    if (gone()) return;
    if (run) { await page.refs.hooks.openRecord(page, { kind: "child", run, child }, task.title, { task: id }); return; }
  }
  const run = attempt?.session_id === s.runtimeSessionId ? attempt.run_id : undefined;
  if (run) await loadRound(page, run);
  if (gone()) return;
  if (task.state === "waiting" && run && run !== asks && await reachCard(page, run, gone)) return;
  // One that waits for the person's decision is decided on its plan's own card; any other has a record of what was done at it.
  const plan = planOf(page, id);
  if (plan && (!run || task.state === "waiting")) { await page.refs.hooks.openRecord(page, { kind: "plan", run: plan.run }, task.title, { task: id, step: plan.node.id }); return; }
  if (run) { await page.refs.hooks.openRecord(page, { kind: "round", run }, task.title, { task: id }); return; }
  const other = holder?.kind === "session" ? s.state.sessions.find(item => item.runtime_session_id === holder.session_id) : undefined;
  if (other) { page.host.openItem(page.host.pluginId, other.session_id, sessionTitle(other)); return; }
  // Said in the conversation, too.
  uncoverConversation(page);
  status(page, uiText.text("coding.records.unavailable"), true);
}

/**
 * To the card a round waits on. The board hears of the question before a read of the session brings its card: read again, then look.
 * False when there is none; true when it is on show, or the person went on to something else meanwhile.
 */
async function reachCard(page: Page, run: string, gone: () => boolean): Promise<boolean> {
  await loadRound(page, run);
  if (gone() || toCard(page, run)) return true;
  // A step that waits after its round ended (blocked) asks nothing: no read would bring a card.
  const known = page.s.allRuns.find(item => item.ref.run_id === run);
  if (known && isTerminalOrReconcilingAgentPhase(known.phase)) return false;
  await readCurrent(page);
  return gone() || toCard(page, run);
}

/** The conversation is on show and stays where it is led, whatever stood over it or in its place. */
function clearWay(page: Page) {
  uncoverConversation(page);
  page.refs.hooks.showRecord(page, "");
  page.s.follow.release();
}

/** Brings a part of the conversation into view. */
function leadTo(page: Page, part: HTMLElement, block: ScrollLogicalPosition) {
  clearWay(page);
  part.scrollIntoView({ block });
}

/** Leads to a round in the conversation, with the keyboard on it; one not loaded yet is brought in first. */
export async function showRound(page: Page, run: string): Promise<void> {
  const gone = pressed(page);
  await loadRound(page, run);
  if (gone()) return;
  const round = page.turns.querySelector<HTMLElement>(`:scope > [data-run="${CSS.escape(run)}"]`);
  // It could not be brought in: the conversation already says why.
  if (!round) { uncoverConversation(page); return; }
  leadTo(page, round, "start");
  round.tabIndex = -1;
  round.focus({ preventScroll: true });
}

/** Brings the question or the approval a round waits on into view, in the conversation. */
function toCard(page: Page, run: string): boolean {
  const { turns } = page, find = () => turns.querySelector<HTMLElement>(`:scope > [data-run="${CSS.escape(run)}"] :is([data-coding-question], [data-coding-inline-review])`), card = find();
  if (!card) return false;
  leadTo(page, card, "center");
  focusWhenHere(page, () => find()?.querySelector<HTMLElement>(":is(input,textarea,select,button):enabled"));
  return true;
}

/** Opens a subtask's conversation from the round that handed it out. */
export const openChild = (page: Page, run: string, child: string) => page.refs.hooks.openRecord(page, { kind: "child", run, child },
  tasksOf(page).find(task => task.holder?.kind === "session" && task.holder.relation === "subtask" && task.holder.subagent_id === child)?.title
    ?? subtaskDescription(page.s.subagentGroups.flatMap(group => group.children).find(one => one.subagent_id === child)?.task).trim().split("\n")[0]!);

/** Sends the person's change of a step of the conversation on show, as they made it. */
export const changeStep = (page: Page, change: AgentBoardChange) => api<AgentBoardChangeResult>(page, sessionPath(page.s.current) + "/steps", "POST", { change });

/** 「接着做」 on the board: a round that stopped, or an unfinished plan, goes on from there; after one that ended well a round is asked for the rest of the list. */
export function goOnBoard(page: Page) {
  const run = [...page.turns.querySelectorAll<HTMLElement>("[data-coding-continue]")].at(-1)?.dataset.codingContinue;
  return run ? continueRound(page, run) : continueRound(page, null, { board_go_on: true });
}
/** The same press once the person has said what became of a write of an earlier round, also where the board has nothing for the AI. */
export const goOnAnswered = (page: Page) => boardGoesOn(tasksOf(page)) ? goOnBoard(page) : continueRound(page, null, { board_go_on: "answered" });

/** What the column asks, the line at the conversation's end, and the board in its tab. */
export function mountBoard(page: Page) {
  const { host, lifetime, q, s } = page, place = q("[data-coding-record-tasks]"), empty: OpenedStages = {};
  const open = (task: string, asks?: string) => void openTask(page, task, asks).catch(error => status(page, { error }));
  // Hidden, the page cannot hear the column go; the column asks again when the two are side by side once more.
  lifetime.whenVisible(() => () => { s.boardBeside = false; s.boardAsk = null; drawBoard(page); });
  lifetime.own(host.messages.listen((message: UiPageMessage) => {
    if (message.type !== "molis:side-context-command" || (message.context as UiSideContext).object_ref.id !== s.current) return;
    const command = message.command as BoardAsk;
    s.boardBeside = command.kind !== "away";
    if (command.kind === "watch") { s.boardAsk = { request_id: command.request_id, known: JSON.stringify(command.known) }; tellColumn(page); }
    else {
      if (command.kind === "open") open(command.task, command.asks);
      if (command.kind === "source") openSource(page, command.task);
      if (command.kind === "go-on") void goOnBoard(page);
      host.messages.send({ type: "molis:side-context-result", object_id: s.current, request_id: command.request_id });
    }
    drawBoard(page);
  }));
  const none: BoardHand = {};
  boardActions(place, lifetime, () => s.board?.opened ?? empty, () => s.board?.hand ?? none,
    { open: task => open(task), openSource: task => openSource(page, task), redraw: () => drawBoardTab(page), readAgain: () => s.board?.readAgain(), change: change => changeStep(page, change), goOn: () => goOnBoard(page) });
  // How long a task has run is said in minutes.
  lifetime.poll(() => { if (s.board) drawBoard(page); }, 30_000);
}

/** The line at the conversation's end: the board beside the conversation where there is room, else in a tab of it. */
export function showBoard(page: Page) {
  if (page.root.clientWidth >= ROOM_BESIDE) page.host.messages.send({ type: "molis:side-open", tab: "plugin", view: page.host.pluginId + "/tasks", focus: true });
  else void page.refs.hooks.openRecord(page, { kind: "board" }, uiText.text("coding.tasks.label"));
}

/** A step a receipt names: its record where it has one, else the board it stands on. */
export function showStep(page: Page, id: string) {
  const task = tasksOf(page).find(one => one.id === id);
  if (task && (task.attempt || task.returned_by || task.holder?.kind === "external" || task.holder?.kind === "job")) void openTask(page, id).catch(error => status(page, { error }));
  else showBoard(page);
}
