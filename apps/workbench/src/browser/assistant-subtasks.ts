import type { InteractionClient, InteractionClientHost } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { answerablePhase, type AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AgentSubagentConversation, AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createAgentSubtaskSource, createSubtaskConversation, createSubtaskQuestions, type SubtaskConversationSource } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantComposerLabels } from "../assistant-composer-labels.js";
import { subtaskConversationLabels } from "../subtask-conversation-labels.js";
import { assistantWorkQuestionDraft, assistantWorkSubtaskSource, type AssistantSubtaskRequest } from "./assistant-work-subtask.js";
import { pageDraftStore } from "./page-drafts.js";
import { subscribeShellEvents } from "./shell-event-stream.js";
import type { AssistantTaskPage } from "./assistant/subtask-entry.js";

import { accountTransition } from "./account-transition.js";
import { assistantSubtaskReviews, type AssistantWorkReviewMount, type AssistantSubtaskReviewFactories } from "./assistant-subtask-reviews.js";
import type { AssistantSubtaskBinding, AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";

interface AssistantTaskOpen { focus: HTMLElement | null; interaction(root: HTMLElement, host: InteractionClientHost): InteractionClient; reviews: AssistantWorkReviewMount; base: string; signal: AbortSignal; page: AssistantTaskPage; work_id: string; parent_run_id?: string; child_id?: string }
const sdkPath = (target: string) => { const [, work, run, child] = JSON.parse(target) as string[]; return `/works/${encodeURIComponent(work!)}/sdk-subtasks/${encodeURIComponent(run!)}/${encodeURIComponent(child!)}`; };
const kind = (target: string) => (JSON.parse(target) as string[])[0];
const SUBTASK_WORD: Record<string, string> = {
  "draft-unsaved": "workbench.subtask-conversation.draft-unsaved",
  "answer-needed": "workbench.subtask-conversation.answer-needed",
  "action-failed": "workbench.subtask-conversation.action-failed",
  "answer-accepted": "workbench.subtask-conversation.answer-accepted",
  "budget-exhausted": "workbench.subtask-conversation.budget-exhausted",
  check: "workbench.subtask-conversation.check",
  continue: "workbench.subtask-conversation.continue",
  "continue-note": "workbench.subtask-conversation.continue-note",
  "extend-budget": "workbench.subtask-conversation.extend-budget",
  process: "workbench.subtask-conversation.process",
  reconcile: "workbench.subtask-conversation.reconcile",
  stop: "workbench.subtask-conversation.stop",
  unknown: "workbench.subtask-conversation.unknown",
  "phase.awaiting-input": "workbench.subtask-conversation.phase.awaiting-input",
  "phase.awaiting-review": "workbench.subtask-conversation.phase.awaiting-review",
  "phase.cancelled": "workbench.subtask-conversation.phase.cancelled",
  "phase.compacting": "workbench.subtask-conversation.phase.compacting",
  "phase.completed": "workbench.subtask-conversation.phase.completed",
  "phase.failed": "workbench.subtask-conversation.phase.failed",
  "phase.paused": "workbench.subtask-conversation.phase.paused",
  "phase.pausing": "workbench.subtask-conversation.phase.pausing",
  "phase.reconcile-required": "workbench.subtask-conversation.phase.reconcile-required",
  "phase.queued": "workbench.assistant-line.state-queued",
  "phase.running": "workbench.subtask-conversation.phase.running",
  "phase.starting": "workbench.subtask-conversation.phase.starting",
  "phase.stopped": "workbench.subtask-conversation.phase.stopped",
  "receipt.applied": "workbench.subtask-conversation.receipt.applied",
  "receipt.read": "workbench.subtask-conversation.receipt.read",
  "receipt.received": "workbench.subtask-conversation.receipt.received",
  "receipt.unread": "workbench.subtask-conversation.receipt.unread",
  "receipt.withdrawn": "workbench.subtask-conversation.receipt.withdrawn",
  "notice.peer-update": "workbench.subtask-conversation.notice.peer-update",
  "notice.task-unavailable": "workbench.subtask-conversation.notice.task-unavailable",
  "notice.subagent-input": "workbench.subtask-conversation.notice.subagent-input",
  unavailable: "workbench.subtask-conversation.not-available",
};
const subtaskText: typeof t.text = (key, values) => t.text(SUBTASK_WORD[key]!, values);

/** One SDK surface per live conversation. Switching a local tab suspends the
 * previous reader and composer, retaining their original draft and reading place. */
export function installAssistantSubtasks(factories: AssistantSubtaskReviewFactories): void {
  const account = accountTransition();
  const open = (event: Event) => {
    const input = (event as CustomEvent<AssistantTaskOpen>).detail;
    if (account.preparing || !input?.page?.root.isConnected || !(input.signal instanceof AbortSignal) || input.signal.aborted || typeof input.interaction !== "function" || typeof input.base !== "string" || !/^\/(?:projects\/[^/]+\/)?api\/assistant$/.test(input.base) || typeof input.work_id !== "string" || !input.work_id || input.work_id.length > 1000
      || typeof input.reviews?.mount !== "function"
      || (input.parent_run_id === undefined) !== (input.child_id === undefined) || input.parent_run_id !== undefined && (typeof input.parent_run_id !== "string" || typeof input.child_id !== "string")) return;
    const base = input.base, target = JSON.stringify(input.child_id ? ["sdk", input.work_id, input.parent_run_id, input.child_id] : ["work", input.work_id]);
    const { page, signal } = input;
    if (page.handle) { page.handle.show(target, input.focus); return; }
    const root = page.root;
    const api: AssistantSubtaskRequest = (path, body, signal) => molisWorkRequest(base + path, { method: body === undefined ? "GET" : "POST", body, signal });
    const assert = () => { if (input.signal.aborted || !root.isConnected) throw new DOMException("View closed", "AbortError"); };
    const drafts = pageDraftStore("molis-plugin-page:native-assistant:" + base + ":drafts", assert);
    const reviews = assistantSubtaskReviews({ ...factories, api, sdkPath, work: input.reviews, refresh: () => { void handle.refresh(); } });
    const questions = createSubtaskQuestions({ drafts, text: subtaskText,
      render: (question: AgentPendingQuestion & { html?: string }) => question.html,
      refresh: target => { if (current === target) page.handle?.refresh(); },
      draft: (target, binding, question: AgentPendingQuestion & { shared_draft?: true }) =>
        kind(target) === "work" || question.shared_draft ? assistantWorkQuestionDraft(api, target, binding, question) : undefined,
      interaction: (root, options) => input.interaction(root, { references: async (source, query) => {
      const found = await molisWorkRequest<{ candidates: Array<{ kind: string; id: string; label: string; plugin_title: string }> }>(base.replace(/\/assistant$/, "/search/references"), { body: { kinds: source.split(","), query } });
      return { items: found.candidates.map(item => ({ value: item.kind + " " + item.id, label: item.label, meta: item.plugin_title })) };
    }, ...options }) });
    const work = assistantWorkSubtaskSource(api, drafts, (target, binding, original, current) => {
      // A parked question can still take its answer while ordinary Send is held.
      const cards = original.rounds.flatMap(round => round.awaiting_input.map(card =>
        round.run_id === current?.run.run_id && round.phase === answerablePhase(card)
          ? card : { ...card, answerable: false }));
      const visible = (prior: string) => {
        if (original.work.archived || original.work.delegated_by?.taken_back_at) return false;
        // The two reads can straddle an attempt change. No editor is live
        // until the owner is known. A denied read forgets the target below.
        if (!current) return undefined;
        if (prior === binding) return true;
        const saved = JSON.parse(prior) as AssistantSubtaskBinding;
        // Only the attempt may have changed. The parent, task, executor and both
        // session identities still have to match, with the old run in this read.
        return saved.run.session_id === current.run.session_id && JSON.stringify({ ...saved, run: current.run }) === binding
          && original.rounds.some(round => round.run_id === saved.run.run_id && round.executor === saved.executor.kind);
      };
      return [...questions.remember(target, binding, cards, visible), ...reviews.rememberWork(target, binding, original)];
    }, page);
    type SdkView = { conversation: AgentSubagentConversation; parent_title: string; scope: AssistantWork["scope"]; has_reviews: boolean };
    const present = (target: string, { conversation, parent_title, scope, has_reviews }: SdkView) => ({
      conversation, parent: { target: "", title: parent_title },
      get details() { return [...questions.remember(target, JSON.stringify(conversation.child.child_run), conversation.questions), ...reviews.rememberSdk(target, scope, conversation, has_reviews)]; },
    });
    const subscribeAssistantEvents = async (_target: string, invalidate: () => void, signal: AbortSignal): Promise<() => void> => {
      if (signal.aborted) throw new DOMException("View closed", "AbortError");
      let lost = false;
      const stream = subscribeShellEvents({
        frame(frame) {
          if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === "assistant") || (frame.kind === "attention" && frame.partition_id === null)) {
            invalidate();
          }
        },
        status(state) {
          if (state === "lost") lost = true;
          else if (state === "open" && lost) { lost = false; invalidate(); }
        },
      });
      const stop = () => { signal.removeEventListener("abort", stop); stream.close(); };
      signal.addEventListener("abort", stop, { once: true });
      return stop;
    };
    const sdk = createAgentSubtaskSource({ drafts, labels: assistantComposerLabels(t.text, /Mac/i.test(navigator.platform)), text: subtaskText,
      read: async (target, signal) => present(target, await api<SdkView>(sdkPath(target), undefined, signal)),
      subscribe: subscribeAssistantEvents,
      command: (target, command, signal) => api<AgentSubagentRequestResult>(sdkPath(target), command, signal),
      check: (target, requestId, signal) => api<AgentSubagentRequestResult>(sdkPath(target) + "/requests/" + encodeURIComponent(requestId), undefined, signal),
    });
    const sourceOf = (target: string) => kind(target) === "sdk" ? sdk : work;
    const source: SubtaskConversationSource = {
      async read(target, signal) {
        const result = await sourceOf(target).read(target, signal);
        if (result.state === "denied" && !signal.aborted) questions.forget(target);
        return result;
      },
      composer(view) {
        const source = sourceOf(view.target).composer(view);
        const label = t.text("workbench.assistant-board.say", { name: view.title });
        return { ...source, labels: { ...source.labels, input: label } };
      },
      check: (target, requestId, signal) => sourceOf(target).check(target, requestId, signal),
      act: (view, action, requestId, signal) => sourceOf(view.target).act(view, action, requestId, signal),
      subscribe: subscribeAssistantEvents,
    };
    const handle = createSubtaskConversation(root, {
      get labels() { return subtaskConversationLabels(); }, source,
      mountDetail: (...args) => questions.mount(...args) ?? reviews.mount(...args),
      onBack: page.back, onClose: page.close,
    });
    // This is the same composer's root, with the same draft owner. Place it in
    // the input slot so switching tasks cannot leave two active recipients.
    page.input.replaceChildren(root.querySelector<HTMLElement>("[data-subtask-composer]")!);
    let current: string | undefined;
    const release = () => {
      if (!page.handle) return;
      page.handle = undefined;
      unregister(); handle.destroy(); page.input.replaceChildren();
    };
    const unregister = account.page(root, async () => {
      handle.close(); await Promise.all([work.flush(), sdk.flush(), questions.flush()]);
    }, release, () => { if (current && !signal.aborted) void handle.open(current); });
    page.handle = {
      show(next, from) {
        current = next;
        const island = root.closest<HTMLElement>("[data-assistant-island]");
        const request = island?.hasAttribute("data-focus-request");
        const origin = document.activeElement;
        void handle.open(next).then(() => {
          if (!request || !island?.hasAttribute("data-focus-request") || current !== next || signal.aborted ||
            origin !== document.activeElement || !(origin?.matches(".assistant-records [aria-selected=true]") || (origin === from && from?.matches("[data-task]")))) return;
          const card = root.querySelector<HTMLElement>("[data-subtask-owner-mounted]");
          if (!card) return;
          // A question carries its own heading. Only a titled group has a disclosure.
          const detail = card.closest("details[data-subtask-detail]");
          if (detail instanceof HTMLDetailsElement) detail.open = true;
          const control = card.querySelector<HTMLElement>("[data-ix-focus]:not(:disabled)")
            ?? card.querySelector<HTMLElement>("button:not(:disabled),input:not(:disabled),textarea:not(:disabled)")
            ?? detail?.querySelector("summary");
          (control ?? card).scrollIntoView({ block: "nearest" });
          control?.focus({ preventScroll: true });
        });
      },
      hide() { current = undefined; handle.close(); },
      refresh() { if (current) void handle.refresh(); },
    };
    signal.addEventListener("abort", release, { once: true });
    page.handle.show(target, input.focus);
  };
  document.addEventListener("molis:assistant-subtask-open", open);
  window.addEventListener("pagehide", event => {
    if (!event.persisted) document.removeEventListener("molis:assistant-subtask-open", open);
  });
}
