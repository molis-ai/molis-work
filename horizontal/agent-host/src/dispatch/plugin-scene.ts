import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { characterRefKey } from "@molis-ai/molis-work-contracts/modules/characters";
import type { AgentContinuationStartAnswer, AgentConversationBoardPort, AgentHandout, AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { isTerminalAgentPhase, planTextMaterial, type AgentActionReviewControl, type AgentDelegation, type AgentRunHandle, type AgentRunPhase, type AgentRunRef, type AgentRunView, type AgentRuntimeAdapter, type AgentSessionOwner, type AgentSessionRef, type AgentStartRequest, type AgentSubagentRequestResult, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { queuedAnswerFor } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { PluginContinuation } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentHost, AgentStartAuthority } from "../index.js";
import type { ChildInformation } from "../delegation-facts.js";
import { agentErrors } from "../errors.js";
import { withinCharacter } from "../rounds/character-scope.js";
import { ASSIGNMENT, PARKED_ANSWER } from "../run-prompts.js";
import { withDefaults } from "../rounds/declaration.js";
import { goOn, startedLike } from "../rounds/going-on.js";
import { sessionSubagentExecution } from "../run-start.js";
import { Dispatches } from "./dispatch.js";
import { checked, handoutChanged, handoutOf, inHandoutEffect, openSteps, partSteps, unstartedOf } from "./parts.js";
import type { DispatchConversation, DispatchInput, DispatchScene, HandedBackNow } from "./port.js";
import { dispatchRole } from "./roles.js";

const RUNTIME = "prologue";

/** A round that is stopped is over in a moment. One that takes longer holds up nobody who puts its conversation away. */
const STOPS_WITHIN_MS = 10_000;

/** What a running installation gives for the conversations of its Agent in one project. Nothing in it is the plugin's own code. */
export interface PluginDispatchPorts {
  readonly owner: AgentSessionOwner;
  readonly slots: DispatchScene["slots"];
  readonly failures: DispatchScene["failures"];
  readonly limits: DispatchScene["limits"];
  /** Throws once the installation is stopped, removed or no longer granted (C-09). */
  assertActive(): void;
  /** Throws while the person does not let the plugin start rounds (`action:agent.run.start`): asked in the step that hands one of a part's over, as for the plugin's own. */
  assertMayStart(): void;
  /** What it may start now, outside any call of its own. */
  authorize(): Promise<AgentStartAuthority>;
  /**
   * Has a round of a part start, as far as the work it is for may still go on: `undefined`, with nothing started, once what another plugin handed over
   * (S-executor-handed) was stopped or taken back. `round`: that of the conversation the part works for.
   */
  onward<T>(round: AgentRunRef, start: () => Promise<T>): Promise<T | undefined>;
}

/** What a round of a part is told. */
type PartTold = Pick<AgentStartRequest, "task"> & Partial<Pick<AgentStartRequest, "text_materials" | "queued" | "resume_answer" | "original_input">>;
/** How a round of a part is started beside what it is told. `request`: the key it starts under, once. `person`: their own words, which may use their fresh permission of the part. */
interface PartStart { request?: string; task_instruction?: AgentStartAuthority["task_instruction"]; check?(): void; person?: NonNullable<AgentStartRequest["original_input"]> }

/** Goes on by itself after a round that finished, or one the person stopped: what it handed out stands. */
const mayGoOn = (_of: DispatchConversation, latest: AgentRunView | null) => latest !== null && ["completed", "stopped", "cancelled"].includes(latest.phase);

const STATES: Partial<Record<AgentRunPhase, string>> = { "awaiting-input": "waiting-input", "awaiting-review": "waiting-review", "reconcile-required": "needs-check",
  paused: "paused", completed: "completed", failed: "failed", stopped: "stopped", cancelled: "cancelled" };

/**
 * The conversations of any plugin whose rounds the platform starts, as they hand work to roles (dispatch/port.ts). A part is a session of the
 * plugin's own: the platform opens it, starts each of its rounds and goes on with it by itself; the plugin declares nothing for it and never
 * has to know it. It works where the round that handed it out worked, on that round's model, as the role that was named, with no tool that
 * round did not have. What is kept is on the sessions themselves (`handed_out`, `handed_from`) and on the boards.
 */
export class PluginDispatches {
  readonly dispatches: Dispatches;
  readonly #adapter: AgentRuntimeAdapter;
  readonly #boards: AgentConversationBoardPort;
  /** Starts given to the runtime in this process: one that was is never sent again, whatever became of it. */
  readonly #sent = new Set<string>();
  readonly #listeners = new Set<(id: string) => void>();
  readonly #watchers = new Set<(id: string) => void>();
  /** What a page asked of a part, by its request: asked again, it is done once (dispatch/part-view.ts). */
  readonly requests = new Map<string, Promise<AgentSubagentRequestResult>>();
  readonly #followed = new Map<string, () => void>();
  /** Rounds stopped from here and not over yet: whose part, by the person (or, without one, by the conversation that handed it out), and that its step has ended too. */
  readonly #stopping = new Map<string, { readonly part: string; readonly person?: string; readonly over: Promise<void>; settle(): void }>();
  #closed = false;
  readonly #attached: Promise<void>;

  constructor(private readonly host: AgentHost, private readonly ports: PluginDispatchPorts, signal?: AbortSignal) {
    const adapter = host.adapter(RUNTIME), boards = adapter.collaboration?.boards;
    if (!boards) throw agentErrors.capability_unavailable("No task graph for delegation", { key: "common.error.invalid" }, { reason: "delegateBoard" });
    this.#adapter = adapter; this.#boards = boards;
    this.dispatches = new Dispatches(this.#scene(), mayGoOn);
    this.#attached = this.#attach(signal).catch(error => { if (!signal?.aborted) ports.failures.failed(ports.owner.install_id, error); });
    signal?.addEventListener("abort", () => this.close(), { once: true });
  }

  /** Nothing of it starts or is told any more. What still runs is being stopped, and is followed to its end: its place is the next one's (`#follow`). */
  close(): void {
    this.#closed = true;
    this.dispatches.close();
  }

  /** Whether this session is a part the platform carries on, not a conversation of the plugin's own. */
  async carries(session: string): Promise<boolean> {
    await this.#boards.handouts.load(session);
    return this.#conversation(session)?.handed_on !== undefined;
  }

  /**
   * What a round of `session` that starts now has of this: the tools it hands work to roles with (`hands`: it holds the hand-out tools), what
   * came back and was not told yet, and whether all of it still holds. A part's round has neither: it hands nothing on. `helpers`: what the
   * helpers whose question woke this round ask, answered with the same tool as what a part asks. `returned`: the helpers behind the Host's wait for
   * its parts, whose questions no round of it was started with.
   */
  async round(session: AgentSessionRef, hands: boolean, helpers: () => ChildInformation | undefined): Promise<{ delegate?: AgentDelegation; materials: readonly AgentTextMaterial[]; returned: readonly AgentSubagentReturn[]; check(): void; started(): Promise<void> } | undefined> {
    await this.#attached;
    const { handouts } = this.#boards, id = session.session_id;
    await handouts.load(id);
    const of = this.#conversation(id);
    if (!of || of.handed_on || !hands && !handouts.of(id).length) return undefined;
    // The person's words a part may be told again can be in the session this one went on from.
    for (const { instruction_session } of handouts.of(id)) if (instruction_session) await handouts.load(instruction_session);
    const checks: Array<() => void> = [], told: HandedBackNow = { delivered: [], unread: [], returned: [] };
    const materials = await this.dispatches.returns.material(of, checks, told), delegate = hands ? this.dispatches.tools(of) : undefined;
    const inform: AgentDelegation["inform"] = (work, ...answer) => {
      const asked = helpers();
      return asked?.works.some(one => one.work_id === work) ? asked.inform({ session_id: id, run_id: this.dispatches.scene.latestRun(of)! }, work, ...answer) : delegate!.inform!(work, ...answer);
    };
    return { ...(delegate ? { delegate: { ...delegate, inform } } : {}), materials, check: () => { for (const check of checks) check(); }, returned: told.returned, started: () => handouts.tell(id, { delivered: told.delivered, unread: told.unread }) };
  }

  /** A wait of a part's own is over (a command of its, a helper, a reply): it goes on as any conversation of a plugin does (`rounds/going-on.ts`), under what it was handed. */
  async goOn(session: PluginContinuation): Promise<AgentContinuationStartAnswer> {
    const part = this.#conversation(session.session_id);
    // What the person stopped goes on when they say so, and not before.
    if (!part || part.held === "stopped") return { later: { code: "agent.handout_changed" } };
    return await this.#onward(part, async () => {
      const { authority, taken } = await this.#under(part), answer = await goOn(this.host, session, this.ports.owner, authority);
      if ("run" in answer) await taken(answer.run);
      return answer;
    }) ?? { refused: { code: "agent.continuation_stopped" } };
  }

  /** The round a part works for: the one that handed it out, or that last called it back. None once the person went on with it in their own words. */
  #worksFor(part: DispatchConversation, handout: AgentHandout): AgentRunRef | undefined {
    if (!handout.pending && this.#boards.handouts.session(part.id)?.rounds.filter(round => round.given).at(-1)?.given?.person) return undefined;
    return handout.called_by ?? (handout.instruction_run && handout.instruction_session ? { session_id: handout.instruction_session, run_id: handout.instruction_run } : undefined);
  }
  /** Each round of a part but one the person starts themselves. */
  #onward<T>(part: DispatchConversation, start: () => Promise<T>): Promise<T | undefined> {
    const handout = handoutOf(this.#boards, this.dispatches.scene.parentOf(part), part);
    if (!handout) throw handoutChanged();
    const round = this.#worksFor(part, handout);
    return round ? this.ports.onward(round, start) : start();
  }
  /** The same for a helper of `round`, be that one of a part or of the conversation itself. */
  async onward<T>(round: AgentRunRef, start: () => Promise<T>): Promise<T | undefined> {
    await this.#boards.handouts.load(round.session_id);
    const of = this.#conversation(round.session_id);
    return of?.handed_on ? this.#onward(of, start) : this.ports.onward(round, start);
  }

  /** The person answered what a part asks, or the conversation that handed it out did. A question kept over a restart has no round left to take the answer: the next one does. */
  async answer(part: DispatchConversation, run: AgentRunRef, control: Parameters<AgentRuntimeAdapter["control"]>[1] & { kind: "answer" }, assertCurrent: () => void, from?: Parameters<AgentRuntimeAdapter["control"]>[2]): Promise<AgentRunRef> {
    const parked = (await this.#adapter.read(run)).awaiting_input.find(question => question.pending_id === control.pending_id)?.parked;
    assertCurrent();
    await this.#adapter.control(run, control, from);
    if (!parked) return run;
    const queued = queuedAnswerFor((await this.#adapter.readSession(this.#ref(part.id))).queued_inputs, run.run_id, control.pending_id);
    if (!queued) throw handoutChanged();
    return (await this.#start(part, { task: JSON.stringify({ event: "parked_question_answered" }), queued: "carry",
      resume_answer: { run_id: run.run_id, pending_id: control.pending_id, queued_input_id: queued.input_id } }, { task_instruction: PARKED_ANSWER })).ref;
  }

  /** The person goes on with a part that ended, beside what it did (`placeRound`): in their own words, or once more with what it was handed. */
  async goOnFor(part: DispatchConversation, { request_id, text }: { request_id: string; text?: string }, control: AgentActionReviewControl): Promise<AgentRunRef> {
    const task = text ?? this.#boards.handouts.session(part.id)?.rounds.filter(round => round.given && !round.given.person).at(-1)?.given?.text;
    if (!task) throw handoutChanged();
    const given = { input_id: request_id, text: task, written_by: text === undefined ? "host" as const : "person" as const, occurred_at: new Date().toISOString() };
    const { ref } = await this.dispatches.placeRound(part, control, () => this.#start(part, { task, original_input: given }, { person: given, ...(text === undefined ? { task_instruction: ASSIGNMENT } : {}), check: () => { requireSynchronous(control.assertCurrent()); } }));
    return ref;
  }

  /** What a round of this session handed out, each as it stands now. `works_for`: the round it is at work for, if not for the person. */
  async parts(session: string) {
    await this.#boards.handouts.load(session);
    const parent = this.#conversation(session);
    if (!parent) return [];
    return Promise.all(this.dispatches.returns.parts(this.#boards, parent).map(async ({ part, handout }) => {
      await this.#boards.handouts.load(part.id);
      return { part, handout, title: this.#boards.handouts.session(part.id)?.handed_from?.as?.title, state: await this.dispatches.scene.state(part), works_for: this.#worksFor(part, handout)?.run_id };
    }));
  }

  /** What a part's round waits for the person's yes on. */
  async approvals(run: AgentRunRef | undefined): Promise<Array<{ pending_id: string }>> {
    return run ? this.host.reviews.list(this.ports.owner.project_id, "pending").flatMap(review => review.run?.run_id === run.run_id ? [{ pending_id: review.review_id }] : []) : [];
  }

  /** Hear each change of a part's round, its content included. */
  watch(changed: (id: string) => void): () => void {
    this.#watchers.add(changed);
    return () => { this.#watchers.delete(changed); };
  }

  /** Stop the round of a part that is under way, or end what no round of it is at. A round being stopped writes nothing more, so its step is ended once it is over (`#follow`). */
  async #stopRound(part: DispatchConversation, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">, person?: string): Promise<void> {
    const latest = (await this.#adapter.readSession(this.#ref(part.id))).latest_run;
    control.assertCurrent();
    if (!latest || isTerminalAgentPhase(latest.phase)) return this.#endOpen(part, control, person);
    const { run_id } = latest.ref;
    let settle!: () => void;
    const over = new Promise<void>(resolve => { settle = resolve; });
    this.#stopping.set(run_id, { part: part.id, ...(person ? { person } : {}), over, settle });
    try { await this.#adapter.control(latest.ref, { kind: "stop" }); } catch (error) { this.#stopping.delete(run_id); throw error; }
  }

  #endOpen(part: DispatchConversation, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">, person?: string): Promise<void> {
    return this.dispatches.endOpen(part, "This subtask was stopped", person, control);
  }

  /** The person puts a conversation away: what it handed out (`rounds`: what works for these alone) and is not done ends first, and nothing of that starts a turn of it. */
  async end(session: string, control: AgentActionReviewControl, rounds?: readonly AgentRunRef[]): Promise<void> {
    const all = await this.parts(session), parts = rounds ? all.filter(({ works_for }) => rounds.some(round => round.run_id === works_for)) : all;
    const of = this.#conversation(session);
    if (!of?.board || of.handed_on || !parts.length) return;
    if (parts.length === all.length) await inHandoutEffect(this.#adapter, control, () => this.#boards.hold({ taskboard_id: of.board!, note: "The user put this conversation away" }));
    for (const { part } of parts) await this.stop(part, control);
    const over = [...this.#stopping.values()].flatMap(one => parts.some(({ part }) => part.id === one.part) ? [one.over] : []);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([Promise.all(over), new Promise<void>(resolve => { timer = setTimeout(resolve, STOPS_WITHIN_MS); })]); } finally { clearTimeout(timer); }
  }

  /**
   * The person stops a part, however it stands: one whose turn has not come is withdrawn, a round under way ends, and one that waits for
   * something of its own waits no more. It stays stopped until they go on with it, and the conversation that handed it out is told so.
   */
  async stop(part: DispatchConversation, control: AgentActionReviewControl): Promise<void> {
    const board = this.dispatches.scene.parentOf(part)?.board, handout = await this.dispatches.handout(part);
    if (!board || !handout || !openSteps(partSteps(await this.#boards.read(board), handout.node_id)).length) return;
    await inHandoutEffect(this.#adapter, control, () => this.#hold(part, true));
    await this.dispatches.starts.withdraw(part, control);
    await this.#stopRound(part, control, this.ports.owner.actor_id);
  }

  /** Kept with the part, beside whose it is: it stays stopped over a restart. */
  async #hold({ id }: DispatchConversation, stopped: boolean): Promise<void> {
    const { handouts } = this.#boards, from = handouts.session(id)?.handed_from;
    if (!from || Boolean(from.stopped) === stopped) return;
    const { stopped: _held, ...rest } = from;
    await handouts.adopt(id, stopped ? { ...rest, stopped } : rest);
  }

  readonly #ref = (session_id: string): AgentSessionRef => ({ runtime_id: RUNTIME, session_id });

  #conversation(id: string): DispatchConversation | undefined {
    const at = this.#boards.handouts.session(id), { owner } = this.ports;
    if (!at || at.owner.project_id !== owner.project_id || at.owner.plugin_id !== owner.plugin_id || at.owner.install_id !== owner.install_id || at.owner.actor_id !== owner.actor_id) return undefined;
    const from = at.handed_from;
    return { id, title: at.title, session_id: id, space: owner.project_id, ...(at.board ? { board: at.board } : {}), ...(from ? { handed_on: from.board } : {}),
      ...(from?.stopped ? { held: "stopped" as const } : {}), role: from?.as ?? null };
  }

  /** The role of the plugin's a conversation stands on its permission with: the one it was handed out in, or hands out in. */
  async #roleOf(of: DispatchConversation): Promise<string | undefined> {
    const { handouts } = this.#boards, at = handouts.session(of.id), last = handouts.of(of.id).at(-1), from = last?.instruction_session ?? of.id;
    if (at?.handed_from) return at.handed_from.role_id;
    await handouts.load(from);
    return (handouts.session(from)?.rounds.find(round => round.run_id === last?.instruction_run) ?? at?.rounds.at(-1))?.role_id;
  }

  /** The round that handed `part` out: where its rounds work, on what model, and what they may use at most. */
  async #handedIn(part: DispatchConversation): Promise<AgentRunView> {
    const handout = handoutOf(this.#boards, this.dispatches.scene.parentOf(part), part);
    if (!handout?.instruction_run || !handout.instruction_session) throw handoutChanged();
    return this.#adapter.read({ session_id: handout.instruction_session, run_id: handout.instruction_run });
  }

  /** What a round of a part starts under: what the round that handed it out had, and nothing more, checked again for as long as it runs. `taken`: the runtime took the round. */
  async #under(part: DispatchConversation, also: PartStart = {}) {
    const { starts } = this.dispatches, { owner, slots } = this.ports, { check, accepted } = await starts.guardRound(part, also.person !== undefined);
    const round = await this.#handedIn(part), { frozen } = round;
    // What the call that handed it out carried is that call's: the person's words in it, what a schedule or an outside task told it, who made it,
    // and the side panel, which no part has (S-surface-round).
    const { original_input: _words, round_instructions: _told, executor_task: _task, startedBy: _starter, sidePanel: _panel, ...authority } = await this.ports.authorize();
    const current = (purpose?: "stop-record") => { this.ports.assertActive(); check(purpose); };
    const under: AgentStartAuthority = { ...authority, within: frozen, ...(authority.actions ? { actions: async (runtime, round) => ({ ...withinCharacter(await authority.actions!(runtime, round), frozen.character), reader: "work" as const }) } : {}),
      ...(also.task_instruction ? { task_instruction: also.task_instruction } : {}),
      ...(also.person ? { original_input: { ...also.person, install_id: owner.install_id } } : {}),
      assertBeforeStart: () => {
        requireSynchronous(authority.assertBeforeStart?.()); this.ports.assertMayStart(); current(); also.check?.();
        if (!also.person && this.#conversation(part.id)?.held === "stopped") throw handoutChanged("The person stopped it");
      },
      beforeDispatch: async () => { await slots.enter(part.id); current(); return authority.beforeDispatch?.(); },
      assertBeforeDispatch: purpose => { requireSynchronous(authority.assertBeforeDispatch?.(purpose)); current(purpose); },
      handing: () => { if (also.request) this.#sent.add(also.request); } };
    return { round, authority: under, taken: async (run: AgentRunRef) => { this.#follow(part.id, run); await accepted(); if (also.person) await this.#hold(part, false); } };
  }

  /** Start a round of a part that is told something: its assignment, an answer, the person's words. Each is started alike. */
  async #start(part: DispatchConversation, told: PartTold, also: PartStart = {}): Promise<AgentRunHandle> {
    const start = () => this.#startNow(part, told, also), handle = also.person ? await start() : await this.#onward(part, start);
    if (!handle) throw agentErrors.delegation_ended("The work this part is for was stopped or taken back", { key: "workbench.agent-host.error.grant-ended" });
    return handle;
  }
  async #startNow(part: DispatchConversation, told: PartTold, also: PartStart): Promise<AgentRunHandle> {
    const { round, authority, taken } = await this.#under(part, also), { role } = part;
    const handle = await this.host.start(RUNTIME, { ...this.ports.owner, session: this.#ref(part.id), session_title: part.title, ...startedLike(round, withDefaults(authority.manifest).conversation),
      ...(role ? { character: dispatchRole(authority.roles?.() ?? null, role.id).ref } : {}), ...(round.frozen.action_gateway ? { action_gateway: true } : {}), ...told }, authority);
    await taken(handle.ref);
    return handle;
  }

  /** Every change of a part's round is heard here: its place in line, what it asks, and that it is over. */
  #follow(id: string, run: AgentRunRef): void {
    this.#followed.get(id)?.();
    let last: AgentRunPhase | undefined;
    const off = this.#adapter.observe(run, view => {
      if (!this.#closed) for (const watcher of [...this.#watchers]) watcher(id);
      if (view.phase === last) return;
      last = view.phase;
      const part = this.#conversation(id), over = isTerminalAgentPhase(view.phase);
      this.ports.slots.phase(id, run.run_id, view.phase);
      const stopping = over ? this.#stopping.get(run.run_id) : undefined;
      if (over) { this.#followed.get(id)?.(); this.#followed.delete(id); this.#stopping.delete(run.run_id); }
      if (this.#closed) { stopping?.settle(); return; }
      for (const listener of [...this.#listeners]) listener(id);
      if (!part) { stopping?.settle(); return; }
      if (view.phase === "awaiting-input") this.dispatches.returns.asked(part);
      if (!over) return;
      const settled = stopping ? this.#endOpen(part, checked(() => { this.ports.assertActive(); }), stopping.person) : Promise.resolve();
      void settled.then(() => this.dispatches.returns.roundEnded(part)).catch(error => { if (!this.dispatches.returns.over) this.ports.failures.failed(id, error); })
        .finally(() => stopping?.settle());
    });
    this.#followed.set(id, off);
  }

  /** The installation runs here, now or again: what waits for its turn is queued, what still asks is heard, and what came back goes on. */
  async #attach(signal?: AbortSignal): Promise<void> {
    const parents = (await this.#boards.handouts.parents(this.ports.owner)).flatMap(id => this.#conversation(id) ?? []);
    for (const parent of parents) for (const { part } of this.dispatches.returns.parts(this.#boards, parent)) {
      const latest = (await this.#adapter.readSession(this.#ref(part.id))).latest_run;
      if (latest && !isTerminalAgentPhase(latest.phase) && !signal?.aborted) this.#follow(part.id, latest.ref);
    }
    await this.dispatches.returns.attach(parents, signal);
  }

  #scene(): DispatchScene {
    const { host, ports } = this, { owner } = ports, adapter = this.#adapter, { handouts } = this.#boards;
    return {
      slots: ports.slots, failures: ports.failures, limits: ports.limits, host: async () => host,
      conversation: id => this.#conversation(id),
      parentOf: part => { const id = part.handed_on && handouts.conversationOf(part.handed_on); return id ? this.#conversation(id) : undefined; },
      permission: async (of, accepting) => {
        const grants = host.workDelegations(RUNTIME), generation = (await ports.authorize()).sessionInstallation?.generation, role_id = await this.#roleOf(of);
        if (!grants || !generation || !role_id) throw handoutChanged();
        const subject = { kind: "work" as const, actor_id: owner.actor_id, project_id: owner.project_id, work: { owner_id: owner.plugin_id, id: of.id },
          executor: { plugin_id: owner.plugin_id, install_id: owner.install_id, installation_generation: generation, role_id } };
        if (accepting) await grants.ensureWork(subject, { assertCurrent: accepting, beforeEffect: accepting });
        const grant = await grants.permission(subject);
        return { version: grant.version, assertCurrent: () => { ports.assertActive(); grant.assertCurrent(); }, stoppedByPerson: () => grant.stoppedByPerson() };
      },
      holdParent: async (parent, round) => {
        const issuer = await this.dispatches.scene.permission(parent);
        return () => { round?.throwIfAborted(); issuer.assertCurrent(); };
      },
      roles: async () => (await ports.authorize()).roles?.() ?? null,
      open: async (parent, { title, as }, assertCurrent) => {
        const at = handouts.session(parent.id), round = at?.rounds.at(-1), authority = await ports.authorize();
        if (!round || !parent.board) throw handoutChanged();
        const { session_id } = await host.createSession(RUNTIME, { ...owner, title, role_id: round.role_id }, { ...authority, assertBeforeStart: () => { requireSynchronous(authority.assertBeforeStart?.()); ports.assertMayStart(); assertCurrent(); } });
        assertCurrent();
        await handouts.adopt(session_id, { board: parent.board, role_id: round.role_id, as: as ? { id: characterRefKey(as.ref), character_id: as.character_id, title: as.title } : null });
        return { part: this.#conversation(session_id)!, instruction_run: round.run_id };
      },
      // It never ran, and nothing shows it: what is left is an empty session of the project's, which goes with the project.
      discard: () => {},
      session: async part => part,
      // What it was handed holds for all of its rounds, and is given in this one alone.
      start: (part, { brief, acceptance, materials }: DispatchInput, request, check) => this.#start(part, { task: brief, original_input: { input_id: request, text: brief, written_by: "host", occurred_at: new Date().toISOString() },
        text_materials: [...(acceptance ? [planTextMaterial({ told_once: true, material_id: "assignment", title: "What counts as done", text: acceptance })] : []),
          ...materials.map(({ title, text }, index) => planTextMaterial({ told_once: true, material_id: `delegated-${index + 1}`, title, text }))] }, { request, check, task_instruction: ASSIGNMENT }),
      startOf: (part, request, run) => run ? handouts.session(part.id)?.rounds.some(round => round.run_id === run) ? "this" : "other" : this.#sent.has(request) ? "other" : "none",
      stop: (part, assertCurrent) => this.#stopRound(part, checked(assertCurrent)),
      // The person's stop is on the part itself (`stop`); why another never ran is on its record.
      hold: () => {}, blocked: (_part, error, key) => ports.failures.failed(key, error),
      state: async part => {
        const view = await adapter.readSession(this.#ref(part.id)), parent = this.dispatches.scene.parentOf(part), phase = view.latest_run?.phase, handout = handoutOf(this.#boards, parent, part);
        if (ports.slots.waiting(part.id) || handout?.pending && ports.slots.reserved(part.id)) return "queued";
        // It waits for a turn that will not come: what it was handed out under ended or changed meanwhile.
        if (handout?.pending) return "needs-check";
        const unstarted = handout?.unstarted && parent?.board ? unstartedOf(handout, partSteps(await this.#boards.read(parent.board), handout.node_id)) : undefined;
        if (unstarted && !unstarted.before) return unstarted.state;
        if (this.#conversation(part.id)?.held === "stopped" && (!phase || isTerminalAgentPhase(phase))) return "stopped";
        // One the Host stopped with a question open is still the person's to answer, not something to check.
        if (view.recovery && phase !== "awaiting-input") return "needs-check";
        // Its round is over and its step is not: it waits for something of its own, and goes on by itself.
        if (phase === "completed" && parent?.board && handout && openSteps(partSteps(await this.#boards.read(parent.board), handout.node_id)).length) return "running";
        return phase ? STATES[phase] ?? "running" : "idle";
      },
      reply: async (part, run_id) => {
        const { phase, turns } = await adapter.read({ session_id: part.id, run_id }), said = turns.filter(turn => turn.kind === "assistant" && turn.text.trim()).at(-1);
        return { run_id, phase, ...(said ? { text: said.text } : {}) };
      },
      watch: (parts, changed) => {
        const listener = (id: string) => { if (parts.includes(id)) changed(id); };
        this.#listeners.add(listener);
        return () => { this.#listeners.delete(listener); };
      },
      words: (parent, handout) => [
        ...(handouts.session(handout.instruction_session ?? parent.id)?.rounds ?? []).flatMap(round => round.given?.person && round.run_id === handout.instruction_run ? [{ key: "instruction/" + round.run_id, text: round.given.text }] : []),
        ...(handouts.session(handout.part_id)?.rounds ?? []).flatMap(round => round.given && !round.given.person ? [{ key: "brief/" + round.run_id, text: round.given.text }] : [])],
      answer: async (part, run, answer, assertCurrent, from) => { await this.answer(part, run, { kind: "answer", ...answer }, assertCurrent, from); },
      latestRun: of => handouts.session(of.id)?.rounds.at(-1)?.run_id,
      authority: () => ports.authorize(),
      callBack: async (parent, run, id, input, assertCurrent) => {
        const [session, round, authority] = await Promise.all([adapter.readSession(this.#ref(parent.id)), adapter.read(run), ports.authorize()]), execution = sessionSubagentExecution(host, authority, session, round);
        return adapter.subagents!.command!(run, id, input, { actor_id: owner.actor_id, execution: { ...execution, assertBeforeStart: () => { assertCurrent(); execution.assertBeforeStart?.(); } } });
      },
    };
  }
}
