/**
 * The receipt of one Git operation, Git's own process item (moved here from the contracts with the workspace Git service, batch 109-2).
 *
 * Published as a process item rather than kept in the view, because the thing that asked for the operation is usually not the thing
 * looking at Git when it finishes.
 */
import type { GitOperationResult, GitResultOutcome } from "./types.js";
import { gitErrors } from "./errors.js";

export type { GitOperationResult, GitResultOutcome };

export const GIT_RESULT_TYPE = /* @version type.git.result "git.result.v{version}" */ "git.result.v1";
export const GIT_RESULT_SCHEMA_VERSION = /* @version type.git.result */ 1;

const GIT_RESULT_OUTCOMES: readonly GitResultOutcome[] = ["succeeded", "failed", "denied", "cancelled", "expired", "reconcile", "conflict"];
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
function requiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) throw gitErrors.invalid(`${field} 无效`);
  return value.trim();
}

export function parseGitResult(content: unknown): GitOperationResult {
  if (!isRecord(content)) throw gitErrors.invalid("Git 结果不是对象");
  const outcome = content.outcome;
  if (typeof outcome !== "string" || !GIT_RESULT_OUTCOMES.includes(outcome as GitResultOutcome)) throw gitErrors.invalid("outcome 无效");
  return {
    workspace_id: requiredText(content.workspace_id, "workspace_id", 512),
    operation_id: requiredText(content.operation_id, "operation_id", 512),
    outcome: outcome as GitResultOutcome,
    summary: requiredText(content.summary, "summary", 512),
  };
}

/** Whether this outcome leaves the working tree possibly changed; `reconcile` and `conflict` count: both mean something may have landed. */
export function mayHaveChangedFiles(outcome: GitResultOutcome): boolean {
  return outcome === "succeeded" || outcome === "reconcile" || outcome === "conflict";
}
