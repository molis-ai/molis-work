import type { AgentTextReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { TextDiff } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { compareTexts } from "./text-diff.js";

export interface ReviewTextChange {
  readonly proposed: TextDiff;
  readonly asWritten?: TextDiff;
}

/** C-08: both the card and the approval owner must be able to produce the change from the original proposal. */
export function reviewTextChange(document: AgentTextReviewDocument): ReviewTextChange | null {
  if (typeof document.target_path !== "string" || typeof document.exists !== "boolean" || typeof document.after_text !== "string"
    || (document.workspace_path !== undefined && typeof document.workspace_path !== "string")
    || (document.exists ? typeof document.before_text !== "string" : document.before_text !== null)) return null;
  const before = document.before_text ?? "";
  const formatting = document.checks?.formatting;
  try {
    if (formatting?.state === "formatted" && typeof formatting.as_written !== "string") return null;
    return { proposed: compareTexts(before, document.after_text),
      ...(formatting?.state === "formatted" ? { asWritten: compareTexts(before, formatting.as_written) } : {}) };
  } catch {
    return null;
  }
}
