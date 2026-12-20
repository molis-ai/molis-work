import { createHash } from "node:crypto";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import type { PluginVcsClient, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { PluginFileChangesReviewDocument } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { currentBranch, readRepository } from "./repository.js";
import { gitChanged, gitErrors, gitRefusal } from "./errors.js";
import { gitText } from "./review-text.js";
import type { GitIndexInput } from "./action-schema.js";
import type { GitFileMode } from "./types.js";
import { folder, gitRunFailed, optionalGit, runGit, type GitReadContext } from "./vcs.js";

export type GitIndexIntent = Omit<GitIndexInput, "operation_id">;
export interface GitIndexFile {
  path: string;
  before_text: string | null;
  after_text: string | null;
  before_mode: GitFileMode | null;
  after_mode: GitFileMode | null;
}
export interface PreparedGitIndex {
  files: GitIndexFile[];
  /** The live index's checksum as reviewed: publication refuses an index that moved since. */
  index: string | null;
  /** Whether the proposal still holds; after the approval with the execution-bound executor (`PluginReviewExecution.vcs`). */
  check(client?: PluginVcsClient): Promise<void>;
  /** No write happens until the approved review's execution hands over its writing executor. */
  execute(vcs: PluginVcsWriteClient): Promise<void>;
}

/** An index entry or HEAD's version of a plain text file, at most 256 KiB; null when there is none. */
async function textEntry(vcs: PluginVcsClient, workspaceId: string, name: string, fromHead: boolean): Promise<{ text: string | null; mode: GitFileMode | null }> {
  const where = folder(workspaceId);
  let raw: string;
  if (fromHead) {
    if (await optionalGit(vcs, where, ["rev-parse", "--verify", "-q", "--end-of-options", "HEAD"], 1) === null) return { text: null, mode: null };
    raw = await runGit(vcs, where, ["ls-tree", "-z", "--end-of-options", "HEAD", "--", name]);
  } else raw = await runGit(vcs, where, ["ls-files", "--stage", "-z", "--", name]);
  if (!raw) return { text: null, mode: null };
  const match = (fromHead ? /^(100644|100755) blob ([a-f0-9]+)\t/ : /^(100644|100755) ([a-f0-9]+) 0\t/).exec(raw);
  if (!match || raw.split("\0").filter(Boolean).length !== 1) throw gitRefusal("Index review requires a single regular file without conflicts", { key: "git.error.index.not-text" });
  const size = Number(await runGit(vcs, where, ["cat-file", "-s", "--end-of-options", match[2]!]));
  if (size > 256 * 1024) throw gitRefusal("Index entry exceeds the review size limit", { key: "git.error.index.too-large" });
  const blob = await vcs.run({ program: "git", directory: where, args: ["cat-file", "blob", "--end-of-options", match[2]!] });
  if (blob.exit_code !== 0) throw gitRunFailed(blob);
  if (blob.stdout_utf8_invalid) throw gitRefusal("Index entry is not valid UTF-8", { key: "git.error.diff.not-utf8" });
  const text = blob.stdout;
  if (text.includes("\0")) throw gitRefusal("Index review cannot display binary content", { key: "git.error.index.binary" });
  return { text, mode: match[1] as GitFileMode };
}

/** Whether a file's bytes stage as they are: no content filter and no line-ending conversion between the reviewed text and the index. */
export async function rawStagingAllowed(vcs: PluginVcsClient, workspaceId: string, names: readonly string[], sources: readonly (readonly string[])[] = [[]]): Promise<void> {
  if (!names.length || !sources.length) return;
  const where = folder(workspaceId);
  // Read once for every batch (B-07), overlapping with the first attribute check.
  const autocrlfRead = optionalGit(vcs, where, ["config", "--get", "core.autocrlf"], 1);
  autocrlfRead.catch(() => undefined);
  let autocrlf: string | undefined;
  // Paths go after `--`, in batches; the platform refuses `--stdin` (S-git-plugin-command-scope).
  for (const source of sources) for (let at = 0; at < names.length; at += 200) {
    const attrs = (await runGit(vcs, where, ["check-attr", ...source, "-z", "filter", "text", "eol", "working-tree-encoding", "--", ...names.slice(at, at + 200)])).split("\0");
    for (let i = 2; i < attrs.length; i += 3) if (!["unspecified", "unset"].includes(attrs[i]!)) throw gitRefusal("Git attributes may transform the staged content", { key: "git.error.index.filtered" });
    autocrlf ??= (await autocrlfRead)?.trim() ?? "false";
    if (!["", "false"].includes(autocrlf) && !attrs.some((value, i) => value === "text" && attrs[i + 1] === "unset")) throw gitRefusal("Git line ending conversion prevents raw staging", { key: "git.error.index.eol" });
  }
}

/** The file-changes card a staging review shows, in Git's words. */
export function indexDocument(action: "stage" | "unstage", workspaceName: string, files: readonly GitIndexFile[]): PluginFileChangesReviewDocument {
  return { shape: "file-changes", action_text: gitText(action === "stage" ? "git.review.stage.action" : "git.review.unstage.action"),
    boundary_text: gitText("git.review.index-boundary"), before_label_text: gitText("git.review.index-before"), after_label_text: gitText("git.review.index-after"),
    fields: [{ label_text: gitText("git.review.repository"), value: workspaceName }], files: files.map(file => ({ ...file })) };
}

/**
 * Current index contents are evidence to inspect, never proof of who wrote them: what the uncertain outcome of a staging review is now
 * (the kind's `reconcile_action`).
 */
export async function inspectGitIndex(context: GitReadContext, workspaceId: string, document: { files: readonly GitIndexFile[] }) {
  const { vcs } = context;
  const state = await readRepository(context, { kind: "status", workspace_id: workspaceId });
  if (state.outcome !== "status") throw "text_key" in state
    ? gitErrors.read_failed("Cannot read status for index reconciliation", { key: state.text_key, args: state.text_args }, { outcome: state.outcome })
    : gitRefusal("Expected repository status for index reconciliation", { key: "git.error.status-unreadable" }, gitErrors.read_failed);
  // An index another Git writer is writing is no evidence of what it holds: the person waits and checks again.
  const index = async () => {
    const live = await vcs.indexState({ directory: folder(workspaceId) });
    if (live.locked) throw gitChanged("Index is locked during reconciliation", { key: "git.error.index.locked" });
    return live.checksum;
  };
  const original = await index(), originalBranch = await currentBranch(vcs, workspaceId);
  const files: Array<{ path: string; text: string | null; mode: GitFileMode | null }> = [];
  for (const file of document.files) {
    const name = parseFilePath(file.path.split("/")).join("/");
    if (isCredentialPath(name)) throw gitRefusal("Credential file cannot be read", { key: "common.error.forbidden" });
    files.push({ path: name, ...await textEntry(vcs, workspaceId, name, false) });
  }
  const after = await readRepository(context, { kind: "status", workspace_id: workspaceId });
  if (after.outcome !== "status" || after.head_commit !== state.head_commit || await currentBranch(vcs, workspaceId) !== originalBranch
    || await index() !== original) throw gitChanged("Repository changed during index reconciliation", { key: "git.error.index.reconcile-changed" });
  const matches = (side: "before" | "after") => files.every((file, i) => file.text === document.files[i]![`${side}_text`] && file.mode === document.files[i]![`${side}_mode`]);
  return { revision: createHash("sha256").update(JSON.stringify([workspaceId, original, originalBranch, state.head_commit, files])).digest("hex"),
    observed_at: new Date().toISOString(), files, matches_before: matches("before"), matches_after: matches("after") };
}

/** Frozen bytes go into a scratch index, then replace the live index through the platform's `publishIndex`. */
export async function prepareGitIndex(context: GitReadContext, intent: GitIndexIntent): Promise<PreparedGitIndex> {
  intent = structuredClone(intent);
  const { vcs } = context, where = folder(intent.workspace_id);
  const [{ checksum: original }, originalBranch] = await Promise.all([
    vcs.indexState({ directory: where }),
    currentBranch(vcs, intent.workspace_id),
  ]);
  const side = intent.action === "stage" ? "worktree" : "index";
  if (isCredentialPath(parseFilePath(intent.path).join("/"))) {
    throw gitRefusal("Credential file cannot be read", { key: "common.error.forbidden" });
  }
  const read = await readRepository(context, { ...intent, kind: "diff", side });
  if (read.outcome !== "diff") throw "text_key" in read
    ? gitErrors.read_failed("Cannot read diff for index review", { key: read.text_key, args: read.text_args }, { outcome: read.outcome })
    : gitRefusal("Expected a diff for index review", { key: "git.error.index.diff-unreadable" }, gitErrors.read_failed);
  if (read.revision !== intent.revision) throw gitChanged("Diff revision changed after preview", { key: "git.error.index.revision-changed" });
  const name = read.path.join("/");
  if (intent.action === "stage") await rawStagingAllowed(vcs, intent.workspace_id, [name]);
  const renameUnstage = intent.action === "unstage" && Boolean(read.previous_path);
  let files: GitIndexFile[];
  if (intent.action === "stage") {
    // `readRepository` already verified the stage-0 index blob (mode, <=256 KiB, UTF-8 text) and worktree bytes/mode.
    files = [{ path: name, before_text: read.before_exists ? read.before : null, after_text: read.after_exists ? read.after : null,
      before_mode: read.before_mode, after_mode: read.after_mode }];
  } else if (!renameUnstage) {
    // Unstaging a single path restores HEAD (`read.before`) over the live index (`read.after`).
    files = [{ path: name, before_text: read.after_exists ? read.after : null, after_text: read.before_exists ? read.before : null,
      before_mode: read.after_mode, after_mode: read.before_mode }];
  } else {
    const paths = [...new Set([name, read.previous_path!.join("/")])];
    files = await Promise.all(paths.map(async file => {
      const [before, after] = await Promise.all([textEntry(vcs, intent.workspace_id, file, false), textEntry(vcs, intent.workspace_id, file, true)]);
      return { path: file, before_text: before.text, after_text: after.text, before_mode: before.mode, after_mode: after.mode };
    }));
  }
  const unchanged = async (client: PluginVcsClient = vcs) => {
    const [liveIndex, liveBranch] = await Promise.all([client.indexState({ directory: where }), currentBranch(client, intent.workspace_id)]);
    if (liveIndex.checksum !== original || liveBranch !== originalBranch) throw gitChanged("Index or branch changed since preview", { key: "git.error.index.index-or-branch-changed" });
    const next = await readRepository({ ...context, vcs: client }, { ...intent, kind: "diff", side });
    if (next.outcome !== "diff" || next.revision !== intent.revision) throw gitChanged("File or repository changed during index review", { key: "git.error.index.changed-during-review" });
    if (intent.action === "stage") await rawStagingAllowed(client, intent.workspace_id, [name]);
  };
  if (renameUnstage) await unchanged();
  else {
    // `readRepository` already re-checked head, index entry, worktree bytes and filemode; confirm index checksum and branch held through rawStagingAllowed.
    const [liveIndex, liveBranch] = await Promise.all([vcs.indexState({ directory: where }), currentBranch(vcs, intent.workspace_id)]);
    if (liveIndex.checksum !== original || liveBranch !== originalBranch) throw gitChanged("Index or branch changed since preview", { key: "git.error.index.index-or-branch-changed" });
  }
  return { files: structuredClone(files), index: original, check: client => unchanged(client), async execute(writer) {
    await unchanged(writer);
    const scratch = await writer.scratch();
    const index = await scratch.index({ directory: where, from: original === null ? "empty" : "live", name: "index" });
    const oidLength = (await runGit(writer, where, ["rev-parse", "--show-object-format"])).trim() === "sha256" ? 64 : 40;
    let entries = "";
    for (const file of files) {
      const oid = file.after_text === null ? "0".repeat(oidLength)
        : (await runGit(writer, where, ["hash-object", "-w", "--stdin"], { stdin: file.after_text, scratch_index: index })).trim();
      entries += `${file.after_mode ?? "0"} ${oid}\t${file.path}\0`;
    }
    await runGit(writer, where, ["update-index", "-z", "--index-info"], { stdin: entries, scratch_index: index, presets: ["no-hooks", "no-content-filters"] });
    // The platform takes the index lock, compares the live index with the reviewed checksum and the reviewed paths, and records an
    // uncertain outcome itself when the rename happened but its confirmation did not.
    await writer.publishIndex({ directory: where, scratch_index: index, expected: original });
  } };
}

