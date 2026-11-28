import { createHash } from "node:crypto";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginVcsClient, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { PluginFileChangesReviewDocument, PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { parsePorcelainStatus } from "./porcelain.js";
import { headCommit, statusWithoutHelpers } from "./repository.js";
import { field, gitText } from "./review-text.js";
import type { GitFileMode, GitOperation, WorkspaceGitResult, WorkspaceGitSummary } from "./types.js";
import { folder, GitRunError, optionalGit, runGit, type GitReadContext } from "./vcs.js";

/**
 * Committing, branching, pushing and opening a pull request, each as one person-reviewed operation (moved from the Host, batch 109-2).
 *
 * The review shows exactly what will run and where; the operation is prepared against the repository's state (HEAD, branch, upstream and
 * staged content) and refuses to run once that state has moved. Every run goes through the platform's executor: no shell, no prompt, the
 * remote credentials Git and the GitHub CLI already use on this machine, and nothing here stores or reads a secret. Repository hooks and
 * filters run as they would at a terminal, but only in the operation the person approved: reading runs none (the platform's presets).
 */

/** The reviewed write may have happened; the platform keeps it for reconciliation instead of retrying it. */
export function uncertainGitResult(message: string, cause: unknown): Error {
  return Object.assign(new Error(message, { cause }), { code: "EFFECT_RECONCILE_REQUIRED" });
}

/** A refusal before any process started (the platform's own checks): nothing happened, so nothing is uncertain. */
const wasNotDispatched = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("vcs.") && code !== "vcs.uncertain" && code !== "vcs.timeout";
};
const wasUncertainRun = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "vcs.uncertain" || code === "vcs.timeout";
};
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const text = async (vcs: PluginVcsClient, workspaceId: string, args: readonly string[]) => (await runGit(vcs, folder(workspaceId), args)).trimEnd();
const optional = async (vcs: PluginVcsClient, workspaceId: string, args: readonly string[]) => {
  try { return (await runGit(vcs, folder(workspaceId), args)).trim(); } catch (error) { if (error instanceof GitRunError) return null; throw error; }
};
const configured = async (vcs: PluginVcsClient, workspaceId: string, key: string) => (await optionalGit(vcs, folder(workspaceId), ["config", "--get-all", key], 1))?.trimEnd() ?? "";

/** The repository's real top level, as the review shows it ("where"); the platform has already checked it is this folder. */
export const repositoryRoot = (vcs: PluginVcsClient, workspaceId: string) => text(vcs, workspaceId, ["rev-parse", "--show-toplevel"]);

async function effectivePushTargets(vcs: PluginVcsClient, workspaceId: string): Promise<Array<{ name: string; url: string }>> {
  const rows: Array<{ name: string; url: string }> = [];
  for (const name of (await text(vcs, workspaceId, ["remote"])).split("\n").filter(Boolean)) {
    for (const url of (await text(vcs, workspaceId, ["remote", "get-url", "--push", "--all", "--", name])).split("\n").filter(Boolean)) rows.push({ name, url });
  }
  return rows;
}

const CONFLICT_FILE_LIMIT = 1024 * 1024;
interface ConflictSnapshot { name: string; segments: string[]; text: string; fingerprint: string; mode: GitFileMode }

/** A conflicted file as it stands, through the project's folder read: plain UTF-8 text with its fingerprint and mode. */
async function readConflictSnapshot(context: GitReadContext, workspaceId: string, name: string): Promise<ConflictSnapshot> {
  const segments = parseFilePath(name.split("/"));
  const read = await context.files({ workspace_id: workspaceId, path: segments, kind: "text" });
  if (read.outcome === "too-large") throw new Error("文件太大，请在编辑器里解决冲突");
  if (read.outcome === "binary") throw new Error("二进制冲突请在编辑器里处理");
  if (read.outcome !== "text") throw new Error(read.outcome === "unsupported" ? "文件不是完整 UTF-8 文本，请在编辑器里解决冲突" : "冲突的不是普通文件，请在终端处理");
  if (Buffer.byteLength(read.text) > CONFLICT_FILE_LIMIT) throw new Error("文件太大，请在编辑器里解决冲突");
  return { name, segments, text: read.text, fingerprint: read.fingerprint, mode: read.mode ?? "100644" };
}

/** Unreadable conflicts still appear in the summary, so abandoning a merge remains available. They cannot be resolved here. */
async function conflictFingerprint(context: GitReadContext, workspaceId: string, name: string): Promise<string> {
  try { return (await readConflictSnapshot(context, workspaceId, name)).fingerprint; }
  catch (error) { return `unreadable:${name}:${errorText(error)}`; }
}

/** Where committing, branching, pushing or opening a PR starts from, with the fingerprint an operation is held to. */
export async function readGitSummary(context: GitReadContext, workspaceId: string): Promise<WorkspaceGitSummary> {
  const { vcs } = context;
  const porcelain = await statusWithoutHelpers(vcs, workspaceId, ["--porcelain=v1", "-z", "--branch", "--untracked-files=all"]);
  const status = parsePorcelainStatus({ stdout: porcelain });
  const branch = status.head.kind === "detached" ? null : status.head.name;
  // The porcelain branch header names the branch but not its commit; HEAD is read on its own.
  const head = status.head.kind === "unborn" ? null : await headCommit(vcs, workspaceId);
  const branches = (await text(vcs, workspaceId, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])).split("\n").filter(Boolean);
  const remotes = await effectivePushTargets(vcs, workspaceId);
  const merging = (await optional(vcs, workspaceId, ["rev-parse", "-q", "--verify", "--end-of-options", "MERGE_HEAD"])) !== null;
  const staged = status.staged.map(change => ({ path: change.path.join("/"), status: change.code[0] ?? "M" }));
  const index = await text(vcs, workspaceId, ["diff", "--cached", "--raw", "--no-abbrev", "-z"]);
  const conflicts = await Promise.all(status.conflicted.map(async change => {
    const name = change.path.join("/"); return [name, await conflictFingerprint(context, workspaceId, name)];
  }));
  const revision = createHash("sha256").update(JSON.stringify([head, branch, status.upstream ?? null, index, merging, remotes, conflicts])).digest("hex");
  return { outcome: "summary", branch, head_commit: head, upstream: status.upstream?.name ?? null, ahead: status.upstream?.ahead ?? 0, behind: status.upstream?.behind ?? 0,
    branches, remotes, staged, unstaged: status.unstaged.length + status.untracked.length, conflicted: status.conflicted.map(change => change.path.join("/")), merging, revision };
}

/** Whether a PR can be opened from here: GitHub CLI installed and signed in for the remote's host. Reads only. */
export async function readPullRequestSupport(context: GitReadContext, workspaceId: string): Promise<Extract<WorkspaceGitResult, { outcome: "pr-support" }>> {
  const { vcs } = context;
  const summary = await readGitSummary(context, workspaceId);
  const remote = summary.remotes.find(item => item.name === (summary.upstream?.split("/")[0] ?? "origin")) ?? summary.remotes[0];
  if (!remote) return { outcome: "pr-support", tool: "unsupported", host: null, message: "这个仓库还没有远端" };
  const host = /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?([^/:]+)[:/]/.exec(remote.url)?.[1] ?? null;
  if (!host) return { outcome: "pr-support", tool: "unsupported", host: null, message: `远端「${remote.name}」是本机路径（${remote.url}），不在 GitHub 上；目前只支持经 GitHub CLI 建 PR`,
    local_remote: { name: remote.name, url: remote.url } };
  if (!/github/i.test(host)) return { outcome: "pr-support", tool: "unsupported", host, message: `远端在 ${host}，目前只支持经 GitHub CLI 建 PR` };
  const installed = await vcs.available("gh") && await runGit(vcs, folder(workspaceId), ["--version"], { program: "gh" }).then(() => true, () => false);
  if (!installed) return { outcome: "pr-support", tool: "missing", host, message: "这台电脑没有安装 GitHub CLI（gh），装好并登录后即可建 PR" };
  try { await runGit(vcs, folder(workspaceId), ["auth", "status", `--hostname=${host}`], { program: "gh" }); return { outcome: "pr-support", tool: "ready", host, message: `可以经 GitHub CLI 在 ${host} 建 PR` }; }
  catch { return { outcome: "pr-support", tool: "unauthenticated", host, message: `GitHub CLI 还没有登录 ${host}；在终端运行 gh auth login 后即可建 PR` }; }
}

export interface PreparedGitOperation {
  tool: string;
  summary: string;
  fields: PluginReviewField[];
  check(): Promise<void>;
  /** Runs the operation with the approved execution's writing executor and returns what it produced, in plain words. */
  execute(vcs: PluginVcsWriteClient): Promise<string>;
  /** A conflict resolution writes a file: its card lists the file as it is and as it will be (kind `git-index`). */
  document?: PluginFileChangesReviewDocument;
}

const ACTION_TOOL: Record<GitOperation["action"], string> = { commit: "git-commit", "branch-create": "git-branch-create", "branch-switch": "git-branch-switch", push: "git-push", "pr-create": "git-pr-create",
  merge: "git-merge", pull: "git-pull", resolve: "git-resolve", "merge-abort": "git-merge-abort" };
const CONFLICT_MARKER = /^(<{7}|={7}|>{7}|\|{7})(\s|$)/m;

/** A conflicted file as it stands, markers included, with the two sides' names. Reads only. */
export async function readConflictFile(context: GitReadContext, workspaceId: string, file: string): Promise<{ outcome: "conflict-file"; path: string; text: string; conflicts: number; ours: string; theirs: string; revision: string }> {
  const summary = await readGitSummary(context, workspaceId);
  if (!summary.conflicted.includes(file)) throw new Error("这个文件没有未解决的冲突");
  const read = await readConflictSnapshot(context, workspaceId, file);
  if ((await readGitSummary(context, workspaceId)).revision !== summary.revision) throw new Error("冲突文件在读取时变化了，请刷新");
  const merging = await optional(context.vcs, workspaceId, ["rev-parse", "-q", "--verify", "--end-of-options", "MERGE_HEAD"]);
  const theirs = merging ? (await optional(context.vcs, workspaceId, ["name-rev", "--name-only", "--no-undefined", "--end-of-options", merging])) ?? merging.slice(0, 8) : "合并进来的一方";
  return { outcome: "conflict-file", path: file, text: read.text, conflicts: (read.text.match(/^<{7}(\s|$)/gm) ?? []).length, ours: summary.branch ?? "当前", theirs, revision: summary.revision };
}

/** A merge or pull that stopped on conflicts did its part: it says which files wait for the person, not that it failed. */
async function mergeOutcome(context: GitReadContext, workspaceId: string, run: () => Promise<unknown>, done: string, actionLabel: string): Promise<string> {
  try { await run(); return done; }
  catch (error) {
    if (wasNotDispatched(error)) throw error;
    const after = await readGitSummary(context, workspaceId).catch(() => null);
    if (after?.merging && after.conflicted.length) {
      return `有 ${after.conflicted.length} 个文件冲突：${after.conflicted.slice(0, 8).join("、")}${after.conflicted.length > 8 ? " 等" : ""}。在 Git 面板逐个解决并提交，或放弃这次合并。`;
    }
    throw uncertainGitResult(`${actionLabel}结果未确认；请核对仓库状态，不要直接重试：${errorText(error)}`, error);
  }
}

async function runLocalGitOperation(context: GitReadContext, workspaceId: string, summary: WorkspaceGitSummary, run: () => Promise<string>, actionLabel: string): Promise<string> {
  try { return await run(); }
  catch (error) {
    if (wasNotDispatched(error)) throw error;
    const after = await readGitSummary(context, workspaceId).catch(() => null);
    const changed = !after || after.revision !== summary.revision || after.branches.length !== summary.branches.length
      || after.branches.some((name, index) => name !== summary.branches[index]);
    if (wasUncertainRun(error) || changed) throw uncertainGitResult(`${actionLabel}结果未确认；请核对仓库状态，不要直接重试：${errorText(error)}`, error);
    throw error;
  }
}

/** Checks the operation against the repository as reviewed and returns what the review shows and runs. */
export async function prepareGitOperation(context: GitReadContext, workspaceId: string, revision: string, operation: GitOperation): Promise<PreparedGitOperation> {
  operation = structuredClone(operation);
  const { vcs } = context, where = folder(workspaceId);
  const root = await repositoryRoot(vcs, workspaceId), summary = await readGitSummary(context, workspaceId);
  if (summary.revision !== revision) throw new Error("仓库在你查看之后变化了（分支、提交或暂存内容），请刷新后重新操作");
  const check = async (client: PluginVcsClient = vcs) => {
    const now = await readGitSummary({ ...context, vcs: client }, workspaceId);
    if (now.revision !== revision) throw new Error("仓库在审查期间变化了，原操作未执行；请刷新后重新发起");
  };
  const where2 = [field("仓库", root), field("当前分支", summary.branch ?? `（分离的 HEAD ${summary.head_commit?.slice(0, 8) ?? ""}）`)];
  if (summary.conflicted.length && !["commit", "resolve", "merge-abort"].includes(operation.action)) throw new Error("仓库有未解决的冲突，请先处理");
  // Merging needs a clean start: Git refuses when local changes would be overwritten, and a half-merged state is harder to read.
  // Untracked files do not count: Git merges around them, and refuses by itself if one would be overwritten.
  const clean = async () => { if (summary.merging) throw new Error("上一次合并还没完成：先解决冲突并提交，或放弃合并");
    if (summary.staged.length || (await statusWithoutHelpers(vcs, workspaceId, ["--porcelain=v1", "--untracked-files=no"])).trim()) throw new Error("工作区有未提交的改动，先提交或处理后再合并"); };
  switch (operation.action) {
    case "commit": {
      const message = operation.message.replace(/\r\n/g, "\n").trim();
      if (!message) throw new Error("请写提交说明");
      if (message.length > 5_000) throw new Error("提交说明最多 5000 字");
      if (!summary.staged.length && !summary.merging) throw new Error("暂存区是空的，先暂存要提交的文件");
      if (summary.conflicted.length) throw new Error("还有未解决的冲突，不能提交");
      return { tool: ACTION_TOOL.commit, summary: `提交暂存区的 ${summary.staged.length} 个文件`, check: () => check(),
        fields: [...where2, field("提交说明", message), field("暂存的文件", summary.staged.map(file => `${file.status} ${file.path}`).join("\n") || "（完成合并）"),
          field("执行范围", "只提交已暂存的内容，未暂存的改动保持原样；会运行仓库配置的 Git hooks（如有）；不推送远端。")],
        async execute(writer) {
          await check(writer);
          try {
            await runGit(writer, where, ["commit", "-F", "-"], { stdin: message + "\n" });
            const head = (await runGit(writer, where, ["log", "-1", "--format=%h %s"])).trim();
            return `已提交 ${head}`;
          } catch (error) {
            if (wasNotDispatched(error)) throw error;
            throw uncertainGitResult(`提交结果未确认；请核对仓库历史与钩子输出，不要直接重试：${errorText(error)}`, error);
          }
        } };
    }
    case "branch-create": {
      const name = operation.name.trim();
      try { await runGit(vcs, where, ["check-ref-format", "--branch", name]); } catch { throw new Error(`「${name}」不是有效的分支名`); }
      if (summary.branches.includes(name)) throw new Error(`分支「${name}」已经存在`);
      // The executor does not open `git branch`: a branch without switching is made by switching to it and back at the same commit, which
      // leaves every file as it was; on a detached HEAD there is no branch to go back to.
      const back = summary.branch;
      if (!operation.checkout && !back) throw new Error("当前不在任何分支上，只能新建分支并切换过去");
      return { tool: ACTION_TOOL["branch-create"], summary: operation.checkout ? `新建分支「${name}」并切换过去` : `新建分支「${name}」`, check: () => check(),
        fields: [...where2, field("新分支", name), field("起点", summary.head_commit?.slice(0, 12) ?? "（尚无提交）"),
          field("执行范围", operation.checkout ? "从当前提交建分支并切换；未提交的改动随你带到新分支，不会丢失。不推送远端。" : "只建分支，不切换、不推送远端。")],
        async execute(writer) {
          await check(writer);
          return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, summary, async () => {
            await runGit(writer, where, ["switch", `--create=${name}`], operation.checkout ? {} : { presets: ["no-hooks"] });
            if (!operation.checkout) await runGit(writer, where, ["switch", "--end-of-options", back!], { presets: ["no-hooks"] });
            return operation.checkout ? `已新建并切换到「${name}」` : `已新建分支「${name}」`;
          }, "新建分支");
        } };
    }
    case "branch-switch": {
      const name = operation.name.trim();
      if (!summary.branches.includes(name)) throw new Error(`没有分支「${name}」`);
      if (name === summary.branch) throw new Error("已经在这个分支上");
      return { tool: ACTION_TOOL["branch-switch"], summary: `切换到分支「${name}」`, check: () => check(),
        fields: [...where2, field("切换到", name), field("未提交的改动", summary.staged.length + summary.unstaged ? `${summary.staged.length + summary.unstaged} 个文件；Git 会把它们带到新分支，有冲突时会拒绝切换，不会覆盖` : "没有")],
        async execute(writer) {
          await check(writer);
          return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, summary, async () => {
            await runGit(writer, where, ["switch", "--end-of-options", name]);
            return `已切换到「${name}」`;
          }, "切换分支");
        } };
    }
    case "push": return preparePush(context, workspaceId, summary, operation, where2, check);
    case "pr-create": {
      const support = await readPullRequestSupport(context, workspaceId);
      if (support.tool !== "ready") throw new Error(support.message);
      if (!summary.branch) throw new Error("分离的 HEAD 不能建 PR");
      if (!summary.upstream || summary.ahead > 0) throw new Error("先把这个分支推送到远端，再建 PR");
      const base = operation.base.trim(), title = operation.title.trim(), body = operation.body.trim();
      if (!base || !/^[\w./-]+$/.test(base)) throw new Error("请填写 PR 的目标分支");
      if (base === summary.branch) throw new Error("目标分支不能是当前分支");
      if (!title || title.length > 256) throw new Error("请写 PR 标题（最多 256 字）");
      if (body.length > 20_000) throw new Error("PR 描述最多 20000 字");
      return { tool: ACTION_TOOL["pr-create"], summary: `建 PR：${summary.branch} → ${base}`, check: () => check(),
        fields: [...where2, field("目标分支", base), field("标题", title), field("描述", body || "（空）"), field("草稿", operation.draft ? "是" : "否"),
          field("执行范围", `经 GitHub CLI 在 ${support.host} 建 PR，使用它已有的登录；不改动本地仓库。`)],
        async execute(writer) {
          await check(writer);
          try {
            const out = await runGit(writer, where, ["pr", "create", `--base=${base}`, `--head=${summary.branch!}`, `--title=${title}`, `--body=${body}`, ...(operation.draft ? ["--draft"] : [])], { program: "gh" });
            const url = out.split("\n").map(line => line.trim()).find(line => /^https?:\/\//.test(line));
            return url ? `已建 PR：${url}` : "已建 PR";
          } catch (error) {
            if (wasNotDispatched(error)) throw error;
            throw uncertainGitResult(`建 PR 结果未确认；请到远端核对是否已创建，不要直接重试：${errorText(error)}`, error);
          }
        } };
    }
    case "merge": {
      const branch = operation.branch.trim();
      if (!summary.branch) throw new Error("分离的 HEAD 不能合并，先切到一个分支");
      if (!summary.branches.includes(branch)) throw new Error(`没有本地分支「${branch}」`);
      if (branch === summary.branch) throw new Error("不能把分支合并到它自己");
      await clean();
      return { tool: ACTION_TOOL.merge, summary: `把「${branch}」合并到「${summary.branch}」`, check: () => check(),
        fields: [...where2, field("合并进来的分支", branch),
          field("执行范围", "在本地合并，能快进时快进，否则生成合并提交；有冲突时停下，冲突文件留给你在面板里逐个解决。不推送远端。")],
        async execute(writer) { await check(writer); return mergeOutcome({ ...context, vcs: writer }, workspaceId, () => runGit(writer, where, ["merge", "--no-edit", "--end-of-options", branch]), `已把「${branch}」合并到「${summary.branch}」`, "合并"); } };
    }
    case "pull": {
      if (!summary.branch || !summary.upstream) throw new Error("这个分支还没有远端跟踪分支，先推送并设置跟踪");
      await clean();
      return { tool: ACTION_TOOL.pull, summary: `从 ${summary.upstream} 拉取并合并到「${summary.branch}」`, check: () => check(),
        fields: [...where2, field("远端跟踪分支", summary.upstream),
          field("执行范围", "使用这台电脑上已有的 Git 凭据取回远端，再合并（不变基）；有冲突时停下，冲突文件留给你逐个解决。不推送。")],
        async execute(writer) { await check(writer); return mergeOutcome({ ...context, vcs: writer }, workspaceId, () => runGit(writer, where, ["pull", "--no-rebase", "--no-edit"]), `已从 ${summary.upstream} 拉取并合并`, "拉取并合并"); } };
    }
    case "resolve": {
      const file = operation.path.trim(), content = operation.content.replace(/\r\n/g, "\n");
      if (!summary.conflicted.includes(file)) throw new Error("这个文件没有未解决的冲突");
      if (CONFLICT_MARKER.test(content)) throw new Error("内容里还有冲突标记（<<<<<<< / ======= / >>>>>>>），选好内容并删掉标记后再提交");
      if (Buffer.byteLength(content) > CONFLICT_FILE_LIMIT) throw new Error("内容太长，请在编辑器里解决");
      const reviewed = await readConflictSnapshot(context, workspaceId, file);
      const index = (await vcs.indexState({ directory: where })).checksum;
      await check();
      const checkResolve = async (client: PluginVcsClient = vcs) => {
        await check(client);
        if ((await readConflictSnapshot({ ...context, vcs: client }, workspaceId, file)).fingerprint !== reviewed.fingerprint) throw new Error("冲突正文或文件身份在审查期间变化了，原操作未执行");
        if ((await client.indexState({ directory: where })).checksum !== index) throw new Error("暂存区在审查期间变化了，原操作未执行");
      };
      return { tool: ACTION_TOOL.resolve, summary: `解决冲突：${file}`, check: () => checkResolve(),
        fields: [...where2, field("文件", file), field("执行范围", "把这个文件写成上面的内容并暂存，标记冲突已解决；其他文件不动，不提交。")],
        // Writing a file is a file-changes review: the platform writes only a path the card lists, with the text it showed.
        document: { shape: "file-changes", action_text: gitText("git.review.resolve.action"), boundary_text: gitText("git.review.resolve-boundary"),
          before_label_text: gitText("git.review.conflict-before"), after_label_text: gitText("git.review.resolved-after"),
          fields: [{ label_text: gitText("git.review.repository"), value: root }],
          files: [{ path: file, before_text: reviewed.text, after_text: content, before_mode: reviewed.mode, after_mode: reviewed.mode }] },
        async execute(writer) { await resolveConflict(writer, workspaceId, reviewed, content, index, () => checkResolve(writer)); return `已解决并暂存 ${file}`; } };
    }
    case "merge-abort": {
      if (!summary.merging) throw new Error("没有进行中的合并");
      return { tool: ACTION_TOOL["merge-abort"], summary: "放弃这次合并", check: () => check(),
        fields: [...where2, field("执行范围", "回到合并开始前的状态：冲突文件和已暂存的合并结果都撤回；合并前已提交的内容不受影响。")],
        async execute(writer) {
          await check(writer);
          return runLocalGitOperation({ ...context, vcs: writer }, workspaceId, summary, async () => {
            await runGit(writer, where, ["merge", "--abort"]);
            return "已放弃这次合并";
          }, "放弃合并");
        } };
    }
  }
}

/** A push goes through the platform's pinned alias of the reviewed remote, never through a URL or a configuration Git builds itself. */
async function preparePush(context: GitReadContext, workspaceId: string, summary: WorkspaceGitSummary, operation: Extract<GitOperation, { action: "push" }>,
  where2: PluginReviewField[], check: (client?: PluginVcsClient) => Promise<void>): Promise<PreparedGitOperation> {
  const { vcs } = context, where = folder(workspaceId);
  const targets = summary.remotes.filter(item => item.name === operation.remote);
  if (!targets.length) throw new Error(`没有远端「${operation.remote}」`);
  if (!summary.branch) throw new Error("分离的 HEAD 不能推送，先建一个分支");
  if (!summary.head_commit) throw new Error("还没有提交，没有可推送的内容");
  if (summary.upstream && summary.ahead === 0) throw new Error("没有需要推送的提交");
  const name = operation.remote, branch = summary.branch, commit = summary.head_commit;
  const setUpstream = operation.set_upstream || !summary.upstream;
  const fetch = await configured(vcs, workspaceId, `remote.${name}.fetch`);
  const branchRemote = await configured(vcs, workspaceId, `branch.${branch}.remote`), branchMerge = await configured(vcs, workspaceId, `branch.${branch}.merge`);
  const checkPush = async (client: PluginVcsClient = vcs) => {
    await check(client);
    if (await configured(client, workspaceId, `remote.${name}.fetch`) !== fetch) throw new Error("远端跟踪设置在审查期间变化了，原操作未执行");
  };
  return { tool: "git-push", summary: `推送「${branch}」到 ${name}`, check: () => checkPush(),
    fields: [...where2, field("远端", `${name}（${targets.map(target => target.url).join("\n")}）`),
      field("推送的提交", summary.upstream ? `${summary.ahead} 个（远端跟踪分支 ${summary.upstream}）` : "整个分支（远端还没有这个分支）"),
      ...(summary.behind ? [field("注意", `远端比本地多 ${summary.behind} 个提交，Git 会拒绝推送；不会强制推送`)] : []),
      field("执行范围", `推送已审查的提交 ${commit.slice(0, 12)} 到以上全部地址；使用已有 Git 凭据，不强制推送${setUpstream ? "；同时设置远端跟踪分支" : ""}；会运行仓库的 pre-push hook（如有）。`)],
    async execute(writer) {
      await checkPush(writer);
      let out;
      // `pinned_push_remote`: the platform builds an alias from this remote's own configuration (S-git-plugin-command-scope 7).
      try { out = await writer.run({ program: "git", directory: where, presets: [{ pinned_push_remote: name }],
        args: ["push", "--no-force", "--no-follow-tags", "--recurse-submodules=no", "--end-of-options", name, `${commit}:refs/heads/${branch}`] }); }
      catch (error) { throw uncertainGitResult(`推送结果未确认；请核对以上远端，不要直接重试：${errorText(error)}`, error); }
      if (out.exit_code !== 0) throw uncertainGitResult(`推送结果未确认；请核对以上远端，不要直接重试：${new GitRunError(out.exit_code, out.stdout, out.stderr).message}`, null);
      if (setUpstream) {
        if (await configured(writer, workspaceId, `branch.${branch}.remote`) !== branchRemote || await configured(writer, workspaceId, `branch.${branch}.merge`) !== branchMerge
          || await configured(writer, workspaceId, `remote.${name}.fetch`) !== fetch) return `已推送到 ${name}；后来改过的本地跟踪设置已保留，请核对。`;
        try {
          await runGit(writer, where, ["config", "--local", `branch.${branch}.remote`, name]);
          await runGit(writer, where, ["config", "--local", `branch.${branch}.merge`, `refs/heads/${branch}`]);
        } catch (error) { throw uncertainGitResult(`已推送到 ${name}，本地跟踪设置未完成：${errorText(error)}`, error); }
      }
      return `已推送到 ${name}：${(out.stderr.split("\n").find(line => /->/.test(line)) ?? branch).trim()}`;
    } };
}

/**
 * The resolved text goes into a scratch index first, then the reviewed file is written through the platform (`writeReviewedFiles`), the
 * scratch index's stat data is refreshed, and it replaces the live index (`publishIndex`). Never `git add` of a later path.
 */
async function resolveConflict(writer: PluginVcsWriteClient, workspaceId: string, reviewed: ConflictSnapshot, content: string, expected: string | null, check: () => Promise<void>): Promise<void> {
  const where = folder(workspaceId);
  await check();
  const scratch = await writer.scratch();
  const index = await scratch.index({ directory: where, from: "live", name: "index" });
  const oid = (await runGit(writer, where, ["hash-object", "-w", "--stdin"], { stdin: content, scratch_index: index })).trim();
  const converted = (await runGit(writer, where, ["hash-object", "--stdin", `--path=${reviewed.name}`], { stdin: content })).trim();
  if (converted !== oid) throw new Error("Git 内容转换会改变审查正文，本次未写入；请在编辑器里处理");
  // While writing the index Git can recheck other entries whose timestamps match the index's: no filters, no hooks.
  const quiet = { scratch_index: index, presets: ["no-hooks", "no-content-filters"] } as const;
  await runGit(writer, where, ["update-index", "-z", "--index-info"], { ...quiet, stdin: `0 ${"0".repeat(oid.length)}\t${reviewed.name}\0${reviewed.mode} ${oid}\t${reviewed.name}\0` });
  await check();
  let written = false;
  try {
    written = true;
    await writer.writeReviewedFiles({ directory: where, files: [{ path: reviewed.name, before_fingerprint: reviewed.fingerprint, after_text: content, after_mode: reviewed.mode }] });
    await runGit(writer, where, ["update-index", "-q", "--unmerged", "--ignore-missing", "--ignore-submodules", "--refresh"], quiet);
    await writer.publishIndex({ directory: where, scratch_index: index, expected });
  } catch (error) {
    if (written && !wasNotDispatched(error)) throw uncertainGitResult(`冲突正文已开始写入，但完成结果未确认；请核对文件与暂存区：${errorText(error)}`, error);
    throw error;
  }
}
