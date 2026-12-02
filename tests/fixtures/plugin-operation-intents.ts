/**
 * A reviewed Git operation as the Git plugin asks the Agent Host's plugin-operation adapter for it (batch 109-2): one of Git's declared kinds
 * (`reviews.kinds`: git-index, git-operation, git-worktree, git-integration), where it runs as the platform resolved it, and its card in one of
 * the platform's two document shapes. The adapter knows no kind by name; these fixtures only spell Git's declarations the way its Manifest does.
 */
export type ReviewedFile = { path: string; before_text: string | null; after_text: string | null; before_mode: "100644" | "100755" | null; after_mode: "100644" | "100755" | null };

export const gitWords = (key: string) => ({ owner: "920e5488-c8d1-41dc-a336-5bcfd3581a69", key });

/** The operation record the platform keeps for one of Git's kinds; the staging kind carries the query that answers an uncertain outcome. */
export const gitOperation = (kind: string, operation_id: string, workspace_id: string, directory = `/fixture/${workspace_id}`) => ({
  kind, operation_id, workspace_id, writes_workspace: kind !== "git-worktree", directory, plugin_text: gitWords("git.plugin.name"),
  ...(kind === "git-index" ? { reconcile_action: { capability_id: "git.reconcile-index", version: 1 } } : {}),
});

const NOTE: ReviewedFile = { path: "note", before_text: "before", after_text: "after", before_mode: "100644", after_mode: "100644" };

/** One intent: file changes by default (staging), or an operation card when `summary` is given (commit, worktree and the like). */
export function gitIntent(input: { project_id: string; workspace_id: string; operation_id: string; proposal_fingerprint: string; kind?: string; files?: readonly ReviewedFile[]; summary?: string; directory?: string }) {
  const kind = input.kind ?? "git-index";
  const document = input.summary === undefined
    ? { kind: "file-changes" as const, title_text: gitWords(`git.review.${kind}.title`), action_text: gitWords("git.review.stage.action"), files: input.files ?? [NOTE] }
    : { kind: "operation" as const, title_text: gitWords(`git.review.${kind}.title`), action_text: gitWords("git.review.operation.action"),
      fields: [{ label_text: gitWords("git.review.field.summary"), value: input.summary }] };
  return { project_id: input.project_id, proposal_fingerprint: input.proposal_fingerprint, operation: gitOperation(kind, input.operation_id, input.workspace_id, input.directory), document };
}

/** The installation asking, as the Host passes it (PG-009): it holds the one kind it was built for while `holds` says so. */
export const gitAuthority = (kind = "git-index", install_id = "fixture", holds: () => boolean = () => true, plugin_id = "920e5488-c8d1-41dc-a336-5bcfd3581a69") => ({ plugin_id, install_id, kind, holds });
