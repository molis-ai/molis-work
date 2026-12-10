import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { PLUGIN_VCS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { ActionAudience, ActionDefinition, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { object, id, text, integer, path, workspace, reference, nullable, boolean, fileMode } from "@molis-ai/molis-work-contracts/modules/workspace-action-schemas";
import type { GitListItem, GitStateView } from "./projection.js";
import type { GitOperation, GitOperationRecord, GitReviewedResult, PreparedWriterDirectory, WorkspaceGitResult, WorkspaceGitSummary,
  WriterIntegrationResult, WriterIntegrationView } from "./types.js";
import { gitOperation as operation, gitOperationRecord as operationRecord, gitReviewedResult as result, operationId, reviewIdentity, writerDirectory,
  writerIntegrationResult, writerIntegrationView } from "./schemas.js";
const define = <Input, Output>(
  capability_id: string,
  title: string,
  description: string,
  textKeys: readonly [string, string],
  kind: "query" | "operation",
  permissions: string[],
  input_schema: Record<string, unknown>,
  output_schema: Record<string, unknown>,
  audiences: ActionAudience[] = ["user", "agent", "workflow", "mcp", "plugin"],
): ActionDefinition<Input, Output> =>
  createActionDefinition<Input, Output>(
    capability_id,
    kind === "query" ? "query" : "local_write",
    {
      title,
      title_text: { key: textKeys[0] },
      description,
      description_text: { key: textKeys[1] },
      kind,
      audiences,
      permissions,
      subject_kinds: ["workspace", "git"],
      input_schema,
      output_schema,
    },
  );
const read = ["artifact:read", "storage:private"], write = [...read, "artifact:write"];
/**
 * An action that reads the repository says so: its callers hold `workspace:read` (a declaration never grants what the read needs), and
 * `vcs:run`, since the read runs git (or gh) through the platform: a caller holds that itself and never runs a program on Git's holding
 * (总规范 §5.9 统筹口径二十四; 统筹 12-05 security review). The platform refuses a git run in an action that does not name it.
 */
const readingRepository = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> => ({ ...definition, action: { ...definition.action,
  permissions: [...new Set([...definition.action.permissions, "workspace:read", PLUGIN_VCS_PERMISSION])] } });
const listItem = object({ kind: { enum: ["staged", "changes", "conflicts"] }, path, orig_path: path, label: text, code: text }, ["kind", "path", "label", "code"]);
const view = object({ phase: { enum: ["waiting", "loading", "ready", "not-a-repository", "unavailable", "error"] }, head: text, upstream: nullable(object({ name: text, ahead: integer, behind: integer })),
  counts: object({ conflicts: integer, staged: integer, changes: integer }), message: text,
  reason: { const: "directory_not_created" }, recovery: text, truncated: boolean, committable: boolean, selected: listItem }, ["phase", "head", "upstream", "counts", "message", "truncated", "committable"]);
const selected = object({ workspace_id: id, path, side: { enum: ["index", "worktree"] }, previous_path: path, revision: id, reference }, ["workspace_id", "path", "side", "revision", "reference"]);
const diffResult = object({ outcome: { const: "diff" }, path, previous_path: path, side: { enum: ["index", "worktree"] }, before_exists: boolean, after_exists: boolean,
  before: text, after: text, before_mode: nullable(fileMode), after_mode: nullable(fileMode), revision: id }, ["outcome", "path", "side", "before_exists", "after_exists", "before", "after", "before_mode", "after_mode", "revision"]);
const failureResult = object({ outcome: { enum: ["denied", "not-a-repository", "unavailable", "changed", "unsupported", "binary", "too-large", "conflict", "missing", "error"] }, message: text });
const saved = object({ reference, result, saved_at: text });
// Source control: where the repository stands, the operations asked for, and one operation to put under a person's review.
const count = { type: "integer", minimum: 0 }, limited = (max: number) => ({ type: "string", maxLength: max });
const summary = object({ outcome: { const: "summary" }, branch: nullable(text), head_commit: nullable(text), upstream: nullable(text), ahead: count, behind: count,
  branches: { type: "array", items: text }, remotes: { type: "array", items: object({ name: text, url: text }) },
  staged: { type: "array", items: object({ path: text, status: text }) }, unstaged: count, conflicted: { type: "array", items: text }, merging: boolean, revision: id });
const conflictFile = object({ outcome: { const: "conflict-file" }, path: text, text: { type: "string" }, conflicts: count, ours: text, theirs: text, revision: id });
const prSupport = object({ outcome: { const: "pr-support" }, tool: { enum: ["ready", "missing", "unauthenticated", "unsupported"] }, host: nullable(text), message: text,
  local_remote: object({ name: text, url: text }) }, ["outcome", "tool", "host", "message"]);
const observation = object({ revision: id, observed_at: text, files: { type: "array", items: object({ path: text, text: nullable(text), mode: nullable(fileMode) }) },
  matches_before: boolean, matches_after: boolean });
interface Workspace { workspace_id: string; name: string; handle: string }
/** The project folder the page shows (page state); none names the project's output. */
interface Named { workspace_id?: string }
const named = object({ workspace_id: id }, []);
const paging = { workspace_id: id, cursor: nullable(text), page_size: { type: "integer", minimum: 1 } };
const historyPage = (items: Record<string, unknown>) => object({ workspace, items: { type: "array", items }, next_cursor: nullable(text) });

// The inputs of the actions Git took over in 109-2, written as literals so each handler's input type is read from its schema (`InferActionInput`).
const idInput = { type: "string", minLength: 1 } as const;
const operationIdInput = { type: "string", pattern: "^[a-zA-Z0-9-]{8,80}$" } as const;
const pathInput = { type: "array", minItems: 1, maxItems: 64, items: { type: "string", minLength: 1, maxLength: 255 } } as const;
const strict = { type: "object" } as const;
/** A repository read (`WorkspaceGitQuery`): a diff names a file and a side, a conflict one file. */
const gitQueryInput = { type: "object", oneOf: [
  { ...strict, properties: { workspace_id: idInput, kind: { enum: ["status", "summary", "pr-support"] } }, required: ["workspace_id", "kind"] },
  { ...strict, properties: { workspace_id: idInput, kind: { const: "diff" }, path: pathInput, side: { enum: ["index", "worktree"] } }, required: ["workspace_id", "kind", "path", "side"] },
  { ...strict, properties: { workspace_id: idInput, kind: { const: "conflict" }, path: { type: "string", minLength: 1, maxLength: 1000 } }, required: ["workspace_id", "kind", "path"] },
] } as const;
const reconcileInput = { ...strict, properties: { review_id: idInput, operation_id: idInput, workspace_id: idInput }, required: ["review_id", "operation_id", "workspace_id"] } as const;
const writersListInput = { ...strict, properties: { workspace_id: idInput }, required: ["workspace_id"] } as const;
const writersRemoveInput = { ...strict, properties: { workspace_id: idInput, worktree_id: idInput, operation_id: operationIdInput }, required: ["workspace_id", "worktree_id", "operation_id"] } as const;
const writersPrepareInput = { ...strict, properties: { workspace_id: idInput, operation_id: operationIdInput }, required: ["workspace_id", "operation_id"] } as const;
/** Whose result, in which run of which session (`WriterIntegrationSource`); the child only for a parallel-writers round. */
const sourceProperties = { session_id: idInput, run_id: idInput, subagent_id: idInput } as const;
const integrationReadInput = { ...strict, properties: sourceProperties, required: ["session_id", "run_id"] } as const;
/** The files a person chose, each at the revision they saw; `resolution` is their finished three-way merge, at most 256 KiB. */
const integrationChoiceInput = { ...strict, properties: { path: pathInput, revision: idInput, resolution: { type: "string", maxLength: 262_144 } }, required: ["path", "revision"] } as const;
const integrationPrepareInput = { ...strict, properties: { ...sourceProperties, operation_id: operationIdInput, files: { type: "array", items: integrationChoiceInput } },
  required: ["session_id", "run_id", "operation_id", "files"] } as const;
const integrationResultsInput = { ...strict, properties: { workspace_id: idInput }, required: [] } as const;
export interface GitSelected { workspace_id: string; path: readonly string[]; side: "index" | "worktree"; previous_path?: readonly string[]; revision: string; reference: ArtifactReference }
interface GitSaved { reference: ArtifactReference; result: GitReviewedResult; saved_at: string }
type ResultRow = { result: GitReviewedResult; saved: GitSaved | null; unavailable?: string };
export interface GitIndexObservation { revision: string; observed_at: string; files: { path: string; text: string | null; mode: "100644" | "100755" | null }[]; matches_before: boolean; matches_after: boolean }
const pluginOnly: ActionAudience[] = ["plugin"];
const gitActionDefinitions = {
  // Version 2: the view gives the upstream as fields (name, ahead, behind) instead of one sentence (user 2026-10-23 ⑧).
  state: readingRepository(define<Named & PageRequest, Page<GitListItem> & { workspace: Workspace; view: GitStateView; selected: GitSelected | null }>("git.state", "读取 Git 状态", "读取所指项目文件夹（没指定、或它已不在项目里时是默认工作目录）的仓库状态与原固定差异选择，不修改暂存区", ["git.cap.state.title", "git.cap.state.description"], "query", read, object(paging, []), object({ workspace, view, selected: nullable(selected), items: { type: "array", items: listItem }, next_cursor: nullable(text) }))),
  selectDiff: readingRepository(define<{ workspace_id: string; path: readonly string[]; side: "index" | "worktree" }, { result: WorkspaceGitResult; selected?: GitSelected }>("git.select-diff", "固定 Git 差异", "保存当前暂存区或工作树的固定差异并选中它；不修改仓库", ["git.cap.select-diff.title", "git.cap.select-diff.description"], "operation", write, object({ workspace_id: id, path, side: { enum: ["index", "worktree"] } }), { oneOf: [object({ result: diffResult, selected }), object({ result: failureResult })] })),
  prepareIndex: define<{ workspace_id: string; path: readonly string[]; action: "stage" | "unstage"; revision: string; operation_id: string }, { review_id: string }>("git.prepare-index", "准备暂存审阅", "按已查看的修订生成暂存/取消暂存审阅；返回审阅身份，实际写入仍需用户审批", ["git.cap.prepare-index.title", "git.cap.prepare-index.description"], "operation", write, object({ workspace_id: id, path, action: { enum: ["stage", "unstage"] }, revision: id, operation_id: id }), reviewIdentity),
  results: define<Named & PageRequest & { review_id?: string }, Page<ResultRow> & { workspace: Workspace }>("git.results", "读取 Git 操作结果", "读取所指项目文件夹（没指定时是默认工作目录）已确定的原始审阅结果与固定归档，不把等待或未知执行当作成功", ["git.cap.results.title", "git.cap.results.description"], "query", read, object({ ...paging, review_id: id }, []), historyPage(object({ result, saved: nullable(saved), unavailable: text }, ["result", "saved"]))),
  summary: readingRepository(define<Named, { workspace: Workspace; summary: WorkspaceGitSummary | null; draft?: string; message?: string }>("git.summary", "读取提交与分支状态", "读取所指项目文件夹（没指定时是默认工作目录）的当前分支、远端跟踪、领先落后与暂存文件，并按暂存内容给出提交说明草稿；不修改仓库", ["git.cap.summary.title", "git.cap.summary.description"], "query", read, named, object({ workspace, summary: nullable(summary), draft: text, message: text }, ["workspace", "summary"]))),
  prSupport: readingRepository(define<Named, WorkspaceGitResult>("git.pr-support", "检查能否建 PR", "检查 GitHub CLI、登录状态与所指项目文件夹（没指定时是默认工作目录）的远端是否在 GitHub；不修改仓库", ["git.cap.pr-support.title", "git.cap.pr-support.description"], "query", read, named, { oneOf: [prSupport, failureResult] })),
  conflict: readingRepository(define<Named & { path: string }, WorkspaceGitResult>("git.conflict", "读取冲突文件", "读取所指项目文件夹（没指定时是默认工作目录）里一个合并或拉取后未解决冲突的文件当前内容（含冲突标记）；不修改仓库", ["git.cap.conflict.title", "git.cap.conflict.description"], "query", read, object({ path: limited(1000), workspace_id: id }, ["path"]), { oneOf: [conflictFile, failureResult] })),
  operations: define<Named & PageRequest & { operation_id?: string }, Page<GitOperationRecord> & { workspace: Workspace }>("git.operations", "读取 Git 操作记录", "读取所指项目文件夹（没指定时是默认工作目录）提交、分支、推送与 PR 操作的审查结果和产出；不把等待或未知当作成功", ["git.cap.operations.title", "git.cap.operations.description"], "query", read, object({ ...paging, operation_id: id }, []), historyPage(operationRecord)),
  prepareOperation: define<{ workspace_id: string; revision: string; operation_id: string; operation: GitOperation }, { review_id: string }>("git.prepare-operation", "准备提交、分支、推送或 PR 的审阅", "按已查看的仓库状态生成操作审阅；只有用户批准后才执行，审阅期间仓库变化会拒绝执行", ["git.cap.prepare-operation.title", "git.cap.prepare-operation.description"], "operation", read, object({ workspace_id: id, revision: id, operation_id: operationId, operation }), reviewIdentity),
  saveResult: define<{ workspace_id: string; review_id: string }, GitSaved>("git.save-result", "归档 Git 操作结果", "保存已确定的原始审阅结果，重复调用复用固定版本；不重新执行原操作", ["git.cap.save-result.title", "git.cap.save-result.description"], "operation", write, object({ workspace_id: id, review_id: id }), saved),
  // The repository read every caller shares: the person, the built-in Agent, workflows, MCP clients and plugins (was projects.workspace.git.inspect, 109-2).
  inspect: define<InferActionInput<typeof gitQueryInput>, WorkspaceGitResult>("git.inspect", "读取项目仓库状态", "读取当前项目一个已关联文件夹的 Git 状态、摘要、差异或冲突文件；只读，不改变仓库；不是仓库的文件夹平静地答「不是仓库」", ["git.cap.inspect.title", "git.cap.inspect.description"], "query", ["workspace:read"], gitQueryInput, { type: "object" }),
  // What an uncertain staging review left in the index now: the `git-index` kind's reconcile action, offered on the platform's recovery view.
  reconcileIndex: define<InferActionInput<typeof reconcileInput>, GitIndexObservation>("git.reconcile-index", "核对暂存审查结果", "按一次暂存或取消暂存审查列出的文件，读取暂存区现在的内容，说明与审查前或审查后的哪一边一致；只读", ["git.cap.reconcile-index.title", "git.cap.reconcile-index.description"], "query", ["workspace:read"], reconcileInput, observation, ["user", "plugin"]),
  // Parallel writers, for a plugin that runs rounds (Coding) only: a writer's worktree and bringing a child's result back (were projects.workspace.writers.*, 109-2).
  writersList: define<InferActionInput<typeof writersListInput>, PreparedWriterDirectory[]>("git.writers.list", "列出独立工作树", "列出默认工作目录下本插件创建的独立工作树；分支被手动切换或来源缺失的目录也列出并写明原因，但不能分配或整合；不是仓库的文件夹答空列表", ["git.cap.writers-list.title", "git.cap.writers-list.description"], "query", ["workspace:read"], writersListInput, { type: "array", items: writerDirectory }, pluginOnly),
  writersRemoved: define<{ workspace_id: string }, string[]>("git.writers.removed", "读取已移除工作树", "读取调用方已成功移除的工作树回执", ["git.cap.writers-removed.title", "git.cap.writers-removed.description"], "query", ["workspace:read"], { ...strict, properties: { workspace_id: idInput }, required: ["workspace_id"] }, { type: "array", items: id }, pluginOnly),
  writersRemove: define<InferActionInput<typeof writersRemoveInput>, { review_id: string }>("git.writers.remove", "审查移除独立工作树", "审查并确认移除本安装的独立工作树，未提交内容将丢失；运行中拒绝，分支保留", ["git.cap.writers-remove.title", "git.cap.writers-remove.description"], "operation", ["workspace:read"], writersRemoveInput, object({ review_id: id }), pluginOnly),
  writersPrepare: define<InferActionInput<typeof writersPrepareInput>, { review_id: string; directory: Omit<PreparedWriterDirectory, "canonical_path"> }>("git.writers.prepare", "发起独立工作树的审查", "为在默认工作目录旁创建一个独立工作树和本地分支发起审查，供本项目的轮次在其中写入；只返回审查身份和将创建的分支，用户批准后才创建，期间仓库或授权变化会被拒绝", ["git.cap.writers-prepare.title", "git.cap.writers-prepare.description"], "operation", ["workspace:read"], writersPrepareInput, object({ review_id: id, directory: object({ worktree_id: id, branch: text, base_commit: text }) }), pluginOnly),
  integrationRead: define<InferActionInput<typeof integrationReadInput>, WriterIntegrationView>("git.writers.integration.read", "读取独立工作树里的成果", "读取调用方自己的会话里一个已结束子任务（不点名子任务时，是这一轮跑在其中的独立工作树）相对默认工作目录的逐文件变更，每个文件能否整合、为什么；两边都改过的文本给出三方合并", ["git.cap.integration-read.title", "git.cap.integration-read.description"], "query", ["workspace:read"], integrationReadInput, writerIntegrationView, pluginOnly),
  integrationPrepare: define<InferActionInput<typeof integrationPrepareInput>, { review_id: string }>("git.writers.integration.prepare", "发起独立工作树成果整合的审查", "按调用方看到的逐文件修订，为把所选文件从子任务（或这一轮跑在其中）的独立工作树整合回默认工作目录发起审查；只返回审查身份，用户批准后才写入，期间任何一边变化都会被拒绝", ["git.cap.integration-prepare.title", "git.cap.integration-prepare.description"], "operation", ["workspace:read"], integrationPrepareInput, reviewIdentity, pluginOnly),
  integrationResults: define<InferActionInput<typeof integrationResultsInput>, readonly WriterIntegrationResult[]>("git.writers.integration.results", "读取成果整合的结果", "读取调用方发起的各次成果整合审查现在的结果：等待、执行中、成功、失败、拒绝或需核对；不把等待或未知当作成功", ["git.cap.integration-results.title", "git.cap.integration-results.description"], "query", ["workspace:read"], integrationResultsInput, { type: "array", items: writerIntegrationResult }, pluginOnly),
};

/**
 * Git's actions that run git (or gh) through the platform, besides those `readingRepository` marks: each names `vcs:run`, so its caller holds
 * it itself (总规范 §5.9 统筹口径二十四; 统筹 12-05 security review). Reading a result or an operation record already kept runs nothing.
 */
const RUNS_GIT = ["inspect", "reconcileIndex", "prepareIndex", "prepareOperation", "writersList", "writersPrepare", "writersRemove", "writersRemoved", "integrationRead", "integrationPrepare", "integrationResults"] as const;
const runsGit = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> =>
  ({ ...definition, action: { ...definition.action, permissions: [...new Set([...definition.action.permissions, PLUGIN_VCS_PERMISSION])] } });
export const gitActions: typeof gitActionDefinitions = { ...gitActionDefinitions,
  ...Object.fromEntries(RUNS_GIT.map(key => [key, runsGit(gitActionDefinitions[key] as ActionDefinition<unknown, unknown>)])) as Pick<typeof gitActionDefinitions, typeof RUNS_GIT[number]> };
export const GIT_ACTIONS = Object.values(gitActions);
