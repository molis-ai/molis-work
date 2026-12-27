import { CODING_WAYS, codingErrors, codingWayName, isCodingWay, noticeFields, type CodingWay } from "./words.js";
import { projectDirectories, projectFolders, codingActions, type CodingActionCall, mergedSkills, savedSkills, unlessMissing } from "./route-entry.js";
import type { ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, defineErrorCodes, type WorkExecutorSessionState } from "@molis-ai/molis-work-contracts/platform/actions";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { PluginActionClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, agentRunForOthers, isTerminalAgentPhase, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { codingExecutorActions } from "./executor-actions.js";
import type { CodingActivation } from "./route-activation.js";
import { newsForCaller } from "./notices.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { doneWhenKey, savedConfiguration, type nextConfiguration } from "./run-inputs.js";
import type { CodingSessionRecord } from "./store.js";
import { holdReason } from "./waits.js";
import { projectRuntime, runtimeDirectory, supports } from "./runtime-choice.js";

/** The ways a handed-over work may run, each with the role it is, so whoever hands work over can name the role. */
const MODES = (Object.keys(CODING_WAYS) as CodingWay[]).map(id => ({ id, role_id: CODING_WAYS[id] }));
const DEFAULT_MODE: CodingWay = "execute";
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

function known(mode: string): asserts mode is CodingWay {
  if (!isCodingWay(mode)) throw executorErrors.executor_mode_unknown("Unsupported executor mode", { key: "coding.error.mode-unavailable", args: { mode } });
}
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
/** The way asked for: by its own id or by the role it is, never both; undefined when the caller leaves it to Coding. */
function modeAsked({ mode, role_id }: { mode?: string; role_id?: string }): CodingWay | undefined {
  if (mode !== undefined && role_id !== undefined) throw new ActionError("actions.input_invalid", "Name a mode or a role, not both", { text_key: "common.error.invalid" });
  if (role_id === undefined) { if (mode !== undefined) known(mode); return mode; }
  const found = MODES.find(one => one.role_id === role_id);
  if (!found) throw executorErrors.executor_mode_unknown("Unsupported executor role", { key: "coding.server.role-unavailable" });
  return found.id;
}

/** The folder a session is opened for must be there now, and is never swapped for another. */
async function folderAsked(call: CodingActionCall, workspace_id: string): Promise<void> {
  if (!(await projectFolders(call.api)).some(folder => folder.workspace_id === workspace_id && folder.realpath_verified)) throw executorErrors.executor_unprepared("Executor cannot work in the requested directory", { key: "coding.server.authorize-workspace" });
}

const reading = (call: CodingActionCall, sessionId: string, window: number) =>
  call.routed("coding.read-session", { method: "GET", params: { sessionId }, query: { window: String(window) }, body: {} }) as Promise<SessionRead>;

/** Where the whole conversation stands: a round that ended is not its end while the session waits to go on from it. */
async function standing(a: CodingActivation, { session: { session_id, queued }, runs, recovery_required }: SessionRead): Promise<WorkExecutorSessionState> {
  const phase = runs.at(-1)?.phase;
  if (phase === "awaiting-input" || phase === "awaiting-review" || phase === "paused") return "waiting-person";
  if (recovery_required || phase === "reconcile-required") return "needs-check";
  if (phase && !isTerminalAgentPhase(phase)) return "running";
  const wait = await a.waits.openWaitOf(a.execution.sessions.get(a.projectId, session_id));
  // The read looked at what it waits for before the rounds: one it named that is gone by now is where the next round begins.
  return wait ? holdReason(wait) === undefined ? "waiting" : "waiting-person" : queued ? "waiting" : phase ? "ended" : "idle";
}

/** The session's next-round settings as Coding keeps them, or null when none were chosen. */
const kept = (a: CodingActivation, sessionId: string): Settings | null => savedConfiguration(a.execution.sessions.configuration(sessionId));
/**
 * Settings a round starts with: the session's own, in the mode given; with none, Coding's defaults (execute, the current directory). Nobody
 * chose a model then, so none is named and the person's own default holds; without one the refusal says why.
 */
async function settings(call: CodingActionCall, own: Settings | null, mode?: CodingWay): Promise<Settings> {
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
 * What the page sends with every round it starts besides the settings (`client.ts` startRound): the Skills and MCP material sources. The
 * start reads the session's other choices itself. The Skills are the ones the delegating round hands over, then the session's own choice
 * (`mergedSkills`); whether a `manual` one was named is the Host's to say, from the call.
 */
const roundOf = (a: CodingActivation, sessionId: string, { worktree, ...chosen }: Settings, task: string, delegated: readonly SkillSelection[]) => {
  const sources = a.context.services?.storage?.get(`mcp-sources:${sessionId}`), saved = typeof sources === "string" ? JSON.parse(sources) as unknown : undefined;
  // The worktree the person pointed the session at runs the Assistant's rounds too, as it runs the page's.
  return { ...chosen, ...(worktree ? { worktree_id: worktree.worktree_id } : {}),
    skills: mergedSkills(delegated, savedSkills(a.context, sessionId)), mcp_sources: saved, task };
};

/** The session's own Runtime session: one that has not run yet gets it now, in the folder its next round works in. */
async function runtimeSessionOf(a: CodingActivation, record: CodingSessionRecord, { api, execution, beforeWrite }: CodingActionCall): Promise<string> {
  if (record.runtime_session_id) return record.runtime_session_id;
  const chosen = kept(a, record.session_id)?.workspace_id, folders = await projectFolders(api);
  const folder = folders.find(entry => entry.workspace_id === chosen && entry.realpath_verified) ?? folders.find(entry => entry.realpath_verified);
  if (!folder) throw codingErrors.invalid("No authorized project directory selected", { key: "coding.server.authorize-workspace" });
  const session = await codingActions(a.context, beforeWrite).invoke(agent.createSession, [record.runtime_id, { title: record.title }]);
  await execution.sessions.setRuntimeSession(beforeWrite, a.projectId, record.session_id, session.session_id, new Date().toISOString());
  return session.session_id;
}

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
    return { modes: MODES.map(({ id, role_id }) => ({ id, title: codingWayName(id), role_id })), default_mode: DEFAULT_MODE, workspace_id: workspace?.workspace_id ?? null,
      workspaces: workspaces.map(row => ({ workspace_id: row.workspace_id, path: row.canonical_path,
        name: cutHead(row.display_name || row.canonical_path.split("/").filter(Boolean).at(-1) || row.canonical_path, 200) })),
      mcp: runtime && supports(runtime, "mcp") ? await actions.invoke(agent.listMcp, [runtime.runtime_id]) : [] };
  });
  action(codingExecutorActions["session.open"], async (input, call) => {
    const mode = modeAsked(input), { workspace_id, done_when } = input;
    // Checked before the session exists, so a refusal leaves nothing behind.
    if (workspace_id !== undefined) await folderAsked(call, workspace_id);
    const chosen = mode === undefined && workspace_id === undefined ? null : await settings(call, null, mode);
    const { session } = await call.routed("coding.create-session", { method: "POST", params: {}, query: {}, body: input.title.trim() ? { title: input.title } : {} }) as { session: CodingSessionRecord };
    if (chosen) await keep(call, session.session_id, { ...chosen, ...(workspace_id === undefined ? {} : { workspace_id }) });
    if (done_when !== undefined) { await call.beforeWrite(); call.beforeWrite.assert_current(); a.context.services!.storage!.set(doneWhenKey(session.session_id), done_when); }
    // Its rounds' own session is there from the start, so a step on the board of whoever hands the work over can be given to it.
    return { session_id: session.session_id, runtime_session_id: await runtimeSessionOf(a, session, call) };
  });
  action(codingExecutorActions["session.read"], async (input, call) => {
    const read = await reading(call, input.session_id, input.window ?? READ_WINDOW);
    const latest = read.runs.at(-1), settled = latest?.phase === "awaiting-input" || !read.session.submitting && !read.recovery_required;
    // The page's read looked at what it waits for before the rounds; looked at once more here, it may have come to wait and ended in between. One it named that is gone by now is where the next round begins.
    const for_caller = latest && settled ? await newsForCaller(a.context, latest, () => a.waits.openWaitOf(a.execution.sessions.get(a.projectId, input.session_id)).catch(() => undefined)) : null;
    const begins = read.session.queued && (for_caller?.what === "done" || for_caller?.what === "unfinished");
    return { session_id: read.session.session_id, title: read.session.title, state: await standing(a, read), mode: read.configuration?.intent ?? null, runs: read.runs.map(agentRunForOthers),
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
    // What counts as done was said of the work it was opened for: a round the person opens in their own words is another one, and what goes on from a round goes by the same as it did.
    const done_when = call.beforeWrite.original_input?.written_by === "person" ? undefined : a.context.services!.storage!.get(doneWhenKey(input.session_id));
    const started = await call.routed("coding.start-run", { method: "POST", params: { sessionId: input.session_id }, query: {},
      body: { ...roundOf(a, input.session_id, chosen, input.task, input.skills ?? []), ...noticeFields(input.material_notice_offsets), ...(input.material ? { executor_material: input.material } : {}), ...(input.resume_answer ? { resume_answer: input.resume_answer } : {}), ...(input.caller_tells?.length ? { caller_tells: input.caller_tells } : {}), ...(done_when === undefined ? {} : { done_when }) } }) as { run: { ref: { run_id: string } } };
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
