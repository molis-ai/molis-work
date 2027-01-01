import type { AssistantRelatedWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, renderRunState } from "@molis-ai/molis-work-plugin-sdk/ui";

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
    try { works = (await host.invokeAction<{ works: AssistantRelatedWork[] }>({ capability_id: "assistant.works.related" }, { kind: "goal", id: goal }, { readOnly: true })).works; } catch { return; }
    if (turn !== asked || signal.aborted || root()?.dataset.goalView !== goal) return;
    const acted = works.filter(work => work.acted_in);
    last = { goal, count: acted.length, html: acted.map(work => `<li><button type="button" class="goal-doc-child" data-goal-conversation="${escapeHtml(work.work_id)}" data-run="${escapeHtml(work.acted_in!)}"><span>${escapeHtml(work.title || globalThis.t.text("goals.conversations.unnamed"))}</span>${renderRunState(work.state, true)}</button></li>`).join("") };
    paint();
  };
  const open = (button: HTMLElement) => {
    document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: button.dataset.goalConversation, run_id: button.dataset.run } }));
  };
  return { load, open };
}
