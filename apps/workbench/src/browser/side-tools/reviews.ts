import {
  readReviewWords,
  type AgentReviewRow,
  type AgentReviewWords,
  type AgentToolOperationReviewDocument,
  type AgentToolReviewField,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { readClientPluginTitles } from "../../client-directory.js";

/** Whose AI asks or acts here, by the name the person knows it by. */
export function aiName(plugin_id: string | undefined): string {
  if (plugin_id === ASSISTANT_PLUGIN_ID) return globalThis.t.text("workbench.common.assistant");
  return (plugin_id && readClientPluginTitles(document)[plugin_id]) || "AI";
}

/** Restoring after moving into the main pane must leave it reachable on a phone. */
export type RestoreSide = (destination?: "main") => void;

/** A panel can be restored or closed without an explicit target. */
export type SideShown<T = never> = CustomEvent<{
  tab: string | null;
  open: boolean;
  target?: T | null;
  restore?: RestoreSide;
  /** Nothing was opened: this is what the work it stands beside is about now. */
  follow?: true;
  /** Dismissing another block uncovered this one. The person did not open a new tool. */
  revealed?: true;
}>;

export type SurfaceReview = AgentReviewRow & { request: { document: AgentToolOperationReviewDocument } };

/** Browser reviews identify the site. Computer reviews identify the app and are scoped to the holding round. */
export function surfaceReviews(rows: readonly AgentReviewRow[], field: "site" | "app"): SurfaceReview[] {
  return rows.filter((row): row is SurfaceReview => {
    const doc = row.request?.document;
    return (
      doc &&
      "tool" in doc &&
      doc.tool === "surface-act" &&
      "fields" in doc &&
      (doc.fields || []).some((item) => item && item.key === field) &&
      (!row.receipt || row.receipt.status === "pending")
    );
  });
}

/** The Host's words on a review, read in the page's language: data pieces as they are. */
export const reviewWordsText = (words: AgentReviewWords): string =>
  readReviewWords(words, (text) => globalThis.say.text(text));

/** A field's value as a person reads it: its words when it has some, else the data itself. */
export const reviewFieldText = (field: AgentToolReviewField): string =>
  field.value_text ? reviewWordsText(field.value_text) : (field.value ?? "");
