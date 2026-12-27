import type { WorkExecutorNews, WorkExecutorRunControl, WorkExecutorSessionState } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentCollaborationOpenWait, AgentCollaborationSessionView, AgentConversationBoardPort, AgentHandout } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentRoundOver, type AgentRunPhase, type AgentRunRef, type AgentRunView, type AgentRuntimeAdapter, type AgentSessionOwner, type AgentSessionRef, type AgentStartRequest, type AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { queuedAnswerFor } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { SuppliedWords } from "../agent-actions.js";
import type { AgentHost, AgentStartAuthority } from "../index.js";
import type { Dispatches } from "./dispatch.js";
import { openThere, standingThere, standsAt, takenState } from "./hand-over.js";
import { callerTells, newsHere, newsOfPart } from "./news.js";
import { calledBy, handoutChanged, handoutOf, nextOf, openSteps, partSteps, standsAs, unstartedOf, workOfRound, worksFor } from "./parts.js";
import type { DispatchConversation, DispatchScene, DispatchTakers, HandedBackNow } from "./port.js";

export const RUNTIME = "prologue";
/** What a round is told that takes up the person's answer to a question whose round had ended. */
export const PARKED_TASK = JSON.stringify({ event: "parked_question_answered" });
/** A round that is stopped is over in a moment. One that takes longer holds up nobody who puts its conversation away. */
export const STOPS_WITHIN_MS = 10_000;

const STATES: Partial<Record<AgentRunPhase, string>> = {
  "awaiting-input": "waiting-input",
  "awaiting-review": "waiting-review",
  "reconcile-required": "needs-check",
  paused: "paused",
  completed: "completed",
  failed: "failed",
  stopped: "stopped",
  cancelled: "cancelled",
};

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
  /**
   * There for a plugin whose own conversations the platform answers for: it has no code to hear what they come to, so the platform tells the person that
   * as well, in the plugin's name, whoever began them. Left out only for one that keeps its conversations itself and tells of them. `changed`: one began, or stands otherwise than before, and its pages read them again.
   */
  readonly answered?: { changed(): void };
  /** The conversations of its own at a piece of its work that is not over (`services.agents`). */
  atWork(): readonly string[];
  /** What it may start now, outside any call of its own. `part`: for a round of that part, whose role may have rules of its own. */
  authorize(part?: DispatchConversation): Promise<AgentStartAuthority>;
  /**
   * What the person chose for the role a part works as (its model, its effort, its budget), over what the round that handed it out runs with.
   * Read as each of its rounds starts, never from what a model said. Absent, or nothing chosen: as that round.
   */
  chosenFor?(part: DispatchConversation): Pick<AgentStartRequest, "model_selection" | "reasoning_effort" | "budget"> | undefined;
  /**
   * Has a round of a part start, as far as the work it is for may still go on: `undefined`, with nothing started, once what another plugin handed over
   * (S-executor-handed) was stopped or taken back. `round`: that of the conversation the part works for.
   */
  onward<T>(round: AgentRunRef, start: () => Promise<T>): Promise<T | undefined>;
}

/** What a round of a part is told. */
export type PartTold = Pick<AgentStartRequest, "task"> & Partial<Pick<AgentStartRequest, "text_materials" | "queued" | "resume_answer" | "continued_from" | "original_input">>;
/** What a round of a conversation of the plugin's own is told by whoever handed it the work. `action_gateway`: said to be none, it is given nothing of the space. */
export type OwnTold = PartTold & Pick<AgentStartRequest, "material_notice_offsets" | "skills"> & { readonly action_gateway?: true | undefined };
/** What a round of one is asked to do (`WorkExecutorRunControl`). */
export type OwnControl = WorkExecutorRunControl extends infer Control ? Control extends unknown ? Omit<Control, "session_id"> : never : never;
/** The call that asks: whether it stands (`control`), what a round may start with under it (`authority`), and whose words it brings. */
export interface OwnCall { readonly control: Pick<import("@molis-ai/molis-work-contracts/services/agent-host").AgentActionReviewControl, "beforeEffect" | "assertCurrent">; readonly authority: AgentStartAuthority; readonly words: SuppliedWords }
/** How a round of a part is started beside what it is told. `request`: the key it starts under, once. `person`: their own words, which may use their fresh permission of the part. */
export interface PartStart { request?: string; task_instruction?: AgentStartAuthority["task_instruction"]; check?(): void; person?: NonNullable<AgentStartRequest["original_input"]> }

export interface StoppingRound {
  readonly part: string;
  readonly person?: string;
  readonly over: Promise<void>;
  settle(): void;
}

export interface PluginSceneState {
  readonly host: AgentHost;
  readonly ports: PluginDispatchPorts;
  readonly adapter: AgentRuntimeAdapter;
  readonly boards: AgentConversationBoardPort;
  dispatches: Dispatches;
  /** Starts given to the runtime in this process: one that was is never sent again, whatever became of it. */
  readonly sent: Set<string>;
  readonly listeners: Set<(id: string) => void>;
  readonly watchers: Set<(id: string) => void>;
  /** What a page asked of a part, by its request: asked again, it is done once (dispatch/part-view.ts). */
  readonly requests: Map<string, Promise<AgentSubagentRequestResult>>;
  readonly followed: Map<string, () => void>;
  /** Parts in another plugin whose rounds are heard as they start there. */
  readonly taken: Map<string, () => void>;
  /** Rounds stopped from here and not over yet: whose part, by the person (or, without one, by the conversation that handed it out), and that its step has ended too. */
  readonly stopping: Map<string, StoppingRound>;
  /** What a part comes to is told one after the other, as it then stands. One that waits after its round is looked at again until it waits no more. */
  readonly telling: Map<string, Promise<void>>;
  readonly waiting: Map<string, () => void>;
  closed: boolean;
  attached: Promise<void>;
}

export const sessionRef = (session_id: string): AgentSessionRef => ({ runtime_id: RUNTIME, session_id });

export function ownsSession({ ports: { owner } }: PluginSceneState, whose: AgentSessionOwner): boolean {
  return whose.project_id === owner.project_id && whose.plugin_id === owner.plugin_id && whose.install_id === owner.install_id && whose.actor_id === owner.actor_id;
}

export function conversationOf(state: PluginSceneState, id: string): DispatchConversation | undefined {
  const { handouts } = state.boards, { owner } = state.ports, at = handouts.session(id), from = at?.handed_from;
  if (!at) return undefined;
  // One of the plugin's own, one it took from elsewhere included, or one another plugin took from one of them.
  const mine = ownsSession(state, at.owner), giver = mine || !from?.taken_as ? undefined : handouts.session(handouts.conversationOf(from.board) ?? "")?.owner;
  if (!mine && !(giver && ownsSession(state, giver) && at.owner.project_id === owner.project_id && at.owner.actor_id === owner.actor_id)) return undefined;
  const part = from && !(mine && from.taken_as) ? from : undefined;
  return { id, title: at.title, session_id: id, ...(at.item_id === undefined ? {} : { item_id: at.item_id }), space: owner.project_id, ...(at.board ? { board: at.board } : {}), ...(part ? { handed_on: part.board } : {}),
    ...(part?.stopped ? { held: "stopped" as const } : {}), role: part?.as ?? null, ...(mine ? {} : { taken: { plugin_id: at.owner.plugin_id, session_id: from!.taken_as! } }) };
}

export function ownConversation(state: PluginSceneState, id: string): DispatchConversation | undefined {
  const of = conversationOf(state, id);
  return of && !of.taken && !of.handed_on ? of : undefined;
}

/** The role of the plugin's a conversation stands on its permission with: the one it was handed out in, or hands out in. */
export async function roleOfConversation(state: PluginSceneState, of: DispatchConversation): Promise<string | undefined> {
  const { handouts } = state.boards, at = handouts.session(of.id), last = handouts.of(of.id).at(-1), from = last?.instruction_session ?? of.id;
  if (at?.handed_from && !at.handed_from.taken_as) return at.handed_from.role_id;
  await handouts.load(from);
  return (handouts.session(from)?.rounds.find(round => round.run_id === last?.instruction_run) ?? at?.rounds.at(-1))?.role_id;
}

export function worksForPart(state: PluginSceneState, { id }: Pick<DispatchConversation, "id">, handout: AgentHandout, upTo?: string): AgentRunRef | undefined {
  return worksFor(state.boards.handouts.session(id)?.rounds, handout, upTo);
}

/** The round that handed `part` out: where its rounds work, on what model, and what they may use at most. */
export async function handedInRound(state: PluginSceneState, part: DispatchConversation): Promise<AgentRunView> {
  const handout = handoutOf(state.boards, state.dispatches.scene.parentOf(part), part);
  if (!handout?.instruction_run || !handout.instruction_session) throw handoutChanged();
  return state.adapter.read({ session_id: handout.instruction_session, run_id: handout.instruction_run });
}

/**
 * Whose work a round is that a part is handed, or called back for (`request`): that of the round that did it, whatever is going on when its turn comes. One that
 * goes on from another, or takes up the answer to its question, has it from there (`AgentHost.start`). What the person asks of the part in their own words is theirs.
 */
export async function forWorkOfPart(state: PluginSceneState, part: DispatchConversation, { person, request }: Pick<PartStart, "person" | "request">): Promise<Pick<AgentStartAuthority, "pieces_of_work">> {
  const handout = handoutOf(state.boards, state.dispatches.scene.parentOf(part), part), from = person || request === undefined || !handout ? undefined : calledBy(handout);
  if (!from) return {};
  await state.boards.handouts.load(from.session_id);
  const pieces_of_work = workOfRound(state.boards.handouts, from);
  return pieces_of_work ? { pieces_of_work } : {};
}

/** The accepted answer as the next round takes it up. */
export async function queuedAnswerOf(state: PluginSceneState, id: string, run_id: string, pending_id: string): Promise<NonNullable<AgentStartRequest["resume_answer"]>> {
  const queued = queuedAnswerFor((await state.adapter.readSession(sessionRef(id))).queued_inputs, run_id, pending_id);
  if (!queued) throw handoutChanged();
  return { run_id, pending_id, queued_input_id: queued.input_id };
}

/**
 * What one of its own waits for as it can go on now: over, while the person lets the plugin start no round, it goes on by nobody but them, and is
 * read as held for them. That is kept nowhere: given leave again, it is as ready as before (S-continuation-start).
 */
export function heldView(state: PluginSceneState, view: AgentCollaborationSessionView): AgentCollaborationSessionView {
  if (!state.ports.answered) return view;
  try { state.ports.assertMayStart(); return view; } catch (error) {
    if ((error as { code?: unknown }).code !== "actions.plugin_permission") throw error;
    const theirs = <One extends AgentCollaborationOpenWait>(one: One): One => one.continuation?.state === "eligible" && !one.continuation.reason ? { ...one, continuation: { ...one.continuation, reason: { code: "actions.plugin_permission" } } } : one;
    return { ...view, ...(view.wait ? theirs({ wait: view.wait, ...(view.continuation ? { continuation: view.continuation } : {}) }) : {}), ...(view.waits ? { waits: view.waits.map(theirs) } : {}) };
  }
}

/** The runtime's record of its own conversations, read so. */
export function recordAdapter(state: PluginSceneState): Pick<AgentRuntimeAdapter, "readSession" | "collaboration"> {
  const { collaboration } = state.adapter;
  return { readSession: session => state.adapter.readSession(session), collaboration: collaboration && { ...collaboration, read: async (...given) => (await collaboration.read(...given)).map(view => heldView(state, view)) } };
}

export function tellsOfFrozen(state: PluginSceneState, { caller_tells, one_call }: AgentRunView["frozen"]): boolean {
  return !one_call && (caller_tells !== undefined || state.ports.answered !== undefined);
}

/**
 * What there is to tell of one of its own, and by whom. Of work the platform had it do (`caller_tells`), whoever asked for that tells what it said it
 * would (`caller`), and the platform the rest. Of any other round the platform tells too, but for a plugin that tells of its conversations itself
 * (`answered`). One of a single call is told of by that call.
 */
export async function toldOfOwn(state: PluginSceneState, id: string): Promise<{ readonly news: WorkExecutorNews; readonly at: string; readonly caller: boolean; readonly here: boolean } | undefined> {
  const told = await newsHere(recordAdapter(state), state.ports.owner.project_id, id);
  if (!told) return undefined;
  const { frozen } = await state.adapter.read(told.run), caller = frozen.caller_tells !== undefined && callerTells(told.news, frozen.caller_tells);
  return tellsOfFrozen(state, frozen) ? { news: told.news, at: told.at, caller, here: !caller } : undefined;
}

/** Where one of its own stands, how its next round starts, and what whoever handed it the work is left to tell the person of it. */
export async function standingOfOwn(state: PluginSceneState, { id, space }: DispatchConversation): Promise<{ readonly state: WorkExecutorSessionState; readonly role_id?: string; readonly directory?: string; readonly for_caller: WorkExecutorNews | null }> {
  const { state: standing } = await standsAt(recordAdapter(state), space, id), told = await toldOfOwn(state, id), { latest_run } = await state.adapter.readSession(sessionRef(id));
  const next = nextOf(state.boards.handouts, id), role_id = next?.role_id ?? latest_run?.frozen.role_id, directory = (next?.directory ?? latest_run?.frozen.directory)?.canonical_path;
  return { state: standing, ...(role_id ? { role_id } : {}), ...(directory ? { directory } : {}), for_caller: told?.caller ? told.news : null };
}

/** A conversation of this plugin's as it stands now: what it waits for, as that can go on (`heldView`), and what its parts ask the person. */
export async function seenByPlugin(state: PluginSceneState, view: AgentCollaborationSessionView): Promise<AgentCollaborationSessionView> {
  await state.boards.handouts.load(view.session_id);
  const of = conversationOf(state, view.session_id), asks = of ? (await state.dispatches.returns.forPerson(of)).flatMap(({ part, handout: { instruction_run }, run }) => instruction_run === undefined ? []
    : run.awaiting_input.map(question => ({ question, parent_run: { session_id: of.id, run_id: instruction_run }, subagent_id: part.id, child_run: run.ref }))) : [];
  return { ...heldView(state, view), ...(asks.length ? { asks } : {}) };
}

/** What a round of this session handed out, each as it stands now. `works_for`: the round it is at work for, if not for the person. */
export async function partsOfSession(state: PluginSceneState, session: string) {
  await state.boards.handouts.load(session);
  const parent = conversationOf(state, session);
  if (!parent) return [];
  const nodes = parent.board ? await state.boards.read(parent.board) : [];
  return Promise.all(state.dispatches.returns.parts(state.boards, parent).map(async ({ part, handout }) => {
    await state.boards.handouts.load(part.id);
    const { taken } = part, there = taken && await state.ports.takers?.standing(parent.space, taken.plugin_id).catch(() => undefined);
    return { part, handout, title: state.boards.handouts.session(part.id)?.handed_from?.as?.title, state: standsAs(await state.dispatches.scene.state(part), handout, partSteps(nodes, handout.node_id)), works_for: worksForPart(state, part, handout)?.run_id,
      ...(taken && there ? { works_in: { title: there.title, session: { kind: there.session_kind, id: taken.session_id } } } : {}) };
  }));
}

/** What a part's round waits for the person's word on: their yes, or what became of a write that nobody else can say. */
export async function approvalsOfRun(state: PluginSceneState, run: AgentRunRef | undefined): Promise<Array<{ pending_id: string }>> {
  const { reviews } = state.host, { project_id } = state.ports.owner;
  if (!run) return [];
  // Which writes those are, the queue asks the runtime anew.
  if ((await state.adapter.readSession(sessionRef(run.session_id))).unsettled_write) await reviews.refresh(project_id);
  return reviews.list(project_id).flatMap(({ review_id, run: asks }) => {
    const receipt = asks?.run_id === run.run_id ? reviews.receipt(review_id) : undefined;
    return receipt?.status === "pending" || receipt?.holds_session ? [{ pending_id: review_id }] : [];
  });
}

/** The plugin's own conversations, as they are listed (`agent.sessions.list`). One that cannot be read is left out, and why is written once. */
async function listOwnConversations(state: PluginSceneState): Promise<DispatchConversation[]> {
  const { handouts } = state.boards, { sessions } = await state.adapter.sessionsOf!(state.ports.owner);
  return (await Promise.all(sessions.map(async ({ session_id: id }) => {
    try { await handouts.load(id); return ownConversation(state, id) ?? []; } catch (error) { state.ports.failures.failed(id, error); return []; }
  }))).flat();
}

/** Its own conversations the platform tells the person of: all of them where it answers for the plugin, else those at a piece of the plugin's work. */
export async function toldOfNow(state: PluginSceneState): Promise<readonly string[]> {
  return state.ports.answered ? (await listOwnConversations(state)).map(of => of.id) : state.ports.atWork();
}

/** `late`: nobody was here to tell it as it happened, so only what is news still is told (`tell`). */
export function tellNews(state: PluginSceneState, id: string, late = false): void {
  const told = (state.telling.get(id) ?? Promise.resolve()).then(async () => {
    const own = ownConversation(state, id), part = own ?? conversationOf(state, id), ownNews = own && await toldOfOwn(state, id);
    // One of its own is opened by its id, which is all a plugin without code knows it by.
    const of = own ? { item_id: id, ...own } : part && state.dispatches.scene.parentOf(part);
    if (!part || !of || state.closed) return;
    const news = own ? ownNews?.here ? ownNews.news : null : await newsOfPart({ adapter: state.adapter, boards: state.boards, returns: state.dispatches.returns, ...(state.ports.takers ? { takers: state.ports.takers } : {}) }, part);
    if (state.closed) return;
    state.ports.tell(of, part, news, late ? ownNews?.at : undefined);
    const wait = (await openThere(state.adapter, part.space, id))?.wait;
    state.waiting.get(id)?.(); state.waiting.delete(id);
    if (!wait || state.closed) return;
    const offs = [part.handed_on, state.boards.handouts.session(id)?.board].flatMap(board => board ? [state.boards.watch(board, () => tellNews(state, id))] : []);
    state.waiting.set(id, () => { for (const off of offs) off(); });
  }).catch(error => { if (!state.closed) state.ports.failures.failed(id, error); });
  state.telling.set(id, told);
  void told.finally(() => { if (state.telling.get(id) === told) state.telling.delete(id); });
}

/** A round that was told what a part asks is over: what it left unanswered is the person's. */
export function afterTurnNews(state: PluginSceneState, id: string, told: HandedBackNow): void {
  const run_id = state.dispatches.scene.latestRun(conversationOf(state, id)!);
  if (!run_id || !told.delivered.some(one => one.startsWith("question:"))) return;
  const off = state.adapter.observe({ session_id: id, run_id }, view => {
    if (!agentRoundOver(view) || state.closed) return;
    queueMicrotask(() => off());
    for (const { part_id } of state.boards.handouts.of(id)) tellNews(state, part_id);
  });
}

export async function readPartState(state: PluginSceneState, part: DispatchConversation) {
  const { adapter, boards, ports, dispatches } = state;
  const view = await adapter.readSession(sessionRef(part.id)), parent = dispatches.scene.parentOf(part), latest = view.latest_run, phase = latest?.phase, handout = handoutOf(boards, parent, part);
  if (ports.slots.waiting(part.id) || handout?.pending && ports.slots.reserved(part.id)) return "queued" as const;
  // It waits for a turn that will not come: what it was handed out under ended or changed meanwhile.
  if (handout?.pending) return "needs-check" as const;
  const unstarted = handout?.unstarted && parent?.board ? unstartedOf(handout, partSteps(await boards.read(parent.board), handout.node_id)) : undefined;
  if (unstarted && !unstarted.before) return unstarted.state;
  if (conversationOf(state, part.id)?.held === "stopped" && (!latest || agentRoundOver(latest))) return "stopped" as const;
  const own = await dispatches.aside(part);
  if (own) return own;
  // That plugin says how it stands. Where it is off, what was done there stands all the same, by the record of the runtime that ran it.
  if (part.taken) return await ports.takers!.read(part.space, part.taken).then(takenState, () => standingThere(adapter, part.space, part.id));
  // One the Host stopped with a question open is still the person's to answer, not something to check.
  if (view.recovery && phase !== "awaiting-input") return "needs-check" as const;
  // Its round is over and its step is not: it waits for something of its own, and goes on by itself.
  if (phase === "completed" && parent?.board && handout && openSteps(partSteps(await boards.read(parent.board), handout.node_id)).length) return "running" as const;
  return phase ? (STATES[phase] ?? "running") as ReturnType<DispatchScene["state"]> extends Promise<infer S> ? S : never : "idle" as const;
}

export function partWords(state: PluginSceneState, parent: DispatchConversation, handout: AgentHandout) {
  const { handouts } = state.boards;
  return [
    ...(handouts.session(handout.instruction_session ?? parent.id)?.rounds ?? []).flatMap(round => round.given?.person && round.run_id === handout.instruction_run ? [{ key: "instruction/" + round.run_id, text: round.given.text }] : []),
    ...(handouts.session(handout.part_id)?.rounds ?? []).flatMap(round => round.given && !round.given.person ? [{ key: "brief/" + round.run_id, text: round.given.text }] : []),
  ];
}
