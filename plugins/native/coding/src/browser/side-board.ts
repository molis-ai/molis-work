import type { UiPageMessage, UiSideContext } from "@molis-ai/molis-work-contracts/platform/ui";
import { followConversationBoard, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { boardActions, boardHtml, paintBoard, type OpenedStages } from "./task-lines.js";
import type { CodingWorkbenchHost } from "./workbench.js";

/** What the conversation answers the column (main/board.ts): which runtime session its board belongs to, and the task whose record is open. */
export interface BoardAnswer { readonly session: { readonly runtime_id: string; readonly session_id: string } | null; readonly current: string | null }
/** What the column asks of the conversation: `watch` is answered once the answer differs from `known`; `away` says the column was put away. */
export type BoardAsk = { readonly request_id: string } & ({ readonly kind: "watch"; readonly known: BoardAnswer | null } | { readonly kind: "open"; readonly task: string } | { readonly kind: "away" });

/**
 * The task board of the Coding conversation in front, in the workbench's right column. It follows the board itself, on its own page grant;
 * the conversation tells it only whose board, and opens a task's record in its own tabs.
 */
export function mountSideBoard(host: CodingWorkbenchHost): void {
  const { root, scope, messages } = host;
  root.innerHTML = `<div class="coding-tasks" data-coding-tasks></div>`;
  const place = root.querySelector<HTMLElement>("[data-coding-tasks]")!, opened: OpenedStages = {};
  let context: UiSideContext | null = null, epoch = -1, answer: BoardAnswer | null = null, asked = "", shown = false, opening: { readonly request: string; readonly task: string } | undefined;
  let board: ReturnType<typeof followConversationBoard> | undefined, state: Parameters<typeof boardHtml>[0] = { kind: "loading" };

  const ask = (command: Omit<BoardAsk, "request_id"> & Record<string, unknown>, focus = false) => {
    if (!context) return "";
    const request_id = crypto.randomUUID();
    messages.send({ type: "molis:side-context-command", context_epoch: epoch, ...(focus ? { focus } : {}), command: { request_id, ...command } });
    return request_id;
  };
  const open = (task: string) => { opening = { request: ask({ kind: "open", task }, true), task }; };
  const watch = () => { asked = ask({ kind: "watch", known: answer }); };
  const draw = () => {
    // Not answered yet is not "no tasks": nothing is said until the conversation says whose board it is.
    if (context && !answer) { paintBoard(place, ""); return; }
    const empty = !answer?.session || state.kind === "board" && !state.view.tasks.length;
    paintBoard(place, empty ? `<p class="mw-tasks__notice">${t(context ? "coding.tasks.none" : "coding.tasks.no-conversation")}</p>` : boardHtml(state, opened, answer?.current ?? undefined));
  };
  const follow = () => {
    board?.stop();
    board = undefined;
    state = { kind: "loading" };
    if (shown && answer?.session) board = followConversationBoard(host.boards, answer.session, next => { state = next; draw(); });
    draw();
  };
  const receive = (message: UiPageMessage) => {
    if (message.type === "molis:side-context") {
      const next = message.context as UiSideContext | null, at = Number(message.context_epoch);
      if (at < epoch) return;
      const same = Boolean(context && next?.object_ref.id === context.object_ref.id);
      context = next; epoch = at;
      if (!same) { answer = null; opening = undefined; for (const stage of Object.keys(opened)) delete opened[stage]; follow(); }
      // The shell forgets an ask when the conversation moves (another object, tab or pane), without a word: asked again under each context.
      if (shown) watch();
    } else if (message.type === "molis:side-context-result" && message.request_id === asked) {
      asked = "";
      if (!message.stale && message.object_id === context?.object_ref.id) {
        const next = message.answer as BoardAnswer, moved = JSON.stringify(next.session) !== JSON.stringify(answer?.session);
        answer = next;
        if (moved) follow(); else draw();
      }
      if (shown) watch();
    } else if (message.type === "molis:side-context-result" && message.request_id === opening?.request) {
      const { task } = opening!;
      opening = undefined;
      if (message.stale) open(task);
    }
  };
  const actions = boardActions(place, opened, { redraw: draw, open, readAgain: () => board?.readAgain() });
  place.addEventListener("click", actions.click, { signal: scope.signal });
  place.addEventListener("keydown", actions.keydown, { signal: scope.signal });
  scope.own(messages.listen(receive));
  scope.whenVisible(signal => {
    shown = true;
    messages.send({ type: "molis:side-ready" });
    follow();
    if (context) watch();
    // How long a task has run is said in minutes.
    const clock = setInterval(draw, 30_000);
    signal.addEventListener("abort", () => clearInterval(clock), { once: true });
    return () => { shown = false; asked = ""; ask({ kind: "away" }); follow(); };
  });
}
