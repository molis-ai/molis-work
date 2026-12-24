import { ActionError, bindActionHandler, requireSynchronous, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type BoundActionClient, type WorkExecutorSession } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { fencedMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { isTerminalAgentPhase, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { executorHandedActions, type ExecutorHandedRunInput, type ExecutorHandedWork, type ExecutorTaker } from "@molis-ai/molis-work-contracts/services/executor-handed";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { assistantErrors, assistantFailureWords } from "./assistant-errors.js";
import { executorProviders, WorkExecutor, type ExecutorControl } from "./assistant-executor.js";
import { handing, handingPlugin } from "./assistant-handed.js";
import { HOSTED_STATE } from "./assistant-hosted.js";
import { stateOf } from "./assistant-present.js";

/** What each plugin handed over and where it went: only that plugin may ask how it goes. And of what was begun with nobody there, by which work: that ends with its permission. */
export const EXECUTOR_HANDED_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: `CREATE TABLE IF NOT EXISTS executor_handed (
    handed_by TEXT NOT NULL, project_id TEXT NOT NULL, request_id TEXT NOT NULL, executor TEXT NOT NULL, session_id TEXT NOT NULL, run_id TEXT, handed_at TEXT NOT NULL,
    PRIMARY KEY (handed_by, project_id, request_id)
  );
  CREATE TABLE IF NOT EXISTS executor_handed_alone (
    handed_by TEXT NOT NULL, project_id TEXT NOT NULL, request_id TEXT NOT NULL, work TEXT NOT NULL,
    PRIMARY KEY (handed_by, project_id, request_id)
  );`,
  forgetProject: { id: "executor-handed", label: null, forget: (db, projectId) => { for (const table of ["executor_handed", "executor_handed_alone"]) db.prepare(`DELETE FROM ${table} WHERE project_id = ?`).run(projectId); } },
};

interface Handed { readonly executor: string; readonly session_id: string; readonly run_id: string | null; /** The work that began it with nobody there. */ readonly work?: string | null }
interface Watched { readonly taken: AbortSignal; end(): void }
interface Request { readonly by: string; readonly project_id: string; readonly request_id: string }

export interface ExecutorHandedPorts {
  readonly homeDirectory: string;
  /** The person's own client in the project, bound anew for each piece of work (S-51). */
  person(project: LocalHostProjectReference): BoundActionClient;
  /** Keeps that plugin running in the project until released, starting it when it is asleep: nobody has the project open while work goes on by itself. */
  awake(project: LocalHostProjectReference, pluginId: string): Promise<{ release(): void } | undefined>;
  /** Aborts once what the person let run with nobody there under this id is taken back (S-unattended-work); `ended` lets go of the watch. */
  takenBack(project: LocalHostProjectReference, id: string, ended: AbortSignal): AbortSignal;
}

/**
 * Who hands over: what the person started, as for `assistant.handed.*`, or work they let run with nobody there. The latter's call reaches only what the
 * platform's card listed (S-unattended-work), so it is here only when they read there that work on the project's files is handed over, and turned it on.
 */
const alone = ({ principal }: ActionCallContext): string | undefined => principal.kind === "workflow" ? principal.workflow_id : undefined;
const handingOver = { availability: (caller: ActionCallContext): ActionAvailability => alone(caller) !== undefined && caller.delegated_by && !caller.judgment_use ? { available: true } : handing.availability(caller) };

/** Rounds of a conversation that are read back: the one handed over and what the person went on with. */
const READ_ROUNDS = 30;
const NOTHING: ExecutorHandedWork = { state: "gone", doing: null, files: [], session: null };
/** The person deleted the conversation: there is nothing of it to tell, and that is an answer. */
const deleted = (error: unknown): Pick<WorkExecutorSession, "runs" | "recovery"> => { if (error instanceof ActionError && error.kind === "not_found") return { runs: [], recovery: null }; throw error; };
const DOING = { "file-read": "read", "file-change": "change", command: "command" } as const;

/**
 * A piece of the person's work a plugin hands to one that changes the project's own files (115-9: Git, a check that failed). The Assistant's way of
 * handing work over is used as it is: the executor is found by the protocol's types, called as the person, with its own settings and approvals. The
 * plugin gets no more of it than how it goes.
 */
export class ExecutorHandedWorks {
  /** Being started at this moment, by the request. */
  readonly #starting = new Set<string>();
  /** Lets go of what a round with nobody there is tied to, by the request; called once it has ended. */
  readonly #tied = new Map<string, () => void>();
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
    const request: Request = { by: handingPlugin(caller, handingOver), project_id: project.project_id, request_id: input.request_id }, key = JSON.stringify(request);
    if (this.#starting.has(key)) throw assistantErrors.busy("This piece of work is being started", { key: "common.error.conflict" });
    this.#starting.add(key);
    const work = alone(caller), ties = work === undefined ? undefined : this.#watch(project, work);
    let up: { release(): void } | undefined, tied = false;
    try {
      const before = this.#find(request);
      if (before?.run_id) return { session_id: before.session_id, run_id: before.run_id };
      if (ties) up = await this.ports.awake(project, input.plugin_id);
      const executor = await WorkExecutor.bind(this.ports.person(project), input.plugin_id, controlOf(caller));
      if ((await executor.state()).workspace_id !== input.workspace_id) throw assistantErrors.stale("The executor works in another folder", { key: "workbench.assistant-executor.other-folder", args: { executor: executor.provider.title } });
      await caller.beforeEffect();
      // A start that was refused leaves its empty conversation, which the next try goes on in; the person may have written in it since, or deleted it.
      const left = before?.executor === input.plugin_id ? await executor.read(before.session_id, READ_ROUNDS).catch(() => null) : null, theirs = new Set(left?.runs.map(run => run.ref.run_id));
      const session_id = left?.session_id ?? await executor.createSession(input.title.trim());
      this.#keep(request, { executor: input.plugin_id, session_id, run_id: null }, work);
      const { material } = input;
      const run_id = await executor.start(session_id, { text: input.text }, [], undefined, material && { material_id: "handed-over", title: material.title, ...fencedMaterialText([material]) })
        .catch((refused: unknown) => this.#begun(project, input.plugin_id, session_id, theirs, refused));
      const handed = { executor: input.plugin_id, session_id, run_id };
      this.#keep(request, handed);
      if (ties) { this.#tie(key, project, handed, ties, up); tied = true; }
      return { session_id, run_id };
    } finally {
      this.#starting.delete(key);
      if (!tied) { ties?.end(); up?.release(); }
    }
  }

  /**
   * A start can be accepted and its answer lost, as when the permission is taken back at that very moment: the round goes on all the same, and is found in
   * the conversation, where it is the one that was not there before. Asked as the person, for the call itself may not ask any more. Else it was refused.
   */
  async #begun(project: LocalHostProjectReference, pluginId: string, sessionId: string, theirs: ReadonlySet<string>, refused: unknown): Promise<string> {
    const read = await WorkExecutor.bind(this.ports.person(project), pluginId).then(executor => executor.read(sessionId, READ_ROUNDS)).catch(() => null), round = read?.runs.filter(run => !theirs.has(run.ref.run_id)).at(-1);
    if (!round) throw refused;
    return round.ref.run_id;
  }

  /** The permission such work goes on under, watched from before anything is begun until `end`. */
  #watch(project: LocalHostProjectReference, work: string): Watched {
    const ended = new AbortController();
    return { taken: this.ports.takenBack(project, work, ended.signal), end: () => ended.abort() };
  }
  /** The round is the executor's own, as the person, and would go on. Begun with nobody there, it stops when what the person let run is taken back (C-09). */
  #tie(key: string, project: LocalHostProjectReference, handed: Handed, { taken, end }: Watched, up: { release(): void } | undefined): void {
    const untie = () => { if (this.#tied.get(key) !== untie) return; this.#tied.delete(key); taken.removeEventListener("abort", stop); end(); up?.release(); };
    const stop = () => { void this.#halt(project, handed).catch(error => hostLog.warn("assistant", "handed_work_not_stopped", error)).finally(untie); };
    this.#tied.set(key, untie);
    if (taken.aborted) stop(); else taken.addEventListener("abort", stop, { once: true });
  }
  /** Only the round that was handed over: what the person went on with in that conversation is theirs. */
  async #halt(project: LocalHostProjectReference, { executor: pluginId, session_id, run_id }: Handed): Promise<void> {
    const executor = await WorkExecutor.bind(this.ports.person(project), pluginId), { runs } = await executor.read(session_id, READ_ROUNDS), round = runs.find(run => run.ref.run_id === run_id);
    if (round && !isTerminalAgentPhase(round.phase)) await executor.control(session_id, round.ref.run_id, { kind: "stop" });
  }

  async read(requestId: string, project: LocalHostProjectReference, caller: ActionExecutionContext): Promise<ExecutorHandedWork> {
    const found = await this.#rounds(requestId, project, caller), latest = found?.rounds.at(-1);
    if (!found || !latest) return NOTHING;
    const { executor, handed, rounds, recovery } = found;
    return { state: HOSTED_STATE[stateOf(latest.phase, recovery !== null)], doing: doingOf(latest), files: filesOf(rounds), session: { kind: executor.provider.session_kind, id: handed.session_id } };
  }

  async stop(requestId: string, project: LocalHostProjectReference, caller: ActionExecutionContext): Promise<{ stopped: true }> {
    handingPlugin(caller);
    const found = await this.#rounds(requestId, project, caller), latest = found?.rounds.at(-1);
    if (found && latest && !isTerminalAgentPhase(latest.phase)) { await caller.beforeEffect(); await found.executor.control(found.handed.session_id, latest.ref.run_id, { kind: "stop" }); }
    return { stopped: true };
  }

  /** The round handed over and those after it, of a request of the asking plugin's own. */
  async #rounds(requestId: string, project: LocalHostProjectReference, caller: ActionExecutionContext) {
    const request: Request = { by: handingPlugin(caller, handingOver), project_id: project.project_id, request_id: requestId }, handed = this.#find(request), key = JSON.stringify(request);
    if (!handed?.run_id) return undefined;
    // One this work began that outlived a restart of the Host is tied again by the first look at it; one the person started is theirs.
    const work = alone(caller), ties = work === undefined || handed.work !== work || this.#tied.has(key) ? undefined : this.#watch(project, work);
    let up: { release(): void } | undefined, tied = false;
    try {
      if (work !== undefined) up = await this.ports.awake(project, handed.executor);
      const executor = await WorkExecutor.bind(this.ports.person(project), handed.executor, controlOf(caller));
      const { runs, recovery } = await executor.read(handed.session_id, READ_ROUNDS).catch(deleted), from = runs.findIndex(run => run.ref.run_id === handed.run_id), rounds = from < 0 ? [] : runs.slice(from);
      if (!rounds[0] || isTerminalAgentPhase(rounds[0].phase)) this.#tied.get(key)?.();
      else if (ties && !this.#tied.has(key)) { this.#tie(key, project, handed, ties, up); tied = true; }
      return { executor, handed, recovery, rounds };
    } finally { if (!tied) { ties?.end(); up?.release(); } }
  }

  #find({ by, project_id, request_id }: Request): Handed | undefined {
    return withHomeDatabase<Handed | undefined>(this.ports.homeDirectory, EXECUTOR_HANDED_HOME_TABLES, ({ writer }) =>
      writer.prepare("SELECT executor, session_id, run_id, work FROM executor_handed LEFT JOIN executor_handed_alone USING (handed_by, project_id, request_id) WHERE handed_by = ? AND project_id = ? AND request_id = ?").get(by, project_id, request_id) as unknown as Handed | undefined);
  }
  #keep({ by, project_id, request_id }: Request, { executor, session_id, run_id }: Handed, work?: string): void {
    withHomeDatabase<void>(this.ports.homeDirectory, EXECUTOR_HANDED_HOME_TABLES, ({ writer }) => {
      writer.prepare("INSERT OR REPLACE INTO executor_handed (handed_by, project_id, request_id, executor, session_id, run_id, handed_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(by, project_id, request_id, executor, session_id, run_id, new Date().toISOString());
      if (work !== undefined) writer.prepare("INSERT OR REPLACE INTO executor_handed_alone (handed_by, project_id, request_id, work) VALUES (?, ?, ?, ?)").run(by, project_id, request_id, work);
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
    bindActionHandler(executorHandedActions.run, async (input, caller) => works.run(input, await here(caller), caller), handingOver),
    bindActionHandler(executorHandedActions.read, async (input, caller) => works.read(input.request_id, await here(caller), caller), handingOver),
    bindActionHandler(executorHandedActions.stop, async (input, caller) => works.stop(input.request_id, await here(caller), caller), handing),
  ] };
}
