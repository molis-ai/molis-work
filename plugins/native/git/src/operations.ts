import { createHash } from "node:crypto";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginFileChangesReviewDocument, PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { PluginVcsClient, PluginVcsScratchIndex, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GitFileMode, GitIndexInput, GitOperation, WorkspaceGitSummary } from "./action-definitions.js";
import { conflictBlocks, hasConflictBlock } from "./conflict-blocks.js";
import { gitChanged, gitErrors, gitRefusal, gitText } from "./errors.js";
import { parsePorcelainStatus } from "./porcelain.js";
import { type PushAttempt, pushProblem, pushRefusal } from "./push-notices.js";
import { NO_AUTHORSHIP, type Authorship } from "./signing.js";
import { apartFrom, coreAutocrlf, currentBranch, endedByItself, folder, gitRunFailed, headCommit, inBatches, indexRecords, orUncertain, optionalGit, reaches, readDiffs, readRepository, remoteBranch, repoTopLevel, runFailure, runGit, statusWithoutHelpers, uncertainGitResult, wasNotDispatched, wasUncertainRun, type GitDiffRead, type GitReadContext, type GitReadFailure } from "./vcs.js";

/**
 * Staging reviews (`git-index`) and committing, branching, pushing, merging, pulling, aborting, resolving conflicts, and opening a pull request
 * (`git-operation` / `git-index`), each prepared against the repository's state and executed only after approval.
 */

// --- Staging & unstaging reviews (kind `git-index`) ---

export type GitIndexIntent = Omit<GitIndexInput, "operation_id">;
export interface GitIndexFile {
  path: string;
  before_text: string | null;
  after_text: string | null;
  before_mode: GitFileMode | null;
  after_mode: GitFileMode | null;
}
/** Why a file asked for is not in the review: what a card can say about it, never a guess at what it holds. */
type LeftOutReason = "not-text" | "too-large" | "protected" | "converted" | "name" | "later";
const LEFT_OUT_READ: Readonly<Record<string, LeftOutReason>> = { binary: "not-text", unsupported: "not-text", "too-large": "too-large", denied: "protected" };
const LEFT_OUT_TEXT: Readonly<Record<Exclude<LeftOutReason, "later">, string>> = {
  "not-text": "git.review.value.left-out-not-text", "too-large": "git.review.value.left-out-too-large",
  protected: "git.review.value.left-out-protected", converted: "git.review.value.left-out-converted",
  name: "git.review.value.left-out-name",
};
export interface PreparedGitIndex {
  files: GitIndexFile[];
  /** The changes asked for that are in it: a rename is one, and two of `files` when it is unstaged. */
  paths: string[];
  /** Files asked for that this review does not touch, by reason. */
  left_out: { why: LeftOutReason; paths: string[] }[];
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
  } else raw = (await indexRecords(vcs, workspaceId, name)).join("\0");
  if (!raw) return { text: null, mode: null };
  const match = (fromHead ? /^(100644|100755) blob ([a-f0-9]+)\t/ : /^(100644|100755) ([a-f0-9]+) 0\t/).exec(raw);
  if (!match || raw.split("\0").filter(Boolean).length !== 1) throw gitRefusal("Index review requires a single regular file without conflicts", { key: "git.error.index.not-text" });
  const size = Number(await runGit(vcs, where, ["cat-file", "-s", "--end-of-options", match[2]!]));
  if (size > 256 * 1024) throw gitRefusal("Index entry exceeds the review size limit", { key: "git.error.index.too-large" });
  const blob = await vcs.run({ program: "git", directory: where, args: ["cat-file", "blob", "--end-of-options", match[2]!] });
  if (blob.exit_code !== 0) throw gitRunFailed(blob);
  if (blob.stdout_utf8_invalid) throw gitRefusal("Index entry is not valid UTF-8", { key: "git.error.diff.not-utf8" });
  if (blob.stdout.includes("\0")) throw gitRefusal("Index review cannot display binary content", { key: "git.error.index.binary" });
  return { text: blob.stdout, mode: match[1] as GitFileMode };
}

/** Why a file's bytes would not stage as they are: a content filter, or a line-ending conversion between the reviewed text and the index. */
async function convertedStaging(vcs: PluginVcsClient, workspaceId: string, names: readonly string[]): Promise<Map<string, ReturnType<typeof gitRefusal>>> {
  const refused = new Map<string, ReturnType<typeof gitRefusal>>();
  if (!names.length) return refused;
  const where = folder(workspaceId);
  // Read once for every batch (B-07), overlapping with the first attribute check.
  const autocrlfRead = coreAutocrlf(vcs, where);
  autocrlfRead.catch(() => undefined);
  // Paths go after `--`, in batches; the platform refuses `--stdin` (S-git-plugin-command-scope).
  for (const batch of inBatches(names)) {
    const attrs = (await runGit(vcs, where, ["check-attr", "-z", "filter", "text", "eol", "working-tree-encoding", "--", ...batch])).split("\0");
    const converts = !["", "false"].includes(await autocrlfRead);
    // Git prints `path, attribute, value` for each of the four, path by path.
    const raw = new Set<string>();
    for (let i = 0; i + 2 < attrs.length; i += 3) {
      const [name, attribute, value] = [attrs[i]!, attrs[i + 1]!, attrs[i + 2]!];
      if (!["unspecified", "unset"].includes(value)) refused.set(name, gitRefusal("Git attributes may transform the staged content", { key: "git.error.index.filtered" }));
      if (attribute === "text" && value === "unset") raw.add(name);
    }
    if (converts) for (const name of batch) {
      if (!raw.has(name) && !refused.has(name)) refused.set(name, gitRefusal("Git line ending conversion prevents raw staging", { key: "git.error.index.eol" }));
    }
  }
  return refused;
}

/** The file-changes card a staging review shows, in Git's words: the files it changes, then which asked ones it leaves alone and why. */
export function indexDocument(action: "stage" | "unstage", workspaceName: string, prepared: Pick<PreparedGitIndex, "files" | "left_out">): PluginFileChangesReviewDocument {
  return {
    shape: "file-changes", action_text: gitText(action === "stage" ? "git.review.stage.action" : "git.review.unstage.action"),
    boundary_text: gitText("git.review.index-boundary"), before_label_text: gitText("git.review.index-before"), after_label_text: gitText("git.review.index-after"),
    fields: [{ label_text: gitText("git.review.repository"), value: workspaceName }, ...prepared.left_out.map(({ why, paths }) => ({
      label_text: gitText("git.review.field.left-out"),
      value_text: why === "later" ? gitText("git.review.value.left-out-later", { count: paths.length })
        : gitText(LEFT_OUT_TEXT[why], { count: paths.length, files: listArg(paths.slice(0, NAMED_FILES)) }),
    }))],
    files: prepared.files.map(file => ({ ...file })),
  };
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
    if (await vcs.isCredentialFile({ directory: folder(workspaceId), path: name })) throw gitRefusal("Credential file cannot be read", { key: "common.error.forbidden" });
    files.push({ path: name, ...await textEntry(vcs, workspaceId, name, false) });
  }
  const after = await readRepository(context, { kind: "status", workspace_id: workspaceId });
  if (after.outcome !== "status" || after.head_commit !== state.head_commit || await currentBranch(vcs, workspaceId) !== originalBranch
    || await index() !== original) throw gitChanged("Repository changed during index reconciliation", { key: "git.error.index.reconcile-changed" });
  const matches = (side: "before" | "after") => files.every((file, i) => file.text === document.files[i]![`${side}_text`] && file.mode === document.files[i]![`${side}_mode`]);
  return {
    revision: createHash("sha256").update(JSON.stringify([workspaceId, original, originalBranch, state.head_commit, files])).digest("hex"),
    observed_at: new Date().toISOString(), files, matches_before: matches("before"), matches_after: matches("after"),
  };
}

/** What one card can hold: more files than a person reads in one sitting, and text a page can still draw. The rest waits for the next review. */
const REVIEW_FILES = 200, REVIEW_TEXT = 4 * 1024 * 1024, NAMED_FILES = 8;

async function changedPaths(context: GitReadContext, workspaceId: string, side: "index" | "worktree"): Promise<(readonly string[])[]> {
  const state = await readRepository(context, { kind: "status", workspace_id: workspaceId });
  if (state.outcome !== "status") throw readRefusal(state);
  const status = parsePorcelainStatus({ stdout: state.porcelain });
  return (side === "index" ? status.staged : [...status.unstaged, ...status.untracked]).map(change => change.path);
}
const readRefusal = (read: GitReadFailure | { outcome: string }) => "text_key" in read
  ? gitErrors.read_failed("Cannot read diff for index review", { key: read.text_key, args: read.text_args }, { outcome: read.outcome })
  : gitRefusal("Expected a diff for index review", { key: "git.error.index.diff-unreadable" }, gitErrors.read_failed);

/**
 * Frozen bytes go into a scratch index, then replace the live index through the platform's `publishIndex`.
 *
 * A file the person opened comes with the revision they saw and is refused once it moved. The others are reviewed as they are read here,
 * and the card shows all of them. One that cannot be reviewed as text (or would not stage as its own bytes) is left out and named on the
 * card, so one picture does not stop the rest; asked for alone, it is refused with its own reason.
 */
export async function prepareGitIndex(context: GitReadContext, intent: GitIndexIntent): Promise<PreparedGitIndex> {
  intent = structuredClone(intent);
  const { vcs } = context, where = folder(intent.workspace_id), staging = intent.action === "stage";
  const [{ checksum: original }, originalBranch] = await Promise.all([vcs.indexState({ directory: where }), currentBranch(vcs, intent.workspace_id)]);
  const side = staging ? "worktree" : "index";
  const leftOut = new Map<LeftOutReason, string[]>();
  let firstRefusal: unknown;
  const leave = (name: string, why: LeftOutReason, refusal?: unknown) => { leftOut.set(why, [...leftOut.get(why) ?? [], name]); firstRefusal ??= refusal; };
  const asked = new Map<string, { path: readonly string[]; revision?: string }>();
  for (const item of intent.files ?? (await changedPaths(context, intent.workspace_id, side)).map(path => ({ path }))) {
    const name = item.path.join("/");
    try {
      const path = parseFilePath([...item.path]);
      // The platform takes no path that reads as an option or a drive: one such name would refuse the run the others share.
      if (/^(?:-|[A-Za-z]:)/u.test(name)) throw gitRefusal("File name cannot be passed to Git", { key: "git.error.index.name" });
      const seen = asked.get(name)?.revision, revision = "revision" in item ? item.revision : undefined;
      if (seen !== undefined && revision !== undefined && seen !== revision) throw gitChanged("Diff revision changed after preview", { key: "git.error.index.revision-changed" });
      asked.set(name, { path, ...(revision ?? seen) !== undefined ? { revision: revision ?? seen } : {} });
    } catch (error) {
      if (intent.files) throw error;
      leave(name, "name", error);
    }
  }
  if (!asked.size && !leftOut.size) throw gitRefusal("No changes on this side", { key: staging ? "git.error.index.nothing-to-stage" : "git.error.nothing-staged" });
  const wanted = [...asked].slice(0, REVIEW_FILES);
  for (const [name] of [...asked].slice(REVIEW_FILES)) leave(name, "later");
  const reads = await readDiffs(context, intent.workspace_id, side, wanted.map(([, item]) => item.path));
  if (!Array.isArray(reads)) throw readRefusal(reads);
  const converted = staging ? await convertedStaging(vcs, intent.workspace_id, wanted.map(([name]) => name)) : new Map<string, never>();
  const taken: GitDiffRead[] = [];
  let totalText = 0;
  for (const [index, [name, item]] of wanted.entries()) {
    const read = reads[index]!;
    if (read.outcome !== "diff") {
      const why = item.revision === undefined ? LEFT_OUT_READ[read.outcome] : undefined;
      if (!why) throw readRefusal(read);
      leave(name, why, readRefusal(read));
      continue;
    }
    if (item.revision !== undefined && read.revision !== item.revision) throw gitChanged("Diff revision changed after preview", { key: "git.error.index.revision-changed" });
    const refusal = converted.get(name);
    if (refusal && item.revision !== undefined) throw refusal;
    if (refusal) { leave(name, "converted", refusal); continue; }
    const size = read.before.length + read.after.length;
    if (taken.length && totalText + size > REVIEW_TEXT) { leave(name, "later"); continue; }
    totalText += size;
    taken.push(read);
  }
  if (!taken.length) throw firstRefusal;
  const entries = new Map<string, GitIndexFile>();
  for (const read of taken) {
    const name = read.path.join("/"), before = { text: read.before_exists ? read.before : null, mode: read.before_mode }, after = { text: read.after_exists ? read.after : null, mode: read.after_mode };
    // Staging puts the worktree's file over the index entry; unstaging puts HEAD's back. `readDiffs` already read and checked both.
    const [from, to] = staging || read.previous_path ? [before, after] : [after, before];
    if (!read.previous_path) entries.set(name, { path: name, before_text: from.text, after_text: to.text, before_mode: from.mode, after_mode: to.mode });
    // Unstaging a rename takes the new name out of the index and puts the old one back.
    else for (const file of new Set([name, read.previous_path.join("/")])) {
      const [live, head] = await Promise.all([textEntry(vcs, intent.workspace_id, file, false), textEntry(vcs, intent.workspace_id, file, true)]);
      entries.set(file, { path: file, before_text: live.text, after_text: head.text, before_mode: live.mode, after_mode: head.mode });
    }
  }
  const files = [...entries.values()], names = taken.map(read => read.path.join("/"));
  const held = async (client: PluginVcsClient) => {
    const [liveIndex, liveBranch] = await Promise.all([client.indexState({ directory: where }), currentBranch(client, intent.workspace_id)]);
    if (liveIndex.checksum !== original || liveBranch !== originalBranch) throw gitChanged("Index or branch changed since preview", { key: "git.error.index.index-or-branch-changed" });
  };
  const unchanged = async (client: PluginVcsClient = vcs) => {
    await held(client);
    const next = await readDiffs({ ...context, vcs: client }, intent.workspace_id, side, taken.map(read => read.path));
    if (!Array.isArray(next) || next.some((read, index) => read.outcome !== "diff" || read.revision !== taken[index]!.revision)) {
      throw gitChanged("File or repository changed during index review", { key: "git.error.index.changed-during-review" });
    }
    if (staging) for (const refusal of (await convertedStaging(client, intent.workspace_id, names)).values()) throw refusal;
  };
  await (taken.some(read => read.previous_path) ? unchanged() : held(vcs));
  return {
    files: structuredClone(files), paths: [...names], left_out: [...leftOut].map(([why, paths]) => ({ why, paths })), index: original,
    check: client => unchanged(client),
    async execute(writer) {
      await unchanged(writer);
      const scratch = await writer.scratch();
      const index = await scratch.index({ directory: where, from: original === null ? "empty" : "live", name: "index" });
      await putFiles(writer, intent.workspace_id, index, files);
      await orUncertain(writer.publishIndex({ directory: where, scratch_index: index, expected: original }), "Staging outcome is unknown", { key: "git.error.uncertain-index" });
    },
  };
}

// --- Repository operations (commit, branch, push, PR, merge, pull, resolve, abort) ---

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const textKey = (error: unknown) => {
  const text = (error as { details?: { text?: unknown } } | null)?.details?.text;
  return typeof text === "string" ? text : null;
};
const uncertainResolve = (error: unknown) => uncertainGitResult("Conflict resolution outcome is unknown", { key: "git.error.uncertain-resolve" }, error);
const text = async (vcs: PluginVcsClient, workspaceId: string, args: readonly string[]) => (await runGit(vcs, folder(workspaceId), args)).trimEnd();
const optional = async (vcs: PluginVcsClient, workspaceId: string, args: readonly string[]) => {
  try { return (await runGit(vcs, folder(workspaceId), args)).trim(); }
  catch (error) {
    if (runFailure(error)) return null;
    throw error;
  }
};
const configured = async (vcs: PluginVcsClient, workspaceId: string, key: string) =>
  (await optionalGit(vcs, folder(workspaceId), ["config", "--get-all", key], 1))?.trimEnd() ?? "";

async function effectivePushTargets(vcs: PluginVcsClient, workspaceId: string): Promise<Array<{ name: string; url: string }>> {
  const names = (await text(vcs, workspaceId, ["remote"])).split("\n").filter(Boolean);
  const urls = await Promise.all(names.map(name => text(vcs, workspaceId, ["remote", "get-url", "--push", "--all", "--", name])));
  return names.flatMap((name, i) => urls[i]!.split("\n").filter(Boolean).map(url => ({ name, url })));
}

interface ConflictSnapshot { name: string; segments: string[]; text: string; fingerprint: string; mode: GitFileMode }

/** A conflicted file as it stands, through the project's folder read: plain UTF-8 text with its fingerprint and mode. */
async function readConflictSnapshot(context: GitReadContext, workspaceId: string, name: string): Promise<ConflictSnapshot> {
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
  const { vcs } = context;
  const [porcelain, headOrUnborn, refs, remotes, mergeHead, index, remoteMain] = await Promise.all([
    statusWithoutHelpers(vcs, workspaceId, ["--porcelain=v1", "-z", "--branch", "--untracked-files=all"]),
    headCommit(vcs, workspaceId),
    text(vcs, workspaceId, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]),
    effectivePushTargets(vcs, workspaceId),
    optional(vcs, workspaceId, ["rev-parse", "-q", "--verify", "--end-of-options", "MERGE_HEAD"]),
    text(vcs, workspaceId, ["diff", "--cached", "--raw", "--no-abbrev", "-z"]),
    optional(vcs, workspaceId, ["rev-parse", "-q", "--verify", "--abbrev-ref", "--end-of-options", "refs/remotes/origin/HEAD"]),
  ]);
  const status = parsePorcelainStatus({ stdout: porcelain });
  const branch = status.head.kind === "detached" ? null : status.head.name;
  const head = status.head.kind === "unborn" ? null : headOrUnborn;
  const branches = refs.split("\n").filter(Boolean);
  const merging = mergeHead !== null;
  const staged = status.staged.map(change => ({ path: change.path.join("/"), status: change.code[0] ?? "M" }));
  const conflicts = await Promise.all(status.conflicted.map(async change => {
    const name = change.path.join("/");
    return [name, await conflictFingerprint(context, workspaceId, name)];
  }));
  const from = mergeHead === null ? null : (await optional(vcs, workspaceId, ["name-rev", "--name-only", "--no-undefined", "--end-of-options", mergeHead])) ?? mergeHead.slice(0, 8);
  const revision = createHash("sha256").update(JSON.stringify([head, branch, status.upstream ?? null, index, merging, remotes, conflicts])).digest("hex");
  return {
    outcome: "summary", branch, head_commit: head, upstream: status.upstream?.name ?? null, ahead: status.upstream?.ahead ?? 0, behind: status.upstream?.behind ?? 0,
    branches, main_branch: remoteMain?.replace(/^(?:remotes\/)?origin\//, "") || (["main", "master"].find(name => branches.includes(name)) ?? null), remotes, staged, unstaged: status.unstaged.length + status.untracked.length, conflicted: status.conflicted.map(change => change.path.join("/")), merging, ...(from ? { merging_from: from } : {}), revision,
  };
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
}

const field = (label: string, value: string): PluginReviewField => ({ label_text: gitText(label), value });
const worded = (label: string, value_text: OwnedTextRef): PluginReviewField => ({ label_text: gitText(label), value_text });

const ACTION_TOOL: Record<GitOperation["action"], string> = {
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
    digest: createHash("sha256").update(JSON.stringify([head, branch, branches, mergeHead?.trim() ?? null, index, porcelain, conflicts])).digest("hex"),
  };
}

/**
 * A commit that failed. Git ended by itself and HEAD is where it was: nothing was committed, whatever a hook did to the files on the way. That is
 * known, and holds nobody up. Most often it is a hook of the repository's own, which says what it wants on its last lines; for the person alone
 * (`readOperations`).
 */
async function commitFailure(vcs: PluginVcsClient, workspaceId: string, summary: WorkspaceGitSummary, error: unknown, refusedKey: string): Promise<unknown> {
  if (wasNotDispatched(error)) return error;
  const said = endedByItself(error);
  const stayed = said !== undefined && await Promise.all([headCommit(vcs, workspaceId), currentBranch(vcs, workspaceId)])
    .then(([head, branch]) => head === summary.head_commit && branch === (summary.branch === null ? "detached" : `refs/heads/${summary.branch}`), () => false);
  if (!stayed) return uncertainGitResult("Commit outcome is unknown", { key: "git.error.uncertain-commit" }, error);
  const why = lastWords(said!.stderr);
  return why ? gitRefusal("The repository refused the commit", { key: refusedKey, args: { why } }, gitErrors.run_failed) : error;
}

async function mergeOutcome(context: GitReadContext, workspaceId: string, run: () => Promise<unknown>, done: OwnedTextRef, uncertainKey: string, refusedKey: string): Promise<OwnedTextRef> {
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
async function runLocalGitOperation<T>(context: GitReadContext, workspaceId: string, run: () => Promise<T>, uncertainKey: string, landed?: (after: WorkspaceGitSummary) => T | undefined): Promise<T> {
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

interface OperationEnv {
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

/** Checks the operation against the repository as reviewed and returns what the review shows and runs. */
export async function prepareGitOperation(context: GitReadContext, workspaceId: string, revision: string, operation: GitOperation, authorship: Authorship = NO_AUTHORSHIP): Promise<PreparedGitOperation> {
  operation = structuredClone(operation);
  const { vcs } = context;
  const root = await repoTopLevel(vcs, folder(workspaceId)), summary = await readGitSummary(context, workspaceId);
  if (summary.revision !== revision) throw gitChanged("Repository revision no longer matches the preview", { key: "git.error.changed-since-viewed" });
  const clean = async (client: PluginVcsClient = vcs) => {
    if (summary.merging) throw gitRefusal("Another merge is in progress", { key: "git.error.merge-in-progress" });
    if (summary.staged.length || (await statusWithoutHelpers(client, workspaceId, ["--porcelain=v1", "--untracked-files=no"])).trim()) {
      throw gitRefusal("Merge requires a clean index and working tree", { key: "git.error.uncommitted-before-merge" });
    }
  };
  const check = async (client: PluginVcsClient = vcs) => {
    const now = await readGitSummary({ ...context, vcs: client }, workspaceId);
    if (now.revision !== revision) throw gitChanged("Repository revision changed during review", { key: "git.error.changed-during-review" });
    if (operation.action === "merge" || operation.action === "pull") await clean(client);
    await authorship.check(client);
  };
  const where: PluginReviewField[] = [
    { label_text: gitText("git.review.repository"), value: root },
    summary.branch ? field("git.review.field.branch", summary.branch) : worded("git.review.field.branch", gitText("git.branch.detached", { commit: summary.head_commit?.slice(0, 8) ?? "" })),
  ];
  if (summary.conflicted.length && !["commit", "resolve", "merge-abort"].includes(operation.action)) {
    throw gitRefusal("Unresolved conflicts block this operation", { key: "git.error.unresolved-conflicts" });
  }
  const env: OperationEnv = { context, workspaceId, root, summary, where, check, clean, authorship };
  switch (operation.action) {
    case "commit": return prepareCommit(env, operation);
    case "commit-undo": return prepareCommitUndo(env, operation);
    case "branch-create": return prepareBranchCreate(env, operation);
    case "branch-switch": return prepareBranchSwitch(env, operation);
    case "push": return preparePush(env, operation);
    case "merge": return prepareMerge(env, operation);
    case "pull": return preparePull(env);
    case "resolve": return prepareResolve(env, operation);
    case "merge-abort": return prepareMergeAbort(env);
    case "commit-push": return prepareCommitPush(env, operation);
  }
}

function prepareCommit({ workspaceId, summary, where, check, authorship }: OperationEnv, op: Extract<GitOperation, { action: "commit" }>): PreparedGitOperation {
  // The message goes to Git as written: only its edges are trimmed, and Git is told not to tidy it (`--cleanup=verbatim`).
  const message = op.message.trim(), dir = folder(workspaceId);
  if (!message) throw gitRefusal("Commit message is empty", { key: "git.error.commit-message-missing" });
  if (!summary.staged.length && !summary.merging) throw gitRefusal("No staged changes to commit", { key: "git.error.nothing-staged" });
  if (summary.conflicted.length) throw gitRefusal("Cannot commit unresolved conflicts", { key: "git.error.commit-with-conflicts" });
  const staged = summary.staged.map(file => `${file.status} ${file.path}`).join("\n");
  return {
    tool: ACTION_TOOL.commit, action_text: gitText("git.host.sum-commit", { count: summary.staged.length }), boundary_text: gitText("git.review.boundary.commit"), check,
    fields: [...where, field("git.review.field.message", message), staged ? field("git.review.field.staged", staged) : worded("git.review.field.staged", gitText("git.review.value.completing-merge")), ...authorship.fields],
    async execute(writer) {
      await check(writer);
      try {
        await runGit(writer, dir, ["commit", "--cleanup=verbatim", "-F", "-"], { stdin: message });
      } catch (error) { throw await commitFailure(writer, workspaceId, summary, error, "git.error.commit-refused"); }
      // Committed: when it cannot be read back any more, it is named by what the person wrote.
      const head = await runGit(writer, dir, ["log", "-1", "--format=%h %s"]).then(line => line.trim(), () => message.split("\n", 1)[0]!);
      return gitText("git.host.done-commit", { head });
    },
  };
}

/** Takes back the last commit while it is only here: what it held is staged again, and no file changes. */
async function prepareCommitUndo({ context, workspaceId, summary, where, check }: OperationEnv, op: Extract<GitOperation, { action: "commit-undo" }>): Promise<PreparedGitOperation> {
  const dir = folder(workspaceId);
  if (summary.head_commit !== op.commit) throw gitChanged("Another commit was made since", { key: "git.error.undo.moved" });
  if (summary.merging) throw gitRefusal("A merge is in progress", { key: "git.error.merge-in-progress" });
  if (summary.upstream && !summary.ahead) throw gitRefusal("The commit is already at the remote", { key: "git.error.undo.pushed" });
  const [parents = "", subject = ""] = (await runGit(context.vcs, dir, ["log", "-1", "--format=%P%n%s"])).split("\n");
  // The first commit has nothing before it, and a merge taken back this way would leave the other side's changes as if they were made here.
  if (parents.trim().split(" ").filter(Boolean).length !== 1) throw gitRefusal("The commit has no single parent", { key: "git.error.undo.first-or-merge" });
  return {
    tool: ACTION_TOOL["commit-undo"], action_text: gitText("git.host.sum-commit-undo", { subject }), boundary_text: gitText("git.review.boundary.commit-undo"), check,
    fields: [...where, field("git.review.field.message", subject)],
    async execute(writer) {
      await check(writer);
      return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, async () => {
        await runGit(writer, dir, ["reset", "--soft", "HEAD^"]);
        return gitText("git.host.done-commit-undo", { subject });
      }, "git.error.uncertain-commit-undo", after => after.head_commit === parents.trim() ? gitText("git.host.done-commit-undo", { subject }) : undefined);
    },
  };
}

async function prepareBranchCreate({ context, workspaceId, summary, where, check }: OperationEnv, op: Extract<GitOperation, { action: "branch-create" }>): Promise<PreparedGitOperation> {
  const name = op.name.trim(), dir = folder(workspaceId);
  try { await runGit(context.vcs, dir, ["check-ref-format", "--branch", name]); } catch { throw gitRefusal("Git rejected the branch name", { key: "git.error.branch-name-invalid", args: { name } }); }
  if (summary.branches.includes(name)) throw gitRefusal("Branch already exists", { key: "git.error.branch-exists", args: { name } });
  const back = summary.branch;
  if (!op.checkout && !back) throw gitRefusal("Cannot create a branch without switching from detached HEAD", { key: "git.error.detached-create-only" });
  return {
    tool: ACTION_TOOL["branch-create"], action_text: gitText(op.checkout ? "git.host.sum-create-switch" : "git.op.create-branch", { name }),
    boundary_text: gitText(op.checkout ? "git.review.boundary.branch-create-switch" : "git.review.boundary.branch-create"), check,
    fields: [...where, field("git.review.field.new-branch", name), summary.head_commit ? field("git.review.field.start", summary.head_commit.slice(0, 12)) : worded("git.review.field.start", gitText("git.review.value.no-commits"))],
    async execute(writer) {
      await check(writer);
      return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, async () => {
        await runGit(writer, dir, ["switch", `--create=${name}`], op.checkout ? {} : { presets: ["no-hooks"] });
        // The branch is made: from here on, not even a refusal to start means that nothing happened.
        if (!op.checkout) await runGit(writer, dir, ["switch", "--end-of-options", back!], { presets: ["no-hooks"] })
          .catch((error: unknown) => { throw uncertainGitResult("Branch was created and the way back failed", { key: "git.error.uncertain-branch-create" }, error); });
        return gitText(op.checkout ? "git.host.done-create-switch" : "git.host.done-create", { name });
      }, "git.error.uncertain-branch-create", after => op.checkout && after.branch === name && after.head_commit === summary.head_commit ? gitText("git.host.done-create-switch", { name }) : undefined);
    },
  };
}

function prepareBranchSwitch({ context, workspaceId, summary, where, check }: OperationEnv, op: Extract<GitOperation, { action: "branch-switch" }>): PreparedGitOperation {
  const name = op.name.trim(), dir = folder(workspaceId);
  if (!summary.branches.includes(name)) throw gitRefusal("Branch to switch to does not exist", { key: "git.error.branch-missing", args: { name } });
  if (name === summary.branch) throw gitRefusal("Target branch is already checked out", { key: "git.error.already-on-branch" });
  const uncommitted = summary.staged.length + summary.unstaged;
  return {
    tool: ACTION_TOOL["branch-switch"], action_text: gitText("git.host.sum-switch", { name }), check,
    fields: [...where, field("git.review.field.switch-to", name), worded("git.review.field.uncommitted", uncommitted ? gitText("git.review.value.uncommitted", { count: uncommitted }) : gitText("git.review.value.none"))],
    async execute(writer) {
      await check(writer);
      return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, async () => {
        await runGit(writer, dir, ["switch", "--end-of-options", name]);
        return gitText("git.host.done-switch", { name });
      }, "git.error.uncertain-branch-switch", after => after.branch === name ? gitText("git.host.done-switch", { name }) : undefined);
    },
  };
}

async function prepareMerge({ context, workspaceId, summary, where, check, clean, authorship }: OperationEnv, op: Extract<GitOperation, { action: "merge" }>): Promise<PreparedGitOperation> {
  const branch = op.branch.trim(), dir = folder(workspaceId);
  if (!summary.branch) throw gitRefusal("Cannot merge into detached HEAD", { key: "git.error.merge-detached" });
  if (!summary.branches.includes(branch)) throw gitRefusal("Local merge source does not exist", { key: "git.error.local-branch-missing", args: { branch } });
  if (branch === summary.branch) throw gitRefusal("Cannot merge a branch into itself", { key: "git.error.merge-into-itself" });
  await clean();
  const target = summary.branch;
  return {
    tool: ACTION_TOOL.merge, action_text: gitText("git.host.sum-merge", { branch, into: target }), boundary_text: gitText("git.review.boundary.merge"), check,
    fields: [...where, field("git.review.field.merged-branch", branch), ...authorship.fields],
    async execute(writer) {
      await check(writer);
      return mergeOutcome({ ...context, vcs: writer }, workspaceId, () => runGit(writer, dir, ["merge", "--no-edit", "--end-of-options", branch]), gitText("git.host.done-merge", { branch, into: target }), "git.error.uncertain-merge", "git.error.merge-refused");
    },
  };
}

async function preparePull({ context, workspaceId, summary, where, check, clean, authorship }: OperationEnv): Promise<PreparedGitOperation> {
  const dir = folder(workspaceId);
  if (!summary.branch || !summary.upstream) throw gitRefusal("Pull requires a branch with an upstream", { key: "git.error.pull-no-upstream" });
  await clean();
  const upstream = summary.upstream;
  return {
    tool: ACTION_TOOL.pull, action_text: gitText("git.host.sum-pull", { upstream, branch: summary.branch }), boundary_text: gitText("git.review.boundary.pull"), check,
    fields: [...where, field("git.review.field.upstream", upstream), ...authorship.fields],
    async execute(writer) {
      await check(writer);
      return mergeOutcome({ ...context, vcs: writer }, workspaceId, () => runGit(writer, dir, ["pull", "--no-rebase", "--no-edit"]), gitText("git.host.done-pull", { upstream }), "git.error.uncertain-pull", "git.error.pull-refused");
    },
  };
}

async function prepareResolve({ context, workspaceId, root, summary, where, check }: OperationEnv, op: Extract<GitOperation, { action: "resolve" }>): Promise<PreparedGitOperation> {
  const file = op.path, content = op.content, dir = folder(workspaceId);
  if (!summary.conflicted.includes(file)) throw gitRefusal("File has no unresolved conflict", { key: "git.error.no-conflict" });
  if (hasConflictBlock(content)) throw gitRefusal("Resolution still contains conflict markers", { key: "git.error.resolution-has-markers" });
  const reviewed = await readConflictSnapshot(context, workspaceId, file);
  const index = (await context.vcs.indexState({ directory: dir })).checksum;
  await check();
  const checkResolve = async (client: PluginVcsClient = context.vcs) => {
    await check(client);
    if ((await readConflictSnapshot({ ...context, vcs: client }, workspaceId, file)).fingerprint !== reviewed.fingerprint) throw gitChanged("Conflict file changed during review", { key: "git.error.conflict-changed-during-review" });
    if ((await client.indexState({ directory: dir })).checksum !== index) throw gitChanged("Index changed during conflict review", { key: "git.error.index-changed-during-review" });
  };
  return {
    tool: ACTION_TOOL.resolve, action_text: gitText("git.op.resolve-file", { path: file }), boundary_text: gitText("git.review.boundary.resolve"), check: checkResolve,
    fields: [...where, field("git.review.field.file", file)],
    // Writing a file is a file-changes review: the platform writes only a path the card lists, with the text it showed.
    document: {
      shape: "file-changes", action_text: gitText("git.review.resolve.action"), boundary_text: gitText("git.review.resolve-boundary"),
      before_label_text: gitText("git.review.conflict-before"), after_label_text: gitText("git.review.resolved-after"),
      fields: [{ label_text: gitText("git.review.repository"), value: root }],
      files: [{ path: file, before_text: reviewed.text, after_text: content, before_mode: reviewed.mode, after_mode: reviewed.mode }],
    },
    async execute(writer) {
      await resolveConflict(writer, workspaceId, reviewed, content, index, () => checkResolve(writer));
      return gitText("git.host.done-resolve", { file });
    },
  };
}

function prepareMergeAbort({ context, workspaceId, summary, where, check }: OperationEnv): PreparedGitOperation {
  const dir = folder(workspaceId);
  if (!summary.merging) throw gitRefusal("No merge to abort", { key: "git.error.no-merge" });
  return {
    tool: ACTION_TOOL["merge-abort"], action_text: gitText("git.op.merge-abort"), boundary_text: gitText("git.review.boundary.merge-abort"), check,
    fields: [...where],
    async execute(writer) {
      await check(writer);
      return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, async () => {
        await runGit(writer, dir, ["merge", "--abort"]);
        return gitText("git.review.detail.merge-aborted");
      }, "git.error.uncertain-merge-abort");
    },
  };
}

/** Where the branch goes, as reviewed, and the push: through the platform's pinned alias of that remote, never through a URL or a configuration Git builds itself. */
async function pushRoute({ context, workspaceId, summary, check }: OperationEnv, name: string, asked: boolean) {
  const { vcs } = context, dir = folder(workspaceId);
  const targets = summary.remotes.filter(item => item.name === name);
  if (!targets.length) throw gitRefusal("Push remote does not exist", { key: "git.error.remote-missing", args: { remote: name } });
  if (!summary.branch) throw gitRefusal("Cannot push detached HEAD", { key: "git.error.push-detached" });
  const branch = summary.branch, sameTarget = summary.upstream === `${name}/${branch}`;
  const setUpstream = asked || !summary.upstream;
  const fetch = await configured(vcs, workspaceId, `remote.${name}.fetch`);
  const branchRemote = await configured(vcs, workspaceId, `branch.${branch}.remote`), branchMerge = await configured(vcs, workspaceId, `branch.${branch}.merge`);
  const checkPush = async (client: PluginVcsClient = vcs) => {
    await check(client);
    if (await configured(client, workspaceId, `remote.${name}.fetch`) !== fetch) throw gitChanged("Remote fetch configuration changed during review", { key: "git.error.push-config-changed" });
  };
  const attempt: PushAttempt = { remote: name, branch, addresses: targets.length, head: summary.head_commit, commit: null, state: "not-sent", problem: null };
  return {
    attempt, branch, sameTarget, setUpstream, check: checkPush,
    remote: worded("git.review.field.remote", gitText("git.review.value.remote", { remote: name, urls: targets.map(target => target.url).join("\n") })),
    async push(writer: PluginVcsWriteClient, commit: string): Promise<OwnedTextRef> {
      let out;
      attempt.state = "sent";
      // `pinned_push_remote`: the platform builds an alias from this remote's own configuration (S-git-plugin-command-scope 7).
      try {
        out = await writer.run({
          program: "git", directory: dir, presets: [{ pinned_push_remote: name }],
          args: ["push", "--no-force", "--no-follow-tags", "--recurse-submodules=no", "--end-of-options", name, `${commit}:refs/heads/${branch}`],
        });
      } catch (error) {
        if (wasNotDispatched(error)) { attempt.state = "not-sent"; throw error; }
        throw uncertainGitResult("Push outcome is unknown", { key: "git.error.uncertain-push" }, error);
      }
      if (out.exit_code !== 0) {
        // Of several addresses one may have taken it, whatever was said of another.
        attempt.problem = targets.length === 1 ? pushProblem(out.stderr) : null;
        if (attempt.problem) throw gitRefusal("The push was refused", pushRefusal(attempt, attempt.problem), gitErrors.run_failed);
        throw uncertainGitResult(`Push exited with status ${out.exit_code} and delivery is unconfirmed`, { key: "git.error.uncertain-push" }, null);
      }
      attempt.state = "landed";
      if (setUpstream) try {
        if (await configured(writer, workspaceId, `branch.${branch}.remote`) !== branchRemote || await configured(writer, workspaceId, `branch.${branch}.merge`) !== branchMerge
          || await configured(writer, workspaceId, `remote.${name}.fetch`) !== fetch) return gitText("git.host.push-kept", { name });
        await runGit(writer, dir, ["config", "--local", `branch.${branch}.remote`, name]);
        await runGit(writer, dir, ["config", "--local", `branch.${branch}.merge`, `refs/heads/${branch}`]);
      } catch { return gitText("git.host.push-untracked", { name }); }
      return gitText("git.host.done-push", { name, ref: (out.stderr.split("\n").find(line => /->/.test(line)) ?? branch).trim() });
    },
  };
}

async function preparePush(env: OperationEnv, operation: Extract<GitOperation, { action: "push" }>): Promise<PreparedGitOperation> {
  const { summary, where } = env, name = operation.remote, route = await pushRoute(env, name, operation.set_upstream), commit = summary.head_commit;
  if (!commit) throw gitRefusal("Branch has no commit to push", { key: "git.error.push-no-commits" });
  if (route.sameTarget && summary.ahead === 0) throw gitRefusal("No commits ahead of the push target", { key: "git.error.push-nothing" });
  route.attempt.commit = commit;
  return {
    push: route.attempt, tool: ACTION_TOOL.push, action_text: gitText("git.host.sum-push", { branch: route.branch, name }),
    boundary_text: gitText(route.setUpstream ? "git.review.boundary.push-set-upstream" : "git.review.boundary.push", { commit: commit.slice(0, 12) }), check: route.check,
    fields: [...where, route.remote,
      worded("git.review.field.commits", route.sameTarget && summary.upstream ? gitText("git.review.value.commits-ahead", { count: summary.ahead, upstream: summary.upstream }) : gitText("git.review.value.commits-new-branch")),
      ...(route.sameTarget && summary.behind ? [worded("git.review.field.note", gitText("git.review.value.behind", { count: summary.behind }))] : [])],
    async execute(writer) {
      await route.check(writer);
      return route.push(writer, commit);
    },
  };
}

// --- Committing some files, whatever is staged, and pushing them (115-9) ---

/**
 * What a commit of only these files holds: each from the last commit to what it is now. One that cannot be shown whole stops all of it: the others
 * alone may not be what the person means. A file with one part staged and another not is theirs to sort out first.
 */
async function filesToCommit(context: GitReadContext, workspaceId: string, asked: readonly string[]): Promise<GitIndexFile[]> {
  const { vcs } = context, names = [...new Set(asked.map(name => parseFilePath(name.split("/")).join("/")))];
  const status = parsePorcelainStatus({ stdout: await statusWithoutHelpers(vcs, workspaceId, ["--porcelain=v1", "-z", "--untracked-files=all"]) });
  const holding = (changes: readonly { path: readonly string[] }[]) => { const paths = new Set(changes.map(change => change.path.join("/"))); return names.filter(name => paths.has(name)); };
  const staged = holding(status.staged), loose = holding([...status.unstaged, ...status.untracked]), partial = staged.filter(name => loose.includes(name));
  if (partial.length) throw gitRefusal("A file is staged in part", { key: "git.error.commit-files.partial", args: { files: listArg(partial) } });
  if (!staged.length && !loose.length) throw gitRefusal("None of the files holds a change", { key: "git.error.commit-files.none" });
  const read = async (side: "index" | "worktree", paths: readonly string[]) => {
    if (!paths.length) return [];
    const reads = await readDiffs(context, workspaceId, side, paths.map(name => name.split("/")));
    if (!Array.isArray(reads)) throw readRefusal(reads);
    return reads.map((one, index) => ({ name: paths[index]!, one }));
  };
  // What is staged already is what Git keeps; the rest has to go in as the bytes on the card.
  const [reads, converted] = await Promise.all([Promise.all([read("index", staged), read("worktree", loose)]).then(both => both.flat()), convertedStaging(vcs, workspaceId, loose)]);
  const files: GitIndexFile[] = [], unfit: string[] = [];
  let size = 0;
  for (const { name, one } of reads) {
    if (one.outcome !== "diff" || one.previous_path || converted.has(name) || (size += one.before.length + one.after.length) > REVIEW_TEXT) { unfit.push(name); continue; }
    files.push({ path: name, before_text: one.before_exists ? one.before : null, after_text: one.after_exists ? one.after : null, before_mode: one.before_mode, after_mode: one.after_mode });
  }
  if (unfit.length) throw gitRefusal("A file cannot be committed as text shown on the card", { key: "git.error.commit-files.unfit", args: { files: listArg(unfit) } });
  return files.sort((one, other) => one.path < other.path ? -1 : 1);
}

async function prepareCommitPush(env: OperationEnv, op: Extract<GitOperation, { action: "commit-push" }>): Promise<PreparedGitOperation> {
  const { context, workspaceId, summary, where, authorship } = env, dir = folder(workspaceId), message = op.message.trim(), name = op.remote;
  if (!message) throw gitRefusal("Commit message is empty", { key: "git.error.commit-message-missing" });
  if (summary.merging) throw gitRefusal("Another merge is in progress", { key: "git.error.merge-in-progress" });
  const route = await pushRoute(env, name, false), { branch } = route;
  // The branch may follow another one, as one made from `origin/main` does: what counts is where this push goes.
  const there = await remoteBranch(context.vcs, workspaceId, name, branch), head = summary.head_commit;
  const apart = route.sameTarget ? summary : there === null || head === null ? null : await apartFrom(context.vcs, workspaceId, head, there);
  if (apart ? apart.behind > 0 : there !== null && (head === null || !await reaches(context.vcs, workspaceId, head, there))) throw gitRefusal("The branch is behind its remote", { key: "git.error.commit-files.behind", args: { branch } });
  // What else goes out with it. Without a count, that there is more is still said.
  const others = apart ? apart.ahead ? gitText("git.review.value.commits-with", { count: apart.ahead }) : null : gitText(there === null ? "git.review.value.commits-new-branch" : "git.review.value.commits-with-some");
  for (const name of ["CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
    if (await optionalGit(context.vcs, dir, ["rev-parse", "-q", "--verify", "--end-of-options", name], 1) !== null) throw gitRefusal("A pick or revert is under way", { key: "git.error.commit-files.under-way" });
  }
  const files = await filesToCommit(context, workspaceId, op.paths), action_text = gitText("git.host.sum-commit-push", { count: files.length, branch, name });
  const check = async (client: PluginVcsClient = context.vcs) => {
    await route.check(client);
    if (JSON.stringify(await filesToCommit({ ...context, vcs: client }, workspaceId, op.paths)) !== JSON.stringify(files)) throw gitChanged("A file changed during review", { key: "git.error.changed-during-review" });
  };
  const boundary_text = gitText("git.review.boundary.commit-push", { count: files.length });
  return {
    push: route.attempt, tool: ACTION_TOOL["commit-push"], kind: "git-commit-push", action_text, boundary_text, fields: [], check,
    document: {
      shape: "file-changes", action_text, boundary_text, before_label_text: gitText("git.review.commit-before"), after_label_text: gitText("git.review.commit-after"),
      fields: [...where, field("git.review.field.message", message), ...authorship.fields, route.remote,
        ...(others ? [worded("git.review.field.commits", others)] : [])],
      files,
    },
    async execute(writer) {
      await check(writer);
      const scratch = await writer.scratch(), only = await scratch.index({ directory: dir, from: "head", name: "commit" });
      await putFiles(writer, workspaceId, only, files);
      let commit: string[];
      try {
        await runGit(writer, dir, ["commit", "--cleanup=verbatim", "-F", "-"], { stdin: message, scratch_index: only });
      } catch (error) { throw await commitFailure(writer, workspaceId, summary, error, "git.error.commit-files.refused"); }
      try { commit = (await runGit(writer, dir, ["log", "-1", "--format=%H %P"])).trim().split(" "); }
      catch (error) { throw uncertainGitResult("Committed, and which commit it is could not be read", { key: "git.error.uncertain-commit" }, error); }
      const [id, ...parents] = commit, short = id!.slice(0, 8);
      route.attempt.commit = id!;
      // Someone else committed in the same moment: this commit took their files back, and it stays here for the person to look at. Nothing was pushed, which is known.
      if (parents.join() !== (summary.head_commit ?? "")) throw gitRefusal("Another commit was made during this one", { key: "git.error.commit-files.crossed", args: { commit: short } }, gitErrors.run_failed);
      const followed = await followCommit(writer, workspaceId, files.map(file => file.path)).then(() => true, () => false);
      // The index was held to the card before the repository's hooks ran; one that added more made another commit than the person approved.
      const shown = new Set(files.map(file => file.path)), more = (await changedBetween(writer, workspaceId, summary.head_commit, id!)
        .catch(() => { throw gitRefusal("Committed, and its files could not be checked", { key: "git.error.commit-files.unchecked", args: { commit: short } }, gitErrors.run_failed); })).filter(path => !shown.has(path));
      if (more.length) throw gitRefusal("A hook committed files the review did not show", { key: "git.error.commit-files.more", args: { commit: short, files: listArg(more.slice(0, NAMED_FILES)), count: more.length } }, gitErrors.run_failed);
      try { await route.push(writer, id!); }
      catch (error) {
        if (route.attempt.state === "not-sent" || route.attempt.problem) throw gitRefusal("Committed, and the push did not go through", { key: "git.error.commit-files.push-refused", args: { commit: short, name } }, gitErrors.run_failed);
        throw uncertainGitResult("Committed, and the push is unconfirmed", { key: "git.error.commit-files.not-pushed", args: { commit: short, name } }, error);
      }
      return gitText(followed ? "git.host.done-commit-push" : "git.host.done-commit-push-staged", { commit: short, name, branch });
    },
  };
}

/** The files that are not the same in two commits; everything in `to` when there was none before it. */
async function changedBetween(vcs: PluginVcsClient, workspaceId: string, from: string | null, to: string): Promise<string[]> {
  const base = from ?? (to.length === 64 ? "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321" : "4b825dc642cb6eb9a060e54bf8d69288fbee4904");
  // `:modes oids status`, then the path: without renames there is one path to each.
  return (await runGit(vcs, folder(workspaceId), ["diff", "--raw", "--no-abbrev", "-z", "--no-renames", "--end-of-options", base, to])).split("\0").filter((_, index) => index % 2 === 1);
}
/** What a program said last, as much of it as is read at a glance. */
const lastWords = (output: string): string => { const said = output.trim().split("\n").slice(-6).join("\n"); return said.length > 600 ? `…${said.slice(-600)}` : said; };

/** The reviewed texts, or their absence, written over what a scratch index holds. */
async function putFiles(writer: PluginVcsWriteClient, workspaceId: string, index: PluginVcsScratchIndex, files: readonly GitIndexFile[]): Promise<void> {
  const where = folder(workspaceId), oidLength = (await runGit(writer, where, ["rev-parse", "--show-object-format"])).trim() === "sha256" ? 64 : 40;
  let records = "";
  for (const file of files) {
    const oid = file.after_text === null ? "0".repeat(oidLength) : (await runGit(writer, where, ["hash-object", "-w", "--stdin"], { stdin: file.after_text, scratch_index: index })).trim();
    records += `${file.after_mode ?? "0"} ${oid}\t${file.path}\0`;
  }
  await runGit(writer, where, ["update-index", "-z", "--index-info"], { stdin: records, scratch_index: index, presets: ["no-hooks", "no-content-filters"] });
}
/** The repository's own index still holds these files as they were before a commit that was made beside it: it takes what the commit holds, a hook's changes included. */
async function followCommit(writer: PluginVcsWriteClient, workspaceId: string, names: readonly string[]): Promise<void> {
  const where = folder(workspaceId), { checksum } = await writer.indexState({ directory: where }), index = await (await writer.scratch()).index({ directory: where, from: "live", name: "live" });
  const kept = new Map<string, string>();
  for (const batch of inBatches(names)) for (const record of (await runGit(writer, where, ["ls-tree", "-z", "--end-of-options", "HEAD", "--", ...batch])).split("\0").filter(Boolean)) {
    const [entry, name] = [record.slice(0, record.indexOf("\t")), record.slice(record.indexOf("\t") + 1)], [mode, , oid] = entry.split(" ");
    kept.set(name, `${mode} ${oid}`);
  }
  const none = `0 ${"0".repeat((await headCommit(writer, workspaceId))!.length)}`;
  await runGit(writer, where, ["update-index", "-z", "--index-info"], { stdin: names.map(name => `${kept.get(name) ?? none}\t${name}\0`).join(""), scratch_index: index, presets: ["no-hooks", "no-content-filters"] });
  await writer.publishIndex({ directory: where, scratch_index: index, expected: checksum });
}

/**
 * The resolved text goes into a scratch index first, which replaces the live index (`publishIndex`, refused while another Git writer holds
 * it), then the reviewed file is written through the platform (`writeReviewedFiles`) and the index's stat data refreshed. Never `git add`
 * of a later path.
 */
async function resolveConflict(writer: PluginVcsWriteClient, workspaceId: string, reviewed: ConflictSnapshot, content: string, expected: string | null, check: () => Promise<void>): Promise<void> {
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
    const refreshed = await (await writer.scratch()).index({ directory: dir, from: "live", name: "index" });
    await runGit(writer, dir, ["update-index", "-q", "--unmerged", "--ignore-missing", "--ignore-submodules", "--refresh"], { scratch_index: refreshed, presets: ["no-hooks", "no-content-filters"] });
    await writer.publishIndex({ directory: dir, scratch_index: refreshed, expected: (await writer.indexState({ directory: dir })).checksum });
  } catch (error) {
    if (wasUncertainRun(error)) throw uncertainResolve(error);
  }
}
