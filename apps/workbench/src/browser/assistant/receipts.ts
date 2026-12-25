import { codeOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import type { InputReceipts, InputReceiptTurn } from "@molis-ai/molis-work-design-system";
import type { AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { stepsAddedOn } from "@molis-ai/molis-work-plugin-sdk/ui";
import { boardWords } from "./work-stream.js";
import type { Api, Problem, Put, ReadText, Round, View } from "./types.js";

/** A parked earlier turn (AC-07) refused this input before dispatch. Its recovery belongs to the original card. */
export const needsReceiptCheck = (error: unknown) => stepOf(error) === "check_result" && codeOf(error) !== "assistant.needs_check";

/** A Send needs its outcome, destination and, when submitted, the winning attempt. */
export function requireSendReceipt(value: unknown, readText: ReadText, submission?: string) {
  const result = value as AssistantSendResult | null;
  if (!result?.work?.work_id || !result.outcome || (submission && !result.submission_id)) {
    throw Object.assign(new Error(readText("workbench.assistant-send.pending-request")), {
      code: UI_HOST_CLIENT_CODES.invalidResponse, recovery: "check_result",
    });
  }
}

// History includes former executors. Only the current session can receive
// the person's supplement or queue withdrawal.
const carries = (round: Round, executor: View["work"]["executor"]["kind"]) => (round.executor ?? "assistant") === executor;
export function inputRound(view: View) {
  for (let i = view.rounds.length - 1; i >= 0; i--) {
    const round = view.rounds[i]!;
    if (carries(round, view.work.executor.kind)) return round;
  }
}

export const createReceipts = ({
  readText, shared, api, work, tasks, openStep, drawBoard, reload, check,
}: { readText: ReadText; shared: InputReceipts; api: Api; work(): string | null; reload(refresh: boolean): void;
  /** The conversation's board as last read; undefined until it is. */ tasks(): readonly AgentBoardTask[] | undefined; openStep(id: string): void; drawBoard(): void;
  check(workId: string, key: string): Promise<"sent" | "not-sent" | "unknown"> }) => {
  let drawn = "", block: HTMLElement | null = null, generation = 0, reads = "[]";
  const words = boardWords(readText).states;
  const act = (round: Round | null | undefined) => {
    const id = work(), run = round?.run_id, at = generation;
    if (!run || !id) return;
    const current = () => generation === at && work() === id;
    const requireCurrent = () => { if (!current()) throw new Error(readText("workbench.assistant-stream.closed")); };
    const lost = (error: Problem, key?: string): never => {
      if (!needsReceiptCheck(error)) throw error;
      const pending = new Error(readText("workbench.assistant-send.pending-request"));
      if (!key) throw pending;
      throw Object.assign(pending, { checkSend() { requireCurrent(); return check(id, key); } });
    };
    return {
      async withdraw(input_id: string) {
        requireCurrent();
        try { await api("/works/" + encodeURIComponent(id) + "/control", "POST", { kind: "withdraw", run_id: run, input_id }); return ""; }
        catch (error) { return lost(error as Problem); }
        finally { if (current()) reload(true); }
      },
      async correct(about: string, text: string, key: string) {
        requireCurrent();
        try {
          const result = await api<{ outcome: string }>("/send", "POST", { work_id: id, text, about, request_id: key });
          return result.outcome === "queued" ? readText("workbench.assistant-send.saved-takes-effect-next-turn") : "";
        } catch (error) { return lost(error as Problem, key); }
        finally { if (current()) reload(false); }
      },
    };
  };
  /** The delivery note says of each supplement what its receipt says was added. */
  const sayAdded = (thread: HTMLElement) => {
    for (const place of block?.querySelectorAll<HTMLElement>("[data-input-added]") ?? []) {
      const added = shared.added(thread, place.dataset.inputAdded!), text = added && " · " + added;
      if (place.textContent !== text) place.textContent = text;
    }
  };
  /**
   * The rounds are drawn. Which words were read by which reply comes with a round and the steps with the board, in either order: once other
   * words are known to be read, the receipts beside them and the steps' own places are read again.
   */
  const settle = (thread: HTMLElement, view: View | null) => {
    const now = JSON.stringify(view?.rounds.flatMap(round => round.turns.flatMap(turn => turn.steer?.read_by ? [[round.run_id, turn.steer.id, turn.steer.read_by]] : [])) ?? []);
    if (now === reads) return;
    reads = now;
    shared.redraw(thread); drawBoard();
  };
  return {
    settle,
    /** The words a step was added on, and the way to them: only where the conversation shows the round that read them. */
    source(thread: HTMLElement, { added_in }: AgentBoardTask) {
      return added_in && shared.source(thread, added_in.run_id, added_in.model_call_id);
    },
    /** The board moved: a step a receipt names may stand elsewhere now. */
    redraw(thread: HTMLElement) { shared.redraw(thread); sayAdded(thread); },
    release(thread: HTMLElement) {
      generation++;
      shared.release(thread);
      block?.remove(); block = null; drawn = ""; reads = "[]";
    },
    /** The receipt under one of the person's supplements, placed after it; none for anything else. The thread is its surface. */
    line(thread: HTMLElement, node: HTMLElement, put: Put, turn: InputReceiptTurn, round: Round, executor: View["work"]["executor"]["kind"]) {
      const active = carries(round, executor);
      const key = "receipt:" + turn.turn_id, run_id = round.run_id;
      const line = shared.line(thread, turn, { run_id, awaiting_input: round.awaiting_input, openStep,
        added: (read_by) => { const listed = tasks(); return listed && stepsAddedOn(run_id, read_by, listed).map(({ id, title, state }) => ({ id, title, state: words[state] })); } }, active ? act(round) : undefined);
      const drawn = [...node.children].find((child) => (child as HTMLElement).dataset.entry === key);
      if (!line) { drawn?.remove(); return; }
      // A note drawn again is a new node for the same turn: it replaces the one already there rather than adding another.
      if (drawn && drawn !== line) drawn.remove();
      line.dataset.entry = key; put(line);
    },
    /**
     * After the rounds are drawn: what is still open in the work (the tray; its queue left out when not read), then the
     * work's delivery note.
     */
    after(thread: HTMLElement, put: Put, view: View | null) {
      const round = view && inputRound(view);
      const tray = view ? shared.tray(thread, view.queued_inputs, round ?? undefined, act(round)) : null;
      if (tray) put(tray); else thread.querySelector<HTMLElement>(":scope > .mw-tray")?.remove();
      const note = view?.delivery_html || "";
      if (note !== drawn) {
        drawn = note; block?.remove(); block = null;
        if (note) {
          block = Object.assign(document.createElement("div"), { innerHTML: note  }).firstChild as HTMLElement;
          block.onclick = (e) => { const one = (e.target as HTMLElement).closest<HTMLElement>("[data-input]"); one && shared.link(thread, one.dataset.input!)?.click(); };
        }
      }
      settle(thread, view);
      sayAdded(thread);
      if (block) put(block);
    },
  };
};
