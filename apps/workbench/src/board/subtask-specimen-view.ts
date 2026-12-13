// The sub-task conversation specimen's sample facts, shared by the board's page (`subtask-conversation-specimen.ts`) and its browser demo
// (`browser/subtask-conversation.ts`). It imports only the SDK, so the browser bundle carries nothing of the Host's.
import { escapeHtml, t, type MwSubtaskConversationView } from "@molis-ai/molis-work-plugin-sdk/ui";

export type SubtaskSpecimenState = "running" | "round-ended" | "answer" | "approval" | "stopped" | "failed" | "interrupted" | "unavailable";
const STATE_WORD = {
  running: "workbench.subtask-conversation.running",
  "round-ended": "workbench.subtask-conversation.round-ended",
  answer: "workbench.subtask-conversation.answer",
  approval: "workbench.subtask-conversation.approval",
  stopped: "workbench.subtask-conversation.stopped",
  failed: "workbench.subtask-conversation.failed",
  interrupted: "workbench.subtask-conversation.interrupted",
  unavailable: "workbench.subtask-conversation.unavailable",
} as const;
export const subtaskStateLabel = (state: SubtaskSpecimenState) => t.text(STATE_WORD[state]);

export function subtaskSpecimenView(state: SubtaskSpecimenState): MwSubtaskConversationView {
  const held = ["stopped", "failed", "interrupted", "unavailable"].includes(state);
  const text = (key: string) => `<p>${escapeHtml(t.text(key))}</p>`;
  const question = state === "answer" || state === "approval";
  const running = state === "running" || question;
  return {
    target: "writer", binding: "specimen-attempt:1", title: t.text("workbench.subtask-conversation.task"), parent: { target: "beta", title: t.text("workbench.subtask-conversation.parent") },
    status: { state, label: subtaskStateLabel(state) }, summary: t.text("workbench.subtask-conversation.brief"), running,
    ...(held ? { inputUnavailable: t.text(state === "unavailable" ? "workbench.subtask-conversation.reassigned" : "workbench.subtask-conversation.continue-note") } : {}),
    messages: [
      { id: "user-1", role: "user", content: { html: text("workbench.subtask-conversation.sample-user") }, receipt: t.text("workbench.subtask-conversation.receipt") },
      { id: "assistant-1", role: "assistant", name: t.text("workbench.subtask-conversation.writer"), content: { html: text("workbench.subtask-conversation.sample-reply") } },
    ],
    details: [
      { id: "process", title: t.text("workbench.subtask-conversation.process"), content: { html: text("workbench.subtask-conversation.process-text") } },
      ...(question ? [{ id: state, title: t.text(state === "answer" ? "workbench.subtask-conversation.question" : "workbench.subtask-conversation.approval-question"), content: { html: text(state === "approval" ? "workbench.subtask-conversation.approval-scope" : "workbench.subtask-conversation.question-note") }, expanded: true,
        actions: state === "answer" ? [{ id: "answer-short", ref: "specimen:answer-short", label: t.text("workbench.subtask-conversation.short") }, { id: "answer-long", ref: "specimen:answer-long", label: t.text("workbench.subtask-conversation.long") }]
          : [{ id: "approve", ref: "specimen:approve", label: t.text("workbench.subtask-conversation.approve") }, { id: "deny", ref: "specimen:deny", label: t.text("workbench.subtask-conversation.deny") }] }] : []),
    ],
    children: [{ target: "mobile", title: t.text("workbench.subtask-conversation.nested"), unread: true }],
    actions: running ? [{ id: "stop", ref: "specimen:stop", label: t.text("workbench.subtask-conversation.stop") }]
      : state === "round-ended" || held && state !== "unavailable" ? [{ id: "continue", ref: "specimen:continue", label: t.text("workbench.subtask-conversation.continue"), title: t.text("workbench.subtask-conversation.continue-note") }] : [],
  };
}
