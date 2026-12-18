import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantRoundChange, AssistantStreamFrame, AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { followConversationBoard, type ConversationBoardState } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readEventStream } from "../event-stream.js";
import type { Host, Round, Session, StableReply, View } from "./types.js";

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
      case "phase": next.phase = change.phase; next.retry_wait = change.retry_wait; break;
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
  // Only assistant rounds page. The executor window is already complete and can
  // contain older sessions on either side of the assistant cursor.
  const start = previous.rounds.findIndex(round => round.executor !== "plugin" && round.run_id === view.earlier_rounds);
  if (start <= 0) return view;
  const earlier = previous.rounds.slice(0, start).filter(round => round.executor !== "plugin");
  if (!earlier.length) return view;
  const rounds = [...earlier, ...view.rounds].sort((a, b) => a.started_at.localeCompare(b.started_at));
  return { ...view, rounds, earlier_rounds: previous.earlier_rounds };
}

interface Reader {
  session: Session;
  route: Host["route"];
  snapshot(reopened?: boolean): void;
  changed(round: Round, textOnly: boolean, stable: StableReply): void;
  board(state?: ConversationBoardState): void;
  subtasks(): void;
  offline(lost: boolean): void;
  removed(id: string): void;
  handedOver(): void;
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
  let stopped = false, frame = 0, textOnly = true, version = -1;
  let stable: StableReply;
  const current = () => !stopped && id === session.curId;
  let first: Promise<void>;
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
          reader.handedOver();
          return;
        }
        if (event.type === "snapshot") {
          const next = event.view as View;
          if (next.work.work_id !== id || next.work.session_id !== conversation || next.work.scope.project_id !== project) return removed();
          cancelPaint();
          session.view = replaceWindow(ready ? session.view : null, next);
          reader.offline(false);
          reader.snapshot(!ready);
          ready = true;
          received();
          return;
        }
        if (!ready || session.view?.work.work_id !== id) throw new Error("Missing Assistant snapshot");
        if (event.type === "board") {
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
      return () => { controller.abort(); cancelPaint(); received(); };
    },
  }, { session_id: conversation, runtime_id: "prologue" }, state => { if (current()) reader.board(state); });
  function stop() {
    if (stopped) return;
    stopped = true;
    subscription.stop();
    reader.offline(false);
    reader.board();
  }
  return { id, get first() { return first; }, stop,
    readAgain() { subscription.readAgain(); return first; } };
}
