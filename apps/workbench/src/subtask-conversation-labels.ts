import { t, type MwSubtaskConversationLabels } from "@molis-ai/molis-work-plugin-sdk/ui";
export function subtaskConversationLabels(): MwSubtaskConversationLabels {
  return { back: t.text("workbench.subtask-conversation.back"), close: t.text("workbench.subtask-conversation.close"), loading: t.text("workbench.subtask-conversation.loading"), readFailed: t.text("workbench.subtask-conversation.read-failed"), retry: t.text("workbench.subtask-conversation.retry"),
    latest: t.text("workbench.subtask-conversation.latest"), messages: t.text("workbench.subtask-conversation.messages"), children: t.text("workbench.subtask-conversation.children"), unread: t.text("workbench.subtask-conversation.unread"), working: t.text("workbench.subtask-conversation.working"),
    actionFailed: t.text("workbench.subtask-conversation.action-failed"), unknown: t.text("workbench.subtask-conversation.unknown"), check: t.text("workbench.subtask-conversation.check") };
}
