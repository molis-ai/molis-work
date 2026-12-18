import { codeOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import type { InputReceipts, InputReceiptTurn } from "@molis-ai/molis-work-design-system";
import type { Draft } from "./drafts.js";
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

/** Bound to the exact question seen, even when two ids contain colons. */
export const questionKey = (run: string, question: { pending_id: string; pending_revision?: number }) =>
  JSON.stringify([run, question.pending_id, question.pending_revision]);

// History includes former executors. Only the current session can receive
// the person's answer, supplement or queue withdrawal.
const carries = (round: Round, executor: View["work"]["executor"]["kind"]) => (round.executor ?? "assistant") === executor;
export function inputRound(view: View) {
  for (let i = view.rounds.length - 1; i >= 0; i--) {
    const round = view.rounds[i]!;
    if (carries(round, view.work.executor.kind)) return round;
  }
}

export const createReceipts = ({
  readText, shared, chip, api, work, reload, check,
}: { readText: ReadText; shared: InputReceipts; chip: HTMLElement; api: Api; work(): string | null; reload(refresh: boolean): void;
  check(workId: string, key: string): Promise<"sent" | "not-sent" | "unknown"> }) => {
  const CHOICES = { answer: "workbench.assistant-send.answer-questions-above", draft: "workbench.assistant-send.write-into-form", steer: "workbench.assistant-send.add-turn" };
  const NEXT = { answer: "workbench.assistant-send.switch-to-answer", draft: "workbench.assistant-send.switch-to-draft", steer: "workbench.assistant-send.switch-to-steer" };
  let asked = "", ask: ReturnType<typeof question> = null, choice: "answer" | "steer" | "draft" = "answer", drawn = "", block: HTMLElement | null = null;
  const question = (round: Round | null | undefined) => {
    const waiting = round && round.phase === "awaiting-input" ? round.awaiting_input || [] : [];
    const found = waiting.find((item) => item.from_composer || item.draft_from_composer);
    return found ? { ...found, run_id: round!.run_id } : null;
  };
  const first = () => ask?.draft_from_composer ? "draft" : "answer";
  // Only an empty editor defaults to a new question. An answer already
  // being written stays bound to the exact question the person saw.
  const writing = new WeakMap<Draft, { id: string; choice: keyof typeof CHOICES }>();
  let draft: Draft | null = null;
  const expired = () => {
    const selected = draft && writing.get(draft);
    return Boolean(selected && selected.choice !== "steer" && selected.id !== asked);
  };
  const label = () => {
    const changed = expired();
    chip.hidden = !ask && !changed;
    if (chip.hidden) return;
    chip.textContent = changed ? readText("workbench.assistant-send.question-changed") : readText(CHOICES[choice]);
    chip.title = readText(NEXT[!changed && choice === "steer" ? first() : "steer"]);
  };
  const select = () => { choice = (draft && writing.get(draft))?.choice ?? first(); label(); };
  chip.addEventListener("click", () => {
    choice = !expired() && choice === "steer" ? first() : "steer";
    if (draft && writing.has(draft)) writing.set(draft, { id: asked, choice });
    label();
  });
  let generation = 0;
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
  return {
    release(thread: HTMLElement) {
      generation++;
      shared.release(thread);
      block?.remove(); block = null; drawn = "";
    },
    /** The receipt under one of the person's supplements, placed after it; none for anything else. The thread is its surface. */
    line(thread: HTMLElement, node: HTMLElement, put: Put, turn: InputReceiptTurn, round: Round, executor: View["work"]["executor"]["kind"]) {
      const active = carries(round, executor);
      const key = "receipt:" + turn.turn_id, line = shared.line(thread, turn, round, active ? act(round) : undefined);
      const drawn = [...node.children].find((child) => (child as HTMLElement).dataset.entry === key);
      if (!line) { drawn?.remove(); return; }
      // A note drawn again is a new node for the same turn: it replaces the one already there rather than adding another.
      if (drawn && drawn !== line) drawn.remove();
      line.dataset.entry = key; put(line);
    },
    bind(next: Draft | null) { draft = next; select(); },
    edit(hasText: boolean, restored = false) {
      if (!draft) return;
      if (!hasText) {
        const wasExpired = expired();
        writing.delete(draft);
        if (!ask || wasExpired) select();
        return;
      }
      if (!writing.has(draft)) {
        writing.set(draft, { id: asked, choice: ask && !restored ? choice : "steer" });
        select();
      }
    },
    captureTarget() {
      const owner = draft;
      if (!owner) return;
      const editing = writing.get(owner);
      return () => {
        if (editing) writing.set(owner, editing);
        else writing.delete(owner);
        if (owner === draft) select();
      };
    },
    submitted(owner: Draft) {
      writing.delete(owner);
      if (owner === draft) select();
    },
    expired,
    /** Reads the round's question the composer can answer or fill. */
    paint(round?: Round | null) {
      ask = question(round); const id = ask ? questionKey(ask.run_id, ask) : "";
      if (id !== asked) { asked = id; select(); }
      else if (!ask && !expired()) chip.hidden = true;
    },
    /** What the next Send does while the chip shows; nothing otherwise (the words go to the round as a supplement). */
    target: () => chip.hidden || expired() || choice === "draft" ? undefined : choice,
    answerTo: () => ({ run_id: ask!.run_id, pending_id: ask!.pending_id, pending_revision: ask!.pending_revision! }),
    /** The question whose draft the next Send fills instead. */
    into: () => !chip.hidden && !expired() && choice === "draft" ? ask : null,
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
      if (block) put(block);
    },
  };
};
