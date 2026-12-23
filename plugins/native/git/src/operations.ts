import { createHash } from "node:crypto";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginFileChangesReviewDocument, PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { PluginVcsClient, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GitFileMode, GitIndexInput, GitOperation, WorkspaceGitResult, WorkspaceGitSummary } from "./action-definitions.js";
import { conflictBlocks, hasConflictBlock } from "./conflict-blocks.js";
import { gitChanged, gitErrors, gitRefusal, gitSays, gitText, type GitReadText } from "./errors.js";
import { parsePorcelainStatus } from "./porcelain.js";
import type { Authorship } from "./signing.js";
import { coreAutocrlf, currentBranch, folder, gitRunFailed, headCommit, inBatches, indexRecords, optionalGit, readDiffs, readRepository, repoTopLevel, runFailure, runGit, statusWithoutHelpers, uncertainGitResult, wasNotDispatched, wasUncertainRun, type GitDiffRead, type GitReadContext, type GitReadFailure } from "./vcs.js";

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
      const oidLength = (await runGit(writer, where, ["rev-parse", "--show-object-format"])).trim() === "sha256" ? 64 : 40;
      let records = "";
      for (const file of files) {
        const oid = file.after_text === null ? "0".repeat(oidLength)
          : (await runGit(writer, where, ["hash-object", "-w", "--stdin"], { stdin: file.after_text, scratch_index: index })).trim();
        records += `${file.after_mode ?? "0"} ${oid}\t${file.path}\0`;
      }
      await runGit(writer, where, ["update-index", "-z", "--index-info"], { stdin: records, scratch_index: index, presets: ["no-hooks", "no-content-filters"] });
      await writer.publishIndex({ directory: where, scratch_index: index, expected: original });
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
  const [porcelain, headOrUnborn, refs, remotes, mergeHead, index] = await Promise.all([
    statusWithoutHelpers(vcs, workspaceId, ["--porcelain=v1", "-z", "--branch", "--untracked-files=all"]),
    headCommit(vcs, workspaceId),
    text(vcs, workspaceId, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]),
    effectivePushTargets(vcs, workspaceId),
    optional(vcs, workspaceId, ["rev-parse", "-q", "--verify", "--end-of-options", "MERGE_HEAD"]),
    text(vcs, workspaceId, ["diff", "--cached", "--raw", "--no-abbrev", "-z"]),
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
    branches, remotes, staged, unstaged: status.unstaged.length + status.untracked.length, conflicted: status.conflicted.map(change => change.path.join("/")), merging, ...(from ? { merging_from: from } : {}), revision,
  };
}

/** Whether a PR can be opened from here: GitHub CLI installed and signed in for the remote's host. Reads only. */
type PullRequestSupport = Extract<WorkspaceGitResult, { outcome: "pr-support" }>;
export async function readPullRequestSupport(context: GitReadContext, workspaceId: string): Promise<PullRequestSupport> {
  const { reason, ...support } = await pullRequestSupport(context, workspaceId);
  return { ...support, message: gitSays(reason.text_key, reason.text_args) };
}

async function pullRequestSupport(context: GitReadContext, workspaceId: string): Promise<Omit<PullRequestSupport, "message"> & { reason: GitReadText }> {
  const { vcs } = context;
  const summary = await readGitSummary(context, workspaceId);
  const remote = summary.remotes.find(item => item.name === (summary.upstream?.split("/")[0] ?? "origin")) ?? summary.remotes[0];
  if (!remote) return { outcome: "pr-support", tool: "unsupported", host: null, reason: { text_key: "git.error.pr-support.no-remote" } };
  const host = /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?([^/:]+)[:/]/.exec(remote.url)?.[1] ?? null;
  if (!host) return {
    outcome: "pr-support", tool: "unsupported", host: null,
    reason: { text_key: "git.error.pr-support.local", text_args: { name: remote.name, url: remote.url } },
    local_remote: { name: remote.name, url: remote.url },
  };
  if (!/github/i.test(host)) return { outcome: "pr-support", tool: "unsupported", host, reason: { text_key: "git.error.pr-support.other-host", text_args: { host } } };
  const installed = await vcs.available("gh") && await runGit(vcs, folder(workspaceId), ["--version"], { program: "gh" }).then(() => true, () => false);
  if (!installed) return { outcome: "pr-support", tool: "missing", host, reason: { text_key: "git.error.pr-support.missing" } };
  try {
    await runGit(vcs, folder(workspaceId), ["auth", "status", `--hostname=${host}`], { program: "gh" });
    return { outcome: "pr-support", tool: "ready", host, reason: { text_key: "git.error.pr-support.ready", text_args: { host } } };
  } catch { return { outcome: "pr-support", tool: "unauthenticated", host, reason: { text_key: "git.error.pr-support.unauthenticated", text_args: { host } } }; }
}

export interface PreparedGitOperation {
  tool: string;
  action_text: OwnedTextRef;
  boundary_text?: OwnedTextRef;
  fields: PluginReviewField[];
  check(client?: PluginVcsClient): Promise<void>;
  execute(vcs: PluginVcsWriteClient): Promise<OwnedTextRef>;
  document?: PluginFileChangesReviewDocument;
}

const field = (label: string, value: string): PluginReviewField => ({ label_text: gitText(label), value });
const worded = (label: string, value_text: OwnedTextRef): PluginReviewField => ({ label_text: gitText(label), value_text });

const ACTION_TOOL: Record<GitOperation["action"], string> = {
  commit: "git-commit", "branch-create": "git-branch-create", "branch-switch": "git-branch-switch", push: "git-push",
  "pr-create": "git-pr-create", merge: "git-merge", pull: "git-pull", resolve: "git-resolve", "merge-abort": "git-merge-abort",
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

async function mergeOutcome(context: GitReadContext, workspaceId: string, run: () => Promise<unknown>, done: OwnedTextRef, uncertainKey: string): Promise<OwnedTextRef> {
  try { await run(); return done; }
  catch (error) {
    if (wasNotDispatched(error)) throw error;
    const after = await readGitSummary(context, workspaceId).catch(() => null);
    if (after?.merging && after.conflicted.length) {
      return gitText(after.conflicted.length > 8 ? "git.host.conflicts-more" : "git.host.conflicts", { count: after.conflicted.length, files: listArg(after.conflicted.slice(0, 8)) });
    }
    throw uncertainGitResult("Reviewed Git operation outcome is unknown", { key: uncertainKey }, error);
  }
}

async function runLocalGitOperation(context: GitReadContext, workspaceId: string, summary: WorkspaceGitSummary, run: () => Promise<OwnedTextRef>, uncertainKey: string): Promise<OwnedTextRef> {
  try { return await run(); }
  catch (error) {
    if (wasNotDispatched(error)) throw error;
    const after = await readGitSummary(context, workspaceId).catch(() => null);
    const changed = !after || after.revision !== summary.revision || after.branches.length !== summary.branches.length
      || after.branches.some((name, index) => name !== summary.branches[index]);
    if (wasUncertainRun(error) || changed) throw uncertainGitResult("Reviewed Git operation outcome is unknown", { key: uncertainKey }, error);
    throw error;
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
  /** For what makes a commit: what the review says of it, and what makes it so. Nothing said and nothing set when the caller gives none. */
  authorship: Pick<Authorship, "fields" | "presets">;
}
const NO_AUTHORSHIP: Authorship = { fields: [], presets: [], check: async () => {} };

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
    if (operation.action === "commit" || operation.action === "merge" || operation.action === "pull") await authorship.check(client);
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
    case "branch-create": return prepareBranchCreate(env, operation);
    case "branch-switch": return prepareBranchSwitch(env, operation);
    case "push": return preparePush(env, operation);
    case "pr-create": return preparePrCreate(env, operation);
    case "merge": return prepareMerge(env, operation);
    case "pull": return preparePull(env);
    case "resolve": return prepareResolve(env, operation);
    case "merge-abort": return prepareMergeAbort(env);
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
        await runGit(writer, dir, ["commit", "--cleanup=verbatim", "-F", "-"], { stdin: message, presets: authorship.presets });
        const head = (await runGit(writer, dir, ["log", "-1", "--format=%h %s"])).trim();
        return gitText("git.host.done-commit", { head });
      } catch (error) {
        if (wasNotDispatched(error)) throw error;
        throw uncertainGitResult("Commit outcome is unknown", { key: "git.error.uncertain-commit" }, error);
      }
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
      return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, summary, async () => {
        await runGit(writer, dir, ["switch", `--create=${name}`], op.checkout ? {} : { presets: ["no-hooks"] });
        if (!op.checkout) await runGit(writer, dir, ["switch", "--end-of-options", back!], { presets: ["no-hooks"] });
        return gitText(op.checkout ? "git.host.done-create-switch" : "git.host.done-create", { name });
      }, "git.error.uncertain-branch-create");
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
      return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, summary, async () => {
        await runGit(writer, dir, ["switch", "--end-of-options", name]);
        return gitText("git.host.done-switch", { name });
      }, "git.error.uncertain-branch-switch");
    },
  };
}

async function preparePrCreate({ context, workspaceId, summary, where, check }: OperationEnv, op: Extract<GitOperation, { action: "pr-create" }>): Promise<PreparedGitOperation> {
  const dir = folder(workspaceId), support = await pullRequestSupport(context, workspaceId);
  if (support.tool !== "ready") throw gitErrors.invalid("Pull request creation is unavailable", { key: support.reason.text_key, args: support.reason.text_args });
  if (!summary.branch) throw gitRefusal("Pull request requires a checked-out branch", { key: "git.error.pr-detached" });
  if (!summary.upstream || summary.ahead > 0) throw gitRefusal("Pull request branch is not pushed", { key: "git.error.pr-push-first" });
  const base = op.base.trim(), title = op.title.trim(), body = op.body.trim();
  try { await runGit(context.vcs, dir, ["check-ref-format", "--branch", base]); } catch { throw gitRefusal("Invalid pull request base branch", { key: "git.error.pr-base-missing" }); }
  if (base === summary.branch) throw gitRefusal("Pull request base is the current branch", { key: "git.error.pr-base-current" });
  if (!title || [...title].length > 256) throw gitRefusal("Pull request title is empty or too long", { key: "git.error.pr-title" });
  return {
    tool: ACTION_TOOL["pr-create"], action_text: gitText("git.host.sum-pr", { branch: summary.branch, base }),
    boundary_text: gitText("git.review.boundary.pr-create", { host: support.host ?? "" }), check,
    fields: [...where, field("git.review.field.base", base), field("git.review.field.title", title), body ? field("git.review.field.description", body) : worded("git.review.field.description", gitText("git.review.value.empty")),
      worded("git.review.field.draft", gitText(op.draft ? "git.review.value.yes" : "git.review.value.no"))],
    async execute(writer) {
      await check(writer);
      try {
        const out = await runGit(writer, dir, ["pr", "create", `--base=${base}`, `--head=${summary.branch!}`, `--title=${title}`, `--body=${body}`, ...(op.draft ? ["--draft"] : [])], { program: "gh" });
        const url = out.split("\n").map(line => line.trim()).find(line => /^https?:\/\//.test(line));
        return url ? gitText("git.host.done-pr", { url }) : gitText("git.review.detail.pr-created");
      } catch (error) {
        if (wasNotDispatched(error)) throw error;
        throw uncertainGitResult("Pull request creation outcome is unknown", { key: "git.error.uncertain-pr" }, error);
      }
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
      return mergeOutcome({ ...context, vcs: writer }, workspaceId, () => runGit(writer, dir, ["merge", "--no-edit", "--end-of-options", branch], { presets: authorship.presets }), gitText("git.host.done-merge", { branch, into: target }), "git.error.uncertain-merge");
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
      return mergeOutcome({ ...context, vcs: writer }, workspaceId, () => runGit(writer, dir, ["pull", "--no-rebase", "--no-edit"], { presets: authorship.presets }), gitText("git.host.done-pull", { upstream }), "git.error.uncertain-pull");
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
      return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, summary, async () => {
        await runGit(writer, dir, ["merge", "--abort"]);
        return gitText("git.review.detail.merge-aborted");
      }, "git.error.uncertain-merge-abort");
    },
  };
}

/** A push goes through the platform's pinned alias of the reviewed remote, never through a URL or a configuration Git builds itself. */
async function preparePush({ context, workspaceId, summary, where, check }: OperationEnv, operation: Extract<GitOperation, { action: "push" }>): Promise<PreparedGitOperation> {
  const { vcs } = context, dir = folder(workspaceId);
  const targets = summary.remotes.filter(item => item.name === operation.remote);
  if (!targets.length) throw gitRefusal("Push remote does not exist", { key: "git.error.remote-missing", args: { remote: operation.remote } });
  if (!summary.branch) throw gitRefusal("Cannot push detached HEAD", { key: "git.error.push-detached" });
  if (!summary.head_commit) throw gitRefusal("Branch has no commit to push", { key: "git.error.push-no-commits" });
  const sameTarget = summary.upstream === `${operation.remote}/${summary.branch}`;
  if (sameTarget && summary.ahead === 0) throw gitRefusal("No commits ahead of the push target", { key: "git.error.push-nothing" });
  const name = operation.remote, branch = summary.branch, commit = summary.head_commit;
  const setUpstream = operation.set_upstream || !summary.upstream;
  const fetch = await configured(vcs, workspaceId, `remote.${name}.fetch`);
  const branchRemote = await configured(vcs, workspaceId, `branch.${branch}.remote`), branchMerge = await configured(vcs, workspaceId, `branch.${branch}.merge`);
  const checkPush = async (client: PluginVcsClient = vcs) => {
    await check(client);
    if (await configured(client, workspaceId, `remote.${name}.fetch`) !== fetch) throw gitChanged("Remote fetch configuration changed during review", { key: "git.error.push-config-changed" });
  };
  return {
    tool: "git-push", action_text: gitText("git.host.sum-push", { branch, name }),
    boundary_text: gitText(setUpstream ? "git.review.boundary.push-set-upstream" : "git.review.boundary.push", { commit: commit.slice(0, 12) }), check: checkPush,
    fields: [...where, worded("git.review.field.remote", gitText("git.review.value.remote", { remote: name, urls: targets.map(target => target.url).join("\n") })),
      worded("git.review.field.commits", sameTarget && summary.upstream ? gitText("git.review.value.commits-ahead", { count: summary.ahead, upstream: summary.upstream }) : gitText("git.review.value.commits-new-branch")),
      ...(sameTarget && summary.behind ? [worded("git.review.field.note", gitText("git.review.value.behind", { count: summary.behind }))] : [])],
    async execute(writer) {
      await checkPush(writer);
      let out;
      // `pinned_push_remote`: the platform builds an alias from this remote's own configuration (S-git-plugin-command-scope 7).
      try {
        out = await writer.run({
          program: "git", directory: dir, presets: [{ pinned_push_remote: name }],
          args: ["push", "--no-force", "--no-follow-tags", "--recurse-submodules=no", "--end-of-options", name, `${commit}:refs/heads/${branch}`],
        });
      } catch (error) {
        if (wasNotDispatched(error)) throw error;
        throw uncertainGitResult("Push outcome is unknown", { key: "git.error.uncertain-push" }, error);
      }
      if (out.exit_code !== 0) throw uncertainGitResult(`Push exited with status ${out.exit_code} and delivery is unconfirmed`, { key: "git.error.uncertain-push" }, null);
      if (setUpstream) {
        if (await configured(writer, workspaceId, `branch.${branch}.remote`) !== branchRemote || await configured(writer, workspaceId, `branch.${branch}.merge`) !== branchMerge
          || await configured(writer, workspaceId, `remote.${name}.fetch`) !== fetch) return gitText("git.host.push-kept", { name });
        try {
          await runGit(writer, dir, ["config", "--local", `branch.${branch}.remote`, name]);
          await runGit(writer, dir, ["config", "--local", `branch.${branch}.merge`, `refs/heads/${branch}`]);
        } catch (error) { throw uncertainGitResult("Push succeeded but upstream configuration failed", { key: "git.error.uncertain-push-upstream", args: { name } }, error); }
      }
      return gitText("git.host.done-push", { name, ref: (out.stderr.split("\n").find(line => /->/.test(line)) ?? branch).trim() });
    },
  };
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
