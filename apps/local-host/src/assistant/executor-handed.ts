import { ActionError, bindActionHandler, requireSynchronous, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type BoundActionClient, type WorkExecutorSession } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { fencedMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AGENT_ROUNDS_ALONE, queuedByPerson, type AgentContinuationStartAnswer, type AgentContinuationStartRequest } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentRoundOver, type AgentRunRef, type AgentRunView, type AgentRuntimeAdapter, type AgentTurnChanges } from "@molis-ai/molis-work-contracts/services/agent-host";
import { executorHandedActions, type ExecutorHandedRunInput, type ExecutorHandedWork, type ExecutorTaker } from "@molis-ai/molis-work-contracts/services/executor-handed";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";
import { takenFor } from "@molis-ai/molis-work-service-agent-host";
import { withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { assistantErrors, assistantFailureWords } from "./assistant-errors.js";
import { executorProviders, TO_CONTROL, WorkExecutor, type ExecutorControl } from "../work-executor.js";
import { handing, handingPlugin, HOSTED_STATE } from "./assistant-hosted.js";
import { stateOf } from "./assistant-present.js";
import type { HandedConversation } from "./handed-conversation.js";

/**
 * What each plugin handed over and where it went: only that plugin may ask how it goes. Of what was begun with nobody there, by which work: that ends with
 * its permission. And what was stopped before it had come to its end, which nothing goes on with by itself.
 */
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
  );
  CREATE TABLE IF NOT EXISTS executor_handed_stopped (
    handed_by TEXT NOT NULL, project_id TEXT NOT NULL, request_id TEXT NOT NULL,
    PRIMARY KEY (handed_by, project_id, request_id)
  );`,
  forgetProject: { id: "executor-handed", label: null, forget: (db, projectId) => { for (const table of ["executor_handed", "executor_handed_alone", "executor_handed_stopped"]) db.prepare(`DELETE FROM ${table} WHERE project_id = ?`).run(projectId); } },
};

interface Handed { readonly executor: string; readonly session_id: string; readonly run_id: string | null }
interface Kept extends Handed { readonly handed_at: string; /** The work that began it with nobody there. */ readonly work: string | null; readonly stopped: string | null }
interface Watched { readonly taken: AbortSignal; end(): void }
interface Request { readonly by: string; readonly project_id: string; readonly request_id: string }
/** How it stands in its conversation: the round handed over and every one after it. */
interface Found {
  readonly executor: WorkExecutor;
  readonly rounds: readonly AgentRunView[];
  readonly recovery: WorkExecutorSession["recovery"];
  readonly conversation: HandedConversation | undefined;
  /** All of them came of what was handed over: after it the conversation only went on by itself. Else the person went on there, and that is theirs. */
  readonly own: boolean;
  /** The last round has ended, and what comes next is waited for, or is the person's to say. */
  readonly next: HandedConversation["next"];
  readonly going: boolean;
}

export interface ExecutorHandedPorts {
  readonly homeDirectory: string;
  project(id: string): Promise<LocalHostProjectReference>;
  /**
   * The person's own client in the project, bound anew for each piece of work (S-51). `starts`: the plugin that is to begin a round on it, and what the
   * platform tells it with that start: whose work it is, and that nobody is there, for such a round gets nothing that is only for one the person can watch
   * (S-surface-round).
   */
  person(project: LocalHostProjectReference, starts?: { readonly plugin_id: string; readonly alone?: true; readonly pieces_of_work?: ActionCallContext["pieces_of_work"] }): BoundActionClient;
  /** Keeps that plugin running in the project until released, starting it when it is asleep: nobody has the project open while work goes on by itself. */
  awake(project: LocalHostProjectReference, pluginId: string): Promise<{ release(): void } | undefined>;
  /** Aborts once what the person let run with nobody there under this full name (`unattendedWorkId`) is taken back (S-unattended-work); `ended` lets go of the watch. */
  takenBack(project: LocalHostProjectReference, workId: string, ended: AbortSignal): AbortSignal;
  /** Since when they let that plugin's work run; null when they do not now. */
  standing(project: LocalHostProjectReference, pluginId: string, workId: string): string | null;
  /** That plugin's conversation, in which it began `runId`, as the platform holds it; none when its rounds are not run by the platform. */
  conversation(project: LocalHostProjectReference, pluginId: string, sessionId: string, runId: string): Promise<HandedConversation | undefined>;
}

/**
 * Who hands over: what the person started, as for work that leaves a plugin through `services.agents`, or work they let run with nobody there. The latter's call reaches only what the
 * platform's card listed (S-unattended-work), so it is here only when they read there that work on the project's files is handed over, and turned it on.
 */
const alone = ({ principal }: ActionCallContext): string | undefined => principal.kind === "workflow" ? principal.workflow_id : undefined;
const handingOver = { availability: (caller: ActionCallContext): ActionAvailability => alone(caller) !== undefined && caller.delegated_by && !caller.judgment_use ? { available: true } : handing.availability(caller) };

/** Rounds of a conversation that are read back: all it may go on in by itself after the one handed over, or what the person went on with. */
const READ_ROUNDS = AGENT_ROUNDS_ALONE;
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
  /** What a piece of work with nobody there is tied to, by the request, until it has come to its end. */
  readonly #tied = new Map<string, { readonly taken: AbortSignal; untie(): void }>();
  constructor(readonly ports: ExecutorHandedPorts) {}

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
      const executor = await WorkExecutor.bind(this.ports.person(project, { plugin_id: input.plugin_id, ...(work === undefined ? {} : { alone: true }), ...(caller.pieces_of_work ? { pieces_of_work: caller.pieces_of_work } : {}) }), input.plugin_id, controlOf(caller));
      if ((await executor.state()).workspace_id !== input.workspace_id) throw assistantErrors.stale("The executor works in another folder", { key: "workbench.assistant-executor.other-folder", args: { executor: executor.provider.title } });
      await caller.beforeEffect();
      // A start that was refused leaves its empty conversation, which the next try goes on in; the person may have written in it since, or deleted it.
      const left = before?.executor === input.plugin_id ? await executor.read(before.session_id, READ_ROUNDS).catch(() => null) : null, theirs = new Set(left?.runs.map(run => run.ref.run_id));
      const session_id = left?.session_id ?? (await executor.open(input.title.trim())).session_id;
      this.#keep(request, { executor: input.plugin_id, session_id, run_id: null }, work);
      const { material } = input;
      const run_id = await executor.start(session_id, { text: input.text }, [], undefined, material && { material_id: "handed-over", title: material.title, ...fencedMaterialText([material]) }, input.caller_tells)
        .catch((refused: unknown) => this.#begun(project, input.plugin_id, session_id, theirs, refused));
      const handed = { executor: input.plugin_id, session_id, run_id };
      this.#keep(request, handed);
      if (ties) { this.#tie(project, request, ties, up); tied = true; }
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
  /** The rounds are the executor's own, as the person, and would go on. Begun with nobody there, they stop when what the person let run is taken back (C-09). */
  #tie(project: LocalHostProjectReference, request: Request, { taken, end }: Watched, up?: { release(): void }): void {
    const key = JSON.stringify(request), tie = { taken, untie: () => { if (this.#tied.get(key) !== tie) return; this.#tied.delete(key); taken.removeEventListener("abort", stop); end(); up?.release(); } };
    const stop = () => { void this.#halt(project, request).finally(tie.untie); };
    this.#tied.set(key, tie);
    if (taken.aborted) stop(); else taken.addEventListener("abort", stop, { once: true });
  }
  /** Only what came of the round that was handed over: what the person went on with in that conversation is theirs. */
  async #halt(project: LocalHostProjectReference, request: Request): Promise<void> {
    let up: { release(): void } | undefined;
    try {
      const handed = this.#find(request);
      if (handed) up = await this.ports.awake(project, handed.executor);
      const found = handed && await this.#look(project, handed);
      if (found && !settled(found)) await this.#end(request, handed!, found, await itsRounds(found));
    } catch (error) { hostLog.warn("assistant", "handed_work_not_stopped", error); } finally { up?.release(); }
  }
  /** It was stopped before it had come to its end: whatever comes of the rest, it goes on by itself no more. */
  #stopped({ by, project_id, request_id }: Request): void {
    withHomeDatabase<void>(this.ports.homeDirectory, EXECUTOR_HANDED_HOME_TABLES, ({ writer }) => { writer.prepare("INSERT OR IGNORE INTO executor_handed_stopped (handed_by, project_id, request_id) VALUES (?, ?, ?)").run(by, project_id, request_id); });
  }
  async #end(request: Request, { session_id }: Handed, { executor, conversation }: Found, rounds: readonly AgentRunView[]): Promise<void> {
    this.#stopped(request);
    if (conversation) return conversation.end(rounds.map(round => round.ref));
    for (const round of rounds) if (!agentRoundOver(round)) await executor.control(session_id, round.ref.run_id, { kind: "stop" });
  }

  async read(requestId: string, project: LocalHostProjectReference, caller: ActionExecutionContext): Promise<ExecutorHandedWork> {
    const { handed, found } = await this.#asked(requestId, project, caller), latest = found?.rounds.at(-1);
    if (!found || !latest) return NOTHING;
    const { executor, rounds, own, next, conversation } = found, over = agentRoundOver(latest), stopped = own && handed!.stopped !== null;
    // A round that stopped on a question outlives a restart: it takes its answer still, though nothing else is begun there before that. All else in a conversation to be checked is not done.
    const recovery = found.recovery !== null && latest.phase !== "awaiting-input";
    return { state: stopped && (over || found.recovery) ? "failed" : recovery || !over ? HOSTED_STATE[stateOf(latest.phase, recovery)] : next ?? HOSTED_STATE[stateOf(latest.phase, false)],
      doing: doingOf(latest), files: filesOf([...rounds.flatMap(round => round.turn_changes ?? []), ...await conversation?.wrote(rounds.map(round => round.ref)) ?? []]), session: { kind: executor.provider.session_kind, id: handed!.session_id } };
  }

  /** The person's own press: what is told as going on ends, the round they went on in there included (the user decided on 2026-12-24). */
  async stop(requestId: string, project: LocalHostProjectReference, caller: ActionExecutionContext): Promise<{ stopped: true }> {
    handingPlugin(caller);
    const { request, handed, found } = await this.#asked(requestId, project, caller);
    if (found?.going) { await caller.beforeEffect(); await this.#end(request, handed!, found, found.rounds); }
    return { stopped: true };
  }

  /**
   * The platform is about to have the conversation of a handed round go on by itself (S-continuation-start): not when it was stopped, nor when what the person
   * let run was taken back, whether or not the Host ran then (`undefined`). Else it is tied like the round itself, so what is taken back while it starts is
   * stopped too. A round of a role it handed work to is begun the same way.
   */
  async goOn<T>(project: LocalHostProjectReference, request: Request, start: () => Promise<T>): Promise<T | undefined> {
    const key = JSON.stringify(request), over = (): boolean => {
      const kept = this.#find(request);
      // The project was deleted.
      if (!kept) return true;
      const { work, handed_at, stopped } = kept, since = work === null ? null : this.ports.standing(project, request.by, work);
      // Taken back and given again is given for what comes after.
      return stopped !== null || work !== null && (since === null || Date.parse(since) > Date.parse(handed_at) || this.#tied.get(key)?.taken.aborted === true);
    };
    if (over()) { this.#stopped(request); return undefined; }
    const work = this.#find(request)?.work;
    if (work && !this.#tied.has(key)) this.#tie(project, request, this.#watch(project, work));
    const answer = await start();
    if (over()) await this.#halt(project, request);
    return answer;
  }

  /** What a request of the asking plugin's own came to. */
  async #asked(requestId: string, project: LocalHostProjectReference, caller: ActionExecutionContext): Promise<{ request: Request; handed?: Kept; found?: Found }> {
    const request: Request = { by: handingPlugin(caller, handingOver), project_id: project.project_id, request_id: requestId }, handed = this.#find(request), key = JSON.stringify(request);
    if (!handed?.run_id) return { request };
    // One this work began that outlived a restart of the Host is tied again by the first look at it; one the person started is theirs.
    const work = alone(caller), ties = work === undefined || handed.work !== work || this.#tied.has(key) ? undefined : this.#watch(project, work);
    let up: { release(): void } | undefined, tied = false;
    try {
      if (work !== undefined) up = await this.ports.awake(project, handed.executor);
      const found = await this.#look(project, handed, controlOf(caller));
      if (settled(found)) this.#tied.get(key)?.untie();
      else if (ties && !this.#tied.has(key)) { this.#tie(project, request, ties, up); tied = true; }
      return { request, handed, found };
    } finally { if (!tied) { ties?.end(); up?.release(); } }
  }

  async #look(project: LocalHostProjectReference, handed: Kept, control?: ExecutorControl): Promise<Found> {
    const executor = await WorkExecutor.bind(this.ports.person(project), handed.executor, control, TO_CONTROL);
    const { runs, recovery } = await executor.read(handed.session_id, READ_ROUNDS).catch(deleted), from = runs.findIndex(run => run.ref.run_id === handed.run_id), last = runs.at(-1);
    const conversation = last && await this.ports.conversation(project, handed.executor, last.ref.session_id, handed.run_id!), own = conversation ? conversation.started === handed.run_id : from === runs.length - 1;
    // It can be further back than is read, with nothing but what came of it since.
    const rounds = from >= 0 ? runs.slice(from) : own ? runs : [], latest = rounds.at(-1), over = !latest || agentRoundOver(latest);
    // Another than was read is the latest now: it began since.
    const next = !latest || !over || own && handed.stopped ? null : own && conversation && conversation.latest !== latest.ref.run_id ? "running" : conversation?.next ?? null;
    return { executor, rounds, recovery, conversation, own, next, going: !over || next !== null };
  }

  #find({ by, project_id, request_id }: Request): Kept | undefined {
    return withHomeDatabase<Kept | undefined>(this.ports.homeDirectory, EXECUTOR_HANDED_HOME_TABLES, ({ writer }) =>
      writer.prepare(`SELECT executor, session_id, run_id, handed_at, work, ended.request_id AS stopped FROM executor_handed LEFT JOIN executor_handed_alone USING (handed_by, project_id, request_id)
        LEFT JOIN executor_handed_stopped AS ended USING (handed_by, project_id, request_id) WHERE handed_by = ? AND project_id = ? AND request_id = ?`).get(by, project_id, request_id) as unknown as Kept | undefined);
  }
  #keep({ by, project_id, request_id }: Request, { executor, session_id, run_id }: Handed, work?: string): void {
    withHomeDatabase<void>(this.ports.homeDirectory, EXECUTOR_HANDED_HOME_TABLES, ({ writer }) => {
      writer.prepare("INSERT OR REPLACE INTO executor_handed (handed_by, project_id, request_id, executor, session_id, run_id, handed_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(by, project_id, request_id, executor, session_id, run_id, new Date().toISOString());
      if (work !== undefined) writer.prepare("INSERT OR REPLACE INTO executor_handed_alone (handed_by, project_id, request_id, work) VALUES (?, ?, ?, ?)").run(by, project_id, request_id, work);
    });
  }
}

/** Nothing that came of it is going any more: what the person went on with in that conversation is theirs. */
const settled = ({ own, going, rounds, conversation }: Found): boolean => own ? !going : (!rounds[0] || agentRoundOver(rounds[0])) && !conversation?.busy;
/** The rounds that came of it, without those of the person's after them. */
async function itsRounds({ own, rounds, conversation }: Found): Promise<readonly AgentRunView[]> {
  if (own) return rounds;
  const came = await Promise.all(rounds.map(round => conversation?.came(round.ref.run_id)));
  return conversation ? rounds.filter((_round, index) => came[index]) : rounds.slice(0, 1);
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
/** Each file once, as it was last written, by whichever of its rounds. */
function filesOf(turns: readonly AgentTurnChanges[]): ExecutorHandedWork["files"] {
  const files = new Map([...turns].sort((a, b) => (Date.parse(a.at ?? "") || 0) - (Date.parse(b.at ?? "") || 0)).flatMap(turn => turn.files).map(({ path, digest }) => [path, digest]));
  return [...files].map(([path, digest]) => ({ path, digest }));
}

export function executorHandedRegistration(works: ExecutorHandedWorks): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  const here = (caller: ActionExecutionContext) => {
    if (caller.project_id === null) throw assistantErrors.scope("Handed work requires a project", { key: "common.error.project-required" });
    return works.ports.project(caller.project_id);
  };
  return { definitions: Object.values(executorHandedActions) as ActionDefinition[], handlers: [
    bindActionHandler(executorHandedActions.takers, async (_input, caller) => works.takers(await here(caller), caller), handing),
    bindActionHandler(executorHandedActions.run, async (input, caller) => works.run(input, await here(caller), caller), handingOver),
    bindActionHandler(executorHandedActions.read, async (input, caller) => works.read(input.request_id, await here(caller), caller), handingOver),
    bindActionHandler(executorHandedActions.stop, async (input, caller) => works.stop(input.request_id, await here(caller), caller), handing),
  ] };
}

/** What was handed over in each Home, for whoever has a plugin's conversation go on by itself there. */
export const handedWorksOf = homeBinding<ExecutorHandedWorks>("executor-handed");
/** The request a round of that plugin's was begun for, when it was handed over. */
const requestOf = (home: string, project_id: string, pluginId: string, runId: string): Request | undefined => withHomeDatabase<Request | undefined>(home, EXECUTOR_HANDED_HOME_TABLES, ({ writer }) =>
  writer.prepare("SELECT handed_by AS \"by\", project_id, request_id FROM executor_handed WHERE project_id = ? AND executor = ? AND run_id = ?").get(project_id, pluginId, runId) as unknown as Request | undefined);

interface Going { readonly works: ExecutorHandedWorks; readonly project: LocalHostProjectReference; readonly request: Request }
/** What was handed over that a conversation is at work for, as of that round of it or now. Throws while the Host is only starting, or closing: nobody can say then whether it may go on. */
async function handedIn(home: string, runtime: Pick<AgentRuntimeAdapter, "collaboration">, project_id: string, pluginId: string, { session_id, run_id }: { readonly session_id: string; readonly run_id?: string }): Promise<Going | undefined> {
  // One another plugin took works for the round it was handed out for: the question is that one's.
  const boards = runtime.collaboration?.boards, from = boards && await takenFor(boards, session_id, run_id);
  if (from) return from.round && handedIn(home, runtime, project_id, from.plugin_id, from.round);
  const rounds = await runtime.collaboration?.lastStarted(session_id, run_id), request = rounds && requestOf(home, project_id, pluginId, rounds.started), works = handedWorksOf.get(home);
  if (!request) return undefined;
  if (!works) throw assistantErrors.executor_unavailable("Handed work is not served", { key: "common.error.unavailable" });
  return { works, project: await works.ports.project(project_id), request: { ...request } };
}

/** Has a plugin's conversation go on by itself, as far as what the round that waited was for may still go on, whatever was said there since. A round the person queued there is theirs. */
export async function goOnHanded(home: string, runtime: Pick<AgentRuntimeAdapter, "collaboration">, { project_id, owner, session_id, wait_id }: AgentContinuationStartRequest,
  start: () => Promise<AgentContinuationStartAnswer>): Promise<AgentContinuationStartAnswer> {
  let going: Going | undefined;
  try {
    const [view] = await runtime.collaboration?.read(project_id, session_id, wait_id) ?? [];
    // By the round that waited, not by the last one there: the person may have something of their own going on beside it.
    going = view?.wait && queuedByPerson(view.wait) ? undefined : await handedIn(home, runtime, project_id, owner.plugin_id, { session_id, ...(view?.wait?.run_id ? { run_id: view.wait.run_id } : {}) });
  } catch { return { later: { code: "agent.continuation_no_starter", again: true } }; }
  return going ? await going.works.goOn(going.project, going.request, start) ?? { refused: { code: "agent.continuation_stopped" } } : start();
}

/** The same for a role that conversation handed work to: `round` is the one it works for (`PluginDispatchPorts.onward`). */
export async function onwardHanded<T>(home: string, runtime: Pick<AgentRuntimeAdapter, "collaboration">, project_id: string, pluginId: string, round: AgentRunRef, start: () => Promise<T>): Promise<T | undefined> {
  const going = await handedIn(home, runtime, project_id, pluginId, round);
  return going ? going.works.goOn(going.project, going.request, start) : start();
}
