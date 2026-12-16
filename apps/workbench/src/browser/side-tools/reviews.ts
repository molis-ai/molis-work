import type { AgentReviewRow, AgentToolOperationReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";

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
