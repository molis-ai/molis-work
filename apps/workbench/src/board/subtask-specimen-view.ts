// The sub-task conversation specimen's sample facts, shared by the board's page (`subtask-conversation-specimen.ts`) and its browser demo
// (`browser/subtask-conversation.ts`). It imports only the SDK, so the browser bundle carries nothing of the Host's.
import { escapeHtml, t, type MwSubtaskConversationView } from "@molis-ai/molis-work-plugin-sdk/ui";

const say = (key: string) => t.text(`workbench.subtask-conversation.${key}`);
export type SubtaskSpecimenState = "running" | "round-ended" | "answer" | "approval" | "stopped" | "failed" | "interrupted" | "unavailable";
export function subtaskSpecimenView(state: SubtaskSpecimenState): MwSubtaskConversationView {
  const held = ["stopped", "failed", "interrupted", "unavailable"].includes(state);
  const text = (key: string) => `<p>${escapeHtml(say(key))}</p>`;
  const question = state === "answer" || state === "approval";
  const running = state === "running" || question;
  return {
    target: "writer", binding: "specimen-attempt:1", title: say("task"), parent: { target: "beta", title: say("parent") },
    status: { state, label: say(state) }, summary: say("brief"), running,
    ...(held ? { inputUnavailable: say(state === "unavailable" ? "reassigned" : "continue-note") } : {}),
    messages: [
      { id: "user-1", role: "user", content: { html: text("sample-user") }, receipt: say("receipt") },
      { id: "assistant-1", role: "assistant", name: say("writer"), content: { html: text("sample-reply") } },
    ],
    details: [
      { id: "process", title: say("process"), content: { html: text("process-text") } },
      ...(question ? [{ id: state, title: say(state === "answer" ? "question" : "approval-question"), content: { html: text(state === "approval" ? "approval-scope" : "question-note") }, expanded: true,
        actions: state === "answer" ? [{ id: "answer-short", ref: "specimen:answer-short", label: say("short") }, { id: "answer-long", ref: "specimen:answer-long", label: say("long") }]
          : [{ id: "approve", ref: "specimen:approve", label: say("approve") }, { id: "deny", ref: "specimen:deny", label: say("deny") }] }] : []),
    ],
    children: [{ target: "mobile", title: say("nested"), unread: true }],
    actions: running ? [{ id: "stop", ref: "specimen:stop", label: say("stop") }]
      : state === "round-ended" || held && state !== "unavailable" ? [{ id: "continue", ref: "specimen:continue", label: say("continue"), title: say("continue-note") }] : [],
  };
}
