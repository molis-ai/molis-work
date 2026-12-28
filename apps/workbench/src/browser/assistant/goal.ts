import { workApiPath } from "./stage.js";
import type { createLayout } from "./strip.js";
import type { Api, Host, ReadText, Selection, Session, View } from "./types.js";
import { atRest, goOnRequest } from "./work-objects.js";
import { boardOf, verified } from "./work-stream.js";

interface GoalOptions {
  island: HTMLElement; session: Session; targeting: Selection; api: Api; readText: ReadText; host: Host;
  adoptView: (id: string, view: View) => boolean; layout: Pick<ReturnType<typeof createLayout>, "sideOpen" | "setSide">;
  signal: AbortSignal;
}

const OVER = new Set<string>(["done", "failed", "skipped"]);

/**
 * 「完成条件」 in 信息 (decision 129): one line that may stay empty, for the conversation in front or the one the next message starts. It is kept
 * as the person leaves it. Written when every step was already over, the Assistant looks at once whether something is still missing.
 */
export function createGoal({ island, session, targeting, api, readText, host, adoptView, layout, signal }: GoalOptions) {
  const box = island.querySelector<HTMLElement>("[data-info-goal]"), field = box?.querySelector("textarea");
  /** What the person has in the field and is not kept yet, and for which conversation. `sent`: it is on its way. */
  let typed: { readonly of: string | null; readonly words: string; sent?: boolean } | undefined;
  /** Undefined: this conversation keeps none, or it is not read yet. */
  const kept = () => session.curId === null ? targeting.nextGoal?.words ?? "" : session.view?.work.work_id === session.curId ? session.view.goal : undefined;
  const allOver = () => { const tasks = verified(session.board) ? boardOf(session.board)?.tasks : undefined; return Boolean(tasks?.length && tasks.every(task => OVER.has(task.state))); };
  const paint = () => {
    if (!box || !field) return;
    // Another conversation came to the front with the field never left: what stands in it is the last one's.
    if (typed && typed.of !== session.curId) { const left = typed; typed = undefined; void keep(left); }
    const now = kept();
    box.hidden = now === undefined && !typed;
    if (now !== undefined && !typed && field.value !== now) { field.value = now; window.molisFit?.(field); }
  };
  const keep = async (entry: NonNullable<typeof typed>) => {
    const { of, words } = entry;
    if (of === null) { if (typed === entry) typed = undefined; return; }
    if (entry.sent) return;
    entry.sent = true;
    try {
      const view = await api<View>(workApiPath(of, "/goal"), "POST", { goal: words });
      if (typed === entry) typed = undefined;
      if (!adoptView(of, view)) return;
      paint();
      if (view.goal && ["completed", "failed"].includes(view.work.state) && atRest(view) && allOver()) await api("/send", "POST", goOnRequest(session, readText("workbench.assistant-goal.look")));
    } catch (error) { entry.sent = false; host.showToast?.(error); }
  };
  field?.addEventListener("input", () => {
    typed = { of: session.curId, words: field.value };
    if (session.curId === null) (targeting.nextGoal ??= { words: "" }).words = field.value;
  }, { signal });
  field?.addEventListener("change", () => { if (typed) void keep(typed); }, { signal });
  /** From the board's own line: the field, wherever 信息 is. */
  const open = () => {
    if (!layout.sideOpen()) layout.setSide(true);
    field?.scrollIntoView({ block: "nearest" }); field?.focus();
  };
  /** The conversation the words were typed for has begun meanwhile. The person may still be in the field. */
  const write = (of: string, words: string) => {
    const entry = { of, words };
    if (typed?.of === null && typed.words === words) typed = entry;
    return keep(entry);
  };
  return { paint, open, write };
}
