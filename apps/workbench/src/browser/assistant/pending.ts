import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import { el } from "./stage.js";
import type { ReadText, Session } from "./types.js";

/** Only transient DOM, keyed by the same submission and input identities as
 * the receipt. An opening or a supplement can stream in before the POST returns. */
export function pendingMessages(thread: HTMLElement, session: Session, say: ReadText, spinner: (state: string) => HTMLElement) {
  const pending = new Map<string, {
    key: string; node: HTMLElement; bubble: HTMLElement; mark: HTMLElement; words: HTMLElement;
    here(): boolean; origin: string | null; work?: string;
  }>();
  const finish = (id: string) => {
    const row = pending.get(id);
    if (!row) return;
    pending.delete(id);
    row.node.remove();
    return row.bubble;
  };
  const draw = () => {
    let shown = false;
    for (const row of pending.values()) {
      if (row.work ? session.curId !== row.work : !row.here()) { row.node.remove(); continue; }
      shown = true;
      if (row.node.parentElement !== thread) thread.append(row.node);
    }
    thread.toggleAttribute("data-posting", shown);
  };
  const start = (id: string, request: string, text: string, here: () => boolean) => {
    const node = el("section", "assistant-round"), bubble = el("div", "assistant-msg assistant-msg--user", text);
    const feedback = el("div", "assistant-activity"), mark = spinner("running"), words = el("span", "", say("workbench.assistant-send.sending"));
    feedback.setAttribute("role", "status");
    node.dataset.pending = id; bubble.dataset.fresh = ""; bubble.dataset.text = text;
    feedback.append(mark, words); node.append(bubble, feedback);
    pending.set(id, { node, bubble, mark, words, here, origin: session.curId, key: "send." + request });
    draw();
  };
  const settle = (id: string, outcome?: AssistantSendResult | "unknown") => {
    const row = pending.get(id);
    if (!row) return;
    if (outcome === "unknown") {
      row.mark.dataset.mwState = "verify";
      row.words.textContent = say("workbench.assistant-send.check-first");
    } else if (outcome && (outcome.outcome === "started" || outcome.outcome === "steered") && row.here()) {
      row.work = outcome.work.work_id;
      row.mark.dataset.mwState = "round-ended";
      row.words.textContent = say("workbench.assistant-send.received");
    } else finish(id);
    draw();
  };
  return {
    start, settle, draw,
    take(id?: string, key?: string) {
      if (!pending.size) return;
      const found = key ? [...pending].find(([, row]) => row.key === key)?.[0] : id;
      const row = found && pending.get(found);
      if (!row || (row.work ? session.curId !== row.work : !row.here())) return;
      const bubble = finish(found);
      draw();
      return bubble;
    },
    clear(work?: string) {
      for (const [id, row] of pending) if (!work || row.origin === work || row.work === work) finish(id);
      draw();
    },
  };
}
