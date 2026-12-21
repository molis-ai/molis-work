import { createActionDefinition, defineDirectoryListAction } from "@molis-ai/molis-work-plugin-sdk";
import { PLUGIN_VCS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { ActionAudience, ActionDefinition, ActionSchema, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { object, id, text, integer, path, workspace, reference, nullable, boolean, fileMode } from "@molis-ai/molis-work-contracts/modules/workspace-action-schemas";
import type { GitListItem, GitStateView } from "./projection.js";
import type { GitOperationRecord, GitReviewedResult, PreparedWriterDirectory, WorkspaceGitResult, WorkspaceGitSummary,
  WriterIntegrationResult, WriterIntegrationView } from "./types.js";
import { gitOperationRecord as operationRecord, gitReviewedResult as result, indexReviewIdentity, reviewIdentity, writerDirectory,
  writerIntegrationResult, writerIntegrationView } from "./schemas.js";
import { conflictInput, gitQueryInput, indexInput, integrationPrepareInput, integrationReadInput, integrationResultsInput, named,
  operationInput, operationsInput, reconcileInput, resultsInput, saveResultInput, selectDiffInput, stateInput, writersListInput, writersPrepareInput, writersRemoveInput } from "./action-schema.js";

const ACTION_TEXT = {
  "git.state": ["git.cap.state.title", "git.cap.state.description"],
  "git.select-diff": ["git.cap.select-diff.title", "git.cap.select-diff.description"],
  "git.prepare-index": ["git.cap.prepare-index.title", "git.cap.prepare-index.description"],
  "git.results": ["git.cap.results.title", "git.cap.results.description"],
  "git.summary": ["git.cap.summary.title", "git.cap.summary.description"],
  "git.pr-support": ["git.cap.pr-support.title", "git.cap.pr-support.description"],
  "git.conflict": ["git.cap.conflict.title", "git.cap.conflict.description"],
  "git.operations": ["git.cap.operations.title", "git.cap.operations.description"],
  "git.prepare-operation": ["git.cap.prepare-operation.title", "git.cap.prepare-operation.description"],
  "git.save-result": ["git.cap.save-result.title", "git.cap.save-result.description"],
  "git.inspect": ["git.cap.inspect.title", "git.cap.inspect.description"],
  "git.reconcile-index": ["git.cap.reconcile-index.title", "git.cap.reconcile-index.description"],
  "git.writers.list": ["git.cap.writers-list.title", "git.cap.writers-list.description"],
  "git.writers.removed": ["git.cap.writers-removed.title", "git.cap.writers-removed.description"],
  "git.writers.remove": ["git.cap.writers-remove.title", "git.cap.writers-remove.description"],
  "git.writers.prepare": ["git.cap.writers-prepare.title", "git.cap.writers-prepare.description"],
  "git.writers.integration.read": ["git.cap.integration-read.title", "git.cap.integration-read.description"],
  "git.writers.integration.prepare": ["git.cap.integration-prepare.title", "git.cap.integration-prepare.description"],
  "git.writers.integration.results": ["git.cap.integration-results.title", "git.cap.integration-results.description"],
} as const;

const define = <O>() => <const S extends ActionSchema>(
  capability_id: keyof typeof ACTION_TEXT,
  title: string,
  description: string,
  kind: "query" | "operation",
  permissions: string[],
  input_schema: S,
  output_schema: ActionSchema,
  audiences: ActionAudience[] = ["user", "agent", "workflow", "mcp", "plugin"],
) =>
  createActionDefinition<InferActionInput<S>, O>(
    capability_id,
    kind === "query" ? "query" : "local_write",
    {
      title, owner_only: true,
      title_text: { key: ACTION_TEXT[capability_id][0] },
      description,
      description_text: { key: ACTION_TEXT[capability_id][1] },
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
const readingRepository = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> => ({ ...definition, action: { ...definition.action, owner_only: true,
  permissions: [...new Set([...definition.action.permissions, "workspace:read", PLUGIN_VCS_PERMISSION])] } });
const listItem = object({ kind: { enum: ["staged", "changes", "conflicts"] }, path, orig_path: path, label: text, code: text }, ["kind", "path", "label", "code"]);
const view = object({ phase: { enum: ["waiting", "loading", "ready", "not-a-repository", "unavailable", "error"] }, head: text, upstream: nullable(object({ name: text, ahead: integer, behind: integer })),
  counts: object({ conflicts: integer, staged: integer, changes: integer }), message: text,
  reason: { const: "directory_not_created" }, recovery: text, truncated: boolean, committable: boolean, selected: listItem }, ["phase", "head", "upstream", "counts", "message", "truncated", "committable"]);
const selected = object({ workspace_id: id, path, side: { enum: ["index", "worktree"] }, previous_path: path, changed_mode: fileMode, revision: id, version: integer, reference }, ["workspace_id", "path", "side", "revision", "version", "reference"]);
const diffResult = object({ outcome: { const: "diff" }, path, previous_path: path, side: { enum: ["index", "worktree"] }, before_exists: boolean, after_exists: boolean,
  before: text, after: text, before_mode: nullable(fileMode), after_mode: nullable(fileMode), revision: id }, ["outcome", "path", "side", "before_exists", "after_exists", "before", "after", "before_mode", "after_mode", "revision"]);
const failureResult = object({ outcome: { enum: ["denied", "not-a-repository", "unavailable", "changed", "unsupported", "binary", "too-large", "conflict", "missing", "error"] }, message: text });
const saved = object({ reference, version: integer, result, saved_at: text });
// Source control: where the repository stands, the operations asked for, and one operation to put under a person's review.
const count = { type: "integer", minimum: 0 };
const summary = object({ outcome: { const: "summary" }, branch: nullable(text), head_commit: nullable(text), upstream: nullable(text), ahead: count, behind: count,
  branches: { type: "array", items: text }, remotes: { type: "array", items: object({ name: text, url: text }) },
  staged: { type: "array", items: object({ path: text, status: text }) }, unstaged: count, conflicted: { type: "array", items: text }, merging: boolean, merging_from: text, revision: id },
  ["outcome", "branch", "head_commit", "upstream", "ahead", "behind", "branches", "remotes", "staged", "unstaged", "conflicted", "merging", "revision"]);
const conflictFile = object({ outcome: { const: "conflict-file" }, path: text, text: { type: "string" }, conflicts: count, ours: text, theirs: text, revision: id });
const prSupport = object({ outcome: { const: "pr-support" }, tool: { enum: ["ready", "missing", "unauthenticated", "unsupported"] }, host: nullable(text), message: text,
  local_remote: object({ name: text, url: text }) }, ["outcome", "tool", "host", "message"]);
const observation = object({ revision: id, observed_at: text, files: { type: "array", items: object({ path: text, text: nullable(text), mode: nullable(fileMode) }) },
  matches_before: boolean, matches_after: boolean });
interface Workspace { workspace_id: string; name: string; handle: string }
const historyPage = (items: Record<string, unknown>) => object({ workspace, items: { type: "array", items }, next_cursor: nullable(text) });

export interface GitSelected { workspace_id: string; path: readonly string[]; side: "index" | "worktree"; previous_path?: readonly string[]; changed_mode?: "100644" | "100755"; revision: string; version: number; reference: ArtifactReference }
interface GitSaved { version: number; reference: ArtifactReference; result: GitReviewedResult; saved_at: string }
type ResultRow = { result: GitReviewedResult; saved: GitSaved | null; unavailable?: string };
export interface GitIndexObservation { revision: string; observed_at: string; files: { path: string; text: string | null; mode: "100644" | "100755" | null }[]; matches_before: boolean; matches_after: boolean }
const pluginOnly: ActionAudience[] = ["plugin"];
const gitActionDefinitions = {
  directoryList: readingRepository(defineDirectoryListAction("git.directory.list", read)),
  // Version 2: the view gives the upstream as fields (name, ahead, behind) instead of one sentence (user 2026-10-23 ⑧).
  state: readingRepository(define<Page<GitListItem> & { workspace: Workspace; view: GitStateView; selected: GitSelected | null }>()("git.state", "读取 Git 状态", "Read repository status and the pinned diff selection. Use the default working folder if the named project folder is missing or no longer linked. Leave the index and worktree untouched.", "query", read, stateInput, object({ workspace, view, selected: nullable(selected), items: { type: "array", items: listItem }, next_cursor: nullable(text) }))),
  selectDiff: readingRepository(define<{ result: WorkspaceGitResult; selected?: GitSelected }>()("git.select-diff", "固定 Git 差异", "Save and select a fixed copy of the specified index or worktree diff without changing the repository.", "operation", write, selectDiffInput, { oneOf: [object({ result: diffResult, selected }), object({ result: failureResult })] })),
  prepareIndex: define<{ review_id: string; paths: string[] }>()("git.prepare-index", "准备暂存审阅", "Request one review to stage or unstage the named files, or every change on that side when files is omitted, and return the review ID and the files it covers. Include a file's revision from its inspected diff to refuse it if it has changed. Files that cannot be reviewed as text are left out and named on the card. The index changes only after the person approves.", "operation", write, indexInput, indexReviewIdentity),
  results: define<Page<ResultRow> & { workspace: Workspace }>()("git.results", "读取 Git 暂存和取消暂存结果", "Read settled staging and unstaging review results and their saved archives for the selected or default project folder. Reviews with pending, running or unknown outcomes are excluded.", "query", read, resultsInput, historyPage(object({ result, saved: nullable(saved), unavailable: text }, ["result", "saved"]))),
  summary: readingRepository(define<{ workspace: Workspace; summary: WorkspaceGitSummary | null; draft?: string; message?: string }>()("git.summary", "读取提交与分支状态", "Read branch, upstream, ahead and behind counts and staged files for the selected or default project folder, plus a draft commit message based on staged changes. Leave the repository untouched.", "query", read, named, object({ workspace, summary: nullable(summary), draft: text, message: text }, ["workspace", "summary"]))),
  prSupport: readingRepository(define<WorkspaceGitResult>()("git.pr-support", "检查能否建 PR", "Check whether GitHub CLI is installed and signed in and whether the selected or default project folder has a GitHub remote. Read only.", "query", read, named, { oneOf: [prSupport, failureResult] })),
  conflict: readingRepository(define<WorkspaceGitResult>()("git.conflict", "读取冲突文件", "Read the current contents of one file left in conflict after a merge or pull, including conflict markers, in the selected or default project folder.", "query", read, conflictInput, { oneOf: [conflictFile, failureResult] })),
  operations: define<Page<GitOperationRecord> & { workspace: Workspace }>()("git.operations", "读取 Git 操作记录", "Read staging, commit, branch, push and pull request review results and outputs for the selected or default project folder. Do not count pending or unknown outcomes as successful.", "query", read, operationsInput, historyPage(operationRecord)),
  prepareOperation: define<{ review_id: string }>()("git.prepare-operation", "准备提交、分支、推送或 PR 的审阅", "Prepare a review against the inspected repository state. The operation can run only after the person approves and is refused if the repository changes during review.", "operation", read, operationInput, reviewIdentity),
  saveResult: define<GitSaved>()("git.save-result", "归档 Git 暂存或取消暂存结果", "Archive a settled staging or unstaging review result as a fixed version. Saving it again reuses that version without repeating the Git operation.", "operation", write, saveResultInput, saved),
  // The repository read every caller shares: the person, the built-in Agent, workflows, MCP clients and plugins (was projects.workspace.git.inspect, 109-2).
  inspect: define<WorkspaceGitResult>()("git.inspect", "读取项目仓库状态", "Use the required workspace_id of a linked project folder to read Git status, summary, pull request support, a diff or a conflict file. Report a non-repository without changing the folder.", "query", ["workspace:read"], gitQueryInput, { type: "object" }),
  // What an uncertain staging review left in the index now: the `git-index` kind's reconcile action, offered on the platform's recovery view.
  reconcileIndex: define<GitIndexObservation>()("git.reconcile-index", "核对暂存审查结果", "Read the current index for files in a staging or unstaging review. Report whether it matches the before or after state without running the operation again.", "query", ["workspace:read"], reconcileInput, observation, ["user", "plugin"]),
  // Parallel writers, for a plugin that runs rounds (Coding) only: a writer's worktree and bringing a child's result back (were projects.workspace.writers.*, 109-2).
  writersList: define<PreparedWriterDirectory[]>()("git.writers.list", "列出独立工作树", "List worktrees created by this installation for the default workspace. Include unavailable trees and reasons. Trees with a changed branch or missing source cannot be assigned or integrated. Return an empty list outside a repository.", "query", ["workspace:read"], writersListInput, { type: "array", items: writerDirectory }, pluginOnly),
  writersRemoved: define<string[]>()("git.writers.removed", "读取已移除工作树", "Read successful worktree removal receipts for this installation.", "query", ["storage:private"], writersListInput, { type: "array", items: id }, pluginOnly),
  writersRemove: define<{ review_id: string }>()("git.writers.remove", "审查移除独立工作树", "Request approval to remove this installation's worktree. Reject removal while it is in use. Uncommitted files will be lost and the branch retained.", "operation", ["workspace:read"], writersRemoveInput, object({ review_id: id }), pluginOnly),
  writersPrepare: define<{ review_id: string; directory: Omit<PreparedWriterDirectory, "canonical_path"> }>()("git.writers.prepare", "发起独立工作树的审查", "Request a review to create a separate worktree beside the default workspace and a local branch. Return the review ID and planned branch. Creation requires human approval and unchanged repository state and permissions.", "operation", ["workspace:read"], writersPrepareInput, object({ review_id: id, directory: object({ worktree_id: id, branch: text, base_commit: text }) }), pluginOnly),
  integrationRead: define<WriterIntegrationView>()("git.writers.integration.read", "读取独立工作树里的成果", "Read a finished subtask's changes within the caller's own session or use this round's worktree if unspecified. Compare each file to the default workspace, explain eligibility and provide a three-way merge for text changed on both sides.", "query", ["workspace:read"], integrationReadInput, writerIntegrationView, pluginOnly),
  integrationPrepare: define<{ review_id: string }>()("git.writers.integration.prepare", "发起独立工作树成果整合的审查", "Request a review to integrate selected files from the subtask or current worktree into the default workspace using the inspected revisions. Return the review ID. Write only after human approval and refuse if either side has changed.", "operation", ["workspace:read"], integrationPrepareInput, reviewIdentity, pluginOnly),
  integrationResults: define<readonly WriterIntegrationResult[]>()("git.writers.integration.results", "读取成果整合的结果", "Read current outcomes of this installation's integration reviews, including pending, running, successful, failed, refused and unresolved operations. Pending or unknown outcomes do not establish success.", "query", ["workspace:read"], integrationResultsInput, { type: "array", items: writerIntegrationResult }, pluginOnly),
};

/**
 * Git's actions that run git (or gh) through the platform, besides those `readingRepository` marks: each names `vcs:run`, so its caller holds
 * it itself (总规范 §5.9 统筹口径二十四; 统筹 12-05 security review). Reading a result or an operation record already kept runs nothing.
 */
const RUNS_GIT = ["inspect", "reconcileIndex", "prepareIndex", "prepareOperation", "writersList", "writersPrepare", "writersRemove", "integrationRead", "integrationPrepare", "integrationResults"] as const;
const runsGit = <D extends ActionDefinition>(definition: D) =>
  ({ ...definition, action: { ...definition.action, permissions: [...new Set([...definition.action.permissions, PLUGIN_VCS_PERMISSION])] } });
export const gitActions: typeof gitActionDefinitions = { ...gitActionDefinitions,
  ...Object.fromEntries(RUNS_GIT.map(key => [key, runsGit(gitActionDefinitions[key])])) };
export const GIT_ACTIONS = Object.values(gitActions);
