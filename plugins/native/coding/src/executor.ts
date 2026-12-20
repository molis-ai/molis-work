import { noticeFields } from "./model-data.js";
import { projectDirectories } from "./project-folders.js";
import type { ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { PluginActionClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, type AgentMcpToolRef, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { codingExecutorActions } from "./executor-actions.js";
import type { CodingActivation } from "./route-activation.js";
import { codingActions, type CodingActionCall } from "./route-entry.js";
import { mergedSkills, savedSkills, unlessMissing } from "./route-selections.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { nextConfiguration } from "./run-inputs.js";
import { projectRuntime, runtimeDirectory, supports } from "./runtime-choice.js";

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
  session: { session_id: string; title: string; runtime_session_id?: string | null; queued_inputs?: import("@molis-ai/molis-work-contracts/services/agent-inputs").AgentQueuedInput[] };
  runs: AgentRunView[];
  configuration: Settings | null;
  mcp_tools?: AgentMcpToolRef[];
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
/** Settings a round starts with: the session's own, in the mode given; with none, Coding's defaults (execute, the first model, the current directory). */
async function settings(call: CodingActionCall, own: Settings | null, mode?: string): Promise<Settings> {
  if (own) return mode === undefined ? own : { ...own, intent: mode };
  const model = call.execution.models.list()[0], workspace = await currentWorkspace(call.api);
  if (!model) throw new ActionError("actions.model_required", "No model available to the executor", { text_key: "common.error.model-required" });
  if (!workspace) throw executorErrors.executor_unprepared("Executor requires a default project directory", { key: "coding.error.link-folder" });
  return { intent: mode ?? DEFAULT_MODE, provider_id: model.provider_id, model_id: model.model_id, workspace_id: workspace.workspace_id };
}
/** Saved to the session itself, so the page starts its next round the same way. */
const keep = (call: CodingActionCall, sessionId: string, configuration: Settings) =>
  call.routed("coding.update-session", { method: "PATCH", params: { sessionId }, query: {}, body: { configuration } });
/**
 * What the page sends with every round it starts besides the settings (`client.ts` startRound): the Skills and MCP choices, and writer
 * assignments only for parallel writers. The start reads the session's other choices itself. The Skills are the ones the delegating round
 * hands over, then the session's own choice (`mergedSkills`); whether a `manual` one was named is the Host's to say, from the call.
 */
const roundOf = (a: CodingActivation, sessionId: string, { writer_assignments, worktree, ...chosen }: Settings, task: string, delegated: readonly SkillSelection[]) => {
  const saved = (key: string) => {
    const value = a.context.services?.storage?.get(`${key}:${sessionId}`);
    return typeof value === "string" ? JSON.parse(value) as unknown : undefined;
  };
  // The worktree the person pointed the session at runs the Assistant's rounds too, as it runs the page's.
  return { ...chosen, ...(chosen.intent === "parallel" && writer_assignments ? { writer_assignments } : {}), ...(worktree ? { worktree_id: worktree.worktree_id } : {}),
    skills: mergedSkills(delegated, savedSkills(a.context, sessionId)), mcp_tools: saved("mcp"), mcp_sources: saved("mcp-sources"), task };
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
    return { session_id: read.session.session_id, title: read.session.title, mode: read.configuration?.intent ?? null, runs: read.runs,
      runtime_session_id: read.session.runtime_session_id ?? null,
      ...(read.session.queued_inputs ? { queued_inputs: read.session.queued_inputs } : {}),
      recovery: read.recovery_required ? { message: cutHead(read.error || t.text("coding.server.record-check-in-coding"), 2000) } : null,
      workspace_id: read.configuration?.workspace_id ?? null, mcp_tools: read.mcp_tools ?? [] };
  });
  action(codingExecutorActions["session.update"], async (input, call) => {
    known(input.mode);
    await keep(call, input.session_id, await settings(call, kept(a, input.session_id), input.mode));
    return { session_id: input.session_id, mode: input.mode };
  });
  action(codingExecutorActions["run.start"], async (input, call) => {
    const own = kept(a, input.session_id), chosen = await settings(call, own);
    const started = await call.routed("coding.start-run", { method: "POST", params: { sessionId: input.session_id }, query: {},
      body: { ...roundOf(a, input.session_id, chosen, input.task, input.skills ?? []), ...noticeFields(input.material_notice_offsets), ...(input.material ? { executor_material: input.material } : {}), ...(input.resume_answer ? { resume_answer: input.resume_answer } : {}) } }) as { run: { ref: { run_id: string } } };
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
