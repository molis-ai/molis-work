/** Git's wire shapes, for its own actions; the generic pieces (object, id, path, file mode) are the contracts' shared ones. */
import { object, id, text, integer, boolean, nullable, fileMode } from "@molis-ai/molis-work-contracts/modules/workspace-action-schemas";
import { OWNED_TEXT_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/ui";

export const reviewIdentity = object({ review_id: id });
/** A staging review, and which of the asked files it covers: the card names the ones it leaves out. */
export const indexReviewIdentity = object({ review_id: id, paths: { type: "array", items: text } });
const outcome = { enum: ["pending", "running", "succeeded", "failed", "denied", "cancelled", "unknown"] };
/** Why a review failed, as the platform recorded it (`ReviewNotice`). */
const failure = object({ code: text, text: OWNED_TEXT_REF_SCHEMA, reason: OWNED_TEXT_REF_SCHEMA }, ["code", "text"]);
/** What became of one Git operation (`GitOperationRecord`). */
export const gitOperationRecord = object({ operation_id: id, review_id: id, tool: text, summary_text: OWNED_TEXT_REF_SCHEMA, outcome, detail_text: OWNED_TEXT_REF_SCHEMA, failure,
  requested_at: text, decided_by: nullable(text), decided_at: nullable(text), paths: { type: "array", items: text }, saved_version: integer }, ["operation_id", "review_id", "tool", "summary_text", "outcome", "requested_at", "decided_by", "decided_at"]);
/** A settled stage or unstage with its review (`GitReviewedResult`). */
export const gitReviewedResult = object({ workspace_id: id, operation_id: id, outcome: { enum: ["succeeded", "failed", "denied", "cancelled", "reconcile", "conflict"] }, summary: text,
  review: object({ review_id: id, action: { enum: ["stage", "unstage"] }, paths: { type: "array", items: text }, requested_at: text,
    decided_by: nullable(text), decided_at: nullable(text), failure,
    reconciliation: object({ actor_id: text, at: text, reason: text }) }, ["review_id", "action", "paths", "requested_at", "decided_by", "decided_at"]) });
// Parallel writers' wire shapes: what Coding calls for a writer's own worktree and to bring a child's result back.
/** A writer's directory under the output (`PreparedWriterDirectory`). */
export const writerDirectory = object({ worktree_id: id, branch: text, base_commit: text, canonical_path: id, problem: text },
  ["worktree_id", "branch", "base_commit", "canonical_path"]);
/** Whose result, in which run of which session (`WriterIntegrationSource`). */
export const writerSource = { session_id: id, run_id: id, subagent_id: id };
/** What a source must name: the session and its run; the child only for a parallel-writers round. */
export const writerSourceRequired = ["session_id", "run_id"] as const;
/** One file a child changed, and whether it can be brought back as it is (`WriterIntegrationFile`). */
export const writerIntegrationFile = object({ path: { type: "array", items: text }, target: { enum: ["added", "modified", "deleted"] }, selectable: boolean, reason: text, revision: text,
  before_text: nullable(text), after_text: nullable(text), before_mode: nullable(fileMode), after_mode: nullable(fileMode), before_fingerprint: nullable(text),
  conflict: object({ base_text: nullable(text), merged_text: text, clean: boolean, markers: integer }) }, ["path", "target", "selectable"]);
/** What a child's worktree would bring back to the output (`WriterIntegrationView`). */
export const writerIntegrationView = object({ workspace_id: id, worktree_id: id, source_path: id, target_path: id, branch: text, base_commit: text,
  files: { type: "array", items: writerIntegrationFile } });
/** What became of one integration (`WriterIntegrationResult`). */
export const writerIntegrationResult = object({ operation_id: id, review_id: id, source: nullable(object(writerSource, [...writerSourceRequired])), outcome,
  files: { type: "array", items: object({ path: text, before_text: nullable({ type: "string" }), after_text: nullable({ type: "string" }) }, ["path", "before_text", "after_text"]) },
  failure, requested_at: text, decided_by: nullable(text), decided_at: nullable(text) },
  ["operation_id", "review_id", "source", "outcome", "files", "requested_at", "decided_by", "decided_at"]);
