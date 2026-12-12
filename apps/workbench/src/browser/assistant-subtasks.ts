import type { InteractionClient, InteractionClientHost } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { AgentSubagentConversation, AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createAgentSubtaskSource, createSubtaskConversation, createSubtaskQuestions, type SubtaskConversationSource } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantComposerLabels } from "../assistant-composer-labels.js";
import { subtaskConversationLabels } from "../subtask-conversation-labels.js";
import { assistantWorkQuestionDraft, assistantWorkSubtaskSource, type AssistantSubtaskRequest } from "./assistant-work-subtask.js";
import { pageDraftStore } from "./page-drafts.js";
import { subscribeShellEvents } from "./shell-event-stream.js";
import { closeTaskFloatContent, forgetTaskFloatContent, openTaskFloatContent } from "./task-float-content.js";

import { accountTransition } from "./account-transition.js";
import { installTaskFloatShell } from "./task-float-shell.js";
import { assistantSubtaskReviews, type AssistantWorkReviewMount, type AssistantSubtaskReviewFactories } from "./assistant-subtask-reviews.js";
import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";

interface AssistantTaskOpen { interaction(root: HTMLElement, host: InteractionClientHost): InteractionClient; reviews: AssistantWorkReviewMount; base: string; signal: AbortSignal; focus: HTMLElement | null; work_id: string; parent_run_id?: string; child_id?: string }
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

/** The native Assistant borrows the task panel's same float; it never changes the conversation in front or its input receiver. */
export function installAssistantSubtasks(factories: AssistantSubtaskReviewFactories): void {
  const account = accountTransition();
  const home = document.querySelector(".arrival-bar[data-dock]") ? installTaskFloatShell({ dialog: "assistant-panel", back: () => home?.hide() }) : undefined;
  const owners = new Map<string, { owner: object; target: string; focus: HTMLElement | null; ticket: number; unwatch?: () => void }>();
  let alive = true;
  const open = (event: Event) => {
    const input = (event as CustomEvent<AssistantTaskOpen>).detail;
    if (!alive || account.preparing || !input || !(input.signal instanceof AbortSignal) || input.signal.aborted || typeof input.interaction !== "function" || typeof input.base !== "string" || !/^\/(?:projects\/[^/]+\/)?api\/assistant$/.test(input.base) || typeof input.work_id !== "string" || !input.work_id || input.work_id.length > 1000
      || typeof input.reviews?.mount !== "function"
      || (input.parent_run_id === undefined) !== (input.child_id === undefined) || input.parent_run_id !== undefined && (typeof input.parent_run_id !== "string" || typeof input.child_id !== "string")) return;
    const base = input.base, target = JSON.stringify(input.child_id ? ["sdk", input.work_id, input.parent_run_id, input.child_id] : ["work", input.work_id]);
    let context = owners.get(base);
    if (!context) { context = { owner: {}, target, focus: null, ticket: 0 }; owners.set(base, context); }
    context.target = target; context.focus = input.focus; context.unwatch?.();
    const current = context, ticket = ++context.ticket;
    const close = () => { if (current.ticket === ticket) { current.ticket++; closeTaskFloatContent(current.owner); } };
    input.signal.addEventListener("abort", close, { once: true });
    current.unwatch = () => input.signal.removeEventListener("abort", close);
    const api: AssistantSubtaskRequest = (path, body, signal) => molisWorkRequest(base + path, { method: body === undefined ? "GET" : "POST", body, signal });
    void openTaskFloatContent(current.owner, (root, navigation) => {
      const assert = () => { if (!alive || !root.isConnected) throw new DOMException("View closed", "AbortError"); };
      const drafts = pageDraftStore("molis-plugin-page:native-assistant:" + base + ":drafts", assert);
      const reviews = assistantSubtaskReviews({ ...factories, api, sdkPath, work: input.reviews, refresh: () => { void handle.refresh(); } });
      const questions = createSubtaskQuestions({ drafts, text: subtaskText, draft: (target, _binding, question) => kind(target) === "work" ? assistantWorkQuestionDraft(api, target, question.pending_id) : undefined,
        interaction: (root, options) => input.interaction(root, { references: async (source, query) => {
        const found = await molisWorkRequest<{ candidates: Array<{ kind: string; id: string; label: string; plugin_title: string }> }>(base.replace(/\/assistant$/, "/search/references"), { body: { kinds: source.split(","), query, limit: 8 } });
        return { items: found.candidates.map(item => ({ value: item.kind + " " + item.id, label: item.label, meta: item.plugin_title })) };
      }, ...options }) });
      const work = assistantWorkSubtaskSource(api, drafts, (target, binding, original) => [...questions.remember(target, binding, original.rounds.flatMap(round => round.awaiting_input)), ...reviews.rememberWork(target, binding, original)]);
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
        read: (target, signal) => sourceOf(target).read(target, signal), composer: view => sourceOf(view.target).composer(view),
        check: (target, requestId, signal) => sourceOf(target).check(target, requestId, signal),
        act: (view, action, requestId, signal) => sourceOf(view.target).act(view, action, requestId, signal),
        subscribe: subscribeAssistantEvents,
      };
      const leave = () => navigation.close(true);
      const handle = createSubtaskConversation(root, { get labels() { return subtaskConversationLabels(); }, source, mountDetail: (...args) => questions.mount(...args) ?? reviews.mount(...args),
        onBack: parent => { if (parent?.target && kind(parent.target) === "work") { current.target = parent.target; void handle.open(parent.target); } else navigation.back(); }, onClose: leave });
      let resume = false;
      const unregister = account.page(root, async () => { resume = !root.hidden; handle.close(); await Promise.all([work.flush(), sdk.flush(), questions.flush()]); }, () => { forgetTaskFloatContent(current.owner); }, () => { if (resume && !root.hidden) void handle.open(current.target); resume = false; });
      return { show(target: string) { current.target = target; return handle.open(target); }, suspend: () => handle.close(), destroy: () => { unregister(); handle.destroy(); } };
    }, { beforeShow: async () => { if (!alive || account.preparing || input.signal.aborted || current.ticket !== ticket) throw new DOMException("View closed", "AbortError"); }, onClose: returnFocus => { if (current.ticket === ticket) current.ticket++; if (returnFocus) (current.focus?.isConnected ? current.focus : document.getElementById(current.focus?.id ?? ""))?.focus({ preventScroll: true }); } }).then(view => { if (alive && !account.preparing && !input.signal.aborted && current.ticket === ticket) return view.show(target); }).catch(error => { if (error?.name !== "AbortError") molisWorkRequest.toast?.(document.querySelector("[data-toast]") as never, error); });
  };
  const key = (event: KeyboardEvent) => { if (home?.shown && event.key === "Escape" && !event.isComposing && !event.defaultPrevented && !document.querySelector("dialog[open]")) { event.preventDefault(); home.hide(); } };
  const outside = (event: MouseEvent) => { const path = event.composedPath(); if (home?.shown && !document.querySelector("dialog[open]") && !path.includes(home.root!) && !path.includes(document.querySelector("[data-assistant-island]")!) && !path.some(node => node instanceof Element && node.matches("dialog,[popover]"))) home.hide(); };
  document.addEventListener("keydown", key); document.addEventListener("click", outside);
  document.addEventListener("molis:assistant-subtask-open", open);
  window.addEventListener("pagehide", () => { alive = false; document.removeEventListener("molis:assistant-subtask-open", open); document.removeEventListener("keydown", key); document.removeEventListener("click", outside); for (const context of owners.values()) { context.unwatch?.(); forgetTaskFloatContent(context.owner); } owners.clear(); home?.dispose(); }, { once: true });
}
