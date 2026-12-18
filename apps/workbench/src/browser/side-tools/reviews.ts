import type { AgentReviewRow, AgentReviewWords, AgentToolOperationReviewDocument, AgentToolReviewField } from "@molis-ai/molis-work-contracts/services/agent-host";

export type SurfaceReview = AgentReviewRow & { request: { document: AgentToolOperationReviewDocument } };

/** Browser reviews identify the site. Computer reviews identify the app and are scoped to the holding round. */
export function surfaceReviews(rows: AgentReviewRow[], field: "site" | "app"): SurfaceReview[] {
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
  words.map((word) => (typeof word === "string" ? word : globalThis.say.text(word))).join("");

/** A field's value as a person reads it: its words when it has some, else the data itself. */
export const reviewFieldText = (field: AgentToolReviewField): string =>
  field.value_text ? reviewWordsText(field.value_text) : (field.value ?? "");
