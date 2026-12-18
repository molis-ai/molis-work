import type { AgentSubagentConversation, AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createAgentSubtaskSource, createSubtaskConversation, createSubtaskQuestions } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { InteractionQuestionView } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderInteractionQuestion, t, type MwSubtaskConversationLabels } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingComposerLabels } from "../composer-labels.js";
import { hostRequest } from "./main/request.js";
import type { CodingWorkbenchHost } from "./workbench.js";

import { roleNames, subtaskWord as say } from "./subtask-words.js";
const labels = (): MwSubtaskConversationLabels => ({ back: say("back"), close: say("close"), loading: say("loading"), readFailed: say("read-failed"), retry: say("retry"), latest: say("latest"), messages: say("messages"), children: say("children"), unread: say("unread"), working: say("working"), actionFailed: say("action-failed"), unknown: say("unknown"), check: say("check") });
const targetOf = (input: Readonly<Record<string, string>>) => {
  if (!input.session || !input.run || !input.child) throw new Error(say("unavailable"));
  return JSON.stringify([input.session, input.run, input.child]);
};
const pathOf = (target: string) => {
  const [session, run, child] = (JSON.parse(target) as string[]).map(encodeURIComponent);
  return `/sessions/${session}/runs/${run}/subagents/${child}/conversation`;
};

/** Same registered Coding contribution, on an independent page grant in the existing task float. */
export function mountCodingSubtask(host: CodingWorkbenchHost): void {
  const task = host.view.task!, lifetime = host.mountPluginClient(host.root);
  if (!lifetime) return;
  const root = host.root as HTMLElement;
  const content = root.ownerDocument.createElement("div"); content.style.height = "100%";
  root.replaceChildren(content); root.style.cssText = "height:100%;min-height:0";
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
  const composerLabels = codingComposerLabels(t.text, /Mac/i.test(navigator.platform));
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
    void host.reviews.show(element, { runIds: [run.run_id] }, { signal: controller.signal }).catch(() => {
      if (!controller.signal.aborted) element.textContent = say("read-failed");
    });
    return { destroy: () => controller.abort() };
  }, onBack: () => task.close(), onClose: () => task.close() });
  let target = targetOf(task.input), openTicket = 0;
  const open = () => {
    if (!lifetime.visible) return;
    const ticket = ++openTicket;
    delete content.dataset.subtaskLive;
    void handle.open(target).finally(() => {
      if (lifetime.alive && lifetime.visible && ticket === openTicket) content.dataset.subtaskLive = "ready";
    });
  };
  lifetime.own(task.subscribe(input => { const next = targetOf(input); if (next !== target) { target = next; open(); } }));
  lifetime.whenVisible(() => { open(); return () => { openTicket++; delete content.dataset.subtaskLive; handle.close(); }; });
  lifetime.own(() => handle.destroy());
}
