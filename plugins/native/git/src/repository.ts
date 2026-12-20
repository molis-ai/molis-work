import { createHash } from "node:crypto";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginVcsClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { parsePorcelainStatus } from "./porcelain.js";
import type { GitFileMode, WorkspaceGitQuery, WorkspaceGitResult } from "./types.js";
import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { gitErrors, gitFailureText, type GitReadText } from "./errors.js";
import { gitSays } from "./review-text.js";
import { deniedByPlatform, folder, gitRunFailed, notRepository, optionalGit, ref, runFailure, runGit, type GitReadContext } from "./vcs.js";

const TEXT_LIMIT = 256 * 1024;
type ReadOutcome = Exclude<WorkspaceGitResult["outcome"], "status" | "diff" | "summary" | "pr-support" | "conflict-file">;
/** A read that cannot be shown, in Git's words: `details.text` keeps the sentence's key, `details.outcome` what kind of read it was. */
function failure(outcome: ReadOutcome, message: string, text: ActionErrorText): never {
  throw gitErrors.read_failed(message, text, { outcome, text: text.key, ...(text.args ? { args: text.args } : {}) });
}
/** The outcome a read that cannot be shown answers (`git.read_failed`), or undefined for any other failure. */
function readOutcome(error: unknown): ReadOutcome | undefined {
  const failed = error as { code?: unknown; details?: { outcome?: ReadOutcome } } | null;
  return failed?.code === "git.read_failed" ? failed.details?.outcome : undefined;
}

/** Whether a byte string is text a review can show. The executor answers text; a NUL in it is binary content. */
function plainText(text: string): string {
  if (text.includes("\0")) failure("binary", "Git blob contains binary data", { key: "git.error.diff.binary" });
  return text;
}
/** HEAD's commit, or null on an unborn branch. */
export async function headCommit(vcs: PluginVcsClient, workspaceId: string): Promise<string | null> {
  return (await optionalGit(vcs, folder(workspaceId), ["rev-parse", "--verify", "-q", ...ref("HEAD")], 1))?.trim() || null;
}
/** The ref HEAD points at, or "detached": a write that read it compares again before committing, so a switched branch refuses. */
export async function currentBranch(vcs: PluginVcsClient, workspaceId: string): Promise<string> {
  return (await optionalGit(vcs, folder(workspaceId), ["symbolic-ref", "-q", "HEAD"], 1))?.trim() ?? "detached";
}
async function tracksFileMode(vcs: PluginVcsClient, workspaceId: string): Promise<boolean> {
  return (await optionalGit(vcs, folder(workspaceId), ["config", "--bool", "--get", "core.filemode"], 1))?.trim() !== "false";
}
/** A submodule's commit without inspecting its work tree; reading always runs without hooks and content filters (the platform's presets). */
export function statusWithoutHelpers(vcs: PluginVcsClient, workspaceId: string, args: readonly string[]): Promise<string> {
  return runGit(vcs, folder(workspaceId), ["status", "--ignore-submodules=dirty", ...args]);
}
const statusText = (vcs: PluginVcsClient, workspaceId: string) => statusWithoutHelpers(vcs, workspaceId, ["--porcelain=v1", "-z", "--branch", "--untracked-files=all"]);
interface Entry { mode: string; oid: string }
/** The index records of exactly this path: once a folder took a file's place, Git also answers every file below it, which nobody asked for or checked. */
export async function indexRecords(vcs: PluginVcsClient, workspaceId: string, name: string): Promise<string[]> {
  return (await runGit(vcs, folder(workspaceId), ["ls-files", "--stage", "-z", "--", name])).split("\0").filter(record => record.slice(record.indexOf("\t") + 1) === name);
}
async function indexEntry(vcs: PluginVcsClient, workspaceId: string, name: string): Promise<{ raw: string; entry: Entry | null }> {
  const records = await indexRecords(vcs, workspaceId, name), raw = records.map(record => `${record}\0`).join("");
  if (records.length > 1 || records.some(record => !/^\d+ [a-f0-9]+ 0\t/.test(record))) failure("conflict", "Diff path has unresolved conflicts", { key: "git.error.diff.conflicted" });
  const match = /^(\d+) ([a-f0-9]+) 0\t/.exec(records[0] ?? "");
  return { raw, entry: match ? { mode: match[1]!, oid: match[2]! } : null };
}
async function treeEntry(vcs: PluginVcsClient, workspaceId: string, commit: string | null, name: string): Promise<Entry | null> {
  if (!commit) return null;
  const raw = await runGit(vcs, folder(workspaceId), ["ls-tree", "-z", "--end-of-options", commit, "--", name]);
  const match = /^(\d+) (?:blob|commit) ([a-f0-9]+)\t/.exec(raw);
  return match ? { mode: match[1]!, oid: match[2]! } : null;
}
/** A blob as text, at most 256 KiB; links and submodules are not opened as plain files. */
export async function blobText(vcs: PluginVcsClient, directory: Parameters<typeof runGit>[1], entry: Entry | null): Promise<string> {
  if (!entry) return "";
  if (!["100644", "100755"].includes(entry.mode)) failure("unsupported", "Git entry is not a regular file", { key: "git.error.diff.not-file" });
  const size = Number(await runGit(vcs, directory, ["cat-file", "-s", "--end-of-options", entry.oid]));
  if (!Number.isSafeInteger(size) || size > TEXT_LIMIT) failure("too-large", "Git blob exceeds the text preview limit", { key: "git.error.diff.too-large" });
  const result = await vcs.run({ program: "git", directory, args: ["cat-file", "blob", "--end-of-options", entry.oid] });
  if (result.exit_code !== 0) throw gitRunFailed(result);
  if (result.stdout_utf8_invalid) failure("unsupported", "Git blob is not valid UTF-8", { key: "git.error.diff.not-utf8" });
  return plainText(result.stdout);
}

/**
 * Read-only repository read (`git.inspect@1` status and diff). No external diff, filter or hook runs: reading always carries the
 * platform's `no-hooks` and `no-content-filters`; the platform keeps the run inside the folder (no parent repository above the grant).
 */
export async function readStatusOrDiff(context: GitReadContext, query: Extract<WorkspaceGitQuery, { kind: "status" | "diff" }>): Promise<WorkspaceGitResult> {
  const result = await readRepository(context, query);
  return "text_key" in result ? { outcome: result.outcome, message: gitSays(result.text_key, result.text_args) } : result;
}

/** An index review needs the same refusal as the read, before it becomes a display string. */
export async function readRepository(context: GitReadContext, query: Extract<WorkspaceGitQuery, { kind: "status" | "diff" }>)
  : Promise<Extract<WorkspaceGitResult, { outcome: "status" | "diff" }> | (GitReadText & { outcome: ReadOutcome })> {
  const { vcs } = context, id = query.workspace_id;
  try {
    if (!await vcs.available("git")) return { outcome: "not-a-repository", text_key: "git.error.not-repository" };
    const [beforeHead, porcelain] = await Promise.all([headCommit(vcs, id), statusText(vcs, id)]);
    const status = parsePorcelainStatus({ stdout: porcelain });
    if (query.kind === "status") {
      if (beforeHead !== await headCommit(vcs, id)) failure("changed", "HEAD changed during status read", { key: "git.error.diff.branch-changed" });
      return { outcome: "status", porcelain, head_commit: beforeHead };
    }
    const segments = parseFilePath(query.path), name = segments.join("/");
    if (status.conflicted.some(item => item.path.join("/") === name)) failure("conflict", "Diff path has unresolved conflicts", { key: "git.error.diff.conflicted" });
    const candidates = query.side === "index" ? status.staged : [...status.unstaged, ...status.untracked];
    const selected = candidates.find(item => item.path.join("/") === name);
    if (!selected) failure("missing", "Selected change no longer appears in Git status", { key: "git.error.diff.selection-gone" });
    const previousPath = query.side === "index" ? selected.orig_path : undefined;
    for (const file of previousPath ? [name, previousPath.join("/")] : [name]) if (await vcs.isCredentialFile({ directory: folder(id), path: file })) {
      failure("denied", "Credential file cannot be read", { key: "common.error.forbidden" });
    }
    let index: { raw: string; entry: Entry | null };
    let beforeEntry: Entry | null;
    let before: string;
    let after = "", afterExists = false, fingerprint: string | undefined, diskMode: GitFileMode | undefined;
    let afterMode: GitFileMode | null = null;
    let trackMode = true;
    if (query.side === "index") {
      [index, beforeEntry] = await Promise.all([indexEntry(vcs, id, name), treeEntry(vcs, id, beforeHead, previousPath?.join("/") ?? name)]);
      [before, after] = await Promise.all([blobText(vcs, folder(id), beforeEntry), blobText(vcs, folder(id), index.entry)]);
      afterExists = index.entry !== null;
      afterMode = index.entry?.mode as GitFileMode ?? null;
    } else {
      const worktreeRead = context.files({ workspace_id: id, path: segments, kind: "text" });
      worktreeRead.catch(() => undefined);
      const fileModeRead = tracksFileMode(vcs, id);
      fileModeRead.catch(() => undefined);
      index = await indexEntry(vcs, id, name);
      beforeEntry = index.entry;
      const [beforeText, tracks, read] = await Promise.all([blobText(vcs, folder(id), beforeEntry), fileModeRead, worktreeRead]);
      before = beforeText;
      trackMode = tracks;
      if (read.outcome === "text") {
        after = read.text;
        afterExists = true;
        fingerprint = read.fingerprint;
        diskMode = read.mode;
        if (!diskMode) failure("unsupported", "Worktree file mode is missing", { key: "git.error.diff.mode-unread" });
        afterMode = trackMode ? diskMode : (index.entry?.mode as GitFileMode ?? "100644");
      }
      else if (read.outcome !== "missing") {
        const outcome = read.outcome === "directory" || read.outcome === "bytes" ? "unsupported" : read.outcome;
        const key = read.outcome === "binary" ? "git.error.diff.binary" : read.outcome === "changed" ? "git.error.diff.file-changed" : "git.host.read-unsupported";
        throw gitErrors.read_failed(`Worktree text read returned ${read.outcome}`, { key }, { outcome, text: "git.host.read-unsupported", args: { reason: read.outcome } });
      }
    }
    if (query.side === "worktree") {
      const [afterIndex, afterHead, verify, afterTrackMode] = await Promise.all([
        indexEntry(vcs, id, name), headCommit(vcs, id), context.files({ workspace_id: id, path: segments, kind: "text" }), tracksFileMode(vcs, id),
      ]);
      if (index.raw !== afterIndex.raw || beforeHead !== afterHead) failure("changed", "Index entry or HEAD changed during diff read", { key: "git.error.diff.index-changed" });
      if (afterExists ? verify.outcome !== "text" || verify.fingerprint !== fingerprint || verify.mode !== diskMode : verify.outcome !== "missing") failure("changed", "Worktree file changed during diff read", { key: "git.error.diff.file-changed" });
      if (trackMode !== afterTrackMode) failure("changed", "File mode setting changed during diff read", { key: "git.error.diff.mode-config-changed" });
    } else {
      const [afterIndex, afterHead] = await Promise.all([indexEntry(vcs, id, name), headCommit(vcs, id)]);
      if (index.raw !== afterIndex.raw || beforeHead !== afterHead) failure("changed", "Index entry or HEAD changed during diff read", { key: "git.error.diff.index-changed" });
    }
    const snapshot = { path: segments, ...(previousPath ? { previous_path: previousPath } : {}), side: query.side,
      before_exists: beforeEntry !== null, after_exists: afterExists, before, after,
      before_mode: beforeEntry?.mode as GitFileMode ?? null, after_mode: afterMode };
    if (!snapshot.before_exists && !snapshot.after_exists) failure("missing", "Neither side of the selected diff exists", { key: "git.error.diff.file-gone" });
    const revision = createHash("sha256").update(JSON.stringify({ ...snapshot, head: beforeHead, index: index.raw, before_mode: beforeEntry?.mode })).digest("hex");
    return { outcome: "diff", ...snapshot, revision };
  } catch (error) {
    const outcome = readOutcome(error);
    if (outcome) return { outcome, ...gitFailureText(error, "git.error.diff.read-failed") };
    if (notRepository(error)) return { outcome: "not-a-repository", text_key: "git.error.not-repository" };
    if (runFailure(error)) return { outcome: "error", text_key: "git.error.diff.read-failed" };
    // The platform refused the folder (not the project's, moved, a parent repository above it): the person picks another.
    if (deniedByPlatform(error)) return { outcome: "denied", text_key: "git.error.diff.workspace-denied" };
    throw error;
  }
}
