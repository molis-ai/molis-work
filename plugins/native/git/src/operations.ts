import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { PluginVcsClient, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GitOperation } from "./action-definitions.js";
import { hasConflictBlock } from "./conflict-blocks.js";
import { gitChanged, gitErrors, gitRefusal, gitText } from "./errors.js";
import { convertedStaging, NAMED_FILES, putFiles, readRefusal, REVIEW_TEXT, type GitIndexFile } from "./index-operations.js";
import { parsePorcelainStatus } from "./porcelain.js";
import { type PushAttempt, pushProblem, pushRefusal } from "./push-notices.js";
import { NO_AUTHORSHIP, type Authorship } from "./signing.js";
import { ACTION_TOOL, commitFailure, configured, field, mergeOutcome, readConflictSnapshot, readGitSummary, readWithIndex, resolveConflict, runLocalGitOperation, worded, type OperationEnv, type PreparedGitOperation } from "./standing.js";
import { apartFrom, currentBranch, folder, headCommit, inBatches, optionalGit, reaches, readDiffs, remoteBranch, repoTopLevel, runGit, statusWithoutHelpers, uncertainGitResult, wasNotDispatched, type GitReadContext } from "./vcs.js";

export { indexDocument, inspectGitIndex, prepareGitIndex, type GitIndexFile, type GitIndexIntent, type PreparedGitIndex } from "./index-operations.js";
export { readConflictFile, readGitSummary, readStanding, type GitStanding, type PreparedGitOperation } from "./standing.js";

/**
 * Committing, branching, pushing, merging, pulling, aborting, resolving conflicts, and atomic commit-push (`git-operation`),
 * each prepared against the repository's state and executed only after approval.
 */

/** Checks the operation against the repository as reviewed and returns what the review shows and runs. */
export async function prepareGitOperation(context: GitReadContext, workspaceId: string, revision: string, operation: GitOperation, authorship: Authorship = NO_AUTHORSHIP): Promise<PreparedGitOperation> {
  operation = structuredClone(operation);
  const { vcs } = context;
  const root = await repoTopLevel(vcs, folder(workspaceId)), { summary, index } = await readWithIndex(context, workspaceId);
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
    case "commit": return prepareCommit(env, operation, index);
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

function prepareCommit({ workspaceId, summary, where, check, authorship }: OperationEnv, op: Extract<GitOperation, { action: "commit" }>, index: string): PreparedGitOperation {
  // The message goes to Git as written: only its edges are trimmed, and Git is told not to tidy it (`--cleanup=verbatim`).
  const message = op.message.trim(), dir = folder(workspaceId);
  if (!message) throw gitRefusal("Commit message is empty", { key: "git.error.commit-message-missing" });
  if (!summary.staged.length && !summary.merging) throw gitRefusal("No staged changes to commit", { key: "git.error.nothing-staged" });
  if (summary.conflicted.length) throw gitRefusal("Cannot commit unresolved conflicts", { key: "git.error.commit-with-conflicts" });
  const staged = summary.staged.map(file => `${file.status} ${file.path}`).join("\n");
  const prepared: PreparedGitOperation = {
    tool: ACTION_TOOL.commit, action_text: gitText("git.host.sum-commit", { count: summary.staged.length }), boundary_text: gitText("git.review.boundary.commit"), check,
    fields: [...where, field("git.review.field.message", message), staged ? field("git.review.field.staged", staged) : worded("git.review.field.staged", gitText("git.review.value.completing-merge")), ...authorship.fields],
    async execute(writer) {
      await check(writer);
      try {
        await runGit(writer, dir, ["commit", "--cleanup=verbatim", "-F", "-"], { stdin: message });
      } catch (error) { throw await commitFailure(writer, workspaceId, summary, error, "git.error.commit-refused"); }
      // Read the identity and description together. If another commit has already followed this one, its parent differs.
      const [id, parents, title, body] = await runGit(writer, dir, ["log", "-1", "--format=%H%x00%P%x00%h %s%x00%B"])
        .then(line => line.trimEnd().split("\0"), () => []);
      const matches = id && body === message && (summary.merging ? parents?.split(" ")[0] : parents) === (summary.head_commit ?? "")
        && await currentBranch(writer, workspaceId).catch(() => null) === (summary.branch ? `refs/heads/${summary.branch}` : "detached");
      // Even a commit with the same parent and message can have been replaced. Compare the exact modes, paths and object IDs.
      const parent = !summary.merging && summary.head_commit;
      const known = matches && (!parent || await runGit(writer, dir, ["diff", "--raw", "--no-abbrev", "-z", "--end-of-options", parent, id])
        .then(value => value === index, () => false));
      if (known && parent) prepared.committed = { id, branch: summary.branch };
      return gitText("git.host.done-commit", { head: known && title ? title : message.split("\n", 1)[0]! });
    },
  };
  return prepared;
}

/** Takes back the last commit while it is only here: what it held is staged again, and no file changes. */
async function prepareCommitUndo({ context, workspaceId, summary, where, check }: OperationEnv, op: Extract<GitOperation, { action: "commit-undo" }>): Promise<PreparedGitOperation> {
  const dir = folder(workspaceId);
  if (summary.head_commit !== op.commit) throw gitChanged("Another commit was made since", { key: "git.error.undo.moved" });
  if (summary.merging) throw gitRefusal("A merge is in progress", { key: "git.error.merge-in-progress" });
  if (summary.upstream_gone) throw gitRefusal("Tracking branch is missing", { key: "git.error.upstream-gone" });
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

/** The summary describes the current branch. For a switch or a merge, also hold the branch the person chose to its reviewed commit. */
async function reviewBranch({ context, workspaceId, check }: OperationEnv, name: string) {
  const read = async (vcs: PluginVcsClient) => (await optionalGit(vcs, folder(workspaceId), ["rev-parse", "-q", "--verify", "--end-of-options", `refs/heads/${name}`], 1))?.trim();
  const tip = await read(context.vcs);
  if (!tip) throw gitChanged("Branch disappeared before review", { key: "git.error.changed-since-viewed" });
  return {
    tip,
    commit: field("git.review.field.target-commit", tip.slice(0, 12)),
    async check(client: PluginVcsClient = context.vcs) {
      await check(client);
      if (await read(client) !== tip) throw gitChanged("Reviewed branch moved", { key: "git.error.changed-during-review" });
    },
  };
}

async function prepareBranchSwitch(env: OperationEnv, op: Extract<GitOperation, { action: "branch-switch" }>): Promise<PreparedGitOperation> {
  const { context, workspaceId, summary, where } = env;
  const name = op.name.trim(), dir = folder(workspaceId);
  if (!summary.branches.includes(name)) throw gitRefusal("Branch to switch to does not exist", { key: "git.error.branch-missing", args: { name } });
  if (name === summary.branch) throw gitRefusal("Target branch is already checked out", { key: "git.error.already-on-branch" });
  const uncommitted = summary.staged.length + summary.unstaged, { check, commit } = await reviewBranch(env, name);
  return {
    tool: ACTION_TOOL["branch-switch"], action_text: gitText("git.host.sum-switch", { name }), boundary_text: gitText("git.review.boundary.branch-switch"), check,
    fields: [...where, field("git.review.field.switch-to", name), commit, worded("git.review.field.uncommitted", uncommitted ? gitText("git.review.value.uncommitted", { count: uncommitted }) : gitText("git.review.value.none"))],
    async execute(writer) {
      await check(writer);
      return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, async () => {
        await runGit(writer, dir, ["switch", "--end-of-options", name]);
        return gitText("git.host.done-switch", { name });
      }, "git.error.uncertain-branch-switch", after => after.branch === name ? gitText("git.host.done-switch", { name }) : undefined);
    },
  };
}

async function prepareMerge(env: OperationEnv, op: Extract<GitOperation, { action: "merge" }>): Promise<PreparedGitOperation> {
  const { context, workspaceId, summary, where, clean, authorship } = env;
  const branch = op.branch.trim(), dir = folder(workspaceId);
  if (!summary.branch) throw gitRefusal("Cannot merge into detached HEAD", { key: "git.error.merge-detached" });
  if (!summary.branches.includes(branch)) throw gitRefusal("Local merge source does not exist", { key: "git.error.local-branch-missing", args: { branch } });
  if (branch === summary.branch) throw gitRefusal("Cannot merge a branch into itself", { key: "git.error.merge-into-itself" });
  await clean();
  const target = summary.branch, { check, commit, tip } = await reviewBranch(env, branch);
  return {
    tool: ACTION_TOOL.merge, action_text: gitText("git.host.sum-merge", { branch, into: target }), boundary_text: gitText("git.review.boundary.merge"), check,
    fields: [...where, field("git.review.field.merged-branch", branch), commit, ...authorship.fields],
    async execute(writer) {
      await check(writer);
      // A tag with the same short name takes precedence over the branch in git merge.
      return mergeOutcome({ ...context, vcs: writer }, workspaceId, () => runGit(writer, dir, ["merge", "--no-edit", "--end-of-options", tip]), gitText("git.host.done-merge", { branch, into: target }), "git.error.uncertain-merge", "git.error.merge-refused");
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
  const boundary_text = gitText("git.review.resolve-boundary");
  return {
    tool: ACTION_TOOL.resolve, action_text: gitText("git.op.resolve-file", { path: file }), boundary_text, check: checkResolve,
    fields: [...where, field("git.review.field.file", file)],
    // Writing a file is a file-changes review: the platform writes only a path the card lists, with the text it showed.
    document: {
      shape: "file-changes", action_text: gitText("git.review.resolve.action"), boundary_text,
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
  return files.sort((one, other) => compareCodeUnits(one.path, other.path));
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
