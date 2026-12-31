import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginContinuation } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openWaits, queuedByPerson, type AgentCollaborationWait, type AgentContinuationStartAnswer } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentRoundOver, isTerminalAgentPhase, stoppedByPerson, type AgentActionReviewControl, type AgentCreateSessionRequest, type AgentRunHandle, type AgentRunPhase, type AgentRunRef, type AgentRuntimeAdapter, type AgentStartInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { sendSupplement } from "../agent-actions.js";
import { agentErrors } from "../errors.js";
import { asChosen, goesOnLike, goOn, pickedSince, standingRole, startedLike, withDefaults, withinCharacter } from "../rounds/going-on.js";
import { ASSIGNMENT, PARKED_ANSWER } from "../run-prompts.js";
import { roleWorksInFolder } from "../run-start.js";
import type { AgentStartAuthority } from "../index.js";
import { eachRound, stopAll, stopThere } from "./hand-over.js";
import { calledBy, checked, handoutChanged, handoutOf, inHandoutEffect, nextOf, openSteps, partSteps, theirOwn } from "./parts.js";
import { tellsOf, type DispatchConversation, type DispatchTaken, type DispatchTakers } from "./port.js";
import { givenUp } from "./returns.js";
import { dispatchRole } from "./roles.js";
import {
  conversationOf,
  forWorkOfPart,
  handedInRound,
  inTurn,
  ownConversation,
  PARKED_TASK,
  queuedAnswerOf,
  RUNTIME,
  sessionRef,
  STOPS_WITHIN_MS,
  tellNews,
  tellPartsNews,
  worksForPart,
  type OwnCall,
  type OwnControl,
  type OwnTold,
  type PartStart,
  type PartTold,
  type PluginSceneState,
} from "./plugin-scene-parts.js";

/** One the person put away takes no more work, and no word of how it would. */
export async function assertConversationOpen(state: PluginSceneState, id: string): Promise<void> {
  if ((await state.adapter.sessionLifecycle!.read(sessionRef(id))).view.state === "archived") {
    throw agentErrors.handout_state("The conversation was put away", { key: "workbench.agent-host.error.conversation-archived" });
  }
}

/**
 * Opens a conversation of the plugin's own: one a round of it hands out (`buildDispatchScene`), or one it is handed itself, by the person or by another
 * plugin, with nothing of this plugin's above it. What is said of its rounds stays with it.
 */
export async function openOwnConversation(
  state: PluginSceneState,
  { title, role_id, directory, done_when, asked_in }: Pick<AgentCreateSessionRequest, "title" | "role_id" | "directory" | "done_when" | "asked_in">,
  authority: AgentStartAuthority,
): Promise<DispatchConversation> {
  const { session_id } = await state.host.createSession(RUNTIME, { ...state.ports.owner, title, ...(role_id === undefined ? {} : { role_id }), ...(directory === undefined ? {} : { directory }), ...(done_when === undefined ? {} : { done_when }), ...(asked_in === undefined ? {} : { asked_in }) }, authority);
  return conversationOf(state, session_id)!;
}

/**
 * Starts the next round of one of its own, for whoever handed it the work: as the role that was said for it, else as its last round was started.
 * `authority`: of the call that asks.
 */
export async function startOwnRound(state: PluginSceneState, { id, title }: DispatchConversation, told: OwnTold, authority: AgentStartAuthority): Promise<AgentRunRef> {
  await assertConversationOpen(state, id);
  const { latest_run } = await state.adapter.readSession(sessionRef(id)), rules = withDefaults(authority.manifest), next = nextOf(state.boards.handouts, id);
  const { directory: last, ...like } = latest_run ? startedLike(latest_run, rules.conversation) : { directory: undefined };
  const role = standingRole(rules, next?.role_id, latest_run?.frozen.role_id), directory = next?.directory ?? last;
  const { ref } = await state.host.start(RUNTIME, { ...state.ports.owner, session: sessionRef(id), session_title: title, queued: "carry", ...like, ...(role ? { role_id: role.role_id } : {}),
    ...(directory && role && roleWorksInFolder(role) ? { directory } : {}), action_gateway: true, ...told }, authority);
  return ref;
}

/**
 * An answer was given to a question whose round had ended with it open: the next round takes it up, with all that round had, or as the role
 * that was chosen for it since. Whoever answered, on whichever page, starts nothing themselves.
 */
export async function takeUpOwnAnswer(state: PluginSceneState, { id, title }: DispatchConversation, run_id: string, pending_id: string, authority: AgentStartAuthority): Promise<AgentRunRef> {
  await assertConversationOpen(state, id);
  const asked = { session_id: id, run_id }, resume_answer = await queuedAnswerOf(state, id, run_id, pending_id), rules = withDefaults(authority.manifest);
  const { directory, ...like } = goesOnLike(await state.adapter.read(asked), rules.conversation), role = standingRole(rules, nextOf(state.boards.handouts, id)?.role_id, like.role_id)!, { chosen, saw_pick } = await pickedSince(state.adapter, id, run_id);
  const { ref } = await state.host.start(RUNTIME, { ...state.ports.owner, session: sessionRef(id), session_title: title, ...like, ...asChosen(chosen, role.role_id, authority, state.ports.owner), role_id: role.role_id, ...(directory && roleWorksInFolder(role) ? { directory } : {}),
    task: PARKED_TASK, queued: "carry", resume_answer, continued_from: asked } as AgentStartInput & typeof state.ports.owner, { ...authority, goes_on: "answer", saw_pick, task_instruction: PARKED_ANSWER });
  return ref;
}

/**
 * The person stops one of its own, seen at `run_id`: that round, or what it waits for after it, so it goes on by itself no more. What it started
 * beside itself, a command in the background or a part it handed on, is stopped on its own (the person, 2026-12-22). Answers whether there was
 * anything: another round that began since is not what they meant.
 */
export async function stopOwnRound(state: PluginSceneState, { id, space }: DispatchConversation, run_id: string, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">): Promise<boolean> {
  if ((await state.adapter.readSession(sessionRef(id))).latest_run?.ref.run_id !== run_id) return false;
  return await stopAll(state.adapter, { space, session_id: id, actor_id: state.ports.owner.actor_id }, control, "all", async run => {
    await control.beforeEffect(); requireSynchronous(control.assertCurrent());
    await state.adapter.control(run, { kind: "stop", reply_only: true });
  }) !== undefined;
}

/**
 * Has a round of one of its own do something. What has it work on is asked for as a start is; what has it do less is never refused for a right
 * that was taken away, a stop least of all.
 */
export async function controlOwnRound(state: PluginSceneState, of: DispatchConversation, { run_id, ...given }: OwnControl, { control, authority, words }: OwnCall): Promise<AgentSteerReceipt | undefined> {
  const run = { session_id: of.id, run_id }, adapter = state.adapter, over = () => agentErrors.message_closed("The round has ended", { key: "workbench.agent-host.error.round-ended" });
  const may = { beforeEffect: async () => { await authority.beforeStart?.(); }, assertCurrent: () => { requireSynchronous(authority.assertBeforeStart?.()); } };
  if (given.kind === "stop") { if (!await stopOwnRound(state, of, run_id, control)) throw over(); return undefined; }
  if (!(await adapter.readSession(sessionRef(of.id))).runs.some(one => one.run_id === run_id)) throw agentErrors.run_unknown("Round not found in this conversation", { key: "workbench.agent-host.error.session-missing" });
  if (given.kind === "steer") { const { kind: _kind, ...send } = given; return sendSupplement(adapter, run, send, state.ports.owner.install_id, words, may); }
  if (given.kind === "withdraw") { await control.beforeEffect(); await adapter.inputs!.withdraw!(run, given.input_id, () => { requireSynchronous(control.assertCurrent()); }); return undefined; }
  const round = await adapter.read(run);
  if (agentRoundOver(round)) throw over();
  if (given.kind !== "answer") { const { kind } = given; await inHandoutEffect(adapter, kind === "pause" ? control : may, () => adapter.control(run, { kind })); return undefined; }
  const { continue_after_answer, ...answer } = given, parked = round.awaiting_input.some(question => question.pending_id === answer.pending_id && question.parked);
  await inHandoutEffect(adapter, may, () => adapter.control(run, answer));
  if (parked && continue_after_answer !== false) await takeUpOwnAnswer(state, of, run_id, answer.pending_id, authority);
  return undefined;
}

/** A round was taken by the runtime, whoever started it (`AgentHost.start`): one of its own is followed to its end. A part is followed where it is started. */
export function beganOwnRound(state: PluginSceneState, { ref: run, frozen }: AgentRunHandle): void {
  const own = ownConversation(state, run.session_id);
  if (frozen.one_call || !own) return;
  // After what is still being told of the round before it, or that would be told once this one has begun. A round is taken, whether or not this can be written.
  inTurn(state, run.session_id, () => { if (!state.closed) state.ports.passed(own); });
  watchOwnRound(state, run);
}
/**
 * Told of as it stands, each time that is otherwise, until it is over; then what a part asked or brought that this round was not told goes on
 * (`roundEnded`), however it ended, and what was given up is the person's to answer. `last`: how it stood as it was told of already.
 */
function watchOwnRound(state: PluginSceneState, run: AgentRunRef, last?: AgentRunPhase): void {
  let ended = false;
  const off = state.adapter.observe(run, view => {
    const { phase } = view, over = agentRoundOver(view) && !ended;
    if (phase === last && !over) return;
    if (phase !== last && !state.closed) { tellNews(state, run.session_id); state.ports.changed(); }
    last = phase; ended ||= over;
    if (isTerminalAgentPhase(phase)) queueMicrotask(() => off());
    const own = over && !state.closed ? ownConversation(state, run.session_id) : undefined, { returns } = state.dispatches;
    if (!own) return;
    void returns.roundEnded(own).catch(error => { if (!returns.over) state.ports.failures.failed(own.id, error); });
    if (givenUp(state.boards.handouts, own)) tellPartsNews(state, own.id);
  });
}

/**
 * For which round of the conversation above a round of a part begins; none for one the person starts themselves. `from`: the round of the part it goes
 * on from or helps, whatever was said there since. `request`: the Host starts it on a step of the part's (its assignment, a call-back), which is never
 * the person's, whatever they did with it before.
 */
export function forWhichRound(state: PluginSceneState, part: DispatchConversation, { person, request }: Pick<PartStart, "person" | "request">, from?: string): AgentRunRef | undefined {
  if (person) return undefined;
  const handout = handoutOf(state.boards, state.dispatches.scene.parentOf(part), part);
  if (!handout) throw handoutChanged();
  return request === undefined ? worksForPart(state, part, handout, from) : calledBy(handout);
}

/** As far as the work it is for may still go on. */
export function onwardForRound<T>(state: PluginSceneState, round: AgentRunRef | undefined, start: () => Promise<T>): Promise<T | undefined> {
  return round ? state.ports.onward(round, start) : start();
}

/** Each round of a part that is told something, here or in another plugin. */
export async function beginPartRound<T>(state: PluginSceneState, part: DispatchConversation, also: Pick<PartStart, "person" | "request">, start: () => Promise<T>): Promise<T> {
  const begun = await onwardForRound(state, forWhichRound(state, part, also), start);
  if (!begun) throw agentErrors.work_ended("The work this part is for was stopped or taken back", { key: "workbench.agent-host.error.work-ended" });
  return begun;
}

/** Kept with the part, beside whose it is: it stays stopped over a restart. */
export async function holdPartStopped(state: PluginSceneState, { id }: DispatchConversation, stopped: boolean): Promise<void> {
  const { handouts } = state.boards, from = handouts.session(id)?.handed_from;
  if (!from || Boolean(from.stopped) === stopped) return;
  const { stopped: _held, ...rest } = from;
  await handouts.adopt(id, stopped ? { ...rest, stopped } : rest);
}

/** What a round of a part starts under: what the round that handed it out had, and nothing more, checked again for as long as it runs. `taken`: the runtime took the round. */
export async function underPartAuthority(state: PluginSceneState, part: DispatchConversation, also: PartStart = {}) {
  const { starts } = state.dispatches, { owner, slots } = state.ports, { check, accepted } = await starts.guardRound(part, also.person !== undefined);
  const round = await handedInRound(state, part), { frozen } = round;
  // What the call that handed it out carried is that call's: the person's words in it, what a schedule or an outside task told it, who made it and whether anybody was there,
  // whose work that call was, and the side panel, which no part has (S-surface-round).
  const { original_input: _words, round_instructions: _told, executor_task: _task, startedBy: _starter, nobody_there: _alone, sidePanel: _panel, sidePanelOff: _off, pieces_of_work: _of, ...authority } = await state.ports.authorize(part);
  const current = (purpose?: "stop-record") => { state.ports.assertActive(); check(purpose); };
  const under: AgentStartAuthority = { ...authority, ...await forWorkOfPart(state, part, also), within: frozen, ...(authority.actions ? { actions: async (runtime, r) => ({ ...withinCharacter(await authority.actions!(runtime, r), frozen.character), reader: "work" as const }) } : {}),
    ...(also.task_instruction ? { task_instruction: also.task_instruction } : {}),
    ...(also.person ? { original_input: { ...also.person, install_id: owner.install_id } } : {}),
    assertBeforeStart: () => {
      requireSynchronous(authority.assertBeforeStart?.()); state.ports.assertMayStart(); current(); also.check?.();
      if (!also.person && conversationOf(state, part.id)?.held === "stopped") throw handoutChanged("The person stopped it");
    },
    beforeDispatch: async () => { await slots.enter(part.id); current(); return authority.beforeDispatch?.(); },
    assertBeforeDispatch: purpose => { requireSynchronous(authority.assertBeforeDispatch?.(purpose)); current(purpose); },
    handing: () => { if (also.request) state.sent.add(also.request); } };
  return { round, authority: under, taken: async (run: AgentRunRef) => { followPartRun(state, part.id, run); await accepted(); if (also.person) await holdPartStopped(state, part, false); } };
}

/** Start a round of a part that is told something: its assignment, an answer, the person's words. Each is started alike. */
export async function startLocalPart(state: PluginSceneState, part: DispatchConversation, told: PartTold, also: PartStart = {}): Promise<AgentRunHandle> {
  return beginPartRound(state, part, also, async () => {
    const { round, authority, taken } = await underPartAuthority(state, part, also), { role } = part;
    const handle = await state.host.start(RUNTIME, { ...state.ports.owner, session: sessionRef(part.id), session_title: part.title, ...startedLike(round, withDefaults(authority.manifest).conversation), ...state.ports.chosenFor?.(part),
      ...(role ? { character: dispatchRole(authority.roles?.() ?? null, role.id).ref } : {}), ...(round.frozen.action_gateway ? { action_gateway: true } : {}), ...told }, authority);
    await taken(handle.ref);
    return handle;
  });
}

/** The same of a part in another plugin: its own settings, folder and tools are that plugin's, and so is every check of them. */
export async function startTakenPart(
  state: PluginSceneState,
  part: DispatchConversation,
  taken: DispatchTaken,
  given: Omit<Parameters<DispatchTakers["start"]>[2], "caller_tells">,
  also: Pick<PartStart, "request" | "person">,
  assertCurrent: () => void,
): Promise<AgentRunRef> {
  const { check, accepted } = await state.dispatches.starts.guardRound(part, also.person !== undefined), before = (await state.adapter.readSession(sessionRef(part.id))).latest_run?.ref.run_id, work = await forWorkOfPart(state, part, also);
  const current = () => {
    state.ports.assertActive(); check(); assertCurrent();
    if (!also.person && conversationOf(state, part.id)?.held === "stopped") throw handoutChanged("The person stopped it");
  };
  current();
  if (also.request) state.sent.add(also.request);
  let run_id: string;
  try { ({ run_id } = await beginPartRound(state, part, also, () => state.ports.takers!.start(part.space, taken, { ...given, ...work, caller_tells: tellsOf(also.person !== undefined) }, current))); }
  catch (error) {
    // Refused there before anything ran: it was not sent after all.
    if (also.request && (await state.adapter.readSession(sessionRef(part.id)).catch(() => undefined))?.latest_run?.ref.run_id === before) state.sent.delete(also.request);
    throw error;
  }
  await accepted();
  if (also.person) await holdPartStopped(state, part, false);
  hearTakenPart(state, part);
  return { session_id: part.id, run_id };
}

/** Each round of a part in another plugin is followed like one started here, also those that plugin goes on with by itself. */
export function hearTakenPart(state: PluginSceneState, part: DispatchConversation): void {
  if (state.taken.has(part.id) || !part.handed_on || state.dispatches.returns.over) return;
  state.taken.set(part.id, eachRound({ adapter: state.adapter, boards: state.boards }, part, run => followPartRun(state, part.id, run), error => state.ports.failures.failed(part.id, error)));
}

function endOpenPart(state: PluginSceneState, part: DispatchConversation, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">, person?: string): Promise<void> {
  return state.dispatches.endOpen(part, "This subtask was stopped", person, control);
}

/**
 * Every change of a part's round is heard here: its place in line, what it asks, and that it is over. One that ended on a write nobody knows the
 * outcome of is over all the same, and is heard until the person has said what became of it.
 */
export function followPartRun(state: PluginSceneState, id: string, run: AgentRunRef): void {
  state.followed.get(id)?.();
  let last: AgentRunPhase | undefined, ended = false;
  const off = state.adapter.observe(run, view => {
    if (!state.closed) for (const watcher of [...state.watchers]) watcher(id);
    const over = agentRoundOver(view) && !ended;
    if (view.phase === last && !over) return;
    last = view.phase; ended ||= over;
    const part = conversationOf(state, id);
    state.ports.slots.phase(id, run.run_id, view.phase);
    const stopping = over ? state.stopping.get(run.run_id) : undefined;
    if (over) state.stopping.delete(run.run_id);
    if (isTerminalAgentPhase(view.phase)) { state.followed.get(id)?.(); state.followed.delete(id); }
    if (state.closed) { stopping?.settle(); return; }
    for (const listener of [...state.listeners]) listener(id);
    tellNews(state, id);
    if (!part) { stopping?.settle(); return; }
    if (view.phase === "awaiting-input") state.dispatches.returns.asked(part);
    if (!over) return;
    // The runtime ends no step for a round that was stopped here. One the person stopped where it runs, in the plugin that took it, is stopped as well, unless it was their own there.
    const there = !stopping && part.taken && stoppedByPerson(view) && !theirOwn(state.boards, id, run.run_id), person = there ? state.ports.owner.actor_id : stopping?.person;
    const settled = (there ? holdPartStopped(state, part, true) : Promise.resolve()).then(() => stopping || there ? endOpenPart(state, part, checked(() => { state.ports.assertActive(); }), person) : undefined);
    void settled.then(() => state.dispatches.returns.roundEnded(part)).catch(error => { if (!state.dispatches.returns.over) state.ports.failures.failed(id, error); })
      .finally(() => stopping?.settle());
  });
  state.followed.set(id, off);
}

async function broughtNothing(state: PluginSceneState, session: string, wait: AgentCollaborationWait | undefined): Promise<AgentContinuationStartAnswer | undefined> {
  const of = conversationOf(state, session), { returns } = state.dispatches;
  if (!of?.board || wait?.by !== "app" || queuedByPerson(wait)) return undefined;
  const latest = await returns.latest(of);
  // A helper of its own may have come back, or ask, while its parts are at work: the one wait is for both.
  return latest !== null && agentRoundOver(latest) && !(await state.boards.returned(of.board)).length && !await returns.handedBack(of, latest) ? returns.nothingBack(of, wait) : undefined;
}

/**
 * A wait of one of these conversations is over, and this answers for the platform. A part goes on as any conversation of a plugin does
 * (`rounds/going-on.ts`), under what it was handed. Any other is not this one's to start (undefined), unless what it handed out brought it
 * nothing: its next round is told of that.
 */
export async function goOnPart(state: PluginSceneState, carries: (session: string) => Promise<boolean>, session: PluginContinuation): Promise<AgentContinuationStartAnswer | undefined> {
  const wait = (await state.adapter.collaboration!.read(state.ports.owner.project_id, session.session_id, session.wait_id))[0]?.wait;
  if (!await carries(session.session_id)) return broughtNothing(state, session.session_id, wait);
  const part = conversationOf(state, session.session_id);
  // What the person stopped goes on when they say so, and not before.
  if (!part || part.held === "stopped") return { later: { code: "agent.handout_changed" } };
  const round = forWhichRound(state, part, {}, wait?.run_id);
  return await onwardForRound(state, round, async () => {
    const { authority, taken } = await underPartAuthority(state, part), answer = await goOn(state.host, session, state.ports.owner, authority);
    if ("run" in answer) await taken(answer.run);
    return answer;
  }) ?? { refused: { code: "agent.continuation_stopped" } };
}

/** The person answered what a part asks, or the conversation that handed it out did. A question kept over a restart has no round left to take the answer: the next one does. */
export async function answerPart(
  state: PluginSceneState,
  part: DispatchConversation,
  run: AgentRunRef,
  control: Parameters<AgentRuntimeAdapter["control"]>[1] & { kind: "answer" },
  assertCurrent: () => void,
  from?: Parameters<AgentRuntimeAdapter["control"]>[2],
): Promise<AgentRunRef> {
  const parked = (await state.adapter.read(run)).awaiting_input.find(question => question.pending_id === control.pending_id)?.parked;
  assertCurrent();
  const { taken } = part;
  // In another plugin the person answers as on its own page, and it goes on from there. What the conversation that handed it out answers is marked as that one's, which only the platform can do.
  if (taken && !from) {
    await state.ports.takers!.control(part.space, taken, run.run_id, { ...control, pending_revision: control.pending_revision ?? 1 }, assertCurrent);
    return run;
  }
  await state.adapter.control(run, control, from);
  if (!parked) return run;
  const resume_answer = await queuedAnswerOf(state, part.id, run.run_id, control.pending_id), task = PARKED_TASK;
  if (taken) return startTakenPart(state, part, taken, { task, resume_answer }, {}, assertCurrent);
  return (await startLocalPart(state, part, { task, queued: "carry", resume_answer }, { task_instruction: PARKED_ANSWER })).ref;
}

/** The person goes on with a part that ended, beside what it did (`placeRound`): in their own words, or once more with what it was handed. */
export async function goOnForPart(state: PluginSceneState, part: DispatchConversation, { request_id, text }: { request_id: string; text?: string }, control: AgentActionReviewControl): Promise<AgentRunRef> {
  const task = text ?? state.boards.handouts.session(part.id)?.rounds.filter(round => round.given && !round.given.person).at(-1)?.given?.text;
  if (!task) throw handoutChanged();
  const given = { input_id: request_id, text: task, written_by: text === undefined ? "host" as const : "person" as const, occurred_at: new Date().toISOString() };
  const check = () => { requireSynchronous(control.assertCurrent()); }, { taken } = part;
  return state.dispatches.placeRound(part, control, async () => taken ? startTakenPart(state, part, taken, { task, original_input: given }, { person: given }, check)
    : (await startLocalPart(state, part, { task, original_input: given }, { person: given, ...(text === undefined ? { task_instruction: ASSIGNMENT } : {}), check })).ref, text !== undefined);
}

/** Stop the round of a part that is under way, or end what no round of it is at. A round being stopped writes nothing more, so its step is ended once it is over (`followPartRun`). */
export async function stopPartRound(state: PluginSceneState, part: DispatchConversation, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">, person?: string): Promise<void> {
  const begin = ({ run_id }: AgentRunRef) => {
    let settle!: () => void;
    const over = new Promise<void>(resolve => { settle = resolve; });
    state.stopping.set(run_id, { part: part.id, ...(person ? { person } : {}), over, settle });
    return () => { state.stopping.delete(run_id); };
  };
  if (part.taken) { if (await stopThere(state.adapter, { takers: state.ports.takers!, actor_id: person }, part, control, "part", begin) === "round") return; }
  else {
    const latest = (await state.adapter.readSession(sessionRef(part.id))).latest_run;
    control.assertCurrent();
    if (latest && !agentRoundOver(latest)) {
      const takeBack = begin(latest.ref);
      try { return await state.adapter.control(latest.ref, { kind: "stop" }); } catch (error) { takeBack(); throw error; }
    }
  }
  // Nothing runs whose end is still to come.
  await endOpenPart(state, part, control, person);
}

/**
 * The person stops a part, however it stands: one whose turn has not come is withdrawn, a round under way ends, and one that waits for
 * something of its own waits no more. It stays stopped until they go on with it, and the conversation that handed it out is told so. Not so where
 * the plugin's own code stops it (`person: false`): that is as the conversation's own stop, and nobody is told that the person did.
 */
export async function stopPart(state: PluginSceneState, part: DispatchConversation, control: AgentActionReviewControl, person = true): Promise<void> {
  const board = state.dispatches.scene.parentOf(part)?.board, handout = await state.dispatches.handout(part);
  if (!board || !handout || !openSteps(partSteps(await state.boards.read(board), handout.node_id)).length) return;
  if (person) await inHandoutEffect(state.adapter, control, () => holdPartStopped(state, part, true));
  await state.dispatches.starts.withdraw(part, control, person ? state.ports.owner.actor_id : undefined);
  await stopPartRound(state, part, control, person ? state.ports.owner.actor_id : undefined);
}

/** The person puts a conversation away: what it handed out (`rounds`: what works for these alone) and is not done ends first, and nothing of that starts a turn of it. */
export async function endSessionParts(state: PluginSceneState, session: string, control: AgentActionReviewControl, rounds?: readonly AgentRunRef[]): Promise<void> {
  await state.boards.handouts.load(session);
  const of = conversationOf(state, session);
  if (!of?.board || of.handed_on) return;
  await (await state.dispatches.scene.outside?.stopAll(session, control, state.ports.owner.actor_id, rounds))?.();
  const all = state.dispatches.returns.parts(state.boards, of), parts = rounds ? all.filter(({ part, handout }) => { const at = worksForPart(state, part, handout); return at && rounds.some(round => round.run_id === at.run_id); }) : all;
  if (!parts.length) return;
  if (parts.length === all.length) await inHandoutEffect(state.adapter, control, () => state.boards.hold({ taskboard_id: of.board!, note: "The user put this conversation away" }));
  for (const { part } of parts) await stopPart(state, part, control);
  const over = [...state.stopping.values()].flatMap(one => parts.some(({ part }) => part.id === one.part) ? [one.over] : []);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([Promise.all(over), new Promise<void>(resolve => { timer = setTimeout(resolve, STOPS_WITHIN_MS); })]); } finally { clearTimeout(timer); }
}

/** The installation runs here, now or again: what waits for its turn is queued, what still asks is heard, and what came back goes on. */
export async function attachPluginDispatches(state: PluginSceneState, signal?: AbortSignal): Promise<void> {
  const parents = (await state.boards.handouts.parents(state.ports.owner)).flatMap(id => conversationOf(state, id) ?? []);
  for (const parent of parents) for (const { part } of state.dispatches.returns.parts(state.boards, parent)) {
    if (!signal?.aborted) tellNews(state, part.id);
    if (part.taken) { if (!signal?.aborted) hearTakenPart(state, part); continue; }
    const latest = (await state.adapter.readSession(sessionRef(part.id))).latest_run;
    if (latest && !isTerminalAgentPhase(latest.phase) && !signal?.aborted) followPartRun(state, part.id, latest.ref);
  }
  await state.dispatches.returns.attach(parents, signal);
}

/**
 * Of the plugin's own, what was not over as this was last here: one still asks or waits, and one was cut off with nobody here to tell it. How any
 * other ended was told then. No round waits for this look, and one that cannot be read keeps no other from it.
 */
export async function lookAgainAtOwn(state: PluginSceneState, signal?: AbortSignal): Promise<void> {
  const { handouts } = state.boards, { sessions } = await state.adapter.sessionsOf!(state.ports.owner);
  const waiting = new Set((await state.adapter.collaboration!.read(state.ports.owner.project_id)).flatMap(view => openWaits(view).length ? [view.session_id] : []));
  for (const { session_id: id } of sessions) try {
    const phase = waiting.has(id) ? undefined : (await state.adapter.readSessionStatus!(sessionRef(id))).status.latest_phase;
    if (signal?.aborted) return;
    if (phase === null || phase !== undefined && phase !== "cancelled" && isTerminalAgentPhase(phase)) continue;
    await handouts.load(id);
    if (!ownConversation(state, id) || signal?.aborted) continue;
    tellNews(state, id, true);
    // One that still asks is answered, or closed with what it asks, from here on.
    const open = (await state.adapter.readSession(sessionRef(id))).latest_run;
    if (open && !isTerminalAgentPhase(open.phase) && !signal?.aborted) watchOwnRound(state, open.ref, open.phase);
  } catch (error) { state.ports.failures.failed(id, error); }
}
