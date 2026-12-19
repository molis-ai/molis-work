import type { AgentSubagentConversation, AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createAgentSubtaskSource, createSubtaskConversation, createSubtaskQuestions } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { InteractionQuestionView } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderInteractionQuestion, t, type MwSubtaskConversationLabels } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingComposerLabels } from "../composer-labels.js";
import { hostRequest } from "./main/request.js";
import type { CodingHost } from "./main/host.js";
import { roleNames, subtaskWord as say } from "./subtask-words.js";
import type { Lifetime } from "./types.js";

const labels = (): MwSubtaskConversationLabels => ({ back: say("back"), close: say("close"), loading: say("loading"), readFailed: say("read-failed"), retry: say("retry"), latest: say("latest"), messages: say("messages"), children: say("children"), unread: say("unread"), working: say("working"), actionFailed: say("action-failed"), unknown: say("unknown"), check: say("check") });
const pathOf = (target: string) => {
  const [session, run, child] = (JSON.parse(target) as string[]).map(encodeURIComponent);
  return `/sessions/${session}/runs/${run}/subagents/${child}/conversation`;
};

/** Which subtask's conversation is on show: the session and round that handed it out, and the subtask. */
export interface SubtaskAddress { readonly session: string; readonly run: string; readonly child: string }
export interface SubtaskRecord {
  /** Shows a subtask's conversation, or none; the same one goes on as it is. */
  show(address: SubtaskAddress | null): void;
}

/** The shared subtask conversation inside one of the conversation's record tabs (91-4): its steps, what it writes and its approvals. While it is on show the workbench bar's words go to it alone; the conversation has the bar again once it leaves. */
export function subtaskRecord(host: CodingHost, lifetime: Lifetime, content: HTMLElement, leave: () => void): SubtaskRecord {
  const questions = createSubtaskQuestions({
    drafts: host.drafts, interaction: host.interaction, text: say,
    render: (question: AgentPendingQuestion & { view?: InteractionQuestionView }) => question.view && renderInteractionQuestion(question.view),
  });
  const names = roleNames();
  const present = (target: string, conversation: AgentSubagentConversation) => ({
    conversation: Object.hasOwn(names, conversation.child.role_id)
      ? { ...conversation, child: { ...conversation.child, role_name: names[conversation.child.role_id] } }
      : conversation,
    parent: { target: "", title: say("parent") },
    get details() { return [...questions.remember(target, JSON.stringify(conversation.child.child_run), conversation.questions), ...(conversation.approvals.length ? [{ id: "approvals:" + JSON.stringify(conversation.approvals), title: say("approvals"), content: { text: "" }, expanded: true }] : [])]; },
  });
  const composerLabels = { ...codingComposerLabels(t.text, /Mac/i.test(navigator.platform)), input: say("input") };
  const source = createAgentSubtaskSource({
    drafts: host.drafts, labels: composerLabels, text: say,
    read: async (target, signal) => present(target, await hostRequest<AgentSubagentConversation>(host, lifetime, pathOf(target), { signal })),
    async wait(target, since, signal) {
      const { version, view } = await hostRequest<{ version: string; view: AgentSubagentConversation }>(host, lifetime,
        pathOf(target) + "/live?" + new URLSearchParams(since ? { since } : {}), { signal });
      return { version, snapshot: present(target, view) };
    },
    command: (target, command, signal) => hostRequest<AgentSubagentRequestResult>(host, lifetime, pathOf(target), { method: "POST", signal,
      body: command.kind === "send" || command.kind === "continue" ? { ...command, original_input: { input_id: command.request_id, text: command.text, use: "supplement" } } : command }),
    check: (target, requestId, signal) => hostRequest<AgentSubagentRequestResult>(host, lifetime, pathOf(target) + "/request?request_id=" + encodeURIComponent(requestId), { signal }),
  });
  const handle = createSubtaskConversation(content, { get labels() { return labels(); }, source, mountDetail: (element, view, detail, submit) => {
    if (!detail.id.startsWith("approvals:")) return questions.mount(element, view, detail, submit);
    const run = JSON.parse(view.binding) as { run_id: string }, controller = new AbortController();
    void Promise.resolve(host.showReviews?.(element, [{ run_id: run.run_id }], null, null, undefined, { lifetime, signal: controller.signal })).catch(() => {
      if (!controller.signal.aborted) element.textContent = say("read-failed");
    });
    return { destroy: () => controller.abort() };
  }, onBack: leave, onClose: leave, input: "bar" });
  let shown = "", openTicket = 0;
  const open = () => {
    if (!shown || !lifetime.visible) return;
    const ticket = ++openTicket;
    delete content.dataset.subtaskLive;
    void handle.open(shown).finally(() => { if (lifetime.alive && ticket === openTicket) content.dataset.subtaskLive = "ready"; });
  };
  const stop = () => { openTicket++; delete content.dataset.subtaskLive; handle.close(); };
  lifetime.whenVisible(() => { open(); return stop; });
  lifetime.own(() => handle.destroy());
  return {
    show(address) {
      const next = address ? JSON.stringify([address.session, address.run, address.child]) : "";
      if (next === shown) return;
      if (shown) stop();
      shown = next;
      content.hidden = !next;
      open();
    },
  };
}
