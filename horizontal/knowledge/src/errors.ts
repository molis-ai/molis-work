import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ACTION_ERROR_TEXT_KEYS, ActionError, defineErrorCodes, isSharedRefusalTextKey } from "@molis-ai/molis-work-contracts/platform/actions";

export const knowledgeErrors = defineErrorCodes("knowledge", {
  invalid: "invalid", scope: "forbidden", anchor_unknown: "invalid", unreadable: "unavailable", excluded: "forbidden", unknown: "not_found", revision_changed: "conflict", answer_invalid: "upstream",
});
export type KnowledgeErrorCode = `knowledge.${keyof typeof knowledgeErrors}`;

type Failure = Pick<ActionError, "code" | "text_key" | "text_args">;

/** No source text or filesystem diagnostics go into a card or a partial read. */
export function knowledgeFailure(error: unknown): Failure {
  if (!(error instanceof ActionError)) return { code: "knowledge.unreadable", text_key: "workbench.knowledge.error.unreadable" };
  if (!error.text_key) return { code: error.code, text_key: ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)] };
  return { code: error.code, text_key: error.text_key, text_args: error.text_args };
}

export function failureReason(failure: Failure): string {
  // A source's private words cannot be attributed to an owner from a card alone.
  if (failure.text_key && (isSharedRefusalTextKey(failure.text_key) || failure.text_key.startsWith("workbench.knowledge.error.")
    || failure.text_key === "workbench.native-files.file-no-longer-exists")) {
    return tryUiText(failure.text_key, failure.text_args) ?? failure.code;
  }
  return tryUiText("workbench.knowledge.error.unreadable") ?? failure.code;
}

export function reasonOf(error: unknown): string {
  return failureReason(knowledgeFailure(error));
}
