import { createHash } from "node:crypto";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginVcsClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { parsePorcelainStatus } from "./porcelain.js";
import type { GitFileMode, WorkspaceGitQuery, WorkspaceGitResult } from "./types.js";
import { gitErrors } from "./errors.js";
import { deniedByPlatform, folder, notRepository, optionalGit, ref, runFailure, runGit, type GitReadContext } from "./vcs.js";

const TEXT_LIMIT = 256 * 1024;
type ReadOutcome = Exclude<WorkspaceGitResult["outcome"], "status" | "diff" | "summary" | "pr-support" | "conflict-file">;
function failure(outcome: ReadOutcome, message: string): never { throw gitErrors.read_failed(message, { outcome }); }
/** The outcome a read that cannot be shown answers (`git.read_failed`), or undefined for any other failure. */
function readOutcome(error: unknown): ReadOutcome | undefined {
  const failed = error as { code?: unknown; details?: { outcome?: ReadOutcome } } | null;
  return failed?.code === "git.read_failed" ? failed.details?.outcome : undefined;
}

/** Whether a byte string is text a review can show. The executor answers text; a NUL in it is binary content. */
function plainText(text: string): string {
  if (text.includes("\0")) failure("binary", "这是二进制内容，不能作为文本差异显示");
  if (text.includes("�")) failure("unsupported", "内容不是可预览的 UTF-8 文本");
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
async function indexEntry(vcs: PluginVcsClient, workspaceId: string, name: string): Promise<{ raw: string; entry: Entry | null }> {
  const raw = await runGit(vcs, folder(workspaceId), ["ls-files", "--stage", "-z", "--", name]);
  const records = raw.split("\0").filter(Boolean);
  if (records.length > 1 || records.some(record => !/^\d+ [a-f0-9]+ 0\t/.test(record))) failure("conflict", "文件存在未解决冲突，请先处理冲突");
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
  if (!["100644", "100755"].includes(entry.mode)) failure("unsupported", "符号链接和子模块不按普通文件展开");
  const size = Number(await runGit(vcs, directory, ["cat-file", "-s", "--end-of-options", entry.oid]));
  if (!Number.isSafeInteger(size) || size > TEXT_LIMIT) failure("too-large", "文件超过文本差异预览上限（256 KiB）");
  return plainText(await runGit(vcs, directory, ["cat-file", "blob", "--end-of-options", entry.oid]));
}

/**
 * Read-only repository read (`git.inspect@1` status and diff). No external diff, filter or hook runs: reading always carries the
 * platform's `no-hooks` and `no-content-filters`; the platform keeps the run inside the folder (no parent repository above the grant).
 */
export async function readStatusOrDiff(context: GitReadContext, query: Extract<WorkspaceGitQuery, { kind: "status" | "diff" }>): Promise<WorkspaceGitResult> {
  const { vcs } = context, id = query.workspace_id;
  try {
    if (!await vcs.available("git")) return { outcome: "not-a-repository", message: "这个目录不是 Git 仓库" };
    const [beforeHead, porcelain] = await Promise.all([headCommit(vcs, id), statusText(vcs, id)]);
    const status = parsePorcelainStatus({ stdout: porcelain });
    if (query.kind === "status") {
      if (beforeHead !== await headCommit(vcs, id)) failure("changed", "分支在读取时变化，请刷新");
      return { outcome: "status", porcelain, head_commit: beforeHead };
    }
    if (!["index", "worktree"].includes(query.side)) failure("unsupported", "差异范围无效");
    const segments = parseFilePath(query.path), name = segments.join("/");
    if (status.conflicted.some(item => item.path.join("/") === name)) failure("conflict", "文件存在未解决冲突，请先处理冲突");
    const candidates = query.side === "index" ? status.staged : [...status.unstaged, ...status.untracked];
    const selected = candidates.find(item => item.path.join("/") === name);
    if (!selected) failure("missing", "这处改动已不在所选范围，请刷新 Git 状态");
    const previousPath = query.side === "index" ? selected.orig_path : undefined;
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
        if (!diskMode) failure("unsupported", "文件权限尚未读取，不能显示完整 Git 差异");
        afterMode = trackMode ? diskMode : (index.entry?.mode as GitFileMode ?? "100644");
      }
      else if (read.outcome !== "missing") failure(read.outcome === "directory" || read.outcome === "bytes" ? "unsupported" : read.outcome, "工作区内容不能作为完整文本差异读取：" + read.outcome);
    }
    if (query.side === "worktree") {
      const [afterIndex, afterHead, verify, afterTrackMode] = await Promise.all([
        indexEntry(vcs, id, name), headCommit(vcs, id), context.files({ workspace_id: id, path: segments, kind: "text" }), tracksFileMode(vcs, id),
      ]);
      if (index.raw !== afterIndex.raw || beforeHead !== afterHead) failure("changed", "暂存区或分支在读取时变化，请刷新");
      if (afterExists ? verify.outcome !== "text" || verify.fingerprint !== fingerprint || verify.mode !== diskMode : verify.outcome !== "missing") failure("changed", "文件在读取时变化，请刷新");
      if (trackMode !== afterTrackMode) failure("changed", "Git 文件权限配置在读取时变化，请刷新");
    } else {
      const [afterIndex, afterHead] = await Promise.all([indexEntry(vcs, id, name), headCommit(vcs, id)]);
      if (index.raw !== afterIndex.raw || beforeHead !== afterHead) failure("changed", "暂存区或分支在读取时变化，请刷新");
    }
    const snapshot = { path: segments, ...(previousPath ? { previous_path: previousPath } : {}), side: query.side,
      before_exists: beforeEntry !== null, after_exists: afterExists, before, after,
      before_mode: beforeEntry?.mode as GitFileMode ?? null, after_mode: afterMode };
    if (!snapshot.before_exists && !snapshot.after_exists) failure("missing", "文件已不存在，请刷新");
    const revision = createHash("sha256").update(JSON.stringify({ ...snapshot, head: beforeHead, index: index.raw, before_mode: beforeEntry?.mode })).digest("hex");
    return { outcome: "diff", ...snapshot, revision };
  } catch (error) {
    const outcome = readOutcome(error);
    if (outcome) return { outcome, message: (error as Error).message };
    if (notRepository(error)) return { outcome: "not-a-repository", message: "这个目录不是 Git 仓库" };
    if (runFailure(error)) return { outcome: "error", message: "读取 Git 失败，请检查仓库状态后重试" };
    // The platform refused the folder (not the project's, moved, a parent repository above it): the person picks another.
    if (deniedByPlatform(error)) return { outcome: "denied", message: "此工作区不属于当前项目或已取消授权" };
    throw error;
  }
}
