import type { AssistantSavedText } from "@molis-ai/molis-work-contracts/services/assistant";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Only the Assistant's producers call this: its owner is never supplied by the notice or a plugin. */
export function assistantWords(key: `workbench.assistant-${string}`, args?: TextArgs): Extract<AssistantSavedText, { readonly key: string }> {
  return { owner: "workbench", key, ...(args ? { args: textArgs(args) } : {}) };
}

/** Resolve this with the viewer's locale. The recorded task and label are independent, verbatim inputs. */
export const scheduledMessage = ({ label, text }: { label: string; text: string }) =>
  assistantWords("workbench.assistant-followup.scheduled-message", { label, text });

export const reportedTask = ({ title, outcome, origin }: Pick<import("./assistant-task-reports.js").ReportFact, "title" | "outcome" | "origin">) =>
  assistantWords(outcome === "done" ? "workbench.assistant-notice.task-report-done" : "workbench.assistant-notice.task-report-failed", { title, from: origin });
