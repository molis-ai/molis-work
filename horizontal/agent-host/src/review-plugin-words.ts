import type { AgentReviewRequest, AgentReviewWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import { drawWithPluginWords, platformText } from "@molis-ai/molis-work-host-base";
import { isReviewDocumentReadable } from "@molis-ai/molis-work-plugin-sdk";

/**
 * Draws a review of an action with the dictionary of the one plugin that names it, its fields and their choices (`actionToolReview`) in hand
 * (`drawWithPluginWords`).
 */
export function drawReviewWords<T>(words: readonly AgentReviewWords[], draw: () => T): T {
  const named = words.flat().find(word => typeof word === "object" && "key" in word && word.owner !== platformText().words.owner);
  return drawWithPluginWords(typeof named === "object" && "owner" in named ? named.owner : undefined, draw);
}

/** `drawReviewWords` for a review as it is kept. */
export function drawReviewDocument<T>(document: AgentReviewRequest["document"], draw: () => T): T {
  if (document.kind !== "tool-operation" || !isReviewDocumentReadable(document)) return draw();
  return drawReviewWords([document.summary_text, ...document.fields.flatMap(field => [field.label_text, field.value_text ?? []])], draw);
}
