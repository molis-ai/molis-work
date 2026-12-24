import { bindActionHandler, requireSynchronous, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { fencedMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { isTerminalAgentPhase, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { executorHandedActions, type ExecutorHandedRunInput, type ExecutorHandedWork, type ExecutorTaker } from "@molis-ai/molis-work-contracts/services/executor-handed";
import { takenState } from "@molis-ai/molis-work-service-agent-host";
import { withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { assistantErrors, assistantFailureWords } from "./assistant-errors.js";
import { executorProviders, WorkExecutor, type ExecutorControl } from "../work-executor.js";
import { handing, handingPlugin } from "./assistant-handed.js";
import { HOSTED_STATE } from "./assistant-hosted.js";

/** What each plugin handed over and where it went: only that plugin may ask how it goes. */
export const EXECUTOR_HANDED_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: `CREATE TABLE IF NOT EXISTS executor_handed (
    handed_by TEXT NOT NULL, project_id TEXT NOT NULL, request_id TEXT NOT NULL, executor TEXT NOT NULL, session_id TEXT NOT NULL, run_id TEXT, handed_at TEXT NOT NULL,
    PRIMARY KEY (handed_by, project_id, request_id)
  );`,
  forgetProject: { id: "executor-handed", label: null, forget: (db, projectId) => { db.prepare("DELETE FROM executor_handed WHERE project_id = ?").run(projectId); } },
};

interface Handed { readonly executor: string; readonly session_id: string; readonly run_id: string | null }
interface Request { readonly by: string; readonly project_id: string; readonly request_id: string }

export interface ExecutorHandedPorts {
  readonly homeDirectory: string;
  /** The person's own client in the project, bound anew for each piece of work (S-51). */
  person(project: LocalHostProjectReference): BoundActionClient;
}

/** Rounds of a conversation that are read back: the one handed over and what the person went on with. */
const READ_ROUNDS = 30;
const NOTHING: ExecutorHandedWork = { state: "gone", doing: null, files: [], session: null };
const DOING = { "file-read": "read", "file-change": "change", command: "command" } as const;

/**
 * A piece of the person's work a plugin hands to one that changes the project's own files (115-9: Git, a check that failed). The Assistant's way of
 * handing work over is used as it is: the executor is found by the protocol's types, called as the person, with its own settings and approvals. The
 * plugin gets no more of it than how it goes.
 */
export class ExecutorHandedWorks {
  /** Being started at this moment, by the request. */
  readonly #starting = new Set<string>();
  constructor(private readonly ports: ExecutorHandedPorts) {}

  async takers(project: LocalHostProjectReference, caller: ActionExecutionContext): Promise<{ takers: ExecutorTaker[] }> {
    handingPlugin(caller);
    const actions = this.ports.person(project), providers = executorProviders(await actions.discover());
    return { takers: await Promise.all(providers.map(async ({ plugin_id, title }): Promise<ExecutorTaker> => {
      try { return { plugin_id, title, workspace_id: (await (await WorkExecutor.bind(actions, plugin_id, controlOf(caller))).state()).workspace_id ?? null, problem: null }; }
      catch (error) { return { plugin_id, title, workspace_id: null, problem: assistantFailureWords(error) }; }
    })) };
  }

  async run(input: ExecutorHandedRunInput, project: LocalHostProjectReference, caller: ActionExecutionContext): Promise<{ session_id: string; run_id: string }> {
    const request: Request = { by: handingPlugin(caller), project_id: project.project_id, request_id: input.request_id }, key = JSON.stringify(request);
    if (this.#starting.has(key)) throw assistantErrors.busy("This piece of work is being started", { key: "common.error.conflict" });
    this.#starting.add(key);
    try {
      const before = this.#find(request);
      if (before?.run_id) return { session_id: before.session_id, run_id: before.run_id };
      const executor = await WorkExecutor.bind(this.ports.person(project), input.plugin_id, controlOf(caller));
      if ((await executor.state()).workspace_id !== input.workspace_id) throw assistantErrors.stale("The executor works in another folder", { key: "workbench.assistant-executor.other-folder", args: { executor: executor.provider.title } });
      await caller.beforeEffect();
      // A start that was refused leaves its empty conversation, which the next try goes on in.
      const session_id = before?.executor === input.plugin_id ? before.session_id : (await executor.open(input.title.trim())).session_id;
      this.#keep(request, { executor: input.plugin_id, session_id, run_id: null });
      const { material } = input;
      const run_id = await executor.start(session_id, { text: input.text }, [], undefined, material && { material_id: "handed-over", title: material.title, ...fencedMaterialText([material]) });
      this.#keep(request, { executor: input.plugin_id, session_id, run_id });
      return { session_id, run_id };
    } finally { this.#starting.delete(key); }
  }

  async read(requestId: string, project: LocalHostProjectReference, caller: ActionExecutionContext): Promise<ExecutorHandedWork> {
    const found = await this.#rounds(requestId, project, caller), latest = found?.rounds.at(-1);
    if (!found || !latest) return NOTHING;
    const { executor, handed, rounds, state } = found;
    return { state: HOSTED_STATE[takenState({ state, runs: rounds })], doing: doingOf(latest), files: filesOf(rounds), session: { kind: executor.provider.session_kind, id: handed.session_id } };
  }

  async stop(requestId: string, project: LocalHostProjectReference, caller: ActionExecutionContext): Promise<{ stopped: true }> {
    const found = await this.#rounds(requestId, project, caller), latest = found?.rounds.at(-1);
    if (found && latest && !isTerminalAgentPhase(latest.phase)) { await caller.beforeEffect(); await found.executor.control(found.handed.session_id, latest.ref.run_id, { kind: "stop" }); }
    return { stopped: true };
  }

  /** The round handed over and those after it, of a request of the asking plugin's own. */
  async #rounds(requestId: string, project: LocalHostProjectReference, caller: ActionExecutionContext) {
    const handed = this.#find({ by: handingPlugin(caller), project_id: project.project_id, request_id: requestId });
    if (!handed?.run_id) return undefined;
    const executor = await WorkExecutor.bind(this.ports.person(project), handed.executor, controlOf(caller));
    const { runs, state } = await executor.read(handed.session_id, READ_ROUNDS), from = runs.findIndex(run => run.ref.run_id === handed.run_id);
    return { executor, handed, state, rounds: from < 0 ? [] : runs.slice(from) };
  }

  #find({ by, project_id, request_id }: Request): Handed | undefined {
    return withHomeDatabase<Handed | undefined>(this.ports.homeDirectory, EXECUTOR_HANDED_HOME_TABLES, ({ writer }) =>
      writer.prepare("SELECT executor, session_id, run_id FROM executor_handed WHERE handed_by = ? AND project_id = ? AND request_id = ?").get(by, project_id, request_id) as unknown as Handed | undefined);
  }
  #keep({ by, project_id, request_id }: Request, { executor, session_id, run_id }: Handed): void {
    withHomeDatabase<void>(this.ports.homeDirectory, EXECUTOR_HANDED_HOME_TABLES, ({ writer }) => {
      writer.prepare("INSERT OR REPLACE INTO executor_handed (handed_by, project_id, request_id, executor, session_id, run_id, handed_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(by, project_id, request_id, executor, session_id, run_id, new Date().toISOString());
    });
  }
}

/** The plugin's running call is asked again at each step of the executor's, so nothing goes on once it was cancelled or its grant withdrawn. */
const controlOf = (caller: ActionExecutionContext): ExecutorControl => ({ beforeEffect: () => caller.beforeEffect(), assert_authority_current: () => {
  caller.signal?.throwIfAborted();
  requireSynchronous(caller.assert_authority_current?.());
}, ...(caller.locale ? { locale: caller.locale } : {}) });

function doingOf({ phase, activity }: Pick<AgentRunView, "phase" | "activity">): ExecutorHandedWork["doing"] {
  const step = phase === "running" ? activity.filter(one => one.state === "started").at(-1) : undefined;
  if (!step) return null;
  const kind = step.activity_kind && step.activity_kind in DOING ? DOING[step.activity_kind as keyof typeof DOING] : "other";
  return { kind, file: kind === "read" || kind === "change" ? step.target || null : null };
}
/** Each file once, as it was last written. */
function filesOf(rounds: readonly Pick<AgentRunView, "turn_changes">[]): ExecutorHandedWork["files"] {
  const files = new Map(rounds.flatMap(round => round.turn_changes ?? []).flatMap(turn => turn.files).map(({ path, digest }) => [path, digest]));
  return [...files].map(([path, digest]) => ({ path, digest }));
}

export function executorHandedRegistration(works: ExecutorHandedWorks, project: (projectId: string) => Promise<LocalHostProjectReference>): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  const here = (caller: ActionExecutionContext) => {
    if (caller.project_id === null) throw assistantErrors.scope("Handed work requires a project", { key: "common.error.project-required" });
    return project(caller.project_id);
  };
  return { definitions: Object.values(executorHandedActions) as ActionDefinition[], handlers: [
    bindActionHandler(executorHandedActions.takers, async (_input, caller) => works.takers(await here(caller), caller), handing),
    bindActionHandler(executorHandedActions.run, async (input, caller) => works.run(input, await here(caller), caller), handing),
    bindActionHandler(executorHandedActions.read, async (input, caller) => works.read(input.request_id, await here(caller), caller), handing),
    bindActionHandler(executorHandedActions.stop, async (input, caller) => works.stop(input.request_id, await here(caller), caller), handing),
  ] };
}
