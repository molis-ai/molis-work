import { noticeFields } from "./words.js";
import { projectDirectories, codingActions, type CodingActionCall, mergedSkills, savedSkills, unlessMissing, type CodingBeforeWrite, codingActionControl } from "./route-entry.js";
import type { ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { defineErrorCodes, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { PluginActionClient, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, type AgentRunView, type AgentRunCodeIntelligence } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { codingExecutorActions } from "./executor-actions.js";
import type { CodingActivation } from "./route-activation.js";
import { newsForCaller } from "./notices.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { nextConfiguration } from "./run-inputs.js";
import { projectRuntime, runtimeDirectory, supports } from "./runtime-choice.js";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import type { ReviewNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";

/** The ways a handed-over work may run: Coding's own that need nothing chosen first (collaborating and parallel writers are set up on the page). */
const MODE_WORD = {
  discuss: "coding.intent.discuss",
  plan: "coding.intent.plan",
  edit: "coding.executor.mode-edit",
  execute: "coding.executor.mode-execute",
  review: "coding.intent.review",
} as const;
const CODING_EXECUTOR_MODES = Object.keys(MODE_WORD) as (keyof typeof MODE_WORD)[];
const DEFAULT_MODE = "execute";
/** The rounds a read brings when the caller names no window: as many as the Assistant shows. */
const READ_WINDOW = 6;

const executorErrors = defineErrorCodes("coding", { executor_mode_unknown: "invalid", executor_unprepared: "unavailable" });

type Settings = ReturnType<typeof nextConfiguration>;
/** What `coding.read-session` answers that the protocol's session takes. */
interface SessionRead {
  session: { session_id: string; title: string; runtime_session_id?: string | null; queued_inputs?: import("@molis-ai/molis-work-contracts/services/agent-inputs").AgentQueuedInput[];
    /** What it waits for, and that a round is being started, as the page shows them. */ queued: object | null; submitting?: true };
  runs: AgentRunView[];
  configuration: Settings | null;
  recovery_required?: boolean;
  error?: string;
}

const known = (mode: string) => {
  if (!CODING_EXECUTOR_MODES.some(id => id === mode)) throw executorErrors.executor_mode_unknown("Unsupported executor mode", { key: "coding.error.mode-unavailable", args: { mode } });
};
/**
 * The project's default working directory: where a round the Assistant starts runs (SSC-17). Not the folder a panel shows — looking
 * around there must not move where work runs (batch 12 item 1, BL-023). One read of the directories gives both the default and the list.
 */
const outputOf = (directories: ProjectDirectories) =>
  directories.directories.find(folder => folder.default) ?? null;
const currentWorkspace = async (api: PluginActionClient) => {
  const directories = await unlessMissing(projectDirectories(api), null);
  return directories ? outputOf(directories) : null;
};
/** The session's next-round settings as Coding keeps them, or null when none were chosen. */
const kept = (a: CodingActivation, sessionId: string): Settings | null => {
  const saved = a.execution.sessions.configuration(sessionId);
  return saved === null ? null : nextConfiguration(JSON.parse(saved));
};
/**
 * Settings a round starts with: the session's own, in the mode given; with none, Coding's defaults (execute, the current directory). Nobody
 * chose a model then, so none is named and the person's own default holds; without one the refusal says why.
 */
async function settings(call: CodingActionCall, own: Settings | null, mode?: string): Promise<Settings> {
  if (own) return mode === undefined ? own : { ...own, intent: mode };
  call.execution.models.requireDefault();
  const workspace = await currentWorkspace(call.api);
  if (!workspace) throw executorErrors.executor_unprepared("Executor requires a default project directory", { key: "coding.error.link-folder" });
  return { intent: mode ?? DEFAULT_MODE, provider_id: "", model_id: "", workspace_id: workspace.workspace_id };
}
/** Saved to the session itself, so the page starts its next round the same way. */
const keep = (call: CodingActionCall, sessionId: string, configuration: Settings) =>
  call.routed("coding.update-session", { method: "PATCH", params: { sessionId }, query: {}, body: { configuration } });
/**
 * What the page sends with every round it starts besides the settings (`client.ts` startRound): the Skills and MCP material sources, and writer
 * assignments only for parallel writers. The start reads the session's other choices itself. The Skills are the ones the delegating round
 * hands over, then the session's own choice (`mergedSkills`); whether a `manual` one was named is the Host's to say, from the call.
 */
const roundOf = (a: CodingActivation, sessionId: string, { writer_assignments, worktree, ...chosen }: Settings, task: string, delegated: readonly SkillSelection[]) => {
  const sources = a.context.services?.storage?.get(`mcp-sources:${sessionId}`), saved = typeof sources === "string" ? JSON.parse(sources) as unknown : undefined;
  // The worktree the person pointed the session at runs the Assistant's rounds too, as it runs the page's.
  return { ...chosen, ...(chosen.intent === "parallel" && writer_assignments ? { writer_assignments } : {}), ...(worktree ? { worktree_id: worktree.worktree_id } : {}),
    skills: mergedSkills(delegated, savedSkills(a.context, sessionId)), mcp_sources: saved, task };
};

/**
 * Coding's answers to the work-executor protocol (PG-036). Each role runs a route's own handler, under the role action's fence: a work the
 * Assistant hands over is a Coding session like any other, and the page and the Assistant show and control one conversation.
 */
export function codingExecutor(a: CodingActivation): void {
  const { action } = a.route;
  action(codingExecutorActions.state, async (_input, { api, beforeWrite }) => {
    const actions = codingActions(a.context, beforeWrite);
    const directories = await unlessMissing(projectDirectories(api), null), workspace = directories ? outputOf(directories) : null,
      workspaces = directories?.directories ?? [];
    const { runtime } = projectRuntime(await runtimeDirectory(actions, api));
    return { modes: CODING_EXECUTOR_MODES.map(id => ({ id, title: t.text(MODE_WORD[id]) })), default_mode: DEFAULT_MODE, images: false, workspace_id: workspace?.workspace_id ?? null,
      workspaces: workspaces.map(row => ({ workspace_id: row.workspace_id, path: row.canonical_path,
        name: cutHead(row.display_name || row.canonical_path.split("/").filter(Boolean).at(-1) || row.canonical_path, 200) })),
      mcp: runtime && supports(runtime, "mcp") ? await actions.invoke(agent.listMcp, [runtime.runtime_id]) : [] };
  });
  action(codingExecutorActions["session.open"], async (input, call) => {
    if (input.mode !== undefined) known(input.mode);
    // Checked before the session exists, so a refusal leaves nothing behind.
    const chosen = input.mode === undefined ? null : await settings(call, null, input.mode);
    const { session } = await call.routed("coding.create-session", { method: "POST", params: {}, query: {}, body: input.title.trim() ? { title: input.title } : {} }) as { session: { session_id: string } };
    if (chosen) await keep(call, session.session_id, chosen);
    return { session_id: session.session_id };
  });
  action(codingExecutorActions["session.read"], async (input, call) => {
    const read = await call.routed("coding.read-session", { method: "GET", params: { sessionId: input.session_id }, query: { window: String(input.window ?? READ_WINDOW) }, body: {} }) as SessionRead;
    const latest = read.runs.at(-1), settled = !read.session.submitting && (!read.recovery_required || latest?.phase === "awaiting-input");
    // The page's read looked at what it waits for before the rounds; looked at once more here, it may have come to wait and ended in between. One it named that is gone by now is where the next round begins.
    const for_caller = latest && settled ? await newsForCaller(a.context, latest, () => a.waits.openWaitOf(a.execution.sessions.get(a.projectId, input.session_id)).catch(() => undefined)) : null;
    const begins = read.session.queued && (for_caller?.what === "done" || for_caller?.what === "unfinished");
    return { session_id: read.session.session_id, title: read.session.title, mode: read.configuration?.intent ?? null, runs: read.runs,
      runtime_session_id: read.session.runtime_session_id ?? null,
      ...(read.session.queued_inputs ? { queued_inputs: read.session.queued_inputs } : {}),
      recovery: read.recovery_required ? { message: cutHead(read.error || t.text("coding.server.record-check-in-coding"), 2000) } : null,
      for_caller: begins ? null : for_caller, workspace_id: read.configuration?.workspace_id ?? null };
  });
  action(codingExecutorActions["session.update"], async (input, call) => {
    known(input.mode);
    await keep(call, input.session_id, await settings(call, kept(a, input.session_id), input.mode));
    return { session_id: input.session_id, mode: input.mode };
  });
  action(codingExecutorActions["run.start"], async (input, call) => {
    const own = kept(a, input.session_id), chosen = await settings(call, own);
    const started = await call.routed("coding.start-run", { method: "POST", params: { sessionId: input.session_id }, query: {},
      body: { ...roundOf(a, input.session_id, chosen, input.task, input.skills ?? []), ...noticeFields(input.material_notice_offsets), ...(input.material ? { executor_material: input.material } : {}), ...(input.resume_answer ? { resume_answer: input.resume_answer } : {}), ...(input.caller_tells?.length ? { caller_tells: input.caller_tells } : {}) } }) as { run: { ref: { run_id: string } } };
    // Kept once the round runs, so a refused start leaves the session as it was; settings the person chose meanwhile stay theirs.
    if (!own) {
      await call.beforeWrite();
      if (!kept(a, input.session_id)) await keep(call, input.session_id, chosen);
    }
    return { run_id: started.run.ref.run_id };
  });
  action(codingExecutorActions["run.control"], async ({ session_id, ...body }, call) => {
    const done = await call.routed("coding.control-run", { method: "POST", params: { sessionId: session_id }, query: {}, body }) as { accepted: boolean; receipt?: AgentSteerReceipt };
    // The page's answer carries more (a receipt's wording, the next round); the protocol's is whether it was taken, and a supplement's receipt.
    return { accepted: done.accepted, ...(done.receipt ? { receipt: { input_id: done.receipt.input_id, replayed: done.receipt.replayed, delivered: done.receipt.delivered } } : {}) };
  });
}

// Merged from git-actions.ts
// Git's actions as Coding calls them (git-plugin-contract-design §2(d), batch 109-2): by id and version, with the fields Coding reads. A
// writer's worktree, its integration and the repository read belong to Git; Coding's Manifest depends on Git as optional, so every call
// here first asks whether Git answers in this project, and without it a round writes in the main workspace one step after another.

export const GIT_PLUGIN_ID = "920e5488-c8d1-41dc-a336-5bcfd3581a69";

/**
 * The handle Coding calls a Git action by: its id, version and kind, and `workspace:read`, the one permission Coding holds for it. It is
 * not Git's contract: the Host resolves the registered action from the id and version and runs that action's own schema, audience and
 * permission checks.
 */
const consumed = <O>() => <const S extends ActionSchema>(capability_id: string, operation: "query" | "operation", input_schema: S) =>
  createActionDefinition<InferActionInput<S>, O>(capability_id, operation === "query" ? "query" : "local_write", { title: capability_id, description: `Git action ${capability_id}, called by Coding`,
    kind: operation, audiences: ["plugin"], subject_kinds: ["workspace"], input_schema, permissions: ["workspace:read"] });

// The fields Coding sends, as schemas its call types are read from (`InferActionInput`); Git's own registered schema is the one that is checked.
const str = { type: "string" } as const;
const workspaceInput = { type: "object", properties: { workspace_id: str }, required: ["workspace_id"] } as const;
const summaryInput = { type: "object", properties: { workspace_id: str, kind: { const: "summary" } }, required: ["workspace_id", "kind"] } as const;
const removeWriterInput = { type: "object", properties: { workspace_id: str, worktree_id: str, operation_id: str }, required: ["workspace_id", "worktree_id", "operation_id"] } as const;
const writerInput = { type: "object", properties: { workspace_id: str, operation_id: str }, required: ["workspace_id", "operation_id"] } as const;
const sourceProperties = { session_id: str, run_id: str, subagent_id: str } as const;
/** Which round's result to bring back: a child of a session's round, or (without a child) the worktree the round itself ran in. */
const sourceInput = { type: "object", properties: sourceProperties, required: ["session_id", "run_id"] } as const;
export type WriterIntegrationSource = InferActionInput<typeof sourceInput>;
const integrationInput = { type: "object", properties: { ...sourceProperties, operation_id: str, files: { type: "array", items: { type: "object",
  properties: { path: { type: "array", items: str }, revision: str, resolution: str }, required: ["path", "revision"] } } },
  required: ["session_id", "run_id", "operation_id", "files"] } as const;
const resultsInput = { type: "object", properties: { workspace_id: str } } as const;

export const GIT_ACTIONS = {
  inspect: consumed<GitSummaryRead>()("git.inspect", "query", summaryInput),
  writersList: consumed<WriterDirectory[]>()("git.writers.list", "query", workspaceInput),
  writersRemoved: consumed<string[]>()("git.writers.removed", "query", workspaceInput),
  writersRemove: consumed<{ review_id: string }>()("git.writers.remove", "operation", removeWriterInput),
  writersPrepare: consumed<{ review_id: string; directory: Omit<WriterDirectory, "canonical_path" | "problem"> }>()(
    "git.writers.prepare", "operation", writerInput),
  integrationRead: consumed<unknown>()("git.writers.integration.read", "query", sourceInput),
  integrationPrepare: consumed<{ review_id: string }>()(
    "git.writers.integration.prepare", "operation", integrationInput),
  integrationResults: consumed<readonly WriterIntegrationResult[]>()("git.writers.integration.results", "query", resultsInput),
};

/** Whether Git answers this call now (installed, enabled, running): asked before every call, so a project without Git degrades calmly. */
export function gitAnswers(actions: Pick<PluginActionClient, "availability"> | undefined, action: { readonly capability_id: string }): boolean {
  if (!actions) return false;
  try { return actions.availability({ capability_id: action.capability_id }).available; } catch { return false; }
}

/** The repository summary as Coding reads it; any other answer (not a repository, no access) reads as no repository facts. */
export type GitSummaryRead =
  | { outcome: "summary"; branch: string | null; head_commit: string | null; unstaged: number; staged: readonly unknown[]; conflicted: readonly string[]; merging: boolean }
  | { outcome: "not-a-repository"; message: string }
  | { outcome: "denied" | "unavailable" | "changed" | "unsupported" | "binary" | "too-large" | "conflict" | "missing" | "error"; message: string };

/** A writer's worktree Git made of the output: its branch, the commit it started from, and its real path. */
export interface WriterWorktree {
  worktree_id: string;
  branch: string;
  base_commit: string;
  directory: string;
}
export type WriterFileTarget = "added" | "modified" | "deleted";

/** One directory in the writers' folder; one with a `problem` is shown to the person, never assigned or integrated. */
export interface WriterDirectory {
  worktree_id: string;
  branch: string;
  base_commit: string;
  canonical_path: string;
  problem?: string;
}

/** What became of one integration Coding asked Git for: its review's outcome and each file as the person approved it. */
export interface WriterIntegrationResult {
  operation_id: string;
  review_id: string;
  source: WriterIntegrationSource | null;
  outcome: "pending" | "running" | "succeeded" | "failed" | "denied" | "cancelled" | "unknown";
  files: readonly { path: string; before_text: string | null; after_text: string | null }[];
  failure?: ReviewNotice;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
}

// Merged from environment-prep.ts
type ActionsPort = NonNullable<NonNullable<PluginStartContext["services"]>["actions"]>;
type ControlArg = ReturnType<typeof codingActionControl>;

async function inspectGitSummary(
  actions: ActionsPort,
  workspaceId: string,
  control: ControlArg,
): Promise<{ isGitRepo: boolean; branch: string | null; headCommit: string | null; dirtyCount: number; conflictedCount: number; merging: boolean } | null> {
  // Without Git the folder reads as no repository: the environment is still checked, with no branch and no worktrees.
  const notRepository = { isGitRepo: false, branch: null, headCommit: null, dirtyCount: 0, conflictedCount: 0, merging: false };
  if (!gitAnswers(actions, GIT_ACTIONS.inspect)) return notRepository;
  const git = await actions.invoke(GIT_ACTIONS.inspect, { workspace_id: workspaceId, kind: "summary" }, control);
  if (git.outcome === "summary") {
    return {
      isGitRepo: true,
      branch: git.branch,
      headCommit: git.head_commit,
      dirtyCount: git.unstaged + git.staged.length + git.conflicted.length,
      conflictedCount: git.conflicted.length,
      merging: Boolean(git.merging),
    };
  }
  if (git.outcome !== "not-a-repository") return null;
  return notRepository;
}

export async function inspectCodingEnvironment(
  context: PluginStartContext,
  workspaceId: string,
  canonicalPath: string,
  hasActiveSessionRuns: boolean,
  beforeWrite: CodingBeforeWrite,
): Promise<CodingEnvironmentReadiness | null> {
  const actions = context.services?.actions;
  if (!actions || !workspaceId) return null;
  const control = codingActionControl(beforeWrite);
  const identity = { workspace_id: workspaceId, canonical_path: canonicalPath, checked_at: new Date().toISOString() };
  const unavailable = (): CodingEnvironmentReadiness => ({ ...identity, status: "unavailable" });
  try {
    const [gitInfo, intelligence] = await Promise.all([
      inspectGitSummary(actions, workspaceId, control),
      actions.invoke(workspaceReadActions.readiness, { workspace_id: workspaceId }, control),
    ]);
    if (!gitInfo) return unavailable();

    // A non-repository, a repository with no first commit, or a project without Git cannot have writers' worktrees.
    const listed = gitInfo.isGitRepo && gitInfo.headCommit && gitAnswers(actions, GIT_ACTIONS.writersList)
      ? await actions.invoke(GIT_ACTIONS.writersList, { workspace_id: workspaceId }, control) : [];
    const problemCount = listed.filter(item => Boolean(item.problem)).length;
    const cleanupCount = hasActiveSessionRuns ? 0 : listed.length;
    const worktrees = { active: listed.length, problem_count: problemCount, cleanup_count: cleanupCount };

    const hasAttention = gitInfo.conflictedCount > 0
      || gitInfo.merging
      || intelligence.languages.some(row => row.state === "missing")
      || worktrees.problem_count > 0;

    return {
      ...identity,
      status: hasAttention ? "attention" : "ready",
      branch: gitInfo.branch,
      head_commit: gitInfo.headCommit,
      dirty_count: gitInfo.dirtyCount,
      git_conflicted_count: gitInfo.conflictedCount,
      git_merging: gitInfo.merging,
      is_git_repo: gitInfo.isGitRepo,
      languages: intelligence.languages,
      worktrees,
    };
  } catch {
    return unavailable();
  } finally {
    beforeWrite.signal?.throwIfAborted(); beforeWrite.assert_current();
  }
}

// Merged from environment-state.ts
/** One current inspection, shared by the route and its UI; unread facts are never zero-valued facts. */
interface EnvironmentIdentity {
  readonly workspace_id: string;
  readonly canonical_path?: string;
  readonly checked_at: string;
}

export interface CodingEnvironmentFacts extends EnvironmentIdentity {
  readonly status: "ready" | "attention";
  readonly branch: string | null;
  readonly head_commit: string | null;
  readonly dirty_count: number;
  readonly git_conflicted_count: number;
  readonly git_merging: boolean;
  readonly is_git_repo: boolean;
  readonly languages: AgentRunCodeIntelligence["languages"];
  readonly worktrees: { readonly active: number; readonly problem_count: number; readonly cleanup_count: number };
}

export type CodingEnvironmentReadiness = CodingEnvironmentFacts | (EnvironmentIdentity & { readonly status: "unavailable" });
