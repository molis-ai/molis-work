import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import type { InputReceipts, InputReceiptTurn } from "@molis-ai/molis-work-design-system";
import type { Draft } from "./drafts.js";
import type { Api, Problem, Put, ReadText, Round, View } from "./types.js";

/** Bound to the exact question seen, even when two ids contain colons. */
export const questionKey = (run: string, question: { pending_id: string; pending_revision?: number }) =>
  JSON.stringify([run, question.pending_id, question.pending_revision]);

export const createReceipts = ({
  readText, shared, chip, api, work, reload,
}: { readText: ReadText; shared: InputReceipts; chip: HTMLElement; api: Api; work(): string | null; reload(): void }) => {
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
  const lost = (error: Problem) => { throw error.code === UI_HOST_CLIENT_CODES.outcomeUnknown ? new Error(readText("workbench.assistant-send.not-confirmed-connection-dropped-reply-couldn-t-be")) : error; };
  const act = (round: Round | null | undefined) => round && round.run_id ? {
    withdraw: (input_id: string) => api("/works/" + encodeURIComponent(work()!) + "/control", "POST", { kind: "withdraw", run_id: round!.run_id, input_id }).then(() => "", lost).finally(reload),
    correct: (about: string, text: string, key: string) => api<{ outcome: string }>("/send", "POST", { work_id: work(), text, about, request_id: key }).then((res) => res.outcome === "queued" ? readText("workbench.assistant-send.saved-takes-effect-next-turn") : "", lost).finally(reload),
  } : undefined;
  return {
    /** The receipt under one of the person's supplements, placed after it; none for anything else. The thread is its surface. */
    line(thread: HTMLElement, node: HTMLElement, put: Put, turn: InputReceiptTurn, round: Round) {
      const key = "receipt:" + turn.turn_id, line = shared.line(thread, turn, round, act(round));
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
    submitted() {
      const owner = draft, editing = owner && writing.get(owner);
      if (owner) writing.delete(owner);
      return (sent: boolean) => {
        if (!owner || !editing || writing.has(owner)) return;
        if (!sent) writing.set(owner, editing);
        if (owner === draft) select();
      };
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
      const round = view?.rounds.at(-1), tray = round ? shared.tray(thread, view!.queued_inputs, round, act(round)) : null;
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
