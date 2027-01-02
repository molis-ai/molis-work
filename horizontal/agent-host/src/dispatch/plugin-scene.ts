import { type ActionView, requireSynchronous, type WorkExecutorNews, type WorkExecutorSessionState } from "@molis-ai/molis-work-contracts/platform/actions";
import { characterRefKey } from "@molis-ai/molis-work-contracts/modules/characters";
import type { PluginContinuation } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentCollaborationSessionView, AgentContinuationStartAnswer, AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { planTextMaterial, type AgentActionClient, type AgentActionReviewControl, type AgentConversationBoardView, type AgentCreateSessionRequest, type AgentDelegation, type AgentRunHandle, type AgentRunRef, type AgentRuntimeAdapter, type AgentSessionRef, type AgentSubagentRequestResult, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { ChildInformation } from "../delegation-facts.js";
import { agentErrors } from "../errors.js";
import { conversationJobKey, jobToFollow, withReportedJobs } from "../followed-jobs.js";
import type { AgentHost, AgentStartAuthority } from "../index.js";
import { ASSIGNMENT } from "../run-prompts.js";
import { sessionSubagentExecution } from "../run-start.js";
import { Dispatches } from "./dispatch.js";
import { openPart, replyIn, rolesFor } from "./hand-over.js";
import { answering, checked, handoutChanged, lastBegun, nextOf, workOfRound } from "./parts.js";
import type { DispatchConversation, DispatchInput, DispatchScene, HandedBackNow } from "./port.js";
import {
  answerPart,
  assertConversationOpen,
  attachPluginDispatches,
  beganOwnRound,
  controlOwnRound,
  endSessionParts,
  forWhichRound,
  goOnForPart,
  goOnPart,
  lookAgainAtOwn,
  onwardForRound,
  openOwnConversation,
  startLocalPart,
  startOwnRound,
  startTakenPart,
  stopOwnRound,
  stopPart,
  stopPartRound,
  takeUpOwnAnswer,
} from "./plugin-scene-lifecycle.js";
import {
  afterTurnNews,
  approvalsOfRun,
  conversationOf,
  inTurn,
  newsForCallerOf,
  ownConversation,
  partsOfSession,
  partWords,
  readPartState,
  roleOfConversation,
  RUNTIME,
  seenByPlugin,
  sessionRef,
  standingOfOwn,
  tellNews,
  type OwnCall,
  type OwnControl,
  type OwnTold,
  type PluginDispatchPorts,
  type PluginSceneState,
} from "./plugin-scene-parts.js";

export type { OwnCall, OwnControl, OwnTold, PluginDispatchPorts };

function buildDispatchScene(state: PluginSceneState): DispatchScene {
  const { host, ports, adapter, boards } = state, { owner } = ports, { handouts } = boards;
  return {
    plugin_id: owner.plugin_id, ...(ports.takers ? { takers: ports.takers } : {}), ...(ports.outside ? { outside: ports.outside } : {}), outsideMoved: () => { if (!state.closed) ports.changed(); },
    slots: ports.slots, failures: ports.failures, limits: ports.limits, host: async () => host,
    conversation: id => conversationOf(state, id),
    parentOf: part => { const id = part.handed_on && handouts.conversationOf(part.handed_on); return id ? conversationOf(state, id) : undefined; },
    permission: async (of, accepting) => {
      const lifetimes = host.workLifetimes(RUNTIME), generation = (await ports.authorize()).sessionInstallation?.generation, role_id = await roleOfConversation(state, of);
      if (!lifetimes || !generation || !role_id) throw handoutChanged();
      const subject = { actor_id: owner.actor_id, project_id: owner.project_id, work: { owner_id: owner.plugin_id, id: of.id },
        executor: { plugin_id: owner.plugin_id, install_id: owner.install_id, installation_generation: generation, role_id } };
      if (accepting) await lifetimes.ensure(subject, { assertCurrent: accepting, beforeEffect: accepting });
      const held = await lifetimes.capture(subject);
      return { version: held.version, assertCurrent: () => { ports.assertActive(); held.assertCurrent(); }, stoppedByPerson: () => held.stoppedByPerson() };
    },
    holdParent: async (parent, round) => {
      const issuer = await state.dispatches.scene.permission(parent);
      return () => { round?.throwIfAborted(); issuer.assertCurrent(); };
    },
    roles: async () => (await ports.authorize()).roles?.() ?? null,
    open: async (parent, { title, as, acceptance, requirements, there }, assertCurrent) => {
      const at = handouts.session(parent.id), round = at?.rounds.at(-1);
      if (!round || !parent.board) throw handoutChanged();
      if (there && as) return { part: conversationOf(state, (await openPart(state.dispatches.scene, parent, { title, acceptance, requirements }, as, there, () => { ports.assertMayStart(); assertCurrent(); })).runtime_session_id)!, instruction_run: round.run_id };
      const authority = await ports.authorize();
      const { id: session_id } = await openOwnConversation(state, { title, role_id: round.role_id }, { ...authority, assertBeforeStart: () => { requireSynchronous(authority.assertBeforeStart?.()); ports.assertMayStart(); assertCurrent(); } });
      assertCurrent();
      await handouts.adopt(session_id, { board: parent.board, role_id: round.role_id, as: as ? { id: characterRefKey(as.ref), character_id: as.character_id, title: as.title } : null, ...answering(boards, parent) });
      return { part: conversationOf(state, session_id)!, instruction_run: round.run_id };
    },
    // It never ran, and nothing shows it: what is left is an empty session of the project's, which goes with the project.
    discard: () => {},
    session: async part => part,
    start: (part, { brief, acceptance, materials }: DispatchInput, request, check) => {
      const told = { task: brief, original_input: { input_id: request, text: brief, written_by: "host" as const, occurred_at: new Date().toISOString() } };
      // What counts as done went with the conversation when it was opened there.
      if (part.taken) return startTakenPart(state, part, part.taken, { ...told, materials }, { request }, check);
      // What it was handed holds for all of its rounds, and is given in this one alone.
      return startLocalPart(state, part, { ...told, text_materials: [...(acceptance ? [planTextMaterial({ told_once: true, material_id: "assignment", title: "What counts as done", text: acceptance })] : []),
        ...materials.map(({ title, text }, index) => planTextMaterial({ told_once: true, material_id: `delegated-${index + 1}`, title, text }))] }, { request, check, task_instruction: ASSIGNMENT });
    },
    startOf: (part, request, run) => run ? handouts.session(part.id)?.rounds.some(round => round.run_id === run) ? "this" : "other" : state.sent.has(request) ? "other" : "none",
    stop: (part, assertCurrent) => stopPartRound(state, part, checked(assertCurrent)),
    // The person's stop is on the part itself (`stop`); why another never ran is on its record.
    hold: () => {}, blocked: (_part, error, key) => ports.failures.failed(key, error),
    state: part => readPartState(state, part),
    reply: (part, run_id) => replyIn(adapter, { session_id: part.id, run_id }),
    watch: (parts, changed) => {
      const listener = (id: string) => { if (parts.includes(id)) changed(id); };
      state.listeners.add(listener);
      return () => { state.listeners.delete(listener); };
    },
    words: (parent, handout) => partWords(state, parent, handout),
    ...(state.ports.decides ? { decides: true } : {}),
    ...(state.ports.members ? { members: true } : {}),
    answer: async (part, run, answer, assertCurrent, from) => { await answerPart(state, part, run, { kind: "answer", ...answer }, assertCurrent, from); },
    latestRun: of => handouts.session(of.id)?.rounds.at(-1)?.run_id,
    authority: () => ports.authorize(),
    callBack: async (parent, run, id, input, assertCurrent) => {
      const [session, round, authority] = await Promise.all([adapter.readSession(sessionRef(parent.id)), adapter.read(run), ports.authorize()]);
      // Like a role that is called back: it is the work of the round that does it.
      const execution = sessionSubagentExecution(host, authority, session, round, workOfRound(handouts, { session_id: parent.id, run_id: handouts.session(parent.id)?.rounds.at(-1)?.run_id }) ?? []);
      return adapter.subagents!.command!(run, id, input, { actor_id: owner.actor_id, execution: { ...execution, assertBeforeStart: () => { assertCurrent(); execution.assertBeforeStart?.(); } } });
    },
  };
}

/**
 * The conversations of any plugin whose rounds the platform starts, as they hand work to roles (dispatch/port.ts). A part is a session of the
 * plugin's own: the platform opens it, starts each of its rounds and goes on with it by itself; the plugin declares nothing for it and never
 * has to know it. It works where the round that handed it out worked, on that round's model unless the person chose another for the role
 * (`chosenFor`), as the role that was named, with no tool that round did not have. What is kept is on the sessions themselves (`handed_out`, `handed_from`) and on the boards. A part whose role works in
 * another plugin is that plugin's conversation: it runs its own rounds, and only what is started, answered or stopped from here goes through it.
 */
export class PluginDispatches {
  readonly dispatches: Dispatches;
  /** What a page asked of a part, by its request: asked again, it is done once (dispatch/part-view.ts). */
  readonly requests = new Map<string, Promise<AgentSubagentRequestResult>>();
  readonly #state: PluginSceneState;

  constructor(private readonly host: AgentHost, private readonly ports: PluginDispatchPorts, signal?: AbortSignal) {
    const adapter = this.host.adapter(RUNTIME), boards = adapter.collaboration?.boards;
    if (!boards) throw agentErrors.capability_unavailable("No task graph for delegation", { key: "common.error.invalid" }, { reason: "delegateBoard" });
    const state: PluginSceneState = {
      host: this.host, ports: this.ports, adapter, boards,
      dispatches: undefined as unknown as Dispatches,
      sent: new Set(), listeners: new Set(), watchers: new Set(), requests: this.requests,
      followed: new Map(), taken: new Map(), stopping: new Map(), telling: new Map(), waiting: new Map(),
      closed: false, attached: Promise.resolve(),
    };
    state.dispatches = new Dispatches(buildDispatchScene(state));
    this.dispatches = state.dispatches;
    this.#state = state;
    const unheard = (error: unknown) => { if (!signal?.aborted) ports.failures.failed(ports.owner.install_id, error); };
    state.attached = attachPluginDispatches(state, signal).catch(unheard);
    void lookAgainAtOwn(state, signal).catch(unheard);
    signal?.addEventListener("abort", () => this.close(), { once: true });
  }

  /** Nothing of it starts or is told any more. What still runs is being stopped, and is followed to its end (`followPartRun`). */
  close(): void {
    this.#state.closed = true;
    this.dispatches.close();
    for (const heard of [this.#state.taken, this.#state.waiting]) { for (const off of heard.values()) off(); heard.clear(); }
  }

  /** Whether this session is a part the platform carries on, not a conversation of the plugin's own. One another plugin took is that plugin's own. */
  async carries(session: string): Promise<boolean> {
    await this.#state.boards.handouts.load(session);
    const of = conversationOf(this.#state, session);
    return of?.handed_on !== undefined && !of.taken;
  }

  /** What a round of `session` that starts now has of this: the tools it hands work to roles with, what came back and was not told yet, and whether all of it still holds. */
  async round(session: AgentSessionRef, part: boolean, hands: boolean, helpers: () => ChildInformation | undefined): Promise<{ delegate?: AgentDelegation; roles?(): ReturnType<typeof rolesFor>; materials: readonly AgentTextMaterial[]; returned: readonly AgentSubagentReturn[]; check(): void; started(): Promise<void> } | undefined> {
    await this.#state.attached;
    const { handouts } = this.#state.boards, id = session.session_id;
    await handouts.load(id);
    const of = conversationOf(this.#state, id);
    if (!of || of.handed_on || part || !hands && !handouts.of(id).length) return undefined;
    for (const { instruction_session } of handouts.of(id)) if (instruction_session) await handouts.load(instruction_session);
    const checks: Array<() => void> = [], told: HandedBackNow = { delivered: [], unread: [], returned: [] };
    const materials = await this.dispatches.returns.material(of, checks, told), delegate = hands ? this.dispatches.tools(of) : undefined;
    const inform: AgentDelegation["inform"] = (work, ...answer) => {
      const asked = helpers();
      return asked?.works.some(one => one.work_id === work) ? asked.inform({ session_id: id, run_id: this.dispatches.scene.latestRun(of)! }, work, ...answer) : delegate!.inform!(work, ...answer);
    };
    return { ...(delegate ? { delegate: { ...delegate, inform }, roles: () => rolesFor(this.dispatches.scene, of) } : {}), materials, check: () => { for (const check of checks) check(); }, returned: told.returned, started: async () => { await handouts.tell(id, { delivered: told.delivered, unread: told.unread }); afterTurnNews(this.#state, id, told); } };
  }

  /** Opens a conversation of the plugin's own. */
  open(input: Pick<AgentCreateSessionRequest, "title" | "role_id" | "directory" | "done_when" | "asked_in">, authority: AgentStartAuthority): Promise<DispatchConversation> {
    return openOwnConversation(this.#state, input, authority);
  }

  /** One of the plugin's own, by its id. What it handed to a role is that conversation's, and what another plugin took is that plugin's. */
  async own(session_id: string): Promise<DispatchConversation> {
    await this.#state.boards.handouts.load(session_id);
    const of = ownConversation(this.#state, session_id);
    if (!of) throw agentErrors.session_unknown("Session not found in this project", { key: "workbench.agent-host.error.session-missing" });
    return of;
  }

  /** Where one of its own stands, and how its next round starts. */
  standing(of: DispatchConversation): Promise<{ readonly state: WorkExecutorSessionState; readonly role_id?: string; readonly directory?: string }> {
    return standingOfOwn(this.#state, of);
  }

  /** The next round somebody starts in it is one of this role. What it goes on with by itself before that stays with the role it had. */
  async startsAs({ id }: DispatchConversation, role_id: string): Promise<void> {
    const { handouts } = this.#state.boards;
    await assertConversationOpen(this.#state, id);
    await handouts.expect(id, { ...nextOf(handouts, id), after: lastBegun(handouts, id), role_id });
  }

  /** Starts the next round of one of its own, for whoever handed it the work. */
  startOwn(of: DispatchConversation, told: OwnTold, authority: AgentStartAuthority): Promise<AgentRunRef> {
    return startOwnRound(this.#state, of, told, authority);
  }

  /** An answer was given to a question whose round had ended with it open: the next round takes it up. */
  takeUp(of: DispatchConversation, run_id: string, pending_id: string, authority: AgentStartAuthority): Promise<AgentRunRef> {
    return takeUpOwnAnswer(this.#state, of, run_id, pending_id, authority);
  }

  /** Has a round of one of its own do something. */
  controlOwn(of: DispatchConversation, given: OwnControl, call: OwnCall): Promise<AgentSteerReceipt | undefined> {
    return controlOwnRound(this.#state, of, given, call);
  }

  /** The person stops one of its own, seen at `run_id`. */
  stopOwn(of: DispatchConversation, run_id: string, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">): Promise<boolean> {
    return stopOwnRound(this.#state, of, run_id, control);
  }

  /** A conversation of this plugin's as it stands now: what it waits for and what its parts ask the person. */
  seen(view: AgentCollaborationSessionView): Promise<AgentCollaborationSessionView> { return seenByPlugin(this.#state, view); }

  /** What there is to tell of one of its own now and is for whoever handed it over to tell. */
  newsForCaller(id: string): Promise<WorkExecutorNews | null> { return newsForCallerOf(this.#state, id); }

  /** A round was taken by the runtime, whoever started it (`AgentHost.start`): one of its own is followed to its end. */
  began(handle: AgentRunHandle): void { beganOwnRound(this.#state, handle); }

  /** What one of its own waited for may not go on by itself: it is the person's now. */
  held(id: string): void {
    void this.#state.boards.handouts.load(id).then(() => { if (ownConversation(this.#state, id)) tellNews(this.#state, id); }).catch(error => { if (!this.#state.closed) this.#state.ports.failures.failed(id, error); });
  }

  /** The person put one of its own away or deleted it, so nothing may be left to read of it: what it asked is asked no more. */
  over(id: string): void { const of = { space: this.#state.ports.owner.project_id, id, session_id: id, title: "", role: null }; inTurn(this.#state, id, () => { if (this.#state.closed) return; this.#state.ports.tell(of, of, null); this.#state.ports.passed(of); }); }

  /** A wait of one of these conversations is over, and this answers for the platform. */
  goOn(session: PluginContinuation): Promise<AgentContinuationStartAnswer | undefined> {
    return goOnPart(this.#state, id => this.carries(id), session);
  }

  /** The same for a helper of `round`, be that one of a part or of the conversation itself. */
  async onward<T>(round: AgentRunRef, start: () => Promise<T>): Promise<T | undefined> {
    return await this.carries(round.session_id) ? onwardForRound(this.#state, forWhichRound(this.#state, conversationOf(this.#state, round.session_id)!, {}, round.run_id), start) : this.#state.ports.onward(round, start);
  }

  /** The person answered what a part asks, or the conversation that handed it out did. */
  answer(part: DispatchConversation, run: AgentRunRef, control: Parameters<AgentRuntimeAdapter["control"]>[1] & { kind: "answer" }, assertCurrent: () => void, from?: Parameters<AgentRuntimeAdapter["control"]>[2]): Promise<AgentRunRef> {
    return answerPart(this.#state, part, run, control, assertCurrent, from);
  }

  /** The person goes on with a part that ended, beside what it did (`placeRound`). */
  goOnFor(part: DispatchConversation, input: { request_id: string; text?: string }, control: AgentActionReviewControl): Promise<AgentRunRef> {
    return goOnForPart(this.#state, part, input, control);
  }

  /** What a round of this session handed out, each as it stands now. */
  parts(session: string) { return partsOfSession(this.#state, session); }

  /** Those another tool on this computer does, which are no conversations here (`OutsideParts`). */
  get outside(): PluginDispatchPorts["outside"] { return this.#state.ports.outside; }

  /** What a part's round waits for the person's word on: their yes, or what became of a write that nobody else can say. */
  approvals(run: AgentRunRef | undefined): Promise<Array<{ pending_id: string }>> { return approvalsOfRun(this.#state, run); }

  /**
   * A round of `session` had an action start work that goes on by itself: it stands as a step where the person follows that conversation until its
   * owner says it is over, as a job of the Assistant's does. What a part started stands on the board the part was handed out on.
   */
  async followJob(session: string, view: Pick<ActionView, "action" | "provider">, output: unknown, assertCurrent: () => void): Promise<void> {
    const job = jobToFollow(view, output);
    if (!job) return;
    await this.#state.boards.handouts.load(session);
    const of = conversationOf(this.#state, session), taskboard_id = of?.handed_on ?? of?.board;
    if (!taskboard_id) return;
    assertCurrent();
    await this.#state.boards.follow({ taskboard_id, key: conversationJobKey(session, job.tag), ...job.step });
  }

  /** What a round of that conversation may call now: a look at a job it started is made with this, whatever the round itself was. None where it is not one of these. */
  async calls(session: string): Promise<AgentActionClient | undefined> {
    this.#state.ports.assertActive();
    await this.#state.boards.handouts.load(session);
    const of = conversationOf(this.#state, session);
    return of && !of.taken ? (await this.#state.ports.authorize(of.handed_on ? of : undefined)).actions?.(RUNTIME, { session: sessionRef(session) }) : undefined;
  }

  /** The board of one of its conversations with each job as its owner reads it now. */
  withJobs(view: AgentConversationBoardView): Promise<AgentConversationBoardView> { return withReportedJobs(view, () => this.calls(view.session_id)); }

  /** Hear each change of a part's round, its content included. */
  watch(changed: (id: string) => void): () => void {
    this.#state.watchers.add(changed);
    return () => { this.#state.watchers.delete(changed); };
  }

  /** The person puts a conversation away: what it handed out and is not done ends first. */
  end(session: string, control: AgentActionReviewControl, rounds?: readonly AgentRunRef[]): Promise<void> {
    return endSessionParts(this.#state, session, control, rounds);
  }

  /** The person stops a part, however it stands. */
  stop(part: DispatchConversation, control: AgentActionReviewControl, person = true): Promise<void> {
    return stopPart(this.#state, part, control, person);
  }
}
