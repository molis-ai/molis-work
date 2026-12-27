import { requireSynchronous, type WorkExecutorNews, type WorkExecutorRunControl, type WorkExecutorSessionState } from "@molis-ai/molis-work-contracts/platform/actions";
import { characterRefKey } from "@molis-ai/molis-work-contracts/modules/characters";
import { openWaits, queuedByPerson, type AgentCollaborationOpenWait, type AgentCollaborationSessionView, type AgentCollaborationWait, type AgentContinuationStartAnswer, type AgentConversationBoardPort, type AgentHandout, type AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentRoundOver, isTerminalAgentPhase, planTextMaterial, stoppedByPerson, type AgentActionReviewControl, type AgentCreateSessionRequest, type AgentDelegation, type AgentRunHandle, type AgentRunPhase, type AgentRunRef, type AgentRunView, type AgentRuntimeAdapter, type AgentSessionOwner, type AgentSessionRef, type AgentStartInput, type AgentStartRequest, type AgentSubagentRequestResult, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { queuedAnswerFor, type AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { PluginContinuation } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentHost, AgentStartAuthority } from "../index.js";
import { sendSupplement, type SuppliedWords } from "../agent-actions.js";
import type { ChildInformation } from "../delegation-facts.js";
import { agentErrors } from "../errors.js";
import { withinCharacter } from "../rounds/character-scope.js";
import { ASSIGNMENT, PARKED_ANSWER } from "../run-prompts.js";
import { standingRole, withDefaults } from "../rounds/declaration.js";
import { goesOnLike, startedLike } from "../rounds/goes-on-like.js";
import { asChosen, goOn, pickedSince } from "../rounds/going-on.js";
import { roleWorksInFolder, sessionSubagentExecution } from "../run-start.js";
import { Dispatches } from "./dispatch.js";
import { eachRound, openPart, openThere, replyIn, rolesFor, standingThere, standsAt, stopAll, stopThere, takenState } from "./hand-over.js";
import { callerTells, newsHere, newsOfPart } from "./news.js";
import { answering, calledBy, checked, handoutChanged, handoutOf, inHandoutEffect, lastBegun, nextOf, openSteps, partSteps, standsAs, unstartedOf, workOfRound, worksFor, theirOwn } from "./parts.js";
import { tellsOf, type DispatchConversation, type DispatchInput, type DispatchScene, type DispatchTaken, type DispatchTakers, type HandedBackNow } from "./port.js";
import { dispatchRole } from "./roles.js";

const RUNTIME = "prologue";
/** What a round is told that takes up the person's answer to a question whose round had ended. */
const PARKED_TASK = JSON.stringify({ event: "parked_question_answered" });

/** A round that is stopped is over in a moment. One that takes longer holds up nobody who puts its conversation away. */
const STOPS_WITHIN_MS = 10_000;

/** What a running installation gives for the conversations of its Agent in one project. Nothing in it is the plugin's own code. */
export interface PluginDispatchPorts {
  readonly owner: AgentSessionOwner;
  readonly slots: DispatchScene["slots"];
  readonly failures: DispatchScene["failures"];
  readonly limits: DispatchScene["limits"];
  /** The other plugins of the space that take work (dispatch/hand-over.ts). */
  readonly takers?: DispatchTakers;
  /** Throws once the installation is stopped, removed or no longer granted (C-09). */
  assertActive(): void;
  /** Throws while the person does not let the plugin start rounds (`action:agent.run.start`): asked in the step that hands one of a part's over, as for the plugin's own. */
  assertMayStart(): void;
  /**
   * Tells the person what a part of `of` comes to, once; null: what was told of it is over. One of the plugin's own is told of as itself: `of` and
   * `part` are the same. `since`: it has been so since then, with nobody here to tell it. What is no news any more by now is not told anew.
   */
  tell(of: DispatchConversation, part: DispatchConversation, news: WorkExecutorNews | null, since?: string): void;
  /** How the last round of one of the plugin's own ended is old news: another began, or the person put it away. */
  passed(of: DispatchConversation): void;
  /** One of the plugin's own conversations began a round, or stands otherwise than before: its pages read them again. */
  changed(): void;
  /** What it may start now, outside any call of its own. `part`: for a round of that part, whose role may have rules of its own. */
  authorize(part?: DispatchConversation): Promise<AgentStartAuthority>;
  /**
   * What the person chose for the role a part works as (its model, its effort, its budget), over what the round that handed it out runs with.
   * Read as each of its rounds starts, never from what a model said. Absent, or nothing chosen: as that round.
   */
  chosenFor?(part: DispatchConversation): Pick<AgentStartRequest, "model_selection" | "reasoning_effort" | "budget"> | undefined;
  /**
   * Has a round of a part start, as far as the work it is for may still go on: `undefined`, with nothing started, once what another plugin handed over
   * (S-agent-works) was stopped or taken back. `round`: that of the conversation the part works for.
   */
  onward<T>(round: AgentRunRef, start: () => Promise<T>): Promise<T | undefined>;
}

/** What a round of a part is told. */
type PartTold = Pick<AgentStartRequest, "task"> & Partial<Pick<AgentStartRequest, "text_materials" | "queued" | "resume_answer" | "continued_from" | "original_input">>;
/** What a round of a conversation of the plugin's own is told by whoever handed it the work. `action_gateway`: said to be none, it is given nothing of the space. */
export type OwnTold = PartTold & Pick<AgentStartRequest, "material_notice_offsets" | "skills"> & { readonly action_gateway?: true | undefined };
/** What a round of one is asked to do (`WorkExecutorRunControl`). */
export type OwnControl = WorkExecutorRunControl extends infer Control ? Control extends unknown ? Omit<Control, "session_id"> : never : never;
/** The call that asks: whether it stands (`control`), what a round may start with under it (`authority`), and whose words it brings. */
export interface OwnCall { readonly control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">; readonly authority: AgentStartAuthority; readonly words: SuppliedWords }
/** How a round of a part is started beside what it is told. `request`: the key it starts under, once. `person`: their own words, which may use their fresh permission of the part. */
interface PartStart { request?: string; task_instruction?: AgentStartAuthority["task_instruction"]; check?(): void; person?: NonNullable<AgentStartRequest["original_input"]> }

const STATES: Partial<Record<AgentRunPhase, string>> = { "awaiting-input": "waiting-input", "awaiting-review": "waiting-review", "reconcile-required": "needs-check",
  paused: "paused", completed: "completed", failed: "failed", stopped: "stopped", cancelled: "cancelled" };

/**
 * The conversations of any plugin whose rounds the platform starts, as they hand work to roles (dispatch/port.ts). A part is a session of the
 * plugin's own: the platform opens it, starts each of its rounds and goes on with it by itself; the plugin declares nothing for it and never
 * has to know it. It works where the round that handed it out worked, on that round's model unless the person chose another for the role
 * (`chosenFor`), as the role that was named, with no tool that round did not have. What is kept is on the sessions themselves (`handed_out`, `handed_from`) and on the boards. A part whose role works in
 * another plugin is that plugin's conversation: it runs its own rounds, and only what is started, answered or stopped from here goes through it.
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
  /** Parts in another plugin whose rounds are heard as they start there. */
  readonly #taken = new Map<string, () => void>();
  /** Rounds stopped from here and not over yet: whose part, by the person (or, without one, by the conversation that handed it out), and that its step has ended too. */
  readonly #stopping = new Map<string, { readonly part: string; readonly person?: string; readonly over: Promise<void>; settle(): void }>();
  #closed = false;
  readonly #attached: Promise<void>;

  constructor(private readonly host: AgentHost, private readonly ports: PluginDispatchPorts, signal?: AbortSignal) {
    const adapter = host.adapter(RUNTIME), boards = adapter.collaboration?.boards;
    if (!boards) throw agentErrors.capability_unavailable("No task graph for delegation", { key: "common.error.invalid" }, { reason: "delegateBoard" });
    this.#adapter = adapter; this.#boards = boards;
    this.dispatches = new Dispatches(this.#scene());
    const unheard = (error: unknown) => { if (!signal?.aborted) ports.failures.failed(ports.owner.install_id, error); };
    this.#attached = this.#attach(signal).catch(unheard);
    void this.#lookAgain(signal).catch(unheard);
    signal?.addEventListener("abort", () => this.close(), { once: true });
  }

  /**
   * Nothing of it starts or is told any more. What still runs is being stopped, and is followed to its end: its place is the next one's (`#follow`).
   * What other plugins took of its work goes on while it only sleeps (`kept.ts`), and ends where it is turned off (`turned-off.ts`).
   */
  close(): void {
    this.#closed = true;
    this.dispatches.close();
    for (const heard of [this.#taken, this.#waiting]) { for (const off of heard.values()) off(); heard.clear(); }
  }

  /** Whether this session is a part the platform carries on, not a conversation of the plugin's own. One another plugin took is that plugin's own. */
  async carries(session: string): Promise<boolean> {
    await this.#boards.handouts.load(session);
    const of = this.#conversation(session);
    return of?.handed_on !== undefined && !of.taken;
  }

  /**
   * What a round of `session` that starts now has of this: the tools it hands work to roles with (`hands`: it holds the hand-out tools), what
   * came back and was not told yet, and whether all of it still holds. A part's round has neither: it hands nothing on (`part`: it is one of a
   * conversation this plugin took, for what it was handed). `helpers`: what the
   * helpers whose question woke this round ask, answered with the same tool as what a part asks. `returned`: the
   * helpers behind the Host's wait for its parts, whose questions no round of it was started with.
   */
  async round(session: AgentSessionRef, part: boolean, hands: boolean, helpers: () => ChildInformation | undefined): Promise<{ delegate?: AgentDelegation; roles?(): ReturnType<typeof rolesFor>; materials: readonly AgentTextMaterial[]; returned: readonly AgentSubagentReturn[]; check(): void; started(): Promise<void> } | undefined> {
    await this.#attached;
    const { handouts } = this.#boards, id = session.session_id;
    await handouts.load(id);
    const of = this.#conversation(id);
    if (!of || of.handed_on || part || !hands && !handouts.of(id).length) return undefined;
    // The person's words a part may be told again can be in the session this one went on from.
    for (const { instruction_session } of handouts.of(id)) if (instruction_session) await handouts.load(instruction_session);
    const checks: Array<() => void> = [], told: HandedBackNow = { delivered: [], unread: [], returned: [] };
    const materials = await this.dispatches.returns.material(of, checks, told), delegate = hands ? this.dispatches.tools(of) : undefined;
    const inform: AgentDelegation["inform"] = (work, ...answer) => {
      const asked = helpers();
      return asked?.works.some(one => one.work_id === work) ? asked.inform({ session_id: id, run_id: this.dispatches.scene.latestRun(of)! }, work, ...answer) : delegate!.inform!(work, ...answer);
    };
    return { ...(delegate ? { delegate: { ...delegate, inform }, roles: () => rolesFor(this.dispatches.scene, of) } : {}), materials, check: () => { for (const check of checks) check(); }, returned: told.returned, started: async () => { await handouts.tell(id, { delivered: told.delivered, unread: told.unread }); this.#afterTurn(id, told); } };
  }

  /**
   * Opens a conversation of the plugin's own: one a round of it hands out (`#scene`), or one it is handed itself, by the person or by another
   * plugin, with nothing of this plugin's above it. What is said of its rounds stays with it.
   */
  async open({ title, role_id, directory, done_when, asked_in }: Pick<AgentCreateSessionRequest, "title" | "role_id" | "directory" | "done_when" | "asked_in">, authority: AgentStartAuthority): Promise<DispatchConversation> {
    const { session_id } = await this.host.createSession(RUNTIME, { ...this.ports.owner, title, ...(role_id === undefined ? {} : { role_id }), ...(directory === undefined ? {} : { directory }), ...(done_when === undefined ? {} : { done_when }), ...(asked_in === undefined ? {} : { asked_in }) }, authority);
    return this.#conversation(session_id)!;
  }

  /** One of the plugin's own, by its id. What it handed to a role is that conversation's, and what another plugin took is that plugin's. */
  async own(session_id: string): Promise<DispatchConversation> {
    await this.#boards.handouts.load(session_id);
    const of = this.#isOwn(session_id);
    if (!of) throw agentErrors.session_unknown("Session not found in this project", { key: "workbench.agent-host.error.session-missing" });
    return of;
  }

  /** Where one of its own stands, and how its next round starts. */
  async standing({ id, space }: DispatchConversation): Promise<{ readonly state: WorkExecutorSessionState; readonly role_id?: string; readonly directory?: string }> {
    const { state } = await standsAt(this.#record, space, id), { latest_run } = await this.#adapter.readSession(this.#ref(id));
    const next = nextOf(this.#boards.handouts, id), role_id = next?.role_id ?? latest_run?.frozen.role_id, directory = (next?.directory ?? latest_run?.frozen.directory)?.canonical_path;
    return { state, ...(role_id ? { role_id } : {}), ...(directory ? { directory } : {}) };
  }

  /** One the person put away takes no more work, and no word of how it would. */
  async #open(id: string): Promise<void> {
    if ((await this.#adapter.sessionLifecycle!.read(this.#ref(id))).view.state === "archived") throw agentErrors.handout_state("The conversation was put away", { key: "workbench.agent-host.error.conversation-archived" });
  }

  /** The next round somebody starts in it is one of this role. What it goes on with by itself before that stays with the role it had. */
  async startsAs({ id }: DispatchConversation, role_id: string): Promise<void> {
    const { handouts } = this.#boards;
    await this.#open(id);
    await handouts.expect(id, { ...nextOf(handouts, id), after: lastBegun(handouts, id), role_id });
  }

  /**
   * Starts the next round of one of its own, for whoever handed it the work: as the role that was said for it, else as its last round was started.
   * `authority`: of the call that asks.
   */
  async startOwn({ id, title }: DispatchConversation, told: OwnTold, authority: AgentStartAuthority): Promise<AgentRunRef> {
    await this.#open(id);
    const { latest_run } = await this.#adapter.readSession(this.#ref(id)), rules = withDefaults(authority.manifest), next = nextOf(this.#boards.handouts, id);
    const { directory: last, ...like } = latest_run ? startedLike(latest_run, rules.conversation) : { directory: undefined };
    const role = standingRole(rules, next?.role_id, latest_run?.frozen.role_id), directory = next?.directory ?? last;
    const { ref } = await this.host.start(RUNTIME, { ...this.ports.owner, session: this.#ref(id), session_title: title, queued: "carry", ...like, ...(role ? { role_id: role.role_id } : {}),
      ...(directory && role && roleWorksInFolder(role) ? { directory } : {}), action_gateway: true, ...told }, authority);
    return ref;
  }

  /**
   * An answer was given to a question whose round had ended with it open: the next round takes it up, with all that round had, or as the role
   * that was chosen for it since. Whoever answered, on whichever page, starts nothing themselves.
   */
  async takeUp({ id, title }: DispatchConversation, run_id: string, pending_id: string, authority: AgentStartAuthority): Promise<AgentRunRef> {
    await this.#open(id);
    const asked = { session_id: id, run_id }, resume_answer = await this.#queuedAnswer(id, run_id, pending_id), rules = withDefaults(authority.manifest);
    const { directory, ...like } = goesOnLike(await this.#adapter.read(asked), rules.conversation), role = standingRole(rules, nextOf(this.#boards.handouts, id)?.role_id, like.role_id)!, { chosen, saw_pick } = await pickedSince(this.#adapter, id, run_id);
    const { ref } = await this.host.start(RUNTIME, { ...this.ports.owner, session: this.#ref(id), session_title: title, ...like, ...asChosen(chosen, role.role_id, authority, this.ports.owner), role_id: role.role_id, ...(directory && roleWorksInFolder(role) ? { directory } : {}),
      task: PARKED_TASK, queued: "carry", resume_answer, continued_from: asked } as AgentStartInput & AgentSessionOwner, { ...authority, goes_on: "answer", saw_pick, task_instruction: PARKED_ANSWER });
    return ref;
  }

  /**
   * Has a round of one of its own do something. What has it work on is asked for as a start is; what has it do less is never refused for a right
   * that was taken away, a stop least of all.
   */
  async controlOwn(of: DispatchConversation, { run_id, ...given }: OwnControl, { control, authority, words }: OwnCall): Promise<AgentSteerReceipt | undefined> {
    const run = { session_id: of.id, run_id }, adapter = this.#adapter, over = () => agentErrors.message_closed("The round has ended", { key: "workbench.agent-host.error.round-ended" });
    const may = { beforeEffect: async () => { await authority.beforeStart?.(); }, assertCurrent: () => { requireSynchronous(authority.assertBeforeStart?.()); } };
    if (given.kind === "stop") { if (!await this.stopOwn(of, run_id, control)) throw over(); return undefined; }
    if (!(await adapter.readSession(this.#ref(of.id))).runs.some(one => one.run_id === run_id)) throw agentErrors.run_unknown("Round not found in this conversation", { key: "workbench.agent-host.error.session-missing" });
    if (given.kind === "steer") { const { kind: _kind, ...send } = given; return sendSupplement(adapter, run, send, this.ports.owner.install_id, words, may); }
    if (given.kind === "withdraw") { await control.beforeEffect(); await adapter.inputs!.withdraw!(run, given.input_id, () => { requireSynchronous(control.assertCurrent()); }); return undefined; }
    const round = await adapter.read(run);
    if (agentRoundOver(round)) throw over();
    if (given.kind !== "answer") { const { kind } = given; await inHandoutEffect(adapter, kind === "pause" ? control : may, () => adapter.control(run, { kind })); return undefined; }
    const { continue_after_answer, ...answer } = given, parked = round.awaiting_input.some(question => question.pending_id === answer.pending_id && question.parked);
    await inHandoutEffect(adapter, may, () => adapter.control(run, answer));
    if (parked && continue_after_answer !== false) await this.takeUp(of, run_id, answer.pending_id, authority);
    return undefined;
  }

  /**
   * The person stops one of its own, seen at `run_id`: that round, or what it waits for after it, so it goes on by itself no more. What it started
   * beside itself, a command in the background or a part it handed on, is stopped on its own (the person, 2026-12-22). Answers whether there was
   * anything: another round that began since is not what they meant.
   */
  async stopOwn({ id, space }: DispatchConversation, run_id: string, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">): Promise<boolean> {
    if ((await this.#adapter.readSession(this.#ref(id))).latest_run?.ref.run_id !== run_id) return false;
    return await stopAll(this.#adapter, { space, session_id: id, actor_id: this.ports.owner.actor_id }, control, "all", async run => {
      await control.beforeEffect(); requireSynchronous(control.assertCurrent());
      await this.#adapter.control(run, { kind: "stop", reply_only: true });
    }) !== undefined;
  }

  /**
   * What there is to tell of one of its own, and by whom. Of work the platform had it do (`caller_tells`), whoever asked for that tells what it said it
   * would (`caller`), and the platform the rest, as it does of any other round. One of a single call is told of by that call.
   */
  async #toldOf(id: string): Promise<{ readonly news: WorkExecutorNews; readonly at: string; readonly caller: boolean; readonly here: boolean } | undefined> {
    const told = await newsHere(this.#record, this.ports.owner.project_id, id);
    if (!told) return undefined;
    const { frozen } = await this.#adapter.read(told.run), caller = frozen.caller_tells !== undefined && callerTells(told.news, frozen.caller_tells);
    return frozen.one_call ? undefined : { news: told.news, at: told.at, caller, here: !caller };
  }
  /** A conversation of this plugin's as it stands now: what it waits for, as that can go on (`#held`), and what its parts ask the person. */
  async seen(view: AgentCollaborationSessionView): Promise<AgentCollaborationSessionView> {
    await this.#boards.handouts.load(view.session_id);
    const of = this.#conversation(view.session_id), asks = of ? (await this.dispatches.returns.forPerson(of)).flatMap(({ part, handout: { instruction_run }, run }) => instruction_run === undefined ? []
      : run.awaiting_input.map(question => ({ question, parent_run: { session_id: of.id, run_id: instruction_run }, subagent_id: part.id, child_run: run.ref }))) : [];
    return { ...this.#held(view), ...(asks.length ? { asks } : {}) };
  }
  /**
   * What one of its own waits for as it can go on now: over, while the person lets the plugin start no round, it goes on by nobody but them, and is
   * read as held for them. That is kept nowhere: given leave again, it is as ready as before (S-continuation-start).
   */
  #held(view: AgentCollaborationSessionView): AgentCollaborationSessionView {
    try { this.ports.assertMayStart(); return view; } catch (error) {
      if ((error as { code?: unknown }).code !== "actions.plugin_permission") throw error;
      const theirs = <One extends AgentCollaborationOpenWait>(one: One): One => one.continuation?.state === "eligible" && !one.continuation.reason ? { ...one, continuation: { ...one.continuation, reason: { code: "actions.plugin_permission" } } } : one;
      return { ...view, ...(view.wait ? theirs({ wait: view.wait, ...(view.continuation ? { continuation: view.continuation } : {}) }) : {}), ...(view.waits ? { waits: view.waits.map(theirs) } : {}) };
    }
  }
  /** The runtime's record of its own conversations, read so. */
  get #record(): Pick<AgentRuntimeAdapter, "readSession" | "read" | "collaboration" | "subagents"> {
    const { collaboration, subagents } = this.#adapter;
    return { readSession: session => this.#adapter.readSession(session), read: run => this.#adapter.read(run), subagents, collaboration: collaboration && { ...collaboration, read: async (...given) => (await collaboration.read(...given)).map(view => this.#held(view)) } };
  }
  /** What there is to tell of one of its own now and is for whoever handed it over to tell. */
  async newsForCaller(id: string): Promise<WorkExecutorNews | null> { const told = await this.#toldOf(id); return told?.caller ? told.news : null; }
  /** A round was taken by the runtime, whoever started it (`AgentHost.start`): one of its own is followed to its end. A part is followed where it is started. */
  began({ ref: run, frozen }: AgentRunHandle): void {
    const own = this.#isOwn(run.session_id);
    if (frozen.one_call || !own) return;
    // After what is still being told of the round before it, or that would be told once this one has begun. A round is taken, whether or not this can be written.
    this.#inTurn(run.session_id, () => { if (!this.#closed) this.ports.passed(own); });
    this.#watch(run);
  }
  /** Told of as it stands, each time that is otherwise, until it is over. `last`: how it stood as it was told of already. */
  #watch(run: AgentRunRef, last?: AgentRunPhase): void {
    const off = this.#adapter.observe(run, ({ phase }) => {
      if (phase === last) return;
      last = phase;
      if (!this.#closed) { this.#news(run.session_id); this.ports.changed(); }
      if (isTerminalAgentPhase(phase)) queueMicrotask(() => off());
    });
  }
  /** What one of its own waited for may not go on by itself: it is the person's now. The board says so when the runtime asked, and nothing does when the Host asked again. */
  held(id: string): void {
    void this.#boards.handouts.load(id).then(() => { if (this.#isOwn(id)) this.#news(id); }).catch(error => { if (!this.#closed) this.ports.failures.failed(id, error); });
  }
  /** The person put one of its own away or deleted it, so nothing may be left to read of it: what it asked is asked no more. */
  over(id: string): void { const of = { space: this.ports.owner.project_id, id, session_id: id, title: "", role: null }; this.#inTurn(id, () => { if (this.#closed) return; this.ports.tell(of, of, null); this.ports.passed(of); }); }
  #isOwn(id: string): DispatchConversation | undefined {
    const of = this.#conversation(id);
    return of && !of.taken && !of.handed_on ? of : undefined;
  }

  /**
   * A wait of one of these conversations is over, and this answers for the platform. A part goes on as any conversation of a plugin does
   * (`rounds/going-on.ts`), under what it was handed. Any other is not this one's to start (undefined), unless what it handed out brought it
   * nothing: its next round is told of that.
   */
  async goOn(session: PluginContinuation): Promise<AgentContinuationStartAnswer | undefined> {
    const wait = (await this.#adapter.collaboration!.read(this.ports.owner.project_id, session.session_id, session.wait_id))[0]?.wait;
    if (!await this.carries(session.session_id)) return this.#broughtNothing(session.session_id, wait);
    const part = this.#conversation(session.session_id);
    // What the person stopped goes on when they say so, and not before.
    if (!part || part.held === "stopped") return { later: { code: "agent.handout_changed" } };
    const round = this.#forWhich(part, {}, wait?.run_id);
    return await this.#onward(round, async () => {
      const { authority, taken } = await this.#under(part), answer = await goOn(this.host, session, this.ports.owner, authority);
      if ("run" in answer) await taken(answer.run);
      return answer;
    }) ?? { refused: { code: "agent.continuation_stopped" } };
  }

  async #broughtNothing(session: string, wait: AgentCollaborationWait | undefined): Promise<AgentContinuationStartAnswer | undefined> {
    const of = this.#conversation(session), { returns } = this.dispatches;
    if (!of?.board || wait?.by !== "app" || queuedByPerson(wait)) return undefined;
    const latest = await returns.latest(of);
    // A helper of its own may have come back, or ask, while its parts are at work: the one wait is for both.
    return latest !== null && agentRoundOver(latest) && !(await this.#boards.returned(of.board)).length && !await returns.handedBack(of, latest) ? returns.nothingBack(of, wait) : undefined;
  }

  /**
   * For which round of the conversation above a round of a part begins; none for one the person starts themselves. `from`: the round of the part it goes
   * on from or helps, whatever was said there since. `request`: the Host starts it on a step of the part's (its assignment, a call-back), which is never
   * the person's, whatever they did with it before.
   */
  #forWhich(part: DispatchConversation, { person, request }: Pick<PartStart, "person" | "request">, from?: string): AgentRunRef | undefined {
    if (person) return undefined;
    const handout = handoutOf(this.#boards, this.dispatches.scene.parentOf(part), part);
    if (!handout) throw handoutChanged();
    return request === undefined ? this.#worksFor(part, handout, from) : calledBy(handout);
  }
  /** As far as the work it is for may still go on. */
  #onward<T>(round: AgentRunRef | undefined, start: () => Promise<T>): Promise<T | undefined> { return round ? this.ports.onward(round, start) : start(); }
  /** Each round of a part that is told something, here or in another plugin. */
  async #begin<T>(part: DispatchConversation, also: Pick<PartStart, "person" | "request">, start: () => Promise<T>): Promise<T> {
    const begun = await this.#onward(this.#forWhich(part, also), start);
    if (!begun) throw agentErrors.delegation_ended("The work this part is for was stopped or taken back", { key: "workbench.agent-host.error.grant-ended" });
    return begun;
  }
  /** The same for a helper of `round`, be that one of a part or of the conversation itself. One of a part taken from elsewhere is asked for where that came from (`takenFor`). */
  async onward<T>(round: AgentRunRef, start: () => Promise<T>): Promise<T | undefined> {
    return await this.carries(round.session_id) ? this.#onward(this.#forWhich(this.#conversation(round.session_id)!, {}, round.run_id), start) : this.ports.onward(round, start);
  }

  /** The person answered what a part asks, or the conversation that handed it out did. A question kept over a restart has no round left to take the answer: the next one does. */
  async answer(part: DispatchConversation, run: AgentRunRef, control: Parameters<AgentRuntimeAdapter["control"]>[1] & { kind: "answer" }, assertCurrent: () => void, from?: Parameters<AgentRuntimeAdapter["control"]>[2]): Promise<AgentRunRef> {
    const parked = (await this.#adapter.read(run)).awaiting_input.find(question => question.pending_id === control.pending_id)?.parked;
    assertCurrent();
    const { taken } = part;
    // In another plugin the person answers as on its own page, and it goes on from there. What the conversation that handed it out answers is marked as that one's, which only the platform can do.
    if (taken && !from) {
      await this.ports.takers!.control(part.space, taken, run.run_id, { ...control, pending_revision: control.pending_revision ?? 1 }, assertCurrent);
      return run;
    }
    await this.#adapter.control(run, control, from);
    if (!parked) return run;
    const resume_answer = await this.#queuedAnswer(part.id, run.run_id, control.pending_id), task = PARKED_TASK;
    if (taken) return this.#startThere(part, taken, { task, resume_answer }, {}, assertCurrent);
    return (await this.#start(part, { task, queued: "carry", resume_answer }, { task_instruction: PARKED_ANSWER })).ref;
  }

  /** The accepted answer as the next round takes it up. */
  async #queuedAnswer(id: string, run_id: string, pending_id: string): Promise<NonNullable<AgentStartRequest["resume_answer"]>> {
    const queued = queuedAnswerFor((await this.#adapter.readSession(this.#ref(id))).queued_inputs, run_id, pending_id);
    if (!queued) throw handoutChanged();
    return { run_id, pending_id, queued_input_id: queued.input_id };
  }

  /** The person goes on with a part that ended, beside what it did (`placeRound`): in their own words, or once more with what it was handed. */
  async goOnFor(part: DispatchConversation, { request_id, text }: { request_id: string; text?: string }, control: AgentActionReviewControl): Promise<AgentRunRef> {
    const task = text ?? this.#boards.handouts.session(part.id)?.rounds.filter(round => round.given && !round.given.person).at(-1)?.given?.text;
    if (!task) throw handoutChanged();
    const given = { input_id: request_id, text: task, written_by: text === undefined ? "host" as const : "person" as const, occurred_at: new Date().toISOString() };
    const check = () => { requireSynchronous(control.assertCurrent()); }, { taken } = part;
    return this.dispatches.placeRound(part, control, async () => taken ? this.#startThere(part, taken, { task, original_input: given }, { person: given }, check)
      : (await this.#start(part, { task, original_input: given }, { person: given, ...(text === undefined ? { task_instruction: ASSIGNMENT } : {}), check })).ref, text !== undefined);
  }

  #worksFor({ id }: Pick<DispatchConversation, "id">, handout: AgentHandout, upTo?: string): AgentRunRef | undefined { return worksFor(this.#boards.handouts.session(id)?.rounds, handout, upTo); }

  /** What a round of this session handed out, each as it stands now. `works_for`: the round it is at work for, if not for the person. */
  async parts(session: string) {
    await this.#boards.handouts.load(session);
    const parent = this.#conversation(session);
    if (!parent) return [];
    const nodes = parent.board ? await this.#boards.read(parent.board) : [];
    return Promise.all(this.dispatches.returns.parts(this.#boards, parent).map(async ({ part, handout }) => {
      await this.#boards.handouts.load(part.id);
      const { taken } = part, there = taken && await this.ports.takers?.standing(parent.space, taken.plugin_id).catch(() => undefined);
      return { part, handout, title: this.#boards.handouts.session(part.id)?.handed_from?.as?.title, state: standsAs(await this.dispatches.scene.state(part), handout, partSteps(nodes, handout.node_id)), works_for: this.#worksFor(part, handout)?.run_id,
        ...(taken && there ? { works_in: { title: there.title, session: { kind: there.session_kind, id: taken.session_id } } } : {}) };
    }));
  }

  /** What a part's round waits for the person's word on: their yes, or what became of a write that nobody else can say. */
  async approvals(run: AgentRunRef | undefined): Promise<Array<{ pending_id: string }>> {
    const { reviews } = this.host, { project_id } = this.ports.owner;
    if (!run) return [];
    // Which writes those are, the queue asks the runtime anew.
    if ((await this.#adapter.readSession(this.#ref(run.session_id))).unsettled_write) await reviews.refresh(project_id);
    return reviews.list(project_id).flatMap(({ review_id, run: asks }) => {
      const receipt = asks?.run_id === run.run_id ? reviews.receipt(review_id) : undefined;
      return receipt?.status === "pending" || receipt?.holds_session ? [{ pending_id: review_id }] : [];
    });
  }

  /** Hear each change of a part's round, its content included. */
  watch(changed: (id: string) => void): () => void {
    this.#watchers.add(changed);
    return () => { this.#watchers.delete(changed); };
  }

  /** Stop the round of a part that is under way, or end what no round of it is at. A round being stopped writes nothing more, so its step is ended once it is over (`#follow`). */
  async #stopRound(part: DispatchConversation, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">, person?: string): Promise<void> {
    const begin = ({ run_id }: AgentRunRef) => {
      let settle!: () => void;
      const over = new Promise<void>(resolve => { settle = resolve; });
      this.#stopping.set(run_id, { part: part.id, ...(person ? { person } : {}), over, settle });
      return () => { this.#stopping.delete(run_id); };
    };
    if (part.taken) { if (await stopThere(this.#adapter, { takers: this.ports.takers!, actor_id: person }, part, control, "part", begin) === "round") return; }
    else {
      const latest = (await this.#adapter.readSession(this.#ref(part.id))).latest_run;
      control.assertCurrent();
      if (latest && !agentRoundOver(latest)) {
        const takeBack = begin(latest.ref);
        try { return await this.#adapter.control(latest.ref, { kind: "stop" }); } catch (error) { takeBack(); throw error; }
      }
    }
    // Nothing runs whose end is still to come.
    await this.#endOpen(part, control, person);
  }

  #endOpen(part: DispatchConversation, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">, person?: string): Promise<void> {
    return this.dispatches.endOpen(part, "This subtask was stopped", person, control);
  }

  /** The person puts a conversation away: what it handed out (`rounds`: what works for these alone) and is not done ends first, and nothing of that starts a turn of it. */
  async end(session: string, control: AgentActionReviewControl, rounds?: readonly AgentRunRef[]): Promise<void> {
    await this.#boards.handouts.load(session);
    const of = this.#conversation(session);
    if (!of?.board || of.handed_on) return;
    const all = this.dispatches.returns.parts(this.#boards, of), parts = rounds ? all.filter(({ part, handout }) => { const at = this.#worksFor(part, handout); return at && rounds.some(round => round.run_id === at.run_id); }) : all;
    if (!parts.length) return;
    if (parts.length === all.length) await inHandoutEffect(this.#adapter, control, () => this.#boards.hold({ taskboard_id: of.board!, note: "The user put this conversation away" }));
    for (const { part } of parts) await this.stop(part, control);
    const over = [...this.#stopping.values()].flatMap(one => parts.some(({ part }) => part.id === one.part) ? [one.over] : []);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([Promise.all(over), new Promise<void>(resolve => { timer = setTimeout(resolve, STOPS_WITHIN_MS); })]); } finally { clearTimeout(timer); }
  }

  /**
   * The person stops a part, however it stands: one whose turn has not come is withdrawn, a round under way ends, and one that waits for
   * something of its own waits no more. It stays stopped until they go on with it, and the conversation that handed it out is told so. Not so where
   * the plugin's own code stops it (`person: false`): that is as the conversation's own stop, and nobody is told that the person did.
   */
  async stop(part: DispatchConversation, control: AgentActionReviewControl, person = true): Promise<void> {
    const board = this.dispatches.scene.parentOf(part)?.board, handout = await this.dispatches.handout(part);
    if (!board || !handout || !openSteps(partSteps(await this.#boards.read(board), handout.node_id)).length) return;
    if (person) await inHandoutEffect(this.#adapter, control, () => this.#hold(part, true));
    await this.dispatches.starts.withdraw(part, control, person ? "person" : "conversation");
    await this.#stopRound(part, control, person ? this.ports.owner.actor_id : undefined);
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
    const { handouts } = this.#boards, { owner } = this.ports, at = handouts.session(id), from = at?.handed_from;
    if (!at) return undefined;
    // One of the plugin's own, one it took from elsewhere included, or one another plugin took from one of them.
    const mine = this.#owns(at.owner), giver = mine || !from?.taken_as ? undefined : handouts.session(handouts.conversationOf(from.board) ?? "")?.owner;
    if (!mine && !(giver && this.#owns(giver) && at.owner.project_id === owner.project_id && at.owner.actor_id === owner.actor_id)) return undefined;
    const part = from && !(mine && from.taken_as) ? from : undefined;
    return { id, title: at.title, session_id: id, ...(at.item_id === undefined ? {} : { item_id: at.item_id }), space: owner.project_id, ...(at.board ? { board: at.board } : {}), ...(part ? { handed_on: part.board } : {}),
      ...(part?.stopped ? { held: "stopped" as const } : {}), role: part?.as ?? null, ...(mine ? {} : { taken: { plugin_id: at.owner.plugin_id, session_id: from!.taken_as! } }) };
  }

  #owns(whose: AgentSessionOwner): boolean {
    const { owner } = this.ports;
    return whose.project_id === owner.project_id && whose.plugin_id === owner.plugin_id && whose.install_id === owner.install_id && whose.actor_id === owner.actor_id;
  }

  /** The role of the plugin's a conversation stands on its permission with: the one it was handed out in, or hands out in. */
  async #roleOf(of: DispatchConversation): Promise<string | undefined> {
    const { handouts } = this.#boards, at = handouts.session(of.id), last = handouts.of(of.id).at(-1), from = last?.instruction_session ?? of.id;
    if (at?.handed_from && !at.handed_from.taken_as) return at.handed_from.role_id;
    await handouts.load(from);
    return (handouts.session(from)?.rounds.find(round => round.run_id === last?.instruction_run) ?? at?.rounds.at(-1))?.role_id;
  }

  /** The round that handed `part` out: where its rounds work, on what model, and what they may use at most. */
  async #handedIn(part: DispatchConversation): Promise<AgentRunView> {
    const handout = handoutOf(this.#boards, this.dispatches.scene.parentOf(part), part);
    if (!handout?.instruction_run || !handout.instruction_session) throw handoutChanged();
    return this.#adapter.read({ session_id: handout.instruction_session, run_id: handout.instruction_run });
  }

  /**
   * Whose work a round is that a part is handed, or called back for (`request`): that of the round that did it, whatever is going on when its turn comes. One that
   * goes on from another, or takes up the answer to its question, has it from there (`AgentHost.start`). What the person asks of the part in their own words is theirs.
   */
  async #forWork(part: DispatchConversation, { person, request }: Pick<PartStart, "person" | "request">): Promise<Pick<AgentStartAuthority, "pieces_of_work">> {
    const handout = handoutOf(this.#boards, this.dispatches.scene.parentOf(part), part), from = person || request === undefined || !handout ? undefined : calledBy(handout);
    if (!from) return {};
    await this.#boards.handouts.load(from.session_id);
    const pieces_of_work = workOfRound(this.#boards.handouts, from);
    return pieces_of_work ? { pieces_of_work } : {};
  }

  /** What a round of a part starts under: what the round that handed it out had, and nothing more, checked again for as long as it runs. `taken`: the runtime took the round. */
  async #under(part: DispatchConversation, also: PartStart = {}) {
    const { starts } = this.dispatches, { owner, slots } = this.ports, { check, accepted } = await starts.guardRound(part, also.person !== undefined);
    const round = await this.#handedIn(part), { frozen } = round;
    // What the call that handed it out carried is that call's: the person's words in it, what a schedule or an outside task told it, who made it and whether anybody was there,
    // whose work that call was, and the side panel, which no part has (S-surface-round).
    const { original_input: _words, round_instructions: _told, executor_task: _task, startedBy: _starter, nobody_there: _alone, sidePanel: _panel, pieces_of_work: _of, ...authority } = await this.ports.authorize(part);
    const current = (purpose?: "stop-record") => { this.ports.assertActive(); check(purpose); };
    const under: AgentStartAuthority = { ...authority, ...await this.#forWork(part, also), within: frozen, ...(authority.actions ? { actions: async (runtime, round) => ({ ...withinCharacter(await authority.actions!(runtime, round), frozen.character), reader: "work" as const }) } : {}),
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
    return this.#begin(part, also, async () => {
      const { round, authority, taken } = await this.#under(part, also), { role } = part;
      const handle = await this.host.start(RUNTIME, { ...this.ports.owner, session: this.#ref(part.id), session_title: part.title, ...startedLike(round, withDefaults(authority.manifest).conversation), ...this.ports.chosenFor?.(part),
        ...(role ? { character: dispatchRole(authority.roles?.() ?? null, role.id).ref } : {}), ...(round.frozen.action_gateway ? { action_gateway: true } : {}), ...told }, authority);
      await taken(handle.ref);
      return handle;
    });
  }

  /** The same of a part in another plugin: its own settings, folder and tools are that plugin's, and so is every check of them. */
  async #startThere(part: DispatchConversation, taken: DispatchTaken, given: Omit<Parameters<DispatchTakers["start"]>[2], "caller_tells">,
    also: Pick<PartStart, "request" | "person">, assertCurrent: () => void): Promise<AgentRunRef> {
    const { check, accepted } = await this.dispatches.starts.guardRound(part, also.person !== undefined), before = (await this.#adapter.readSession(this.#ref(part.id))).latest_run?.ref.run_id, work = await this.#forWork(part, also);
    const current = () => {
      this.ports.assertActive(); check(); assertCurrent();
      if (!also.person && this.#conversation(part.id)?.held === "stopped") throw handoutChanged("The person stopped it");
    };
    current();
    if (also.request) this.#sent.add(also.request);
    let run_id: string;
    try { ({ run_id } = await this.#begin(part, also, () => this.ports.takers!.start(part.space, taken, { ...given, ...work, caller_tells: tellsOf(also.person !== undefined) }, current))); }
    catch (error) {
      // Refused there before anything ran: it was not sent after all.
      if (also.request && (await this.#adapter.readSession(this.#ref(part.id)).catch(() => undefined))?.latest_run?.ref.run_id === before) this.#sent.delete(also.request);
      throw error;
    }
    await accepted();
    if (also.person) await this.#hold(part, false);
    this.#hear(part);
    return { session_id: part.id, run_id };
  }

  /** Each round of a part in another plugin is followed like one started here, also those that plugin goes on with by itself. */
  #hear(part: DispatchConversation): void {
    if (this.#taken.has(part.id) || !part.handed_on || this.dispatches.returns.over) return;
    this.#taken.set(part.id, eachRound({ adapter: this.#adapter, boards: this.#boards }, part, run => this.#follow(part.id, run), error => this.ports.failures.failed(part.id, error)));
  }

  /**
   * Every change of a part's round is heard here: its place in line, what it asks, and that it is over. One that ended on a write nobody knows the
   * outcome of is over all the same, and is heard until the person has said what became of it.
   */
  #follow(id: string, run: AgentRunRef): void {
    this.#followed.get(id)?.();
    let last: AgentRunPhase | undefined, ended = false;
    const off = this.#adapter.observe(run, view => {
      if (!this.#closed) for (const watcher of [...this.#watchers]) watcher(id);
      const over = agentRoundOver(view) && !ended;
      if (view.phase === last && !over) return;
      last = view.phase; ended ||= over;
      const part = this.#conversation(id);
      this.ports.slots.phase(id, run.run_id, view.phase);
      const stopping = over ? this.#stopping.get(run.run_id) : undefined;
      if (over) this.#stopping.delete(run.run_id);
      if (isTerminalAgentPhase(view.phase)) { this.#followed.get(id)?.(); this.#followed.delete(id); }
      if (this.#closed) { stopping?.settle(); return; }
      for (const listener of [...this.#listeners]) listener(id);
      this.#news(id);
      if (!part) { stopping?.settle(); return; }
      if (view.phase === "awaiting-input") this.dispatches.returns.asked(part);
      if (!over) return;
      // The runtime ends no step for a round that was stopped here. One the person stopped where it runs, in the plugin that took it, is stopped as well, unless it was their own there.
      const there = !stopping && part.taken && stoppedByPerson(view) && !theirOwn(this.#boards, id, run.run_id), person = there ? this.ports.owner.actor_id : stopping?.person;
      const settled = (there ? this.#hold(part, true) : Promise.resolve()).then(() => stopping || there ? this.#endOpen(part, checked(() => { this.ports.assertActive(); }), person) : undefined);
      void settled.then(() => this.dispatches.returns.roundEnded(part)).catch(error => { if (!this.dispatches.returns.over) this.ports.failures.failed(id, error); })
        .finally(() => stopping?.settle());
    });
    this.#followed.set(id, off);
  }

  /** What a part comes to is told one after the other, as it then stands. One that waits after its round is looked at again until it waits no more. */
  readonly #telling = new Map<string, Promise<void>>();
  readonly #waiting = new Map<string, () => void>();
  /** The name its plugin has given it since its round began, where that plugin keeps names of its own. Empty while there is none: it is told of without one. */
  async #nameThere({ space, item_id }: DispatchConversation): Promise<string> {
    if (item_id === undefined) return "";
    return (await this.ports.takers?.read(space, { plugin_id: this.ports.owner.plugin_id, session_id: item_id }).catch(() => undefined))?.title.trim() ?? "";
  }
  /** `late`: nobody was here to tell it as it happened, so only what is news still is told (`tell`). */
  #news(id: string, late = false): void {
    this.#inTurn(id, async () => {
      const mine = this.#isOwn(id), told = mine && await this.#toldOf(id), own = mine && { ...mine, title: mine.title || (told?.here ? await this.#nameThere(mine) : "") }, part = own ?? this.#conversation(id);
      // One of its own is opened by its id, which is all a plugin without code knows it by.
      const of = own ? { item_id: id, ...own } : part && this.dispatches.scene.parentOf(part);
      if (!part || !of || this.#closed) return;
      const news = own ? told?.here ? told.news : null : await newsOfPart({ adapter: this.#adapter, boards: this.#boards, returns: this.dispatches.returns, forCaller: session => this.host.newsForCaller(this.#ref(session)) }, part);
      if (this.#closed) return;
      this.ports.tell(of, part, news, late ? told?.at : undefined);
      const wait = (await openThere(this.#adapter, part.space, id))?.wait;
      this.#waiting.get(id)?.(); this.#waiting.delete(id);
      if (!wait || this.#closed) return;
      const offs = [part.handed_on, this.#boards.handouts.session(id)?.board].flatMap(board => board ? [this.#boards.watch(board, () => this.#news(id))] : []);
      this.#waiting.set(id, () => { for (const off of offs) off(); });
    });
  }
  #inTurn(id: string, tell: () => void | Promise<void>): void {
    const told = (this.#telling.get(id) ?? Promise.resolve()).then(tell).catch(error => { if (!this.#closed) this.ports.failures.failed(id, error); });
    this.#telling.set(id, told);
    void told.finally(() => { if (this.#telling.get(id) === told) this.#telling.delete(id); });
  }
  /** A round that was told what a part asks is over: what it left unanswered is the person's. */
  #afterTurn(id: string, told: HandedBackNow): void {
    const run_id = this.dispatches.scene.latestRun(this.#conversation(id)!);
    if (!run_id || !told.delivered.some(one => one.startsWith("question:"))) return;
    const off = this.#adapter.observe({ session_id: id, run_id }, view => {
      if (!agentRoundOver(view) || this.#closed) return;
      queueMicrotask(() => off());
      for (const { part_id } of this.#boards.handouts.of(id)) this.#news(part_id);
    });
  }

  /** The installation runs here, now or again: what waits for its turn is queued, what still asks is heard, and what came back goes on. */
  async #attach(signal?: AbortSignal): Promise<void> {
    const parents = (await this.#boards.handouts.parents(this.ports.owner)).flatMap(id => this.#conversation(id) ?? []);
    for (const parent of parents) for (const { part } of this.dispatches.returns.parts(this.#boards, parent)) {
      if (!signal?.aborted) this.#news(part.id);
      if (part.taken) { if (!signal?.aborted) this.#hear(part); continue; }
      const latest = (await this.#adapter.readSession(this.#ref(part.id))).latest_run;
      if (latest && !isTerminalAgentPhase(latest.phase) && !signal?.aborted) this.#follow(part.id, latest.ref);
    }
    await this.dispatches.returns.attach(parents, signal);
  }
  /**
   * Of the plugin's own, what was not over as this was last here: one still asks or waits, and one was cut off with nobody here to tell it. How any
   * other ended was told then. No round waits for this look, and one that cannot be read keeps no other from it.
   */
  async #lookAgain(signal?: AbortSignal): Promise<void> {
    const { handouts } = this.#boards, { sessions } = await this.#adapter.sessionsOf!(this.ports.owner);
    const waiting = new Set((await this.#adapter.collaboration!.read(this.ports.owner.project_id)).flatMap(view => openWaits(view).length ? [view.session_id] : []));
    for (const { session_id: id } of sessions) try {
      const phase = waiting.has(id) ? undefined : (await this.#adapter.readSessionStatus!(this.#ref(id))).status.latest_phase;
      if (signal?.aborted) return;
      if (phase === null || phase !== undefined && phase !== "cancelled" && isTerminalAgentPhase(phase)) continue;
      await handouts.load(id);
      if (!this.#isOwn(id) || signal?.aborted) continue;
      this.#news(id, true);
      // One that still asks is answered, or closed with what it asks, from here on.
      const open = (await this.#adapter.readSession(this.#ref(id))).latest_run;
      if (open && !isTerminalAgentPhase(open.phase) && !signal?.aborted) this.#watch(open.ref, open.phase);
    } catch (error) { this.ports.failures.failed(id, error); }
  }

  #scene(): DispatchScene {
    const { host, ports } = this, { owner } = ports, adapter = this.#adapter, { handouts } = this.#boards;
    return {
      plugin_id: owner.plugin_id, ...(ports.takers ? { takers: ports.takers } : {}),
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
      open: async (parent, { title, as, acceptance, requirements, there }, assertCurrent) => {
        const at = handouts.session(parent.id), round = at?.rounds.at(-1);
        if (!round || !parent.board) throw handoutChanged();
        if (there && as) return { part: this.#conversation((await openPart(this.dispatches.scene, parent, { title, acceptance, requirements }, as, there, () => { ports.assertMayStart(); assertCurrent(); })).runtime_session_id)!, instruction_run: round.run_id };
        const authority = await ports.authorize();
        const { id: session_id } = await this.open({ title, role_id: round.role_id }, { ...authority, assertBeforeStart: () => { requireSynchronous(authority.assertBeforeStart?.()); ports.assertMayStart(); assertCurrent(); } });
        assertCurrent();
        await handouts.adopt(session_id, { board: parent.board, role_id: round.role_id, as: as ? { id: characterRefKey(as.ref), character_id: as.character_id, title: as.title } : null, ...answering(this.#boards, parent) });
        return { part: this.#conversation(session_id)!, instruction_run: round.run_id };
      },
      // It never ran, and nothing shows it: what is left is an empty session of the project's, which goes with the project.
      discard: () => {},
      session: async part => part,
      start: (part, { brief, acceptance, materials }: DispatchInput, request, check) => {
        const told = { task: brief, original_input: { input_id: request, text: brief, written_by: "host" as const, occurred_at: new Date().toISOString() } };
        // What counts as done went with the conversation when it was opened there.
        if (part.taken) return this.#startThere(part, part.taken, { ...told, materials }, { request }, check);
        // What it was handed holds for all of its rounds, and is given in this one alone.
        return this.#start(part, { ...told, text_materials: [...(acceptance ? [planTextMaterial({ told_once: true, material_id: "assignment", title: "What counts as done", text: acceptance })] : []),
          ...materials.map(({ title, text }, index) => planTextMaterial({ told_once: true, material_id: `delegated-${index + 1}`, title, text }))] }, { request, check, task_instruction: ASSIGNMENT });
      },
      startOf: (part, request, run) => run ? handouts.session(part.id)?.rounds.some(round => round.run_id === run) ? "this" : "other" : this.#sent.has(request) ? "other" : "none",
      stop: (part, assertCurrent) => this.#stopRound(part, checked(assertCurrent)),
      // The person's stop is on the part itself (`stop`); why another never ran is on its record.
      hold: () => {}, blocked: (_part, error, key) => ports.failures.failed(key, error),
      state: async part => {
        const view = await adapter.readSession(this.#ref(part.id)), parent = this.dispatches.scene.parentOf(part), latest = view.latest_run, phase = latest?.phase, handout = handoutOf(this.#boards, parent, part);
        if (ports.slots.waiting(part.id) || handout?.pending && ports.slots.reserved(part.id)) return "queued";
        // It waits for a turn that will not come: what it was handed out under ended or changed meanwhile.
        if (handout?.pending) return "needs-check";
        const unstarted = handout?.unstarted && parent?.board ? unstartedOf(handout, partSteps(await this.#boards.read(parent.board), handout.node_id)) : undefined;
        if (unstarted && !unstarted.before) return unstarted.state;
        if (this.#conversation(part.id)?.held === "stopped" && (!latest || agentRoundOver(latest))) return "stopped";
        const own = await this.dispatches.aside(part);
        if (own) return own;
        // That plugin says how it stands. Where it is off, what was done there stands all the same, by the record of the runtime that ran it.
        if (part.taken) return await ports.takers!.read(part.space, part.taken).then(takenState, () => standingThere(adapter, part.space, part.id));
        // One the Host stopped with a question open is still the person's to answer, not something to check.
        if (view.recovery && phase !== "awaiting-input") return "needs-check";
        // Its round is over and its step is not: it waits for something of its own, and goes on by itself.
        if (phase === "completed" && parent?.board && handout && openSteps(partSteps(await this.#boards.read(parent.board), handout.node_id)).length) return "running";
        return phase ? STATES[phase] ?? "running" : "idle";
      },
      reply: (part, run_id) => replyIn(adapter, { session_id: part.id, run_id }),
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
        const [session, round, authority] = await Promise.all([adapter.readSession(this.#ref(parent.id)), adapter.read(run), ports.authorize()]);
        // Like a role that is called back: it is the work of the round that does it.
        const execution = sessionSubagentExecution(host, authority, session, round, workOfRound(handouts, { session_id: parent.id, run_id: handouts.session(parent.id)?.rounds.at(-1)?.run_id }) ?? []);
        return adapter.subagents!.command!(run, id, input, { actor_id: owner.actor_id, execution: { ...execution, assertBeforeStart: () => { assertCurrent(); execution.assertBeforeStart?.(); } } });
      },
    };
  }
}
