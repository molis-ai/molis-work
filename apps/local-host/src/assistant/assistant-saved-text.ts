import { assistantFailure } from "./assistant-error.js";
import { ACTION_ERROR_TEXT_KEYS, isPlatformTextKey, isSharedRefusalTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { isPluginRaised, refusingActivation } from "@molis-ai/molis-work-plugin-runtime";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AssistantSavedText } from "@molis-ai/molis-work-contracts/services/assistant";

type AssistantWords = Extract<AssistantSavedText, { readonly key: string }>;
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Only the Assistant's producers call this: its owner is never supplied by the notice or a plugin. */
export function assistantWords(key: `workbench.assistant-${string}`, args?: TextArgs): AssistantWords {
  return { owner: "workbench", key, ...(args ? { args: textArgs(args) } : {}) };
}

/** Resolve this with the viewer's locale. The recorded task and label are independent, verbatim inputs. */
export const scheduledMessage = ({ label, text }: { label: string; text: string }) =>
  assistantWords("workbench.assistant-followup.scheduled-message", { label, text });

export const reportedTask = ({ title, outcome, origin }: Pick<import("./assistant-task-reports.js").ReportFact, "title" | "outcome" | "origin">) =>
  assistantWords(outcome === "done" ? "workbench.assistant-notice.task-report-done" : "workbench.assistant-notice.task-report-failed", { title, from: origin });

/**
 * Persist only the words the workbench can resolve later, never a diagnostic or a plugin's private key. It is a plain text reference: the
 * reader refuses any field a reference does not have, so nothing else rides on it.
 */
export function savedFailure(error: unknown): AssistantWords {
  const failure = assistantFailure(error), { text_key } = failure;
  const own = text_key !== undefined && (isSharedRefusalTextKey(text_key)
    || !isPluginRaised(error) && !isPluginRaised(failure) && !refusingActivation(error) && !refusingActivation(failure) && isPlatformTextKey(text_key));
  return own ? { owner: "workbench", key: failure.text_key!, ...(failure.text_args ? { args: textArgs(failure.text_args) } : {}) }
    : { owner: "workbench", key: ACTION_ERROR_TEXT_KEYS[actionErrorKind(failure)] };
}

export type SavedFailure = ReturnType<typeof savedFailure>;

export const handoffBlocked = (title: string, failure: SavedFailure) =>
  ({ ...assistantWords("workbench.assistant-notice.handoff-blocked", { title }), failure });

export const roundLimit = (count: number) => assistantWords("workbench.assistant-notice.handoff-auto-limit", { count });
