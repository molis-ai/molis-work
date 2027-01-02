import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentBoardHolder, AgentBoardTask, AgentBoardTaskState } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantRoundChange, AssistantStreamFrame, AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ScrollFollower } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import {
  conversationTaskLines, conversationTaskProgress, foldTaskLines, followConversationBoard, renderButton,
  renderBoardFoot, renderTaskBoard, renderTaskGlance, renderTaskMark, runStateText, type BoardHand, type ConversationBoardState, type TaskLine, type TaskWorker,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { showAssistant } from "../assistant-shown.js";
import { readEventStream, REST_AFTER_MS } from "../browser-utils.js";
import { boardDoneWhenHtml } from "./board-done-when.js";
import { withoutCardRoom } from "./card-room.js";
import type { Host, ReadText, Round, Session, StableReply, View } from "./types.js";
import { waitNeedsPerson, waitOnBoard } from "./wait-words.js";

function tail<T>(old: T[], next: { from: number; entries: readonly T[] }) {
  if (!Number.isSafeInteger(next.from) || next.from < 0 || next.from > old.length) throw new Error("Missing Assistant entries");
  return old.slice(0, next.from).concat(next.entries);
}

/** Apply a complete frame or none of it. A gap requires a fresh authorised snapshot,
 * never a second execution of the person's message. */
export function applyRound(round: Round, changes: readonly AssistantRoundChange[]): Round {
  const next = { ...round };
  for (const change of changes) {
    switch (change.type) {
      case "turn-delta": {
        const last = next.turns.at(-1), html = last?.html ?? "";
        if (!last || last.kind !== "assistant" || last.turn_id !== change.turn_id || last.text.length !== change.from
          || !Number.isSafeInteger(change.html.from) || change.html.from < 0 || change.html.from > html.length) throw new Error("Missing Assistant text");
        next.turns = next.turns.slice(0, -1);
        next.turns.push({ ...last, text: last.text + change.text, html: html.slice(0, change.html.from) + change.html.html });
        break;
      }
      case "turns": next.turns = tail(next.turns, change.tail); break;
      case "activity-upsert": next.activity = tail(next.activity, change.tail); break;
      case "phase": next.phase = change.phase; next.retry_wait = change.retry_wait; next.surface_wait = change.surface_wait; break;
      case "usage": next.usage = change.usage; break;
      default: throw new Error("Unknown Assistant change");
    }
  }
  return next;
}

/** Keep only earlier pages already opened in this same, continuously authorised
 * subscription. A new session or a reconnect reads its own pages. */
export function replaceWindow(previous: View | null, view: View) {
  if (!previous || previous.work.work_id !== view.work.work_id || !view.earlier_rounds) return view;
  const earlier = previous.rounds.slice(0, Math.max(0, previous.rounds.findIndex(round => round.run_id === view.earlier_rounds)));
  if (!earlier.length) return view;
  const rounds = [...earlier, ...view.rounds];
  // The new view has the objects of its own rounds. What the earlier ones were given and made stays with them, as it was last read.
  const nameOf = ({ kind, id }: { kind: string; id: string }) => JSON.stringify([kind, id]), related = (object: View["objects"][number]) => object.relation + nameOf(object.subject), known = new Set(view.objects.map(related));
  const theirs = new Set(earlier.flatMap(round => [...(round.made ?? []).map(item => nameOf(item.subject)), ...round.materials.flatMap(item => item.object ? [nameOf(item.object)] : [])]));
  const objects = [...view.objects, ...previous.objects.filter(object => theirs.has(nameOf(object.subject)) && !known.has(related(object)))];
  // So does what was found in what came back to them.
  const shown = new Set(earlier.map(round => round.run_id)), looks = [...(previous.looks ?? []).filter(one => shown.has(one.run_id)), ...view.looks ?? []];
  return { ...view, rounds, objects, ...(looks.length ? { looks } : {}), earlier_rounds: previous.earlier_rounds };
}

interface Reader {
  session: Session;
  route: Host["route"];
  snapshot(reopened?: boolean): void;
  changed(round: Round, textOnly: boolean, stable: StableReply): void;
  board(state?: ConversationBoardState): void;
  subtasks(): void;
  offline(lost: boolean): void;
  reconnected(id: string): void;
  removed(id: string): void;
  ended(): void;
}

/** The chooser can show personal work while a different project is selected. Its
 * actions, history, children and original materials stay at the work's own address. */
export function workRoute(project: string, session: Session, route: Host["route"], path: string) {
  return session.project?.id === project ? route(path)
    : project === PERSONAL_SPACE_PROJECT_ID ? path : "/projects/" + encodeURIComponent(project) + path;
}

export function workUrl(work: AssistantWork, session: Session, route: Host["route"], suffix: string) {
  return workRoute(work.scope.project_id, session, route, "/api/assistant/works/" + encodeURIComponent(work.work_id) + suffix);
}

export function followPersonalWork(work: AssistantWork, reader: Reader) {
  const { session } = reader, id = work.work_id, conversation = work.session_id!, project = work.scope.project_id;
  const url = workUrl(work, session, reader.route, "/stream");
  let stopped = false, frame = 0, textOnly = true, version = -1, interrupted = false;
  let stable: StableReply;
  const current = () => !stopped && id === session.curId;
  let first: Promise<void>;
  // A tab nobody has looked at for a while gives its connection back (the browser has six for all of them) and reads the conversation
  // whole again when it is looked at.
  let rest: ReturnType<typeof setTimeout> | undefined, resting = false, release: (() => void) | undefined;
  const cancelPaint = () => { cancelAnimationFrame(frame); frame = 0; textOnly = true; stable = undefined; };
  const paint = () => {
    frame = 0;
    const round = session.view?.rounds.at(-1);
    if (current() && round && session.view?.work.work_id === id) reader.changed(round, textOnly, textOnly ? stable : undefined);
    stable = undefined;
    textOnly = true;
  };
  // The public board follower owns the reconnection timer. Board and text share its
  // one transport and lifetime, including after the parent round has finished.
  const subscription = followConversationBoard({
    follow(_session, receive, unreadable, done) {
      if (resting) { first = Promise.resolve(); return () => {}; }
      const controller = new AbortController(), { signal } = controller;
      let sequence = 0, ready = false;
      let received!: () => void;
      first = new Promise<void>(resolve => { received = resolve; });
      const live = () => current() && !signal.aborted;
      const removed = () => {
        if (!live()) return;
        stop();
        reader.removed(id);
      };
      const message = (data: string) => {
        if (!live()) return;
        const event = JSON.parse(data) as AssistantStreamFrame;
        if (event.sequence <= sequence) return;
        if (event.sequence !== ++sequence) throw new Error("Missing Assistant frame");
        if (event.type === "clear") return removed();
        if (event.type === "end") {
          stop();
          reader.ended();
          return;
        }
        if (event.type === "snapshot") {
          const next = event.view as View;
          if (next.work.work_id !== id || next.work.session_id !== conversation || next.work.scope.project_id !== project) return removed();
          cancelPaint();
          session.view = replaceWindow(ready ? session.view : null, next);
          reader.offline(false);
          reader.snapshot(!ready);
          if (interrupted) { interrupted = false; reader.reconnected(id); }
          ready = true;
          received();
          return;
        }
        if (!ready || session.view?.work.work_id !== id) throw new Error("Missing Assistant snapshot");
        if (event.type === "names") showAssistant(event.shown);
        else if (event.type === "board") {
          if (event.board.type === "unreadable") { unreadable?.(); return; }
          const { view } = event.board;
          if (view.session_id !== conversation) return removed();
          if (view.version < version) return;
          version = view.version;
          receive(view);
        } else if (event.type === "subtasks") {
          session.view.sdk_subtasks = event.value;
          reader.subtasks();
        } else if (event.type === "round") {
          const rounds = session.view.rounds, last = rounds.at(-1);
          if (last?.run_id !== event.run_id) throw new Error("Missing Assistant round");
          rounds[rounds.length - 1] = applyRound(last, event.changes);
          // Frames combined before the next paint may only skip the prefix that
          // preceded the first delta, not one that was just sealed off-screen.
          stable ??= event.changes.find(change => change.type === "turn-delta")?.html;
          textOnly &&= event.changes.every(change => change.type === "turn-delta" || change.type === "usage");
          if (!frame) frame = requestAnimationFrame(paint);
        } else throw new Error("Assistant subscription ended");
      };
      const read = async () => {
        const response = await molisWorkRequest<Response>(url, { as: "response", control: true, signal, headers: { accept: "text/event-stream" } });
        if (!response.ok || !live() || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
          if ([401, 403, 404, 410].includes(response.status)) removed();
          await response.body?.cancel();
          return;
        }
        if (response.body) await readEventStream(response.body, { message });
      };
      const disconnected = () => {
        received();
        if (!live()) return;
        interrupted = true;
        reader.offline(true);
        done?.();
      };
      void read().then(disconnected, (error: unknown) => {
        if (live() && error instanceof Error && !(error instanceof DOMException)) {
          // Keep renderer failures visible to diagnostics instead of silently treating
          // every exception thrown while applying a frame as a network error.
          console.error("Assistant stream interrupted", error);
        }
        disconnected();
      });
      return release = () => { controller.abort(); cancelPaint(); received(); };
    },
  }, { session_id: conversation, runtime_id: "prologue" }, state => { if (current()) reader.board(state); });
  const onVisibility = () => {
    clearTimeout(rest);
    if (document.hidden) rest = setTimeout(() => { resting = true; release?.(); }, REST_AFTER_MS);
    else if (resting) { resting = false; subscription.readAgain(); }
  };
  document.addEventListener("visibilitychange", onVisibility);
  onVisibility();
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(rest);
    document.removeEventListener("visibilitychange", onVisibility);
    subscription.stop();
    reader.offline(false);
    reader.board();
  }
  return { id, get first() { return first; }, stop,
    readAgain() { subscription.readAgain(); return first; } };
}

export type Child = [work: string, parent?: string, subagent?: string];

/** Name, title and position are deliberately absent from all joins. A delegated
 * work can have several steps. Only its current step may accept new input. */
export function childOf(task: AgentBoardTask, view: View): Child | undefined {
  const who = task.holder;
  if (who?.kind !== "session" || task.attempt && task.attempt.session_id !== who.session_id) return;
  const previous = who.relation === "subtask" ? who : task.returned_by;
  if (previous) {
    const child = view.sdk_subtasks?.children?.find(one => one.subagent_id === previous.subagent_id && one.child_run?.session_id === previous.session_id);
    if (child) return [view.work.work_id, child.parent_run.run_id, child.subagent_id];
  }
  // A work it handed out is one of its own, whichever way the board names who does the step.
  const work = view.delegated?.find(one => one.steps?.some(step => step.task_id === task.id && step.session_id === who.session_id));
  if (work) return [work.work_id];
}

export function represented({ board, view }: Session, ...child: Child) {
  if (!view) return false;
  const key = JSON.stringify(child), held = !child[1] && view.delegated?.find(one => one.work_id === child[0] && one.by?.tool);
  // What another tool does is held by its session, which is what its line opens.
  if (held) return boardOf(board)?.tasks.some(task => held.steps?.some(step => step.task_id === task.id)) ?? false;
  return boardOf(board)?.tasks.some(task => JSON.stringify(childOf(task, view)) === key) ?? false;
}

const sdkRole = ([work, parent, id]: Child, view: View | null) => {
  const child = view?.work.work_id === work && view.sdk_subtasks?.children?.find(one => one.subagent_id === id && one.parent_run.run_id === parent);
  return child ? child.role_name || child.role_id : undefined;
};
/** What its record is called: a part by the words it was handed out with. Never who does it (`childWho`). */
export const childTitle = (child: Child, view: View | null) => child[2] ? sdkRole(child, view) : view?.delegated?.find(one => one.work_id === child[0])?.title;
/** Who does it: the role, or the plugin it went to. None named: the Assistant itself. */
export const childWho = (child: Child, view: View | null) => child[2] ? sdkRole(child, view) : view?.delegated?.find(one => one.work_id === child[0])?.by?.title;

const worker = (holder: AgentBoardHolder): TaskWorker => {
  if (holder.kind === "person") return { icon: "user", tone: "blue" };
  if (holder.kind === "role") return { icon: "user", tone: "purple" };
  if (holder.kind === "external") return { icon: "terminal" };
  if (holder.kind === "job") return { icon: "workflow" };
  if (holder.relation === "self") return { icon: "assistant" };
  return holder.relation === "subtask" ? { icon: "user", tone: "purple" } : { icon: "workflow" };
};

const alerts: readonly AgentBoardTaskState[] = ["waiting", "failed", "checking", "held", "unknown"];
const states: readonly AgentBoardTaskState[] = [...alerts, "running", "queued", "done", "skipped"];
export const boardWords = (say: ReadText) => ({
  states: {
    waiting: say("workbench.assistant-board.waiting"), failed: say("workbench.assistant-board.failed"),
    checking: say("workbench.assistant-board.checking"), held: say("workbench.assistant-board.held"),
    running: say("workbench.assistant-board.running"), queued: say("workbench.assistant-board.queued"),
    done: say("workbench.assistant-board.done"), skipped: say("workbench.assistant-board.skipped"), unknown: say("workbench.assistant-board.unknown"),
  },
  elapsed(ms: number) {
    const seconds = Math.floor(ms / 1000), minutes = Math.floor(seconds / 60);
    if (minutes >= 60) return say("workbench.assistant-board.hours", { n: Math.floor(minutes / 60) });
    if (minutes) return say("workbench.assistant-board.minutes", { n: minutes });
    return say("workbench.assistant-board.seconds", { n: seconds });
  },
  fresh: (count: number) => say("workbench.assistant-board.fresh", { count }),
});

export const boardOf = (state?: ConversationBoardState) => state && state.kind !== "loading" ? state.view : undefined;
export const verified = (state?: ConversationBoardState) => state?.kind === "board" && !state.offline;
const walk = (lines: readonly TaskLine[]): TaskLine[] => lines.flatMap(line => [line, ...walk(line.children ?? [])]);

/** Only fold preferences live here. All numbers, operations and marks are
 * recalculated together from the same version, including during reconnects. */
export function presentBoard(state: Exclude<ConversationBoardState, { kind: "loading" }>, view: View, say: ReadText, host: Host,
  opened: ReadonlyMap<string, boolean>, current?: string, focused?: string, hand?: BoardHand, source?: (task: AgentBoardTask) => string | undefined) {
  const offline = !verified(state), label = say("workbench.assistant-board.tasks");
  const last = state.at === undefined ? "" : globalThis.format.date(new Date(state.at).toISOString(), "time");
  const failure = state.kind === "unreadable" ? say("workbench.assistant-board.unreadable") : "";
  const notice = failure ? [failure, ...(last ? [say("workbench.assistant-board.pending", { time: last })] : [])].join(" ")
    : offline ? say("workbench.assistant-board.offline", { time: last }) : "";
  const retry = failure ? renderButton({ label: say("workbench.assistant-board.retry"), size: "sm", variant: "link", attrs: { "data-board-retry": true } }) : "";
  // A step that waits for something nobody has to bring about is under way for the board; one whose wait cannot go on by itself is the person's.
  const waits = new Map(offline ? [] : view.waits?.map(wait => [wait.node_id, wait] as const)), tasks = (state.view?.tasks ?? []).map(task => { const wait = waits.get(task.id); return wait && waitNeedsPerson(wait) ? { ...task, state: "waiting" as const } : task; });
  const words = boardWords(say), now = offline ? state.at ?? 0 : Date.now();
  const raw = state.view ? conversationTaskLines({ ...state.view, tasks }, { words, worker, now, current, ...(offline || !hand ? {} : { hand }), ...(source ? { source } : {}) }) : [];
  const models = new Map(tasks.map(task => [task.id, task]));
  const expansion = new Map(opened);
  for (const line of walk(raw)) {
    const task = models.get(line.id)!, who = task.holder, child = childOf(task, view);
    const name = child ? childWho(child, view) ?? say("workbench.common.assistant") : who?.kind === "session" && (who.relation === "self"
      ? view.work.character?.title || say("workbench.common.assistant") : who.relation === "conversation" && who.plugin_id && host.pluginTitle?.(who.plugin_id));
    // The Assistant's own steps, its helpers' too, say nobody: what is not said is its to do.
    if (name && (child ? !child[2] && childWho(child, view) : who?.kind === "session" && who.relation === "conversation")) line.by = name;
    // Given to somebody already, it does say so: a step nobody has begun is only quiet words, one that waits for its turn is under way for the person.
    if (child && !child[2] && line.state === "queued" && view.delegated?.some(one => one.work_id === child[0] && one.state === "queued")) line.note = line.stateLabel = runStateText("queued");
    if (name) line.attrs = { ...line.attrs, title: [say("workbench.assistant-board.owner", { task: line.name, who: name }), source?.(task)].filter(Boolean).join("\n") };
    const wait = line.phase ? undefined : waits.get(task.id);
    // It says what for, and a press goes to its line in the conversation, where the ways out are.
    if (wait) { const needs = waitNeedsPerson(wait); delete line.by; line.note = line.stateLabel = waitOnBoard(wait); line.opens = true; if (needs) line.attrs = { ...line.attrs, "data-alert": "waiting" }; else line.awaits = true; }
    if (line.children?.length && (line.phase || !line.opens)) {
      line.opens = true;
      line.attrs = { ...line.attrs, "data-board-group": "", "aria-expanded": "true" };
    } else {
      // A task that opens its own record has no separate disclosure control.
      if (line.children?.length) expansion.set(line.id, true);
      if (offline) line.opens = false;
      else if (child) line.opens = true;
    }
  }
  const lines = foldTaskLines(raw, {
    opened: Object.fromEntries(expansion), focused, finished: n => say("workbench.assistant-board.finished", { n }),
    finishedLabel: words.states.done, finishedAttrs: () => ({ "data-board-group": "" }),
    collapsed(line, children) {
      line.attrs = { ...line.attrs, "aria-expanded": "false" };
      const inside = walk(children);
      const flags = alerts.filter(flag => inside.some(row => row.state === flag));
      if (!flags.length) return line;
      const request = !offline && inside.find(row => row.state === "waiting" && row.opens);
      const note = globalThis.format.list.text(flags.map(flag => words.states[flag]));
      return { ...line, note, attrs: { ...line.attrs, "data-alert": flags[0], ...(request ? { "data-request-task": request.id } : {}) } };
    },
  });
  const body = renderTaskBoard({ label, lines, offline, notice, ...(offline || !hand ? {} : { foot: renderBoardFoot(hand, tasks) }) });
  const { counts, leaves } = conversationTaskProgress(tasks);
  // One left standing with all that it holds over is what there is to say, not what was done under it.
  const standing = tasks.filter(task => task.state === "held" && !leaves.includes(task) && !tasks.some(one => one.parent === task.id && !["done", "failed", "skipped"].includes(one.state)));
  counts.held += standing.length;
  const primary = states.map(flag => [...leaves, ...standing].find(row => row.state === flag)).find(Boolean);
  // Nothing is being done while all that is under way only waits.
  const awaits = counts.running > 0 && leaves.every(({ state, id }) => state !== "running" || waits.has(id)), worded = { ...words.states, ...(awaits ? { running: say("workbench.assistant-wait.state") } : {}) };
  const summary = globalThis.format.list.text(states.filter(flag => counts[flag]).map(flag => say("workbench.assistant-board.count", { state: worded[flag], n: counts[flag] })));
  const mark = offline ? "checking" : primary?.state ?? "queued", still = awaits && mark === "running";
  const title = notice || summary || label;
  // The leading dot alone cannot tell a person they are needed.
  const issues = alerts.filter(flag => counts[flag]);
  const more = issues.length ? globalThis.format.list.text(issues.map(flag => words.states[flag]))
    : counts.running > 1 ? say("workbench.assistant-board.more", { n: counts.running - 1 }) : undefined;
  return {
    doneWhen: state.view?.done_when ? boardDoneWhenHtml(state.view.done_when, id => models.get(id), say) : "",
    body, retry, title, mark,
    /** The conversation's own line in what the circle opens: the step it is at, and how many of its leaf steps are done. */
    own: { now: primary?.title || label, count: `${counts.done} / ${leaves.length}` },
    ring: renderTaskMark({ state: mark, label: title, plain: true, awaits: still }),
    glance: renderTaskGlance({ name: notice || primary?.title || label, state: mark, stateLabel: worded[mark], awaits: still,
      worker: primary?.holder ? worker(primary.holder) : undefined, more: offline ? undefined : more,
      attrs: { "data-board-open": "", title, "aria-label": title } }),
  };
}

type Position = { top: number; run?: string; offset?: number };

function bindReadingEvents(thread: HTMLElement, signal: AbortSignal, cancel: () => void, remember: () => void, read: () => void) {
  // An explicit gesture always takes precedence over a slow page read.
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    thread.addEventListener(type, cancel, { passive: true, signal, capture: true });
  }
  thread.addEventListener("scroll", remember, { passive: true, signal });
  window.addEventListener("pagehide", remember, { signal });
  thread.addEventListener("beforematch", event => {
    if (!(event.target instanceof Element)) return;
    read();
    for (let node = event.target.closest("details"); node; node = node.parentElement?.closest("details") ?? null) {
      node.open = true; node.dataset.userToggled = "";
    }
  }, { signal, capture: true });
  thread.addEventListener("click", event => {
    if (!(event.target instanceof Element)) return;
    const summary = event.target.closest("summary");
    if (summary?.parentElement) {
      summary.parentElement.dataset.userToggled = "";
      summary.nextElementSibling?.removeAttribute("hidden");
    }
    if (summary || event.target.closest(".assistant-msg-more, .assistant-code-more, .assistant-attachment, [data-assistant-object]")) read();
  }, { signal, capture: true });
}

/** A saved place contains only the run identity and pixel offsets. When newer
 * rounds have shifted the page boundary, locate that run in fresh authorised
 * history. A change of conversation never reuses old messages or grants. */
export function readingPlaces(thread: HTMLElement, panel: HTMLElement, session: Session, scoped: (name: string) => string,
  follow: () => ScrollFollower | undefined, signal: AbortSignal, earlier: () => Promise<void>) {
  let key = "", restore: Position | undefined, loading: Position | undefined, frame = 0;
  const rounds = () => thread.querySelectorAll<HTMLElement>(":scope > [data-round]");
  const position = (): Position => {
    const rows = rounds(), edge = thread.getBoundingClientRect().top;
    // In a long conversation only the row at the top of the viewport matters.
    let start = 0, end = rows.length;
    while (start < end) {
      const mid = Math.floor((start + end) / 2);
      if (rows[mid]!.getBoundingClientRect().bottom <= edge) start = mid + 1;
      else end = mid;
    }
    const row = rows[start];
    return { top: thread.scrollTop, run: row?.dataset.round, offset: row && row.getBoundingClientRect().top - edge };
  };
  // Capture the actual lead, including zero when reading beside a board.
  // Otherwise opening or retiring the board can move a selected sentence.
  const align = (state: ScrollFollower["state"]) => {
    if (state === "following") {
      thread.style.removeProperty("--reading-lead");
      panel.style.removeProperty("--reading-extent");
      panel.style.removeProperty("--reading-content");
      return;
    }
    if (!key || panel.hidden || panel.dataset.record || panel.hasAttribute("data-max")) return;
    // Measure once against the actual containing block. The dock can change height while
    // the person is reading, and switches between absolute and fixed placement on resize.
    withoutCardRoom(panel, () => {
      const height = panel.offsetHeight, extent = height + parseFloat(getComputedStyle(panel).bottom);
      if (!thread.scrollTop && thread.scrollHeight <= thread.clientHeight) {
        const lead = parseFloat(getComputedStyle(thread, "::before").marginTop);
        // Actions after the last message can scroll out of view. Counting them towards the minimum
        // would push the sentence up when a retry row appears. Keep the messages and their padding.
        const rows = rounds(), last = rows[rows.length - 1];
        const tail = last ? Math.max(0, thread.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom
          - parseFloat(getComputedStyle(thread).paddingBottom)) : 0;
        thread.style.setProperty("--reading-lead", lead + "px");
        panel.style.setProperty("--reading-content", height - lead - tail + "px");
      }
      // Long transcripts have no spare space, but the first/last board can still resize the sheet.
      if (extent > 0) panel.style.setProperty("--reading-extent", extent + "px");
    });
  };
  const remember = () => {
    const owner = follow();
    if (!key || !owner || restore || panel.hidden || panel.dataset.record) return;
    const state = owner.state;
    try {
      if (state === "following") sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(position()));
    } catch { /* The browser can disable session storage. Reading in place still works. */ }
  };
  const leave = () => {
    remember();
    key = ""; restore = loading = undefined; session.unseen = false;
    cancelAnimationFrame(frame); frame = 0;
    follow()?.resume();
  };
  const land = () => {
    frame = 0;
    if (!restore || panel.hidden) return;
    const wanted = restore;
    restore = undefined;
    const owner = follow();
    const row = wanted.run && [...rounds()].find(node => node.dataset.round === wanted.run);
    const top = row && wanted.offset !== undefined
      ? thread.scrollTop + row.getBoundingClientRect().top - thread.getBoundingClientRect().top - wanted.offset
      : wanted.top;
    owner?.restore(top);
    owner?.release();
  };
  const locate = async (wanted: Position) => {
    loading = wanted;
    while (wanted.run && restore === wanted && session.view?.earlier_rounds &&
      !session.view.rounds.some(round => round.run_id === wanted.run)) {
      const before = session.view.earlier_rounds;
      await earlier();
      if (before === session.view?.earlier_rounds) break;
    }
    if (loading !== wanted) return;
    loading = undefined;
    if (restore === wanted && !panel.hidden) frame = requestAnimationFrame(land);
  };
  const reopen = () => {
    if (key && !restore && !panel.hidden && !panel.dataset.record && follow()?.state === "detached") restore = position();
  };
  const show = () => {
    const next = session.curId && session.view?.work.work_id === session.curId
      ? scoped("reading:" + encodeURIComponent(JSON.stringify([session.curId, session.curEvent]))) : "";
    if (next !== key) {
      leave();
      key = next;
      if (!key) return;
      try {
        const saved = JSON.parse(sessionStorage.getItem(key) || "null");
        if (Number.isFinite(saved?.top)) restore = { top: saved.top,
          ...(typeof saved.run === "string" && Number.isFinite(saved.offset) ? { run: saved.run, offset: saved.offset } : {}) };
      } catch { /* No usable reading position. */ }
      if (restore) follow()?.release();
    }
    if (restore && !panel.hidden && !frame && loading !== restore) void locate(restore);
    return Boolean(restore);
  };
  /** Shows one round of the conversation in front from its first line, wherever it was left; one no longer in its history leaves the place alone. */
  const at = (run: string) => {
    if (!key) return;
    cancelAnimationFrame(frame); frame = 0;
    const top = thread.scrollTop;
    restore = { top, run, offset: 0 };
    follow()?.release();
    show();
  };
  const cancel = () => {
    if (!restore) return;
    restore = loading = undefined;
    cancelAnimationFrame(frame); frame = 0;
  };
  const read = () => { cancel(); follow()?.release(); };
  bindReadingEvents(thread, signal, cancel, remember, read);
  signal.addEventListener("abort", leave, { once: true });
  return { leave, show, at, remember, read, align, reopen };
}
