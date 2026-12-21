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
interface IndexEntry { raw: string; entry: Entry | null; conflicted: boolean }
/** Paths per run: they go after `--`, and a command line has a length. */
const PATHS_PER_RUN = 200;
/** What the index holds for these paths, each with its own records as Git printed them. */
async function indexEntries(vcs: PluginVcsClient, workspaceId: string, names: readonly string[]): Promise<Map<string, IndexEntry>> {
  const found = new Map<string, IndexEntry>(names.map(name => [name, { raw: "", entry: null, conflicted: false }]));
  for (let at = 0; at < names.length; at += PATHS_PER_RUN) {
    const raw = await runGit(vcs, folder(workspaceId), ["ls-files", "--stage", "-z", "--", ...names.slice(at, at + PATHS_PER_RUN)]);
    for (const record of raw.split("\0").filter(Boolean)) {
      const match = /^(\d+) ([a-f0-9]+) (\d)\t([\s\S]+)$/.exec(record), own = match && found.get(match[4]!);
      if (!match || !own) continue;
      own.raw += record + "\0";
      if (match[3] === "0") own.entry = { mode: match[1]!, oid: match[2]! }; else own.conflicted = true;
    }
  }
  return found;
}
async function treeEntries(vcs: PluginVcsClient, workspaceId: string, commit: string | null, names: readonly string[]): Promise<Map<string, Entry>> {
  const found = new Map<string, Entry>();
  if (commit) for (let at = 0; at < names.length; at += PATHS_PER_RUN) {
    const raw = await runGit(vcs, folder(workspaceId), ["ls-tree", "-z", "--end-of-options", commit, "--", ...names.slice(at, at + PATHS_PER_RUN)]);
    for (const record of raw.split("\0").filter(Boolean)) {
      const match = /^(\d+) (?:blob|commit) ([a-f0-9]+)\t([\s\S]+)$/.exec(record);
      if (match) found.set(match[3]!, { mode: match[1]!, oid: match[2]! });
    }
  }
  return found;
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

export type GitDiffRead = Extract<WorkspaceGitResult, { outcome: "diff" }>;
/** A read that could not be shown, as a key: an index review needs the same refusal before it becomes a display string. */
export type GitReadFailure = GitReadText & { outcome: ReadOutcome };
function readFailure(error: unknown): GitReadFailure {
  const outcome = readOutcome(error);
  if (outcome) return { outcome, ...gitFailureText(error, "git.error.diff.read-failed") };
  if (notRepository(error)) return { outcome: "not-a-repository", text_key: "git.error.not-repository" };
  if (runFailure(error)) return { outcome: "error", text_key: "git.error.diff.read-failed" };
  // The platform refused the folder (not the project's, moved, a parent repository above it): the person picks another.
  if (deniedByPlatform(error)) return { outcome: "denied", text_key: "git.error.diff.workspace-denied" };
  throw error;
}

export async function readRepository(context: GitReadContext, query: Extract<WorkspaceGitQuery, { kind: "status" | "diff" }>)
  : Promise<Extract<WorkspaceGitResult, { outcome: "status" }> | GitDiffRead | GitReadFailure> {
  const { vcs } = context, id = query.workspace_id;
  if (query.kind === "diff") {
    const read = await readDiffs(context, id, query.side, [query.path]);
    return Array.isArray(read) ? read[0]! : read;
  }
  try {
    if (!await vcs.available("git")) return { outcome: "not-a-repository", text_key: "git.error.not-repository" };
    const [beforeHead, porcelain] = await Promise.all([headCommit(vcs, id), statusText(vcs, id)]);
    if (beforeHead !== await headCommit(vcs, id)) failure("changed", "HEAD changed during status read", { key: "git.error.diff.branch-changed" });
    return { outcome: "status", porcelain, head_commit: beforeHead };
  } catch (error) { return readFailure(error); }
}

/** Files of one review read at the same time: each is several runs, and a review can hold many. */
const FILES_AT_ONCE = 8;
async function eachFile<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(FILES_AT_ONCE, items.length) }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}

interface ReadingDiff {
  name: string;
  segments: readonly string[];
  previous?: readonly string[];
  failed?: GitReadFailure;
  index: IndexEntry;
  beforeEntry: Entry | null;
  before: string;
  after: string;
  afterExists: boolean;
  afterMode: GitFileMode | null;
  fingerprint?: string;
  diskMode?: GitFileMode;
}

/**
 * Changes on one side, in the order asked. What every file shares (HEAD, the status, the index, whether modes count) is read once for all
 * of them, and compared again after the last one. A file that cannot be shown answers its own reason beside the others; a folder that
 * cannot be read answers one for all.
 */
export async function readDiffs(context: GitReadContext, id: string, side: "index" | "worktree", paths: readonly (readonly string[])[]): Promise<(GitDiffRead | GitReadFailure)[] | GitReadFailure> {
  const { vcs } = context, worktree = side === "worktree";
  try {
    if (!await vcs.available("git")) return { outcome: "not-a-repository", text_key: "git.error.not-repository" };
    const files: ReadingDiff[] = paths.map(path => {
      const segments = parseFilePath(path);
      return { name: segments.join("/"), segments, index: { raw: "", entry: null, conflicted: false }, beforeEntry: null, before: "", after: "", afterExists: false, afterMode: null };
    });
    /** Runs one file's part; what makes it unshowable stays with it. */
    const own = async (file: ReadingDiff, work: () => Promise<void> | void) => {
      if (file.failed) return;
      try { await work(); } catch (error) {
        if (!readOutcome(error)) throw error;
        file.failed = readFailure(error);
      }
    };
    const [head, porcelain, tracks] = await Promise.all([headCommit(vcs, id), statusText(vcs, id), worktree ? tracksFileMode(vcs, id) : true]);
    const status = parsePorcelainStatus({ stdout: porcelain });
    const byName = (changes: typeof status.staged) => new Map(changes.map(change => [change.path.join("/"), change]));
    const conflicted = byName(status.conflicted), changed = byName(worktree ? [...status.unstaged, ...status.untracked] : status.staged);
    await eachFile(files, file => own(file, async () => {
      if (conflicted.has(file.name)) failure("conflict", "Diff path has unresolved conflicts", { key: "git.error.diff.conflicted" });
      const selected = changed.get(file.name);
      if (!selected) failure("missing", "Selected change no longer appears in Git status", { key: "git.error.diff.selection-gone" });
      if (!worktree && selected.orig_path) file.previous = selected.orig_path;
      for (const path of file.previous ? [file.name, file.previous.join("/")] : [file.name]) if (await vcs.isCredentialFile({ directory: folder(id), path })) {
        failure("denied", "Credential file cannot be read", { key: "common.error.forbidden" });
      }
    }));
    const names = files.filter(file => !file.failed).map(file => file.name);
    const [indexed, committed] = await Promise.all([
      indexEntries(vcs, id, names),
      worktree ? new Map<string, Entry>() : treeEntries(vcs, id, head, files.filter(file => !file.failed).map(file => file.previous?.join("/") ?? file.name)),
    ]);
    await eachFile(files, file => own(file, async () => {
      const index = file.index = indexed.get(file.name)!;
      if (index.conflicted) failure("conflict", "Diff path has unresolved conflicts", { key: "git.error.diff.conflicted" });
      if (!worktree) {
        file.beforeEntry = committed.get(file.previous?.join("/") ?? file.name) ?? null;
        [file.before, file.after] = await Promise.all([blobText(vcs, folder(id), file.beforeEntry), blobText(vcs, folder(id), index.entry)]);
        file.afterExists = index.entry !== null;
        file.afterMode = index.entry?.mode as GitFileMode ?? null;
        return;
      }
      file.beforeEntry = index.entry;
      const [before, read] = await Promise.all([blobText(vcs, folder(id), index.entry), context.files({ workspace_id: id, path: [...file.segments], kind: "text" })]);
      file.before = before;
      if (read.outcome === "text") {
        file.after = read.text;
        file.afterExists = true;
        file.fingerprint = read.fingerprint;
        file.diskMode = read.mode;
        if (!read.mode) failure("unsupported", "Worktree file mode is missing", { key: "git.error.diff.mode-unread" });
        file.afterMode = tracks ? read.mode : (index.entry?.mode as GitFileMode ?? "100644");
      }
      else if (read.outcome !== "missing") {
        const outcome = read.outcome === "directory" || read.outcome === "bytes" ? "unsupported" : read.outcome;
        const key = read.outcome === "binary" ? "git.error.diff.binary" : read.outcome === "changed" ? "git.error.diff.file-changed" : "git.host.read-unsupported";
        throw gitErrors.read_failed(`Worktree text read returned ${read.outcome}`, { key }, { outcome, text: "git.host.read-unsupported", args: { reason: read.outcome } });
      }
    }));
    const [indexNow, headNow, tracksNow] = await Promise.all([
      indexEntries(vcs, id, files.filter(file => !file.failed).map(file => file.name)), headCommit(vcs, id), worktree ? tracksFileMode(vcs, id) : true,
      worktree ? eachFile(files, file => own(file, async () => {
        const verify = await context.files({ workspace_id: id, path: [...file.segments], kind: "text" });
        if (file.afterExists ? verify.outcome !== "text" || verify.fingerprint !== file.fingerprint || verify.mode !== file.diskMode : verify.outcome !== "missing") {
          failure("changed", "Worktree file changed during diff read", { key: "git.error.diff.file-changed" });
        }
      })) : undefined,
    ]);
    const answers: (GitDiffRead | GitReadFailure)[] = [];
    for (const file of files) {
      await own(file, () => {
        if (indexNow.get(file.name)?.raw !== file.index.raw || head !== headNow) failure("changed", "Index entry or HEAD changed during diff read", { key: "git.error.diff.index-changed" });
        if (tracks !== tracksNow) failure("changed", "File mode setting changed during diff read", { key: "git.error.diff.mode-config-changed" });
        if (!file.beforeEntry && !file.afterExists) failure("missing", "Neither side of the selected diff exists", { key: "git.error.diff.file-gone" });
      });
      if (file.failed) { answers.push(file.failed); continue; }
      const snapshot = { path: file.segments, ...(file.previous ? { previous_path: file.previous } : {}), side,
        before_exists: file.beforeEntry !== null, after_exists: file.afterExists, before: file.before, after: file.after,
        before_mode: file.beforeEntry?.mode as GitFileMode ?? null, after_mode: file.afterMode };
      const revision = createHash("sha256").update(JSON.stringify({ ...snapshot, head, index: file.index.raw, before_mode: file.beforeEntry?.mode })).digest("hex");
      answers.push({ outcome: "diff", ...snapshot, revision });
    }
    return answers;
  } catch (error) { return readFailure(error); }
}
