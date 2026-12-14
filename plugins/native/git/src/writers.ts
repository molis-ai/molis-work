import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginVcsClient, PluginVcsSourceRun } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { gitPlatformRefusal, gitRefusal, gitWriterErrors, writerSourceRefusal } from "./errors.js";
import { prepareWriterIntegration, readWriterIntegration } from "./integration.js";
import { gitText } from "./review-text.js";
import { GIT_OPERATION_META_KEY, operationMetaKey, proposalFingerprint, type GitPlatform, type OperationMeta } from "./reviewed-actions.js";
import type { IntegrationPrepareInput, WriterPrepareInput, WriterRemoveInput } from "./action-schema.js";
import type { PreparedWriterDirectory, WriterIntegrationResult, WriterIntegrationSource } from "./types.js";
import { createGitWorktreePort, writerId } from "./worktrees.js";

/**
 * Parallel writers as Git's plugin-only actions (moved from the Host's `projects.workspace.writers.*`, batch 109-2): a writer's worktree
 * and bringing a child's result back each start a review a person approves (kinds `git-worktree`, `git-integration`); the reads list the
 * writers' directories and what a child's would bring back. Whose session a source is, whether its run and the session's latest run have
 * ended and whether a child still runs are the platform's checks of `source_run`, from the call's own plugin and installation (B3);
 * Git never reads them from input, and Coding never names a worktree.
 */

/** The project's default working directory: the only folder a worktree is made beside or a child's result comes back to (SSC-15). */
async function outputFolder(platform: GitPlatform) {
  const chosen = (await platform.directories()).directories.find(item => item.default);
  if (!chosen) throw gitRefusal("git.error.no-default-folder", undefined, gitWriterErrors.workspace_unavailable);
  return chosen;
}

const sourceRun = (source: WriterIntegrationSource): PluginVcsSourceRun => ({ session_id: source.session_id, run_id: source.run_id, ...(source.subagent_id === undefined ? {} : { subagent_id: source.subagent_id }) });

/** A step that names a source, with the platform's `source_run` refusals in Git's words (`writerSourceRefusal`). */
async function fromSource<T>(source: WriterIntegrationSource, step: () => Promise<T>): Promise<T> {
  try { return await step(); } catch (error) { throw writerSourceRefusal(error, source); }
}

/** The writers' directories of a folder; a folder that is not made yet or not a repository has none. */
export async function listWriters(platform: GitPlatform, workspaceId: string): Promise<PreparedWriterDirectory[]> {
  const row = await platform.folderOf(workspaceId);
  if (!row) throw gitRefusal("git.error.writer.output-revoked", undefined, gitWriterErrors.workspace_unavailable);
  const vcs = platform.vcs();
  if (row.state !== "ok" || !vcs || !await vcs.available("git")) return [];
  const port = createGitWorktreePort(vcs, workspaceId);
  if (!await port.supported()) return [];
  const { owned, unavailable } = await port.inspect();
  return [...owned.map(tree => ({ worktree_id: tree.worktree_id, branch: tree.branch, base_commit: tree.base_commit, canonical_path: tree.directory })),
    ...unavailable.map(entry => ({ worktree_id: entry.directory.split("/").filter(Boolean).at(-1) ?? entry.directory, branch: entry.branch ?? "", base_commit: "", canonical_path: entry.directory, problem: entry.reason }))];
}

/** A writer's worktree: a review of kind `git-worktree`; the derived directory is allocated and the worktree made only in its execution. */
export async function prepareWriter(platform: GitPlatform, input: WriterPrepareInput, beforeWrite: () => Promise<void>) {
  const { row, client } = await platform.writableFolder(input.workspace_id);
  const port = createGitWorktreePort(client, input.workspace_id), id = writerId(input.operation_id);
  const preview = await port.preview(id);
  const check = async (given?: PluginVcsClient) => {
    const current = await platform.writableFolder(input.workspace_id, given);
    if (JSON.stringify(await createGitWorktreePort(current.client, input.workspace_id).preview(id)) !== JSON.stringify(preview)) throw gitRefusal("git.error.worktree-changed", undefined, gitWriterErrors.changed);
  };
  await beforeWrite();
  const ticket = await platform.reviews().prepare({ kind: "git-worktree", operation_id: input.operation_id, workspace_id: input.workspace_id,
    proposal_fingerprint: proposalFingerprint([input, preview]),
    document: { shape: "operation", action_text: gitText("git.review.worktree.action"), boundary_text: gitText("git.review.worktree-boundary"),
      fields: [{ label_text: gitText("git.review.field.output"), value: row.display_name }, { label_text: gitText("git.review.field.new-branch"), value: preview.branch },
        { label_text: gitText("git.review.field.base-commit"), value: preview.base_commit }] } }, {
    check: ({ vcs }) => check(vcs),
    async execute({ vcs }) {
      if (!vcs) throw gitPlatformRefusal("actions.connection_required", "git.error.vcs-unconnected");
      await check(vcs);
      await createGitWorktreePort(vcs, input.workspace_id).create(vcs, id, preview.base_commit);
    },
  });
  return { review_id: ticket.review_id, directory: preview };
}

/** Removing an owned worktree is a separate review. The person sees its path, branch and whether uncommitted files will be lost. */
export async function prepareWriterRemoval(platform: GitPlatform, input: WriterRemoveInput, beforeWrite: () => Promise<void>, caller: ActionExecutionContext) {
  const { client } = await platform.writableFolder(input.workspace_id);
  const port = createGitWorktreePort(client, input.workspace_id);
  const tree = (await port.list()).find(row => row.worktree_id === input.worktree_id);
  if (!tree) throw gitRefusal("git.error.worktree-gone", undefined, gitWriterErrors.workspace_unavailable);
  const status = await port.removalStatus(tree);
  const check = async (given?: PluginVcsClient) => {
    const current = await platform.writableFolder(input.workspace_id, given);
    const now = createGitWorktreePort(current.client, input.workspace_id);
    if (await now.removalStatus(tree) !== status) throw gitRefusal("git.error.worktree-remove-changed", undefined, gitWriterErrors.changed);
  };
  await beforeWrite();
  const ticket = await platform.reviews().prepare({ kind: "git-worktree-remove", operation_id: input.operation_id, workspace_id: input.workspace_id,
    quiet_derived: [tree.worktree_id], remove_derived: { name: tree.worktree_id, discard_changes: Boolean(status) }, proposal_fingerprint: proposalFingerprint([input, caller.calling_install_id ?? null, tree, status]),
    document: { shape: "operation", action_text: gitText("git.review.remove-worktree.action"),
      boundary_text: gitText(status ? "git.review.remove-worktree.dirty" : "git.review.remove-worktree.clean"),
      fields: [{ label_text: gitText("git.review.field.branch"), value: tree.branch },
        ...(status ? [{ label_text: gitText("git.review.field.uncommitted"), value: status.replaceAll("\0", "\n") }] : [])] } }, {
    check: ({ vcs }) => check(vcs),
    async execute({ vcs }) {
      if (!vcs) throw gitPlatformRefusal("actions.connection_required", "git.error.vcs-unconnected");
      await check(vcs);
      await createGitWorktreePort(vcs, input.workspace_id).remove(vcs, tree, Boolean(status));
    },
  });
  platform.rememberOnce(GIT_OPERATION_META_KEY, operationMetaKey("git-worktree-remove", input.operation_id), { tool: "git-worktree-remove", worktree_id: tree.worktree_id,
    ...(caller.calling_install_id ? { caller_install_id: caller.calling_install_id } : {}) } satisfies OperationMeta);
  return { review_id: ticket.review_id };
}

/** What a finished run's worktree would bring back to the output, read as it is now. */
export async function readIntegration(platform: GitPlatform, source: WriterIntegrationSource) {
  const output = await outputFolder(platform), vcs = platform.vcs();
  if (!vcs) throw gitPlatformRefusal("actions.connection_required", "git.error.vcs-unconnected");
  return fromSource(source, () => readWriterIntegration(platform.readContext(vcs), { workspace_id: output.workspace_id, source_run: sourceRun(source) }));
}

/** Bringing the chosen files back: a review of kind `git-integration`, written only in its execution, through `writeReviewedFiles`. */
export async function prepareIntegration(platform: GitPlatform, input: IntegrationPrepareInput,
  beforeWrite: () => Promise<void>, caller: ActionExecutionContext) {
  const output = await outputFolder(platform);
  const { client } = await platform.writableFolder(output.workspace_id);
  const prepared = await fromSource(input, () => prepareWriterIntegration(platform.readContext(client), { workspace_id: output.workspace_id, source_run: sourceRun(input), files: input.files }));
  await beforeWrite();
  const source = sourceRun(input);
  const ticket = await fromSource(input, () => platform.reviews().prepare({ kind: "git-integration", operation_id: input.operation_id, workspace_id: output.workspace_id, document: prepared.document,
    proposal_fingerprint: proposalFingerprint([input, caller.calling_install_id ?? null, prepared.view.target_path, prepared.view.source_path, prepared.view.branch, prepared.view.base_commit, prepared.files]),
    // The output and the run's worktree stay quiet while it runs: the platform holds the review's folder and the `source_run`'s place itself
    // (`quiet_directories` names other folders of the project, by id).
    source_run: source }, {
    async check({ vcs }) {
      const { client } = await platform.writableFolder(output.workspace_id, vcs);
      await prepared.check(client);
    },
    async execute({ vcs }) {
      if (!vcs) throw gitPlatformRefusal("actions.connection_required", "git.error.vcs-unconnected");
      await platform.writableFolder(output.workspace_id);
      await prepared.execute(vcs);
    },
  }));
  // Write metadata only after `reviews().prepare` accepts the proposal (S-50): a colliding `operation_id` from another plugin cannot hijack ownership.
  platform.rememberOnce(GIT_OPERATION_META_KEY, operationMetaKey("git-integration", input.operation_id), { tool: "git-integration",
    ...(caller.calling_install_id ? { caller_install_id: caller.calling_install_id } : {}), source } satisfies OperationMeta);
  return ticket;
}

/** What became of the integrations the calling installation asked for (replaces the platform's integration special case, 109-2). */
export async function readIntegrationResults(platform: GitPlatform, workspaceId: string | undefined, caller: ActionExecutionContext): Promise<WriterIntegrationResult[]> {
  if (!caller.calling_install_id) return [];
  const meta = platform.readJson<OperationMeta>(GIT_OPERATION_META_KEY);
  const records = await platform.reviews().list({ kind: "git-integration", ...(workspaceId ? { workspace_id: workspaceId } : {}) });
  return records.filter(record => meta[operationMetaKey("git-integration", record.operation_id)]?.caller_install_id === caller.calling_install_id).map(record => {
    const detail = meta[operationMetaKey("git-integration", record.operation_id)];
    return {
      operation_id: record.operation_id, review_id: record.review_id, source: detail?.source ?? null, outcome: record.outcome,
      files: record.document.shape === "file-changes" ? record.document.files.map(file => ({ path: file.path, before_text: file.before_text, after_text: file.after_text })) : [],
      ...(record.failure_reason ? { failure_reason: record.failure_reason } : {}), requested_at: record.requested_at, decided_by: record.decided_by, decided_at: record.decided_at,
    };
  });
}

/** Only persisted successful review receipts retire bindings; a missing list row proves nothing. */
export async function removedWriters(platform: GitPlatform, workspaceId: string, caller: ActionExecutionContext): Promise<string[]> {
  if (!caller.calling_install_id) return [];
  const meta = platform.readJson<OperationMeta>(GIT_OPERATION_META_KEY);
  const records = await platform.reviews().list({ kind: "git-worktree-remove", workspace_id: workspaceId });
  return records.flatMap(record => {
    const detail = meta[operationMetaKey("git-worktree-remove", record.operation_id)];
    return record.outcome === "succeeded" && detail?.caller_install_id === caller.calling_install_id && detail.worktree_id ? [detail.worktree_id] : [];
  });
}
