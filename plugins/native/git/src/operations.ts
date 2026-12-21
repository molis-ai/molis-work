import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createHash } from "node:crypto";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginVcsClient, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { PluginFileChangesReviewDocument, PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { conflictBlocks, hasConflictBlock } from "./conflict-blocks.js";
import { parsePorcelainStatus } from "./porcelain.js";
import { headCommit, statusWithoutHelpers } from "./repository.js";
import { ActionError, type ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { gitSays, gitText } from "./review-text.js";
import { gitChanged, gitErrors, gitRefusal, type GitReadText } from "./errors.js";
import type { GitFileMode, GitOperation, WorkspaceGitResult, WorkspaceGitSummary } from "./types.js";
import { folder, optionalGit, runFailure, runGit, type GitReadContext } from "./vcs.js";

/**
 * Committing, branching, pushing and opening a pull request, each as one person-reviewed operation (moved from the Host, batch 109-2).
 *
 * The review shows exactly what will run and where; the operation is prepared against the repository's state (HEAD, branch, upstream and
 * staged content) and refuses to run once that state has moved. Every run goes through the platform's executor: no shell, no prompt, the
 * remote credentials Git and the GitHub CLI already use on this machine, and nothing here stores or reads a secret. Repository hooks and
 * filters run as they would at a terminal, but only in the operation the person approved: reading runs none (the platform's presets).
 */

/**
 * The review protocol's reconciliation signal with Git's words, as a refusal: in process it is the same `ActionError` the extension host
 * rebuilds it into, so every reader keeps Git's key and arguments. The outcome is unknown, never retried; the cause stays private.
 */
export function uncertainGitResult(message: string, text: ActionErrorText, cause: unknown): ActionError {
  return new ActionError("EFFECT_RECONCILE_REQUIRED", message, { kind: "internal", recovery: "check_result", text_key: text.key,
    ...(text.args ? { text_args: text.args } : {}), cause });
}

/**
 * A refusal before any process started or any file was written (the platform's own checks; a partial write it names `vcs.uncertain`):
 * nothing happened, so nothing is uncertain.
 */
export const wasNotDispatched = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("vcs.") && code !== "vcs.uncertain" && code !== "vcs.timeout";
};
const wasUncertainRun = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "vcs.uncertain" || code === "vcs.timeout";
};
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** The key of Git's own refusal, the same in every language. */
const textKey = (error: unknown) => {
  const text = (error as { details?: { text?: unknown } } | null)?.details?.text;
  return typeof text === "string" ? text : null;
};
/** Resolving a conflict replaced the index: whatever stopped it afterwards leaves the file and the index to be checked, not retried. */
const uncertainResolve = (error: unknown) => uncertainGitResult("Conflict resolution outcome is unknown", { key: "git.error.uncertain-resolve" }, error);

const text = async (vcs: PluginVcsClient, workspaceId: string, args: readonly string[]) => (await runGit(vcs, folder(workspaceId), args)).trimEnd();
const optional = async (vcs: PluginVcsClient, workspaceId: string, args: readonly string[]) => {
  try { return (await runGit(vcs, folder(workspaceId), args)).trim(); } catch (error) {
    if (runFailure(error)) return null;
    throw error;
  }
};
const configured = async (vcs: PluginVcsClient, workspaceId: string, key: string) => (await optionalGit(vcs, folder(workspaceId), ["config", "--get-all", key], 1))?.trimEnd() ?? "";

/** The repository's real top level, as the review shows it ("where"); the platform has already checked it is this folder. */
export const repositoryRoot = (vcs: PluginVcsClient, workspaceId: string) => text(vcs, workspaceId, ["rev-parse", "--show-toplevel"]);

async function effectivePushTargets(vcs: PluginVcsClient, workspaceId: string): Promise<Array<{ name: string; url: string }>> {
  const names = (await text(vcs, workspaceId, ["remote"])).split("\n").filter(Boolean);
  // Each remote's push URLs are read at the same time (B-07), and listed in the order of the remotes.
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
  // These reads take no lock and depend on none of the others, so they run at the same time (B-07).
  const [porcelain, headOrUnborn, refs, remotes, mergeHead, index] = await Promise.all([
    statusWithoutHelpers(vcs, workspaceId, ["--porcelain=v1", "-z", "--branch", "--untracked-files=all"]),
    // The porcelain branch header names the branch but not its commit; HEAD is read on its own.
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
  const from = mergeHead === null ? null : await mergeName(vcs, workspaceId, mergeHead);
  const revision = createHash("sha256").update(JSON.stringify([head, branch, status.upstream ?? null, index, merging, remotes, conflicts])).digest("hex");
  return { outcome: "summary", branch, head_commit: head, upstream: status.upstream?.name ?? null, ahead: status.upstream?.ahead ?? 0, behind: status.upstream?.behind ?? 0,
    branches, remotes, staged, unstaged: status.unstaged.length + status.untracked.length, conflicted: status.conflicted.map(change => change.path.join("/")), merging, ...(from ? { merging_from: from } : {}), revision };
}
/** The commit a merge brings in, by the branch it is on when Git can name one. */
const mergeName = async (vcs: PluginVcsClient, workspaceId: string, commit: string) =>
  (await optional(vcs, workspaceId, ["name-rev", "--name-only", "--no-undefined", "--end-of-options", commit])) ?? commit.slice(0, 8);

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
  if (!host) return { outcome: "pr-support", tool: "unsupported", host: null, reason: { text_key: "git.error.pr-support.local", text_args: { name: remote.name, url: remote.url } },
    local_remote: { name: remote.name, url: remote.url } };
  if (!/github/i.test(host)) return { outcome: "pr-support", tool: "unsupported", host, reason: { text_key: "git.error.pr-support.other-host", text_args: { host } } };
  const installed = await vcs.available("gh") && await runGit(vcs, folder(workspaceId), ["--version"], { program: "gh" }).then(() => true, () => false);
  if (!installed) return { outcome: "pr-support", tool: "missing", host, reason: { text_key: "git.error.pr-support.missing" } };
  try {
    await runGit(vcs, folder(workspaceId), ["auth", "status", `--hostname=${host}`], { program: "gh" });
    return { outcome: "pr-support", tool: "ready", host, reason: { text_key: "git.error.pr-support.ready", text_args: { host } } };
  }
  catch { return { outcome: "pr-support", tool: "unauthenticated", host, reason: { text_key: "git.error.pr-support.unauthenticated", text_args: { host } } }; }
}

export interface PreparedGitOperation {
  tool: string;
  /** What the card says the operation does, in Git's words; also what Git's record of it says. */
  action_text: OwnedTextRef;
  /** What the operation will and will not touch, in Git's words. */
  boundary_text?: OwnedTextRef;
  fields: PluginReviewField[];
  /** Whether the proposal still holds; after the approval with the execution-bound executor (`PluginReviewExecution.vcs`). */
  check(client?: PluginVcsClient): Promise<void>;
  /** Runs the operation with the approved execution's writing executor and returns what it produced, in Git's words. */
  execute(vcs: PluginVcsWriteClient): Promise<OwnedTextRef>;
  /** A conflict resolution writes a file: its card lists the file as it is and as it will be (kind `git-index`). */
  document?: PluginFileChangesReviewDocument;
}

/** A card field: Git's label with data shown as it is, or with Git's own words for the value. */
const field = (label: string, value: string): PluginReviewField => ({ label_text: gitText(label), value });
const worded = (label: string, value_text: OwnedTextRef): PluginReviewField => ({ label_text: gitText(label), value_text });

const ACTION_TOOL: Record<GitOperation["action"], string> = { commit: "git-commit", "branch-create": "git-branch-create", "branch-switch": "git-branch-switch", push: "git-push", "pr-create": "git-pr-create",
  merge: "git-merge", pull: "git-pull", resolve: "git-resolve", "merge-abort": "git-merge-abort" };

/** A conflicted file as it stands, markers included, with the two sides' names. Reads only. */
export async function readConflictFile(context: GitReadContext, workspaceId: string, file: string): Promise<{ outcome: "conflict-file"; path: string; text: string; conflicts: number; ours: string; theirs: string; revision: string }> {
  const summary = await readGitSummary(context, workspaceId);
  if (!summary.conflicted.includes(file)) throw gitRefusal("File has no unresolved conflict", { key: "git.error.no-conflict" });
  const read = await readConflictSnapshot(context, workspaceId, file);
  if ((await readGitSummary(context, workspaceId)).revision !== summary.revision) throw gitChanged("Conflict changed during read", { key: "git.error.conflict-changed-reading" });
  // A side Git cannot name is ":ours" or ":theirs", which the page says in the viewer's language.
  const theirs = summary.merging_from ?? ":theirs";
  return { outcome: "conflict-file", path: file, text: read.text, conflicts: conflictBlocks(read.text).length, ours: summary.branch ?? ":ours", theirs, revision: summary.revision };
}

/** A merge or pull that stopped on conflicts did its part: it says which files wait for the person, not that it failed. */
async function mergeOutcome(context: GitReadContext, workspaceId: string, run: () => Promise<unknown>, done: OwnedTextRef, uncertainKey: string): Promise<OwnedTextRef> {
  try {
    await run();
    return done;
  }
  catch (error) {
    if (wasNotDispatched(error)) throw error;
    const after = await readGitSummary(context, workspaceId).catch(() => null);
    if (after?.merging && after.conflicted.length) {
      // File names are data, listed as Git names them: the first eight, and "and more" past them.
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

/** Checks the operation against the repository as reviewed and returns what the review shows and runs. */
export async function prepareGitOperation(context: GitReadContext, workspaceId: string, revision: string, operation: GitOperation): Promise<PreparedGitOperation> {
  operation = structuredClone(operation);
  const { vcs } = context, where = folder(workspaceId);
  const root = await repositoryRoot(vcs, workspaceId), summary = await readGitSummary(context, workspaceId);
  if (summary.revision !== revision) throw gitChanged("Repository revision no longer matches the preview", { key: "git.error.changed-since-viewed" });
  const check = async (client: PluginVcsClient = vcs) => {
    const now = await readGitSummary({ ...context, vcs: client }, workspaceId);
    if (now.revision !== revision) throw gitChanged("Repository revision changed during review", { key: "git.error.changed-during-review" });
    if (operation.action === "merge" || operation.action === "pull") await clean(client);
  };
  const where2: PluginReviewField[] = [{ label_text: gitText("git.review.repository"), value: root },
    summary.branch ? field("git.review.field.branch", summary.branch) : worded("git.review.field.branch", gitText("git.branch.detached", { commit: summary.head_commit?.slice(0, 8) ?? "" }))];
  if (summary.conflicted.length && !["commit", "resolve", "merge-abort"].includes(operation.action)) throw gitRefusal("Unresolved conflicts block this operation", { key: "git.error.unresolved-conflicts" });
  // Merging needs a clean start: Git refuses when local changes would be overwritten, and a half-merged state is harder to read.
  // Untracked files do not count: Git merges around them, and refuses by itself if one would be overwritten.
  const clean = async (client: PluginVcsClient = vcs) => { if (summary.merging) throw gitRefusal("Another merge is in progress", { key: "git.error.merge-in-progress" });
    if (summary.staged.length || (await statusWithoutHelpers(client, workspaceId, ["--porcelain=v1", "--untracked-files=no"])).trim()) throw gitRefusal("Merge requires a clean index and working tree", { key: "git.error.uncommitted-before-merge" }); };
  switch (operation.action) {
    case "commit": {
      // The message goes to Git as written: only its edges are trimmed, and Git is told not to tidy it (`--cleanup=verbatim`).
      const message = operation.message.trim();
      if (!message) throw gitRefusal("Commit message is empty", { key: "git.error.commit-message-missing" });
      if (!summary.staged.length && !summary.merging) throw gitRefusal("No staged changes to commit", { key: "git.error.nothing-staged" });
      if (summary.conflicted.length) throw gitRefusal("Cannot commit unresolved conflicts", { key: "git.error.commit-with-conflicts" });
      const staged = summary.staged.map(file => `${file.status} ${file.path}`).join("\n");
      return { tool: ACTION_TOOL.commit, action_text: gitText("git.host.sum-commit", { count: summary.staged.length }), boundary_text: gitText("git.review.boundary.commit"), check: client => check(client),
        fields: [...where2, field("git.review.field.message", message), staged ? field("git.review.field.staged", staged) : worded("git.review.field.staged", gitText("git.review.value.completing-merge"))],
        async execute(writer) {
          await check(writer);
          try {
            await runGit(writer, where, ["commit", "--cleanup=verbatim", "-F", "-"], { stdin: message });
            const head = (await runGit(writer, where, ["log", "-1", "--format=%h %s"])).trim();
            return gitText("git.host.done-commit", { head });
          } catch (error) {
            if (wasNotDispatched(error)) throw error;
            throw uncertainGitResult("Commit outcome is unknown", { key: "git.error.uncertain-commit" }, error);
          }
        } };
    }
    case "branch-create": {
      const name = operation.name.trim();
      try { await runGit(vcs, where, ["check-ref-format", "--branch", name]); } catch { throw gitRefusal("Git rejected the branch name", { key: "git.error.branch-name-invalid", args: { name } }); }
      if (summary.branches.includes(name)) throw gitRefusal("Branch already exists", { key: "git.error.branch-exists", args: { name } });
      // The executor does not open `git branch`: a branch without switching is made by switching to it and back at the same commit, which
      // leaves every file as it was; on a detached HEAD there is no branch to go back to.
      const back = summary.branch;
      if (!operation.checkout && !back) throw gitRefusal("Cannot create a branch without switching from detached HEAD", { key: "git.error.detached-create-only" });
      return { tool: ACTION_TOOL["branch-create"], action_text: gitText(operation.checkout ? "git.host.sum-create-switch" : "git.op.create-branch", { name }),
        boundary_text: gitText(operation.checkout ? "git.review.boundary.branch-create-switch" : "git.review.boundary.branch-create"), check: client => check(client),
        fields: [...where2, field("git.review.field.new-branch", name), summary.head_commit ? field("git.review.field.start", summary.head_commit.slice(0, 12)) : worded("git.review.field.start", gitText("git.review.value.no-commits"))],
        async execute(writer) {
          await check(writer);
          return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, summary, async () => {
            await runGit(writer, where, ["switch", `--create=${name}`], operation.checkout ? {} : { presets: ["no-hooks"] });
            if (!operation.checkout) await runGit(writer, where, ["switch", "--end-of-options", back!], { presets: ["no-hooks"] });
            return gitText(operation.checkout ? "git.host.done-create-switch" : "git.host.done-create", { name });
          }, "git.error.uncertain-branch-create");
        } };
    }
    case "branch-switch": {
      const name = operation.name.trim();
      if (!summary.branches.includes(name)) throw gitRefusal("Branch to switch to does not exist", { key: "git.error.branch-missing", args: { name } });
      if (name === summary.branch) throw gitRefusal("Target branch is already checked out", { key: "git.error.already-on-branch" });
      const uncommitted = summary.staged.length + summary.unstaged;
      return { tool: ACTION_TOOL["branch-switch"], action_text: gitText("git.host.sum-switch", { name }), check: client => check(client),
        fields: [...where2, field("git.review.field.switch-to", name), worded("git.review.field.uncommitted", uncommitted ? gitText("git.review.value.uncommitted", { count: uncommitted }) : gitText("git.review.value.none"))],
        async execute(writer) {
          await check(writer);
          return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, summary, async () => {
            await runGit(writer, where, ["switch", "--end-of-options", name]);
            return gitText("git.host.done-switch", { name });
          }, "git.error.uncertain-branch-switch");
        } };
    }
    case "push": return preparePush(context, workspaceId, summary, operation, where2, check);
    case "pr-create": {
      const support = await pullRequestSupport(context, workspaceId);
      if (support.tool !== "ready") throw gitErrors.invalid("Pull request creation is unavailable", { key: support.reason.text_key, args: support.reason.text_args });
      if (!summary.branch) throw gitRefusal("Pull request requires a checked-out branch", { key: "git.error.pr-detached" });
      if (!summary.upstream || summary.ahead > 0) throw gitRefusal("Pull request branch is not pushed", { key: "git.error.pr-push-first" });
      const base = operation.base.trim(), title = operation.title.trim(), body = operation.body.trim();
      try { await runGit(vcs, where, ["check-ref-format", "--branch", base]); } catch { throw gitRefusal("Invalid pull request base branch", { key: "git.error.pr-base-missing" }); }
      if (base === summary.branch) throw gitRefusal("Pull request base is the current branch", { key: "git.error.pr-base-current" });
      // GitHub takes a pull request title of at most 256 characters: a longer one is refused with that reason, never cut.
      if (!title || [...title].length > 256) throw gitRefusal("Pull request title is empty or too long", { key: "git.error.pr-title" });
      return { tool: ACTION_TOOL["pr-create"], action_text: gitText("git.host.sum-pr", { branch: summary.branch, base }),
        boundary_text: gitText("git.review.boundary.pr-create", { host: support.host ?? "" }), check: client => check(client),
        fields: [...where2, field("git.review.field.base", base), field("git.review.field.title", title), body ? field("git.review.field.description", body) : worded("git.review.field.description", gitText("git.review.value.empty")),
          worded("git.review.field.draft", gitText(operation.draft ? "git.review.value.yes" : "git.review.value.no"))],
        async execute(writer) {
          await check(writer);
          try {
            const out = await runGit(writer, where, ["pr", "create", `--base=${base}`, `--head=${summary.branch!}`, `--title=${title}`, `--body=${body}`, ...(operation.draft ? ["--draft"] : [])], { program: "gh" });
            const url = out.split("\n").map(line => line.trim()).find(line => /^https?:\/\//.test(line));
            return url ? gitText("git.host.done-pr", { url }) : gitText("git.review.detail.pr-created");
          } catch (error) {
            if (wasNotDispatched(error)) throw error;
            throw uncertainGitResult("Pull request creation outcome is unknown", { key: "git.error.uncertain-pr" }, error);
          }
        } };
    }
    case "merge": {
      const branch = operation.branch.trim();
      if (!summary.branch) throw gitRefusal("Cannot merge into detached HEAD", { key: "git.error.merge-detached" });
      if (!summary.branches.includes(branch)) throw gitRefusal("Local merge source does not exist", { key: "git.error.local-branch-missing", args: { branch } });
      if (branch === summary.branch) throw gitRefusal("Cannot merge a branch into itself", { key: "git.error.merge-into-itself" });
      await clean();
      const target = summary.branch;
      return { tool: ACTION_TOOL.merge, action_text: gitText("git.host.sum-merge", { branch, into: target }), boundary_text: gitText("git.review.boundary.merge"), check: client => check(client),
        fields: [...where2, field("git.review.field.merged-branch", branch)],
        async execute(writer) {
          await check(writer);
          return mergeOutcome({ ...context, vcs: writer }, workspaceId, () => runGit(writer, where, ["merge", "--no-edit", "--end-of-options", branch]), gitText("git.host.done-merge", { branch, into: target }), "git.error.uncertain-merge");
        } };
    }
    case "pull": {
      if (!summary.branch || !summary.upstream) throw gitRefusal("Pull requires a branch with an upstream", { key: "git.error.pull-no-upstream" });
      await clean();
      const upstream = summary.upstream;
      return { tool: ACTION_TOOL.pull, action_text: gitText("git.host.sum-pull", { upstream, branch: summary.branch }), boundary_text: gitText("git.review.boundary.pull"), check: client => check(client),
        fields: [...where2, field("git.review.field.upstream", upstream)],
        async execute(writer) {
          await check(writer);
          return mergeOutcome({ ...context, vcs: writer }, workspaceId, () => runGit(writer, where, ["pull", "--no-rebase", "--no-edit"]), gitText("git.host.done-pull", { upstream }), "git.error.uncertain-pull");
        } };
    }
    case "resolve": {
      const file = operation.path, content = operation.content;
      if (!summary.conflicted.includes(file)) throw gitRefusal("File has no unresolved conflict", { key: "git.error.no-conflict" });
      if (hasConflictBlock(content)) throw gitRefusal("Resolution still contains conflict markers", { key: "git.error.resolution-has-markers" });
      const reviewed = await readConflictSnapshot(context, workspaceId, file);
      const index = (await vcs.indexState({ directory: where })).checksum;
      await check();
      const checkResolve = async (client: PluginVcsClient = vcs) => {
        await check(client);
        if ((await readConflictSnapshot({ ...context, vcs: client }, workspaceId, file)).fingerprint !== reviewed.fingerprint) throw gitChanged("Conflict file changed during review", { key: "git.error.conflict-changed-during-review" });
        if ((await client.indexState({ directory: where })).checksum !== index) throw gitChanged("Index changed during conflict review", { key: "git.error.index-changed-during-review" });
      };
      return { tool: ACTION_TOOL.resolve, action_text: gitText("git.op.resolve-file", { path: file }), boundary_text: gitText("git.review.boundary.resolve"), check: client => checkResolve(client),
        fields: [...where2, field("git.review.field.file", file)],
        // Writing a file is a file-changes review: the platform writes only a path the card lists, with the text it showed.
        document: { shape: "file-changes", action_text: gitText("git.review.resolve.action"), boundary_text: gitText("git.review.resolve-boundary"),
          before_label_text: gitText("git.review.conflict-before"), after_label_text: gitText("git.review.resolved-after"),
          fields: [{ label_text: gitText("git.review.repository"), value: root }],
          files: [{ path: file, before_text: reviewed.text, after_text: content, before_mode: reviewed.mode, after_mode: reviewed.mode }] },
        async execute(writer) {
          await resolveConflict(writer, workspaceId, reviewed, content, index, () => checkResolve(writer));
          return gitText("git.host.done-resolve", { file });
        } };
    }
    case "merge-abort": {
      if (!summary.merging) throw gitRefusal("No merge to abort", { key: "git.error.no-merge" });
      return { tool: ACTION_TOOL["merge-abort"], action_text: gitText("git.op.merge-abort"), boundary_text: gitText("git.review.boundary.merge-abort"), check: client => check(client),
        fields: [...where2],
        async execute(writer) {
          await check(writer);
          return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, summary, async () => {
            await runGit(writer, where, ["merge", "--abort"]);
            return gitText("git.review.detail.merge-aborted");
          }, "git.error.uncertain-merge-abort");
        } };
    }
  }
}

/** A push goes through the platform's pinned alias of the reviewed remote, never through a URL or a configuration Git builds itself. */
async function preparePush(context: GitReadContext, workspaceId: string, summary: WorkspaceGitSummary, operation: Extract<GitOperation, { action: "push" }>,
  where2: PluginReviewField[], check: (client?: PluginVcsClient) => Promise<void>): Promise<PreparedGitOperation> {
  const { vcs } = context, where = folder(workspaceId);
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
  return { tool: "git-push", action_text: gitText("git.host.sum-push", { branch, name }),
    boundary_text: gitText(setUpstream ? "git.review.boundary.push-set-upstream" : "git.review.boundary.push", { commit: commit.slice(0, 12) }), check: client => checkPush(client),
    fields: [...where2, worded("git.review.field.remote", gitText("git.review.value.remote", { remote: name, urls: targets.map(target => target.url).join("\n") })),
      worded("git.review.field.commits", sameTarget && summary.upstream ? gitText("git.review.value.commits-ahead", { count: summary.ahead, upstream: summary.upstream }) : gitText("git.review.value.commits-new-branch")),
      ...(sameTarget && summary.behind ? [worded("git.review.field.note", gitText("git.review.value.behind", { count: summary.behind }))] : [])],
    async execute(writer) {
      await checkPush(writer);
      let out;
      // `pinned_push_remote`: the platform builds an alias from this remote's own configuration (S-git-plugin-command-scope 7).
      try { out = await writer.run({ program: "git", directory: where, presets: [{ pinned_push_remote: name }],
        args: ["push", "--no-force", "--no-follow-tags", "--recurse-submodules=no", "--end-of-options", name, `${commit}:refs/heads/${branch}`] }); }
      catch (error) {
        if (wasNotDispatched(error)) throw error;
        throw uncertainGitResult("Push outcome is unknown", { key: "git.error.uncertain-push" }, error);
      }
      if (out.exit_code !== 0) throw uncertainGitResult(`Push exited with status ${out.exit_code} and delivery is unconfirmed`, { key: "git.error.uncertain-push" }, null);
      if (setUpstream) {
        if (await configured(writer, workspaceId, `branch.${branch}.remote`) !== branchRemote || await configured(writer, workspaceId, `branch.${branch}.merge`) !== branchMerge
          || await configured(writer, workspaceId, `remote.${name}.fetch`) !== fetch) return gitText("git.host.push-kept", { name });
        try {
          await runGit(writer, where, ["config", "--local", `branch.${branch}.remote`, name]);
          await runGit(writer, where, ["config", "--local", `branch.${branch}.merge`, `refs/heads/${branch}`]);
        } catch (error) { throw uncertainGitResult("Push succeeded but upstream configuration failed", { key: "git.error.uncertain-push-upstream", args: { name } }, error); }
      }
      return gitText("git.host.done-push", { name, ref: (out.stderr.split("\n").find(line => /->/.test(line)) ?? branch).trim() });
    } };
}

/**
 * The resolved text goes into a scratch index first, which replaces the live index (`publishIndex`, refused while another Git writer holds
 * it), then the reviewed file is written through the platform (`writeReviewedFiles`) and the index's stat data refreshed. Never `git add`
 * of a later path.
 */
async function resolveConflict(writer: PluginVcsWriteClient, workspaceId: string, reviewed: ConflictSnapshot, content: string, expected: string | null, check: () => Promise<void>): Promise<void> {
  const where = folder(workspaceId);
  await check();
  const scratch = await writer.scratch();
  const index = await scratch.index({ directory: where, from: "live", name: "index" });
  const oid = (await runGit(writer, where, ["hash-object", "-w", "--stdin"], { stdin: content, scratch_index: index })).trim();
  const converted = (await runGit(writer, where, ["hash-object", "--stdin", `--path=${reviewed.name}`], { stdin: content })).trim();
  if (converted !== oid) throw gitRefusal("Git conversion would change the reviewed resolution", { key: "git.error.resolution-filtered" });
  // While writing the index Git can recheck other entries whose timestamps match the index's: no filters, no hooks.
  const quiet = { scratch_index: index, presets: ["no-hooks", "no-content-filters"] } as const;
  await runGit(writer, where, ["update-index", "-z", "--index-info"], { ...quiet, stdin: `0 ${"0".repeat(oid.length)}\t${reviewed.name}\0${reviewed.mode} ${oid}\t${reviewed.name}\0` });
  await runGit(writer, where, ["update-index", "-q", "--unmerged", "--ignore-missing", "--ignore-submodules", "--refresh"], quiet);
  await check();
  // The index first: an index another Git writer holds (or one changed since the review) is refused before any file is written. Once the
  // index is replaced the body must follow, so from here on a failure is not proof that nothing changed.
  try {
    await writer.publishIndex({ directory: where, scratch_index: index, expected });
  } catch (error) {
    throw wasUncertainRun(error) ? uncertainResolve(error) : error;
  }
  try { await writer.writeReviewedFiles({ directory: where, files: [{ path: reviewed.name, before_fingerprint: reviewed.fingerprint, after_text: content, after_mode: reviewed.mode }] }); }
  catch (error) { throw uncertainResolve(error); }
  // The file is now newer than the index's record of it: refresh that record (stat data only, the same entries) so the next reviewed Git
  // operation (finishing or abandoning the merge) finds it up to date. The resolution is already complete, so a refusal here (another Git
  // writer took the index meanwhile) only leaves Git to refresh it later; an uncertain replacement is still reported.
  try {
    const refreshed = await (await writer.scratch()).index({ directory: where, from: "live", name: "index" });
    await runGit(writer, where, ["update-index", "-q", "--unmerged", "--ignore-missing", "--ignore-submodules", "--refresh"], { scratch_index: refreshed, presets: ["no-hooks", "no-content-filters"] });
    await writer.publishIndex({ directory: where, scratch_index: refreshed, expected: (await writer.indexState({ directory: where })).checksum });
  } catch (error) {
    if (wasUncertainRun(error)) throw uncertainResolve(error);
  }
}
