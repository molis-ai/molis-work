/** Git's wire shapes, for its own actions; the generic pieces (object, id, path, file mode) are the contracts' shared ones. */
import { object, id, text, integer, boolean, nullable, fileMode, path } from "@molis-ai/molis-work-contracts/modules/workspace-action-schemas";
import { OWNED_TEXT_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/ui";

const limited = (max: number) => ({ type: "string", maxLength: max });
/** The caller's own name for one reviewed operation, which makes asking twice the same review. */
export const operationId = { type: "string", pattern: "^[a-zA-Z0-9-]{8,80}$" };
export const reviewIdentity = object({ review_id: id });
const outcome = { enum: ["pending", "running", "succeeded", "failed", "denied", "cancelled", "expired", "unknown"] };
/** One Git operation a person asks for (`GitOperation`). */
export const gitOperation = { oneOf: [
  object({ action: { const: "commit" }, message: limited(5_000) }),
  object({ action: { const: "branch-create" }, name: limited(200), checkout: boolean }),
  object({ action: { const: "branch-switch" }, name: limited(200) }),
  object({ action: { const: "push" }, remote: limited(200), set_upstream: boolean }),
  object({ action: { const: "pr-create" }, base: limited(200), title: limited(256), body: limited(20_000), draft: boolean }),
  object({ action: { const: "merge" }, branch: limited(200) }),
  object({ action: { const: "pull" } }),
  object({ action: { const: "resolve" }, path: limited(1000), content: limited(1024 * 1024) }),
  object({ action: { const: "merge-abort" } }),
] };
/** What became of one Git operation (`GitOperationRecord`). */
export const gitOperationRecord = object({ operation_id: id, review_id: id, tool: text, summary_text: OWNED_TEXT_REF_SCHEMA, outcome, detail_text: OWNED_TEXT_REF_SCHEMA, failure_reason: text,
  requested_at: text, decided_by: nullable(text), decided_at: nullable(text) }, ["operation_id", "review_id", "tool", "summary_text", "outcome", "requested_at", "decided_by", "decided_at"]);
/** A settled stage or unstage with its review (`GitReviewedResult`). */
export const gitReviewedResult = object({ workspace_id: id, operation_id: id, outcome: { enum: ["succeeded", "failed", "denied", "cancelled", "expired", "reconcile", "conflict"] }, summary: text,
  review: object({ review_id: id, action: { enum: ["stage", "unstage"] }, paths: { type: "array", items: text }, requested_at: text,
    decided_by: nullable(text), decided_at: nullable(text), failure_reason: text,
    reconciliation: object({ actor_id: text, at: text, reason: text }) }, ["review_id", "action", "paths", "requested_at", "decided_by", "decided_at"]) });
/** A repository read (`WorkspaceGitQuery`). */
export const gitQuery = object({ workspace_id: id, kind: { enum: ["status", "summary", "pr-support", "diff", "conflict"] },
  path: { type: ["array", "string"] }, side: { enum: ["index", "worktree"] } }, ["workspace_id", "kind"]);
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
/** The files a person chose, each at the revision they saw; `resolution` is their finished three-way merge, at most 256 KiB. */
export const writerIntegrationChoice = object({ path, revision: id, resolution: limited(262_144) }, ["path", "revision"]);
/** What became of one integration (`WriterIntegrationResult`). */
export const writerIntegrationResult = object({ operation_id: id, review_id: id, source: nullable(object(writerSource, [...writerSourceRequired])), outcome,
  files: { type: "array", items: object({ path: text, before_text: nullable({ type: "string" }), after_text: nullable({ type: "string" }) }, ["path", "before_text", "after_text"]) },
  failure_reason: text, requested_at: text, decided_by: nullable(text), decided_at: nullable(text) },
  ["operation_id", "review_id", "source", "outcome", "files", "requested_at", "decided_by", "decided_at"]);
