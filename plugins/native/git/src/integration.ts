import { createHash } from "node:crypto";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginVcsClient, PluginVcsDirectory, PluginVcsSourceRun, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { PluginFileChangesReviewDocument } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { currentBranch } from "./repository.js";
import { gitText } from "./review-text.js";
import type { GitFileMode, WriterIntegrationFile, WriterIntegrationView } from "./types.js";
import { folder, GitRunError, optionalGit, runGit, scratchArgument, type GitReadContext } from "./vcs.js";
import { createGitWorktreePort } from "./worktrees.js";

interface Side { text: string | null; mode: GitFileMode | null; fingerprint?: string | null }
/** The output the result comes back to, and the finished run whose frozen place it comes from (resolved by the platform). */
export interface WriterIntegrationSelection { workspace_id: string; source_run: PluginVcsSourceRun }
const LIMIT = 256 * 1024;
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const same = (a: Side, b: Side) => a.text === b.text && a.mode === b.mode;

async function rawTextAllowed(vcs: PluginVcsClient, directory: PluginVcsDirectory, name: string): Promise<void> {
  // A raw write must neither run filters nor silently change reviewed bytes. Paths go after `--`.
  for (const source of [[], ["--cached"]]) {
    const fields = (await runGit(vcs, directory, ["check-attr", ...source, "-z", "filter", "text", "eol", "working-tree-encoding", "--", name])).split("\0");
    for (let i = 2; i < fields.length; i += 3) if (!["unspecified", "unset"].includes(fields[i]!)) throw new Error("此文件使用 Git 内容转换，尚不能保证整合审查的原文字节");
  }
  const value = (await optionalGit(vcs, directory, ["config", "--get", "core.autocrlf"], 1))?.trim() ?? "false";
  if (!["false", ""].includes(value)) throw new Error("仓库启用了换行转换，尚不能保证整合审查的原文字节");
}
async function treeSide(vcs: PluginVcsClient, directory: PluginVcsDirectory, base: string, name: string): Promise<Side> {
  const records = (await runGit(vcs, directory, ["ls-tree", "-z", "--end-of-options", base, "--", name])).split("\0").filter(Boolean);
  if (!records.length) return { text: null, mode: null };
  const match = /^(100644|100755) blob ([a-f0-9]+)\t/.exec(records[0]!);
  if (records.length !== 1 || !match) throw new Error("基线是符号链接、目录或子模块，尚未接通整合审查");
  const size = Number(await runGit(vcs, directory, ["cat-file", "-s", "--end-of-options", match[2]!]));
  if (!Number.isSafeInteger(size) || size > LIMIT) throw new Error("基线文件超过完整审查上限（256 KiB）");
  const text = await runGit(vcs, directory, ["cat-file", "blob", "--end-of-options", match[2]!]);
  if (text.includes("\0")) throw new Error("二进制文件尚未接通整合审查");
  return { text, mode: match[1] as GitFileMode };
}
/** The output's file through the project's folder read, with the fingerprint the reviewed write is held to. */
async function outputSide(context: GitReadContext, workspaceId: string, segments: string[]): Promise<Side> {
  const file = await context.files({ workspace_id: workspaceId, path: segments, kind: "text" });
  if (file.outcome === "missing") return { text: null, mode: null, fingerprint: null };
  if (file.outcome !== "text" || !file.mode) throw new Error(file.outcome === "too-large" ? "文件超过完整审查上限（256 KiB）"
    : file.outcome === "binary" ? "二进制文件尚未接通整合审查" : "文件不是稳定可读的普通 UTF-8 文本，请核对权限、类型或目录变化");
  return { text: file.text, mode: file.mode, fingerprint: file.fingerprint };
}
/** The child's file through the platform's read of the run's frozen place; a deleted one has no text. */
async function sourceSide(vcs: PluginVcsClient, source: PluginVcsDirectory, segments: string[], deleted: boolean): Promise<Side> {
  if (deleted) return { text: null, mode: null };
  const file = await vcs.readFile({ directory: source, path: segments.join("/") });
  if (Buffer.byteLength(file.text) > LIMIT) throw new Error("文件超过完整审查上限（256 KiB）");
  return { text: file.text, mode: file.mode };
}

/**
 * Three-way merge of plain text. Conflicts come back marked for a person to resolve; nothing is guessed. diff3 style keeps each side of a
 * conflict whole (with the original base between them): the default style trims lines both sides share out of the block, so "keep both"
 * would silently drop a shared closing brace. The three sides are written in this call's scratch area, never in a folder.
 */
async function mergeThreeWay(vcs: PluginVcsClient, workspaceId: string, current: string, base: string, other: string): Promise<{ text: string; clean: boolean; conflicts: number }> {
  const scratch = await vcs.scratch();
  await scratch.write("current", current); await scratch.write("base", base); await scratch.write("other", other);
  try {
    const out = await runGit(vcs, folder(workspaceId), ["merge-file", "-p", "--diff3", "-L", "主工作区", "-L", "原基线", "-L", "子任务",
      scratchArgument(scratch, "current"), scratchArgument(scratch, "base"), scratchArgument(scratch, "other")]);
    return { text: out, clean: true, conflicts: 0 };
  } catch (error) {
    // merge-file exits with the number of conflicts and still prints the marked result.
    if (error instanceof GitRunError && error.exit_code > 0 && error.exit_code < 128 && error.stdout) return { text: error.stdout, clean: false, conflicts: error.exit_code };
    throw error;
  }
}
const CONFLICT_MARKER = /^(<{7}|={7}|>{7}|\|{7})( |$)/m;

/** A live read, not a historical child-run artifact. No write occurs here. */
export async function readWriterIntegration(context: GitReadContext, selection: WriterIntegrationSelection): Promise<WriterIntegrationView> {
  const { vcs } = context, parentId = selection.workspace_id, parent = folder(parentId), source: PluginVcsDirectory = { source_run: selection.source_run };
  const port = createGitWorktreePort(vcs, parentId);
  const tree = await port.ofSource(source);
  const targetPath = (await runGit(vcs, parent, ["rev-parse", "--show-toplevel"])).trimEnd();
  const head = (await runGit(vcs, parent, ["rev-parse", "--verify", "--end-of-options", "HEAD"])).trim(), parentBranch = await currentBranch(vcs, parentId);
  const changes = await port.changes(tree, source);
  if (changes.length > 1000) throw new Error("变更超过当前完整清单上限（1000 个文件），不能截断后整合");
  const files: WriterIntegrationFile[] = [];
  for (const change of changes) {
    const file: WriterIntegrationFile = { path: change.path, target: change.target, selectable: false };
    try {
      const segments = parseFilePath(change.path), name = segments.join("/");
      if (segments.some(s => s.toLowerCase() === ".git")) throw new Error("Git 元数据不能作为成果整合");
      await rawTextAllowed(vcs, parent, name); await rawTextAllowed(vcs, source, name);
      const base = await treeSide(vcs, source, tree.base_commit, name), before = await outputSide(context, parentId, segments), after = await sourceSide(vcs, source, segments, change.target === "deleted");
      file.before_text = before.text; file.after_text = after.text; file.before_mode = before.mode; file.after_mode = after.mode; file.before_fingerprint = before.fingerprint ?? null;
      // The index must also still match the original base; a staged edit is user work.
      const index = await runGit(vcs, parent, ["ls-files", "--stage", "-z", "--", name]);
      const baseEntry = (await runGit(vcs, parent, ["ls-tree", "-z", "--end-of-options", tree.base_commit, "--", name])).replace(/ blob ([a-f0-9]+)\t/, " $1 0\t");
      if (same(before, after)) throw new Error("主工作区已有相同内容，无需再次整合；这不证明旧操作曾经成功");
      // A staged edit is the person's work in progress: never merged into, never overwritten; they settle it first.
      if (index !== baseEntry) throw new Error("主工作区的暂存区里这个文件已有改动，与子任务成果冲突；请先提交或取消暂存后再整合");
      if (!same(before, base)) {
        // Both sides changed this path since the child started. Plain text gets a three-way merge a person can finish; it is never
        // selectable as-is, so the child's version can't silently overwrite the main workspace's change.
        if (before.text !== null && after.text !== null && before.mode === after.mode) {
          const merged = await mergeThreeWay(vcs, parentId, before.text, base.text ?? "", after.text);
          file.conflict = { base_text: base.text, merged_text: merged.text, clean: merged.clean, markers: merged.conflicts };
          file.revision = fingerprint([tree, head, parentBranch, targetPath, segments, base, before, after, index, "three-way"]);
          throw new Error(merged.clean ? "主工作区在子任务开始后也改了这个文件；三方合并没有冲突，确认合并结果后可以整合" : `主工作区在子任务开始后也改了这个文件；三方合并有 ${merged.conflicts} 处冲突，请解决后再整合`);
        }
        throw new Error("主工作区的同一路径已偏离原基线（非文本或文件模式不同），请先处理冲突");
      }
      file.revision = fingerprint([tree, head, parentBranch, targetPath, segments, base, before, after, index]);
      file.selectable = true;
    } catch (error) { file.reason = error instanceof Error ? error.message : "此项暂不可整合"; }
    files.push(file);
  }
  if (head !== (await runGit(vcs, parent, ["rev-parse", "--verify", "--end-of-options", "HEAD"])).trim() || parentBranch !== await currentBranch(vcs, parentId)) throw new Error("读取期间主分支已改变，请刷新成果");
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
  if (!Array.isArray(selection.files) || !selection.files.length || selection.files.length > 1000) throw new Error("请选择要整合的文件");
  const names = selection.files.map(f => parseFilePath(f.path).join("/"));
  if (new Set(names).size !== names.length) throw new Error("不能重复选择同一文件");
  const read = async (client: PluginVcsClient = context.vcs) => {
    const view = await readWriterIntegration({ ...context, vcs: client }, selection);
    const files = selection.files.map((selected, i) => {
      const file = view.files.find(f => f.path.join("/") === names[i]);
      if (selected.resolution !== undefined) {
        // A person's resolution of a conflict: bound to the exact three sides they merged, reviewed as the text to write.
        if (!file?.conflict || !selected.revision || file.revision !== selected.revision) throw new Error("主工作区或子任务成果在合并后又变了，请重新合并");
        if (typeof selected.resolution !== "string" || Buffer.byteLength(selected.resolution) > LIMIT) throw new Error("合并结果超过完整审查上限（256 KiB）");
        if (CONFLICT_MARKER.test(selected.resolution)) throw new Error("合并结果里还有冲突标记，请先解决");
        if (selected.resolution === file.before_text) throw new Error("合并结果与主工作区现在的内容相同，无需整合");
        return { ...file, after_text: selected.resolution, after_mode: file.before_mode ?? file.after_mode };
      }
      if (!file?.selectable || !selected.revision || file.revision !== selected.revision) throw new Error(file?.reason ?? "成果或主工作区已改变，请重新查看并审查");
      return file;
    });
    return { view, files };
  };
  const prepared = await read();
  if (prepared.files.reduce((bytes, file) => bytes + Buffer.byteLength(file.after_text ?? ""), 0) > 2 * 1024 * 1024) throw new Error("所选整合超过完整审查上限（2 MiB），请分批选择");
  const check = async (client?: PluginVcsClient) => { await read(client); };
  return { view: prepared.view, files: prepared.files, document: integrationDocument(prepared.view, prepared.files), check: () => check(), async execute(writer: PluginVcsWriteClient) {
    await check(writer);
    try {
      await writer.writeReviewedFiles({ directory: folder(selection.workspace_id), files: prepared.files.map(file => ({ path: file.path.join("/"),
        before_fingerprint: file.before_fingerprint ?? null, after_text: file.after_text ?? null, after_mode: file.after_text === null ? null : file.after_mode ?? null })) });
      for (const file of prepared.files) {
        const actual = await outputSide({ ...context, vcs: writer }, selection.workspace_id, [...file.path]);
        if (!same(actual, { text: file.after_text ?? null, mode: file.after_text === null ? null : file.after_mode ?? null })) throw new Error("执行后内容与审查不符，可能存在并发修改；请核对现场，不能自动重试");
      }
    } catch (error) {
      // Once writing starts, a failure or a failed readback is not proof that no file changed: the platform keeps that uncertainty.
      throw Object.assign(new Error("整合结果需核对，不会自动重试：" + (error instanceof Error ? error.message : "执行结果不可确认")), { code: "EFFECT_RECONCILE_REQUIRED" });
    }
  } };
}
