import { createHash } from "node:crypto";
import { constants as bufferLimits } from "node:buffer";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginVcsClient, PluginVcsDirectory, PluginVcsScratch, PluginVcsSourceRun, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { PluginFileChangesReviewDocument } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { hasConflictBlock } from "./conflict-blocks.js";
import { currentBranch } from "./repository.js";
import { gitSays, gitText } from "./review-text.js";
import { gitChanged, gitErrors, gitRefusal } from "./errors.js";
import { uncertainGitResult, wasNotDispatched } from "./operations.js";
import type { GitFileMode, WriterIntegrationFile, WriterIntegrationView } from "./types.js";
import { folder, gitRunFailed, optionalGit, runGit, scratchArgument, type GitReadContext } from "./vcs.js";
import { createGitWorktreePort } from "./worktrees.js";

interface Side { text: string | null; mode: GitFileMode | null; fingerprint?: string | null }
/** The output the result comes back to, and the finished run whose frozen place it comes from (resolved by the platform). */
export interface WriterIntegrationSelection { workspace_id: string; source_run: PluginVcsSourceRun }
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const same = (a: Side, b: Side) => a.text === b.text && a.mode === b.mode;

async function rawTextAllowed(vcs: PluginVcsClient, directory: PluginVcsDirectory, name: string): Promise<void> {
  // A raw write must neither run filters nor silently change reviewed bytes. Paths go after `--`.
  for (const source of [[], ["--cached"]]) {
    const fields = (await runGit(vcs, directory, ["check-attr", ...source, "-z", "filter", "text", "eol", "working-tree-encoding", "--", name])).split("\0");
    for (let i = 2; i < fields.length; i += 3) if (!["unspecified", "unset"].includes(fields[i]!)) throw gitRefusal("git.error.integration-filtered");
  }
  const value = (await optionalGit(vcs, directory, ["config", "--get", "core.autocrlf"], 1))?.trim() ?? "false";
  if (!["false", ""].includes(value)) throw gitRefusal("git.error.integration-eol");
}
async function treeSide(vcs: PluginVcsClient, directory: PluginVcsDirectory, base: string, name: string, scratch: PluginVcsScratch, blob: string): Promise<Side> {
  const records = (await runGit(vcs, directory, ["ls-tree", "-z", "--end-of-options", base, "--", name])).split("\0").filter(Boolean);
  if (!records.length) return { text: null, mode: null };
  const match = /^(100644|100755) blob ([a-f0-9]+)\t/.exec(records[0]!);
  if (records.length !== 1 || !match) throw gitRefusal("git.error.integration-base-not-file");
  await runGit(vcs, directory, ["cat-file", "blob", "--end-of-options", match[2]!], { stdout_to: { scratch_id: scratch.scratch_id, name: blob } });
  const text = await scratch.read(blob);
  if (text.includes("\0")) throw gitRefusal("git.error.integration-binary");
  return { text, mode: match[1] as GitFileMode };
}
/** The output's file through the project's folder read, with the fingerprint the reviewed write is held to. */
async function outputSide(context: GitReadContext, workspaceId: string, segments: string[]): Promise<Side> {
  const file = await context.files({ workspace_id: workspaceId, path: segments, kind: "text" });
  if (file.outcome === "missing") return { text: null, mode: null, fingerprint: null };
  if (file.outcome === "too-large") throw gitRefusal("git.error.integration-too-large", { limit: file.limit });
  if (file.outcome !== "text" || !file.mode) throw gitRefusal(file.outcome === "binary" ? "git.error.integration-binary" : "git.error.integration-unreadable");
  return { text: file.text, mode: file.mode, fingerprint: file.fingerprint };
}
/** The child's file through the platform's read of the run's frozen place; a deleted one has no text. */
async function sourceSide(vcs: PluginVcsClient, source: PluginVcsDirectory, segments: string[], deleted: boolean): Promise<Side> {
  if (deleted) return { text: null, mode: null };
  // A merge needs the whole side. A UTF-8 string can take up to three bytes per UTF-16 code unit.
  const file = await vcs.readFile({ directory: source, path: segments.join("/"), max_bytes: bufferLimits.MAX_STRING_LENGTH * 3 });
  return { text: file.text, mode: file.mode };
}

/**
 * Three-way merge of plain text. Conflicts come back marked for a person to resolve; nothing is guessed. diff3 style keeps each side of a
 * conflict whole (with the original base between them): the default style trims lines both sides share out of the block, so "keep both"
 * would silently drop a shared closing brace. The three sides are written in this call's scratch area, never in a folder.
 */
// The conflict labels are written into the person's file, so they are neutral names, the same in every language.
async function mergeThreeWay(vcs: PluginVcsClient, workspaceId: string, current: string, base: string, other: string,
  scratch: PluginVcsScratch, output: string): Promise<{ text: string; clean: boolean; conflicts: number }> {
  await scratch.write("current", current);
  await scratch.write("base", base);
  await scratch.write("other", other);
  const result = await vcs.run({ program: "git", directory: folder(workspaceId),
    args: ["merge-file", "-p", "--diff3", "-L", "workspace", "-L", "base", "-L", "subtask",
      scratchArgument(scratch, "current"), scratchArgument(scratch, "base"), scratchArgument(scratch, "other")],
    stdout_to: { scratch_id: scratch.scratch_id, name: output } });
  // merge-file exits with the number of conflicts and still prints the marked result.
  if (result.exit_code < 0 || result.exit_code >= 128) throw gitRunFailed(result);
  const text = await scratch.read(output);
  if (!text && result.exit_code !== 0) throw gitRunFailed(result);
  return { text, clean: result.exit_code === 0, conflicts: result.exit_code };
}

/** A live read, not a historical child-run artifact. No write occurs here. */
export async function readWriterIntegration(context: GitReadContext, selection: WriterIntegrationSelection): Promise<WriterIntegrationView> {
  const { vcs } = context, parentId = selection.workspace_id, parent = folder(parentId), source: PluginVcsDirectory = { source_run: selection.source_run };
  const port = createGitWorktreePort(vcs, parentId);
  const tree = await port.ofSource(source);
  const targetPath = (await runGit(vcs, parent, ["rev-parse", "--show-toplevel"])).trimEnd();
  const head = (await runGit(vcs, parent, ["rev-parse", "--verify", "--end-of-options", "HEAD"])).trim(), parentBranch = await currentBranch(vcs, parentId);
  const changes = await port.changes(tree, source);
  const files: WriterIntegrationFile[] = [];
  let scratch: PluginVcsScratch | undefined;
  for (const change of changes) {
    const file: WriterIntegrationFile = { path: change.path, target: change.target, selectable: false };
    try {
      const segments = parseFilePath(change.path), name = segments.join("/");
      if (segments.some(s => s.toLowerCase() === ".git")) throw gitRefusal("git.error.integration-git-metadata");
      await rawTextAllowed(vcs, parent, name);
      await rawTextAllowed(vcs, source, name);
      const area = scratch ??= await vcs.scratch();
      const base = await treeSide(vcs, source, tree.base_commit, name, area, `blob-${files.length}`);
      const before = await outputSide(context, parentId, segments), after = await sourceSide(vcs, source, segments, change.target === "deleted");
      file.before_text = before.text;
      file.after_text = after.text;
      file.before_mode = before.mode;
      file.after_mode = after.mode;
      file.before_fingerprint = before.fingerprint ?? null;
      // The index must also still match the original base; a staged edit is user work.
      const index = await runGit(vcs, parent, ["ls-files", "--stage", "-z", "--", name]);
      const baseEntry = (await runGit(vcs, parent, ["ls-tree", "-z", "--end-of-options", tree.base_commit, "--", name])).replace(/ blob ([a-f0-9]+)\t/, " $1 0\t");
      if (same(before, after)) throw gitRefusal("git.error.integration-same");
      // A staged edit is the person's work in progress: never merged into, never overwritten; they settle it first.
      if (index !== baseEntry) throw gitRefusal("git.error.integration-staged-conflict");
      if (!same(before, base)) {
        // Both sides changed this path since the child started. Plain text gets a three-way merge a person can finish; it is never
        // selectable as-is, so the child's version can't silently overwrite the main workspace's change.
        if (before.text !== null && after.text !== null && before.mode === after.mode) {
          const merged = await mergeThreeWay(vcs, parentId, before.text, base.text ?? "", after.text, area, `merge-${files.length}`);
          file.conflict = { base_text: base.text, merged_text: merged.text, clean: merged.clean, markers: merged.conflicts };
          file.revision = fingerprint([tree, head, parentBranch, targetPath, segments, base, before, after, index, "three-way"]);
          throw merged.clean ? gitRefusal("git.error.integration-merge-clean") : gitRefusal("git.error.integration-merge-conflicts", { count: merged.conflicts });
        }
        throw gitRefusal("git.error.integration-diverged");
      }
      file.revision = fingerprint([tree, head, parentBranch, targetPath, segments, base, before, after, index]);
      file.selectable = true;
    } catch (error) {
      // The source and both directories must remain available for the whole read, even between the two sides of a file.
      const code = (error as { code?: unknown } | null)?.code;
      if (code === "agent.session_busy" || code === "vcs.source_unsettled" || code === "vcs.source_missing" || code === "vcs.source_foreign") throw error;
      file.reason = error instanceof Error ? error.message : gitSays("git.error.integration-unavailable");
    }
    files.push(file);
  }
  if (head !== (await runGit(vcs, parent, ["rev-parse", "--verify", "--end-of-options", "HEAD"])).trim() || parentBranch !== await currentBranch(vcs, parentId)) throw gitChanged("git.error.integration-head-moved");
  return { workspace_id: parentId, worktree_id: tree.worktree_id, source_path: tree.directory, target_path: targetPath, branch: tree.branch, base_commit: tree.base_commit, files };
}

/** The file-changes card an integration review shows, in Git's words. */
export function integrationDocument(view: WriterIntegrationView, files: readonly WriterIntegrationFile[]): PluginFileChangesReviewDocument {
  return { shape: "file-changes", action_text: gitText("git.review.integrate.action"), boundary_text: gitText("git.review.integrate-boundary"),
    before_label_text: gitText("git.review.workspace-before"), after_label_text: gitText("git.review.integrated-content"),
    fields: [{ label_text: gitText("git.review.source-directory"), value: view.source_path }, { label_text: gitText("git.review.destination-directory"), value: view.target_path },
      { label_text: gitText("git.review.source-base"), value: `${view.branch} · ${view.base_commit}` }],
    files: files.map(file => ({ path: file.path.join("/"), before_text: file.before_text ?? null, after_text: file.after_text ?? null, before_mode: file.before_mode ?? null, after_mode: file.after_mode ?? null })) };
}

/**
 * Only the original reviewed execution may run this prepared operation: the reviewed files are written through the platform
 * (`writeReviewedFiles`, every path on the card, every before-fingerprint checked first), then read back.
 */
export async function prepareWriterIntegration(context: GitReadContext, selection: WriterIntegrationSelection & { files: readonly { path: readonly string[]; revision: string; resolution?: string }[] }) {
  selection = structuredClone(selection);
  if (!Array.isArray(selection.files) || !selection.files.length) throw gitRefusal("git.error.integration-select");
  const names = selection.files.map(f => parseFilePath(f.path).join("/"));
  if (new Set(names).size !== names.length) throw gitRefusal("git.error.integration-duplicate");
  const read = async (client: PluginVcsClient = context.vcs) => {
    const view = await readWriterIntegration({ ...context, vcs: client }, selection);
    const files = selection.files.map((selected, i) => {
      const file = view.files.find(f => f.path.join("/") === names[i]);
      if (selected.resolution !== undefined) {
        // A person's resolution of a conflict: bound to the exact three sides they merged, reviewed as the text to write.
        if (!file?.conflict || !selected.revision || file.revision !== selected.revision) throw gitChanged("git.error.integration-merge-stale");
        if (typeof selected.resolution !== "string") throw gitRefusal("git.error.integration-select");
        if (hasConflictBlock(selected.resolution)) throw gitRefusal("git.error.integration-merge-markers");
        if (selected.resolution === file.before_text) throw gitRefusal("git.error.integration-merge-same");
        return { ...file, after_text: selected.resolution, after_mode: file.before_mode ?? file.after_mode };
      }
      if (!file?.selectable || !selected.revision || file.revision !== selected.revision) throw gitErrors.changed(file?.reason ?? gitSays("git.error.integration-changed"));
      return file;
    });
    return { view, files };
  };
  const prepared = await read();
  const check = async (client?: PluginVcsClient) => { await read(client); };
  return { view: prepared.view, files: prepared.files, document: integrationDocument(prepared.view, prepared.files), check: (client?: PluginVcsClient) => check(client), async execute(writer: PluginVcsWriteClient) {
    await check(writer);
    const unconfirmed = (error: unknown) =>
      uncertainGitResult("git.error.uncertain-integration", { detail: error instanceof Error ? error.message : gitSays("git.error.integration-unconfirmed") }, error);
    try {
      await writer.writeReviewedFiles({ directory: folder(selection.workspace_id), files: prepared.files.map(file => ({ path: file.path.join("/"),
        before_fingerprint: file.before_fingerprint ?? null, after_text: file.after_text ?? null, after_mode: file.after_text === null ? null : file.after_mode ?? null })) });
    } catch (error) {
      // Refused before any file was written (a file changed since the review, a link on the path): nothing changed, so nothing is uncertain.
      if (wasNotDispatched(error)) throw error;
      throw unconfirmed(error);
    }
    try {
      for (const file of prepared.files) {
        const actual = await outputSide({ ...context, vcs: writer }, selection.workspace_id, [...file.path]);
        if (!same(actual, { text: file.after_text ?? null, mode: file.after_text === null ? null : file.after_mode ?? null })) throw gitRefusal("git.error.integration-after-mismatch");
      }
    } catch (error) {
      // Once the files are written, a failed readback is not proof of what they hold: the platform keeps that uncertainty.
      throw unconfirmed(error);
    }
  } };
}
