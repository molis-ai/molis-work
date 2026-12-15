import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

export const knowledgeErrors = defineErrorCodes("knowledge", {
  invalid: "invalid", scope: "forbidden", anchor_unknown: "invalid", unreadable: "unavailable", excluded: "forbidden", unknown: "not_found", no_model: "unavailable", revision_changed: "conflict", answer_invalid: "upstream",
});
export type KnowledgeErrorCode = `knowledge.${keyof typeof knowledgeErrors}`;

/** Keep the owner's explanation when safe. Filesystem diagnostics return only a structured reason. */
export function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (message && !message.includes("/") && !message.includes("\\")) return message;
  return error instanceof ActionError && /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/u.test(error.code) ? error.code : "knowledge.unreadable";
}
