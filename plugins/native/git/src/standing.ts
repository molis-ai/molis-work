import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginFileChangesReviewDocument, PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { PluginVcsClient, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GitFileMode, GitOperation, GitOperationRecord, WorkspaceGitSummary } from "./action-definitions.js";
import { conflictBlocks } from "./conflict-blocks.js";
import { gitChanged, gitErrors, gitRefusal, gitText } from "./errors.js";
import { parsePorcelainStatus } from "./porcelain.js";
import type { PushAttempt } from "./push-notices.js";
import type { Authorship } from "./signing.js";
import { currentBranch, endedByItself, folder, headCommit, optionalGit, runFailure, runGit, statusWithoutHelpers, uncertainGitResult, wasNotDispatched, wasUncertainRun, type GitReadContext } from "./vcs.js";

/**
 * Repository summaries, standing snapshots, conflict reads/resolution, and uncertain-outcome classification for Git operations.
 */

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const textKey = (error: unknown) => {
  const text = (error as { details?: { text?: unknown } } | null)?.details?.text;
  return typeof text === "string" ? text : null;
};
const uncertainResolve = (error: unknown) => uncertainGitResult("Conflict resolution outcome is unknown", { key: "git.error.uncertain-resolve" }, error);

export const text = async (vcs: PluginVcsClient, workspaceId: string, args: readonly string[]) => (await runGit(vcs, folder(workspaceId), args)).trimEnd();
export const optional = async (vcs: PluginVcsClient, workspaceId: string, args: readonly string[]) => {
  try { return (await runGit(vcs, folder(workspaceId), args)).trim(); }
  catch (error) {
    if (runFailure(error)) return null;
    throw error;
  }
};
export const configured = async (vcs: PluginVcsClient, workspaceId: string, key: string) =>
  (await optionalGit(vcs, folder(workspaceId), ["config", "--get-all", key], 1))?.trimEnd() ?? "";

async function effectivePushTargets(vcs: PluginVcsClient, workspaceId: string): Promise<Array<{ name: string; url: string }>> {
  const names = (await text(vcs, workspaceId, ["remote"])).split("\n").filter(Boolean);
  const urls = await Promise.all(names.map(name => text(vcs, workspaceId, ["remote", "get-url", "--push", "--all", "--", name])));
  return names.flatMap((name, i) => urls[i]!.split("\n").filter(Boolean).map(url => ({ name, url })));
}

export interface ConflictSnapshot { name: string; segments: string[]; text: string; fingerprint: string; mode: GitFileMode }

/** A conflicted file as it stands, through the project's folder read: plain UTF-8 text with its fingerprint and mode. */
export async function readConflictSnapshot(context: GitReadContext, workspaceId: string, name: string): Promise<ConflictSnapshot> {
  const segments = parseFilePath(name.split("/"));
  const read = await context.files({ workspace_id: workspaceId, path: segments, kind: "text" });
  if (read.outcome === "too-large") throw gitRefusal("Conflict file exceeds the text read limit", { key: "git.error.conflict-too-large", args: { limit: read.limit } });
  if (read.outcome === "binary") throw gitRefusal("Conflict file is binary", { key: "git.error.conflict-binary" });
  if (read.outcome !== "text") throw gitRefusal("Conflict file cannot be read as text", { key: read.outcome === "unsupported" ? "git.error.conflict-not-utf8" : "git.error.conflict-not-file" });
  return { name, segments, text: read.text, fingerprint: read.fingerprint, mode: read.mode ?? "100644" };
}

/** Unreadable conflicts still appear in the summary, so abandoning a merge remains available. They cannot be resolved here. */
async function conflictFingerprint(context: GitReadContext, workspaceId: string, name: string): Promise<string> {
  try { return (await readConflictSnapshot(context, workspaceId, name)).fingerprint; }
  catch (error) { return `unreadable:${name}:${textKey(error) ?? errorText(error)}`; }
}

/** Where committing, branching, pushing or opening a PR starts from, with the fingerprint an operation is held to. */
export async function readGitSummary(context: GitReadContext, workspaceId: string): Promise<WorkspaceGitSummary> {
  return (await readWithIndex(context, workspaceId)).summary;
}

/** The raw index changes are part of the revision and stay in this plugin for checking the resulting commit. */
export async function readWithIndex(context: GitReadContext, workspaceId: string): Promise<{ summary: WorkspaceGitSummary; index: string }> {
  const { vcs } = context;
  const [porcelain, headOrUnborn, refs, remotes, mergeHead, index, remoteMain] = await Promise.all([
    statusWithoutHelpers(vcs, workspaceId, ["--porcelain=v1", "-z", "--branch", "--untracked-files=all"]),
    headCommit(vcs, workspaceId),
    text(vcs, workspaceId, ["for-each-ref", "--format=%(refname)", "refs/heads"]),
    effectivePushTargets(vcs, workspaceId),
    optional(vcs, workspaceId, ["rev-parse", "-q", "--verify", "--end-of-options", "MERGE_HEAD"]),
    text(vcs, workspaceId, ["diff", "--cached", "--raw", "--no-abbrev", "-z"]),
    optional(vcs, workspaceId, ["rev-parse", "-q", "--verify", "--abbrev-ref", "--end-of-options", "refs/remotes/origin/HEAD"]),
  ]);
  const status = parsePorcelainStatus({ stdout: porcelain });
  const branch = status.head.kind === "detached" ? null : status.head.name;
  const head = status.head.kind === "unborn" ? null : headOrUnborn;
  // Git's %(refname:short) includes an extra "heads/" when another ref shares the name.
  const branches = refs.split("\n").filter(ref => ref.startsWith("refs/heads/")).map(ref => ref.slice("refs/heads/".length));
  const merging = mergeHead !== null;
  const staged = status.staged.map(change => ({ path: change.path.join("/"), status: change.code[0] ?? "M" }));
  const conflicts = await Promise.all(status.conflicted.map(async change => {
    const name = change.path.join("/");
    return [name, await conflictFingerprint(context, workspaceId, name)];
  }));
  const from = mergeHead === null ? null : (await optional(vcs, workspaceId, ["name-rev", "--name-only", "--no-undefined", "--end-of-options", mergeHead])) ?? mergeHead.slice(0, 8);
  const revision = sha256Json([head, branch, status.upstream ?? null, index, merging, remotes, conflicts]);
  const summary: WorkspaceGitSummary = {
    outcome: "summary", branch, head_commit: head, upstream: status.upstream?.name ?? null, ahead: status.upstream?.ahead ?? 0, behind: status.upstream?.behind ?? 0,
    ...(status.upstream?.gone ? { upstream_gone: true as const } : {}),
    branches, main_branch: remoteMain?.replace(/^(?:remotes\/)?origin\//, "") || (["main", "master"].find(name => branches.includes(name)) ?? null), remotes, staged, unstaged: status.unstaged.length + status.untracked.length, conflicted: status.conflicted.map(change => change.path.join("/")), merging, ...(from ? { merging_from: from } : {}), revision,
  };
  return { summary, index };
}

export interface PreparedGitOperation {
  tool: string;
  action_text: OwnedTextRef;
  boundary_text?: OwnedTextRef;
  fields: PluginReviewField[];
  check(client?: PluginVcsClient): Promise<void>;
  execute(vcs: PluginVcsWriteClient): Promise<OwnedTextRef>;
  document?: PluginFileChangesReviewDocument;
  /** The review's kind, where the document alone does not say it. */
  kind?: "git-commit-push";
  /** For what pushes: how far it got, as it goes. */
  push?: PushAttempt;
  /** Recorded in this execution only after Git made the reviewed commit. */
  committed?: GitOperationRecord["committed"];
}

export interface OperationEnv {
  context: GitReadContext;
  workspaceId: string;
  root: string;
  summary: WorkspaceGitSummary;
  where: PluginReviewField[];
  check: (client?: PluginVcsClient) => Promise<void>;
  clean: (client?: PluginVcsClient) => Promise<void>;
  /** For what makes a commit: what the review says of it. */
  authorship: Pick<Authorship, "fields">;
}

export const field = (label: string, value: string): PluginReviewField => ({ label_text: gitText(label), value });
export const worded = (label: string, value_text: OwnedTextRef): PluginReviewField => ({ label_text: gitText(label), value_text });

export const ACTION_TOOL: Record<GitOperation["action"], string> = {
  commit: "git-commit", "commit-undo": "git-commit-undo", "branch-create": "git-branch-create", "branch-switch": "git-branch-switch", push: "git-push",
  merge: "git-merge", pull: "git-pull", resolve: "git-resolve", "merge-abort": "git-merge-abort", "commit-push": "git-commit-push",
};

/** A conflicted file as it stands, markers included, with the two sides' names. Reads only. */
export async function readConflictFile(context: GitReadContext, workspaceId: string, file: string): Promise<{ outcome: "conflict-file"; path: string; text: string; conflicts: number; ours: string; theirs: string; revision: string }> {
  const summary = await readGitSummary(context, workspaceId);
  if (!summary.conflicted.includes(file)) throw gitRefusal("File has no unresolved conflict", { key: "git.error.no-conflict" });
  const read = await readConflictSnapshot(context, workspaceId, file);
  if ((await readGitSummary(context, workspaceId)).revision !== summary.revision) throw gitChanged("Conflict changed during read", { key: "git.error.conflict-changed-reading" });
  const theirs = summary.merging_from ?? ":theirs";
  return { outcome: "conflict-file", path: file, text: read.text, conflicts: conflictBlocks(read.text).length, ours: summary.branch ?? ":ours", theirs, revision: summary.revision };
}

/** A repository as an operation finds it: what a check after an uncertain one is held against (`reconcile.ts`). */
export interface GitStanding {
  readonly head: string | null;
  /** The ref HEAD is on, or "detached". */
  readonly branch: string;
  readonly merging: boolean;
  readonly conflicted: readonly string[];
  readonly staged: number;
  readonly unstaged: number;
  /** All of it: every local branch, the index, which files are changed and what conflicted ones hold. What a remote was last known to have is not in it. */
  readonly digest: string;
}

export async function readStanding(context: GitReadContext, workspaceId: string): Promise<GitStanding> {
  const { vcs } = context;
  const [head, branch, branches, mergeHead, index, porcelain] = await Promise.all([
    headCommit(vcs, workspaceId), currentBranch(vcs, workspaceId),
    text(vcs, workspaceId, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads"]),
    optionalGit(vcs, folder(workspaceId), ["rev-parse", "-q", "--verify", "--end-of-options", "MERGE_HEAD"], 1),
    text(vcs, workspaceId, ["diff", "--cached", "--raw", "--no-abbrev", "-z"]),
    statusWithoutHelpers(vcs, workspaceId, ["--porcelain=v1", "-z", "--untracked-files=all"]),
  ]);
  const status = parsePorcelainStatus({ stdout: porcelain }), conflicted = status.conflicted.map(change => change.path.join("/"));
  const conflicts = await Promise.all(conflicted.map(name => conflictFingerprint(context, workspaceId, name)));
  return {
    head, branch, merging: mergeHead !== null, conflicted, staged: status.staged.length, unstaged: status.unstaged.length + status.untracked.length,
    digest: sha256Json([head, branch, branches, mergeHead?.trim() ?? null, index, porcelain, conflicts]),
  };
}

/** What a program said last, as much of it as is read at a glance. */
const lastWords = (output: string): string => { const said = output.trim().split("\n").slice(-6).join("\n"); return said.length > 600 ? `…${said.slice(-600)}` : said; };

/**
 * A commit that failed. Git ended by itself and HEAD is where it was: nothing was committed, whatever a hook did to the files on the way. That is
 * known, and holds nobody up. Most often it is a hook of the repository's own, which says what it wants on its last lines; for the person alone
 * (`readOperations`).
 */
export async function commitFailure(vcs: PluginVcsClient, workspaceId: string, summary: WorkspaceGitSummary, error: unknown, refusedKey: string): Promise<unknown> {
  if (wasNotDispatched(error)) return error;
  const said = endedByItself(error);
  const stayed = said !== undefined && await Promise.all([headCommit(vcs, workspaceId), currentBranch(vcs, workspaceId)])
    .then(([head, branch]) => head === summary.head_commit && branch === (summary.branch === null ? "detached" : `refs/heads/${summary.branch}`), () => false);
  if (!stayed) return uncertainGitResult("Commit outcome is unknown", { key: "git.error.uncertain-commit" }, error);
  const why = lastWords(said!.stderr);
  return why ? gitRefusal("The repository refused the commit", { key: refusedKey, args: { why } }, gitErrors.run_failed) : error;
}

export async function mergeOutcome(context: GitReadContext, workspaceId: string, run: () => Promise<unknown>, done: OwnedTextRef, uncertainKey: string, refusedKey: string): Promise<OwnedTextRef> {
  const before = await readStanding(context, workspaceId);
  try { await run(); return done; }
  catch (error) {
    if (wasNotDispatched(error)) throw error;
    // Git ended by itself and nothing of this folder is any different: it was not merged. What a pull fetched meanwhile changes no file.
    const said = endedByItself(error);
    if (said && await readStanding(context, workspaceId).then(now => now.digest === before.digest, () => false)) {
      const why = lastWords(said.stderr);
      throw why ? gitRefusal("Git did not merge", { key: refusedKey, args: { why } }, gitErrors.run_failed) : error;
    }
    const after = await readGitSummary(context, workspaceId).catch(() => null);
    // Everything went together and the commit was refused, by a hook most often: the merge waits for the person to commit or give it up.
    if (said && after?.merging && !after.conflicted.length && after.head_commit === before.head) {
      throw gitRefusal("The merge was not committed", { key: "git.error.merge-uncommitted", args: { why: lastWords(said.stderr) } }, gitErrors.run_failed);
    }
    if (after?.merging && after.conflicted.length) {
      return gitText(after.conflicted.length > 8 ? "git.host.conflicts-more" : "git.host.conflicts", { count: after.conflicted.length, files: listArg(after.conflicted.slice(0, 8)) });
    }
    throw uncertainGitResult("Reviewed Git operation outcome is unknown", { key: uncertainKey }, error);
  }
}

/** `landed`: what it is known to have done although Git ended with an error, as `git switch` ends with what a `post-checkout` hook answered. */
export async function runLocalGitOperation<T>(context: GitReadContext, workspaceId: string, run: () => Promise<T>, uncertainKey: string, landed?: (after: WorkspaceGitSummary) => T | undefined): Promise<T> {
  let before: GitStanding | undefined;
  try { before = await readStanding(context, workspaceId); return await run(); }
  catch (error) {
    if (wasNotDispatched(error)) throw error;
    if (before && endedByItself(error)) {
      const done = landed && await readGitSummary(context, workspaceId).then(landed, () => undefined);
      if (done !== undefined) return done;
      // Nothing of this folder is any different: it did nothing.
      if (await readStanding(context, workspaceId).then(now => now.digest === before!.digest, () => false)) throw error;
    }
    throw uncertainGitResult("Reviewed Git operation outcome is unknown", { key: uncertainKey }, error);
  }
}

/**
 * The resolved text goes into a scratch index first, which replaces the live index (`publishIndex`, refused while another Git writer holds
 * it), then the reviewed file is written through the platform (`writeReviewedFiles`) and the index's stat data refreshed. Never `git add`
 * of a later path.
 */
export async function resolveConflict(writer: PluginVcsWriteClient, workspaceId: string, reviewed: ConflictSnapshot, content: string, expected: string | null, check: () => Promise<void>): Promise<void> {
  const dir = folder(workspaceId);
  await check();
  const scratch = await writer.scratch();
  const index = await scratch.index({ directory: dir, from: "live", name: "index" });
  const oid = (await runGit(writer, dir, ["hash-object", "-w", "--stdin"], { stdin: content, scratch_index: index })).trim();
  const converted = (await runGit(writer, dir, ["hash-object", "--stdin", `--path=${reviewed.name}`], { stdin: content })).trim();
  if (converted !== oid) throw gitRefusal("Git conversion would change the reviewed resolution", { key: "git.error.resolution-filtered" });
  const quiet = { scratch_index: index, presets: ["no-hooks", "no-content-filters"] } as const;
  await runGit(writer, dir, ["update-index", "-z", "--index-info"], { ...quiet, stdin: `0 ${"0".repeat(oid.length)}\t${reviewed.name}\0${reviewed.mode} ${oid}\t${reviewed.name}\0` });
  await runGit(writer, dir, ["update-index", "-q", "--unmerged", "--ignore-missing", "--ignore-submodules", "--refresh"], quiet);
  await check();
  try { await writer.publishIndex({ directory: dir, scratch_index: index, expected }); }
  catch (error) { throw wasUncertainRun(error) ? uncertainResolve(error) : error; }
  try { await writer.writeReviewedFiles({ directory: dir, files: [{ path: reviewed.name, before_fingerprint: reviewed.fingerprint, after_text: content, after_mode: reviewed.mode }] }); }
  catch (error) { throw uncertainResolve(error); }
  try {
    // A new edit of the same file may be staged while the copy is being refreshed.
    const { checksum } = await writer.indexState({ directory: dir });
    const refreshed = await (await writer.scratch()).index({ directory: dir, from: "live", name: "index" });
    await runGit(writer, dir, ["update-index", "-q", "--unmerged", "--ignore-missing", "--ignore-submodules", "--refresh"], { scratch_index: refreshed, presets: ["no-hooks", "no-content-filters"] });
    await writer.publishIndex({ directory: dir, scratch_index: refreshed, expected: checksum });
  } catch (error) {
    if (wasUncertainRun(error)) throw uncertainResolve(error);
  }
}
