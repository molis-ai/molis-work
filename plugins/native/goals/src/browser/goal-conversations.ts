import type { AssistantRelatedWork, AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, renderStatusMark, type MwStatusTone, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";

/** How each state of a conversation reads on the Goal's page. `needs`: it waits for the person. */
const STATES: Readonly<Record<AssistantWorkState, { word: string; ring: StateRingState; tone: MwStatusTone }>> = {
  idle: { word: "goals.conversations.state.idle", ring: "idle", tone: "quiet" },
  queued: { word: "goals.conversations.state.queued", ring: "queued", tone: "quiet" },
  running: { word: "goals.conversations.state.running", ring: "running", tone: "progress" },
  "waiting-input": { word: "goals.conversations.state.waiting-input", ring: "answer", tone: "attention" },
  "waiting-review": { word: "goals.conversations.state.waiting-review", ring: "approval", tone: "attention" },
  "needs-check": { word: "goals.conversations.state.needs-check", ring: "verify", tone: "attention" },
  paused: { word: "goals.conversations.state.paused", ring: "paused", tone: "hold" },
  completed: { word: "goals.conversations.state.completed", ring: "round-ended", tone: "quiet" },
  failed: { word: "goals.conversations.state.failed", ring: "failed", tone: "blocked" },
  stopped: { word: "goals.conversations.state.stopped", ring: "stopped", tone: "quiet" },
  unreadable: { word: "goals.conversations.state.unreadable", ring: "unavailable", tone: "quiet" },
};

/**
 * The Assistant's conversations with a step that made the Goal on show or acted on it: the name, how it stands, and opening it at the latest
 * round that did. The Assistant answers with those three only; what the person said in them stays in the conversation (PG-057).
 */
export function goalConversations(root: () => HTMLElement | null, host: Pick<UiPluginClientHost<HTMLElement>, "invokeAction">, signal: AbortSignal) {
  let asked = 0, last: { goal: string; html: string; count: number } | undefined, painted: { list: HTMLElement; html: string } | undefined;
  const paint = () => {
    const article = root(), section = article?.querySelector<HTMLElement>("[data-goal-conversations]");
    if (!article || !section) return;
    const mine = last?.goal === article.dataset.goalView ? last : undefined;
    section.hidden = !mine?.count;
    if (!mine) return;
    const list = section.querySelector<HTMLElement>("[data-goal-conversation-list]")!;
    section.querySelector<HTMLElement>("[data-goal-conversation-count]")!.textContent = String(mine.count);
    // Compared with what was painted: the browser writes the same markup back differently, so reading it from the list would never match.
    if (painted?.list === list && painted.html === mine.html) return;
    const held = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.goalConversation : undefined;
    list.innerHTML = mine.html;
    painted = { list, html: mine.html };
    if (held) list.querySelector<HTMLElement>(`[data-goal-conversation="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
  };
  const load = async () => {
    const goal = root()?.dataset.goalView;
    paint();
    if (!goal) return;
    const turn = ++asked;
    let works: readonly AssistantRelatedWork[];
    // An Assistant that is off or cannot be asked now leaves the Goal's page as it was: the Goal itself is all there.
    try { works = (await host.invokeAction<{ works: AssistantRelatedWork[] }>({ capability_id: "assistant.works.related" }, { kind: "goal", id: goal })).works; } catch { return; }
    if (turn !== asked || signal.aborted || root()?.dataset.goalView !== goal) return;
    const acted = works.filter(work => work.acted_in);
    last = { goal, count: acted.length, html: acted.map(work => {
      const { word, ring, tone } = STATES[work.state];
      return `<li><button type="button" class="goal-doc-child" data-goal-conversation="${escapeHtml(work.work_id)}" data-run="${escapeHtml(work.acted_in!)}"><span>${escapeHtml(work.title || globalThis.t.text("goals.conversations.unnamed"))}</span>${renderStatusMark({ label: globalThis.t.text(word), state: ring, tone, plain: true })}</button></li>`;
    }).join("") };
    paint();
  };
  const open = (button: HTMLElement) => {
    document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: button.dataset.goalConversation, run_id: button.dataset.run } }));
  };
  return { load, open };
}
