import { randomUUID } from "node:crypto";
import { ActionError, piecesOnce, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentBoardCell, AgentConversationBoardPort, AgentHandout, AgentHandoutSession, AgentUnstartedReason } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentActionReviewControl, AgentOriginalInputDraft, AgentRunRef, AgentRuntimeAdapter, AgentSessionNext } from "@molis-ai/molis-work-contracts/services/agent-host";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { agentErrors } from "../errors.js";
import type { DispatchConversation, DispatchPermission, DispatchScene } from "./port.js";

/** What a part's step is named: the name says the Host handed it out, whatever step it stands under. */
export const newPartStep = () => `p-${randomUUID().slice(0, 12)}`;
export const isPartStep = (node_id: string) => /^p-[0-9a-f]{8}-[0-9a-f]{3}(?:\.|$)/u.test(node_id);

/** The part a step of it belongs to, whichever of its follow-ups that is; none for a step of its helpers or of anything else. */
export const partOfStep = (node_id: string) => /^(p-[0-9a-f]{8}-[0-9a-f]{3})(?:\.[fr]\d+)?$/u.exec(node_id)?.[1];

/** What a conversation answers to as it hands something out, kept with what it hands out (`AgentHandedFrom.answers_to`). */
export function answering({ handouts }: AgentConversationBoardPort, { session_id }: Pick<DispatchConversation, "session_id">): { answers_to?: readonly string[] } {
  const ids = session_id ? handouts.answersTo(session_id).flat() : [];
  return ids.length ? { answers_to: ids } : {};
}

const ENDED: readonly string[] = ["succeeded", "failed", "cancelled"];

/**
 * A part's steps on the board of the conversation that handed it out: the one it was handed out as, and those named after it (follow-ups, the
 * person's rounds). The steps of its own helpers are named after it too, and stand under it: they are its business.
 */
export const partSteps = (nodes: readonly AgentBoardCell[], node_id: string) => nodes.filter(node => node.node_id === node_id
  || node.node_id.startsWith(`${node_id}.`) && /^[fr]\d+$/u.test(node.node_id.slice(node_id.length + 1)) && node.parent !== node_id);

/** A part with a step not yet ended still has something to do, or waits on the person: what handed it out waits for it. */
export const openSteps = (steps: readonly AgentBoardCell[]) => steps.filter(step => !ENDED.includes(step.state));

export const followUps = (steps: readonly AgentBoardCell[]) => steps.filter(step => /\.f\d+$/.test(step.node_id)).length;

/** How often it was called back with nothing new of the person's to go by: what may be done only so often. */
export const calledBack = (steps: readonly AgentBoardCell[], { asked_for = [] }: Pick<AgentHandout, "asked_for">) => followUps(steps.filter(step => !asked_for.includes(step.node_id)));

/** Its input is nobody's to send any more. */
export const unsent = ({ pending: _over, ...rest }: AgentHandout): AgentHandout => rest;

/** A step the person opened in a part by going on with it themselves: the conversation that handed the part out does not wait for it. */
export const personsOwn = (step: Pick<AgentBoardCell, "node_id">) => /\.r\d+$/.test(step.node_id);
/** The step the person's own round of a part is added as. */
export const personStep = (node_id: string, steps: readonly AgentBoardCell[]) => `${node_id}.r${steps.filter(personsOwn).length + 1}`;

export const lastEnded = (steps: readonly AgentBoardCell[]) => steps.filter(step => step.ended_at).sort((a, b) => a.ended_at!.localeCompare(b.ended_at!)).at(-1);

/**
 * How a part stands whose last step ended before anything ran on it, and not by the person: withdrawn by the conversation that handed it
 * out, or not to be started. Once anything else happened to it, that is how it stands. `before`: it was only called back so, and what it
 * did before that stands.
 */
export function unstartedOf(handout: Pick<AgentHandout, "unstarted">, steps: readonly AgentBoardCell[]): { state: "withdrawn" | "not-started"; failure?: AgentUnstartedReason; before?: AgentBoardCell } | undefined {
  const { unstarted } = handout, last = lastEnded(steps);
  if (!unstarted || !last || last.node_id !== unstarted.node_id || last.attempt_run || openSteps(steps).length) return undefined;
  const before = lastEnded(steps.filter(step => step.attempt_run));
  return { ...(unstarted.failure ? { state: "not-started", failure: unstarted.failure } : { state: "withdrawn" }), ...(before ? { before } : {}) };
}

/** What a round keeps to say this ending was handed to it: the attempt, or the step itself when it ended before any attempt. */
export const receiptOf = (step: AgentBoardCell) => step.attempt_run ?? step.node_id;

/** The key a part's step starts its round under, once. */
export const handoutRequest = (node: string) => `delegated-${node.replaceAll(".", "-")}`;

export const WAITS_FOR_PARTS = "Waiting for delegated subtasks to return before continuing this work";

export const handoutChanged = (message = "Delegated assignment changed") => agentErrors.handout_changed(message, { key: "workbench.prologue.error.subtask-changed" });

/** The refusals after which a hand-out brings nothing: what others brought can still be handed over. */
export const NO_LONGER_HANDED: readonly string[] = ["agent.handout_changed", "agent.work_ended", "agent.work_changed"];

export async function boardsOf(scene: Pick<DispatchScene, "host">): Promise<{ adapter: AgentRuntimeAdapter; boards: AgentConversationBoardPort }> {
  const adapter = (await scene.host()).adapter("prologue"), boards = adapter.collaboration?.boards;
  if (!boards) throw agentErrors.capability_unavailable("No task graph for delegation", { key: "common.error.invalid" }, { reason: "delegateBoard" });
  return { adapter, boards };
}

/** A change to the board or the record, checked once more by the runtime right before it is kept (C-09). */
export async function inHandoutEffect<T>(adapter: AgentRuntimeAdapter, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">, change: () => Promise<T>): Promise<T> {
  await control.beforeEffect(); control.assertCurrent();
  return adapter.withEffect ? adapter.withEffect({ beforeEffect: async () => { await control.beforeEffect(); }, assert_current: () => requireSynchronous(control.assertCurrent()) }, change) : change();
}
export const checked = (check: () => void) => ({ beforeEffect: async () => check(), assertCurrent: () => check() });

/** The plugin that has a part is off, gone or takes no work now: the part is started, told and gone on from by nobody until it is back, and what others brought still is. */
const away = (error: unknown) => error instanceof ActionError
  && (error.code === "assistant.executor_unavailable" || ["forbidden", "not_found", "unavailable"].includes(actionErrorKind(error)))
  ? handoutChanged("The plugin that has it takes no work now") : error;

/** What a conversation may do now: by its scene, or for a part in another plugin by the installation there that has it. */
export async function permissionOf(scene: Pick<DispatchScene, "permission" | "takers">, of: DispatchConversation, accepting?: () => void): Promise<DispatchPermission> {
  if (!of.taken) return scene.permission(of, accepting);
  try {
    const standing = await scene.takers!.standing(of.space, of.taken.plugin_id);
    return { ...standing, assertCurrent: () => { try { standing.assertCurrent(); } catch (error) { throw away(error); } } };
  } catch (error) { throw away(error); }
}

/** What `parent` handed to this conversation, as recorded; undefined for one it never handed anything. */
export const handoutOf = (boards: AgentConversationBoardPort, parent: DispatchConversation | undefined, part: Pick<DispatchConversation, "id">): AgentHandout | undefined =>
  parent?.session_id ? boards.handouts.of(parent.session_id).find(one => one.part_id === part.id) : undefined;

/** The round that handed a part out, or that last called it back. */
export const calledBy = ({ called_by, instruction_run, instruction_session }: AgentHandout): AgentRunRef | undefined =>
  called_by ?? (instruction_run && instruction_session ? { session_id: instruction_session, run_id: instruction_run } : undefined);

/** Whose work a round is, as its start kept it: undefined for the person's own, and for a round that is not there. The conversation is loaded first. */
export const workOfRound = (handouts: Pick<AgentConversationBoardPort["handouts"], "session">, { session_id, run_id }: { readonly session_id: string; readonly run_id?: string }) =>
  run_id === undefined ? undefined : handouts.session(session_id)?.rounds.find(round => round.run_id === run_id)?.pieces_of_work;
/** Whose work the round did that handed `part` out, or last called it back; undefined for the person's own. */
export async function workHanded(boards: AgentConversationBoardPort, parent: DispatchConversation | undefined, part: Pick<DispatchConversation, "id">): Promise<ReturnType<typeof workOfRound>> {
  const handout = handoutOf(boards, parent, part), from = handout && calledBy(handout);
  if (!from) return undefined;
  await boards.handouts.load(from.session_id);
  return workOfRound(boards.handouts, from);
}
/** Whose work a round is that goes on from all of these, each piece once: the person's own may be among them. */
export const workOfRounds = (handouts: Pick<AgentConversationBoardPort["handouts"], "session">, session_id: string, runs: readonly (string | undefined)[]) =>
  piecesOnce(runs.flatMap(run_id => workOfRound(handouts, { session_id, run_id }) ?? []));

type Said = readonly Pick<AgentHandoutSession["rounds"][number], "run_id" | "given" | "goes_on_from">[];
/**
 * The round a part with these rounds is at work for, now or as of its round `upTo`. None once the person went on with it in their own words, until it
 * is called back. What they said while it waited for something leaves it at that.
 */
export function worksFor(rounds: Said = [], handout: AgentHandout, upTo?: string): AgentRunRef | undefined {
  if (upTo === undefined && handout.pending) return calledBy(handout);
  let at = upTo === undefined ? rounds.at(-1) : rounds.find(round => round.run_id === upTo);
  while (upTo === undefined && at?.goes_on_from?.said) { const { rounds: open } = at.goes_on_from; at = rounds.find(round => round.run_id === open.at(-1)); }
  return at?.given?.person ? undefined : calledBy(handout);
}

/** A round that came of another. `said`: in words somebody said there meanwhile, and so is what came of that alone. */
export interface CameRound { readonly run_id: string; readonly said?: true }
/**
 * What came of a round of a conversation, oldest first, now or as of its round `upTo`: itself, each that went on from what one of these left open, and
 * what somebody said there while something was open still, which may have taken that up. Once it went on by itself after all, what was said before that
 * is another matter, as is any other round.
 */
export function cameOf(rounds: readonly Pick<AgentHandoutSession["rounds"][number], "run_id" | "goes_on_from">[], first: string, upTo?: string): readonly CameRound[] {
  const at = rounds.findIndex(round => round.run_id === first), to = upTo === undefined ? rounds.length : rounds.findIndex(round => round.run_id === upTo) + 1;
  if (at < 0 || to <= at) return [];
  let came: CameRound[] = [{ run_id: first }];
  for (const { run_id, goes_on_from: from } of rounds.slice(at + 1, to)) {
    const of = came.filter(one => from?.rounds.includes(one.run_id));
    if (from?.said || of.every(one => one.said)) { if (of.length) came.push({ run_id, said: true }); }
    else came = [...came.filter(one => !one.said), { run_id }];
  }
  return came;
}
/** Whether that round of a conversation (the latest, where none is named) came of its round `first` by itself, not in somebody's words. */
export function cameAlone(rounds: Parameters<typeof cameOf>[0], first: string, run_id = rounds.at(-1)?.run_id): boolean {
  const last = cameOf(rounds, first, run_id).at(-1);
  return last !== undefined && last.run_id === run_id && !last.said;
}

/**
 * Whether a round (the latest, where none is named) goes by the person's words: it opened with them, or goes on from one that did, whose words are then
 * its own on record (`continued_from`). It is read from that round alone. One with no words on record is not theirs, whatever was before it.
 */
export const openedByPerson = (rounds: Said, run_id?: string): boolean =>
  (run_id === undefined ? rounds.at(-1) : rounds.find(round => round.run_id === run_id))?.given?.person === true;

/**
 * Whether a round there (the latest, where none is named) is the person's own business and nothing of the part's: opened in their words, or gone on with
 * from such a one, on that plugin's own page, also while the part waits for something. What they ask of the part from the page above stands on a step put
 * there for it (`placeRound`), so it is the part's.
 * Only what the record says is taken for theirs: a round it does not have, or a board that cannot be told of, is the part's, so that a stop still reaches it.
 */
export function theirOwn({ handouts, stepOf }: Pick<AgentConversationBoardPort, "handouts" | "stepOf">, session: string, run_id = handouts.session(session)?.rounds.at(-1)?.run_id): boolean {
  const at = handouts.session(session), from = at?.handed_from;
  return run_id !== undefined && from?.taken_as !== undefined && typeof handouts.conversationOf(from.board) === "string" && openedByPerson(at!.rounds, run_id) && !personsOwn({ node_id: stepOf(from.board, run_id) ?? "" });
}

/** How a part stands by its own steps, once all of them are over. */
export function endedAs(steps: readonly AgentBoardCell[]): "completed" | "failed" | "stopped" | undefined {
  const last = openSteps(steps).length ? undefined : lastEnded(steps);
  return last && (last.state === "succeeded" ? "completed" : last.state === "failed" ? "failed" : "stopped");
}

/**
 * How a part stands, where its steps say more than its conversation does (`stands`): once all are over, the last of them says whether it was stopped, or
 * did not get done because it was cut off, however well its last round ended.
 */
export function standsAs(stands: string, handout: Pick<AgentHandout, "unstarted">, steps: readonly AgentBoardCell[]): string {
  if (openSteps(steps).length || stands === "needs-check") return stands;
  const unstarted = unstartedOf(handout, steps), last = unstarted ? unstarted.before : lastEnded(steps);
  return last?.state === "failed" ? "failed" : last?.state === "cancelled" ? "stopped" : stands;
}

/**
 * Whether a round about to start in a conversation another plugin took is one for the part: what it was handed, a call-back, or what goes on
 * from those. It is the person's only as it opens with their own words (`original`), or goes on from a round that did (`from`): one that says neither is
 * the part's, never what the last one was. So is everything theirs once the conversation that handed it out is deleted.
 */
export function roundOfPart(handouts: AgentConversationBoardPort["handouts"], session: string, opens: RoundOpens): boolean {
  const from = handouts.session(session)?.handed_from;
  return Boolean(from?.taken_as) && handouts.conversationOf(from!.board) !== null && !byPerson(handouts, session, opens);
}

/** What a round about to start opens with: the words it is given, or the round it goes on from. */
interface RoundOpens { readonly original?: Pick<AgentOriginalInputDraft, "written_by">; readonly from?: string }

/** Whether a round about to start opens in the person's own words, or goes on from one that did. One that says neither is not theirs. */
export const byPerson = (handouts: Pick<AgentConversationBoardPort["handouts"], "session">, session: string, { original, from }: RoundOpens): boolean =>
  original ? original.written_by === "person" : from !== undefined && openedByPerson(handouts.session(session)?.rounds ?? [], from);

/** The latest round of a conversation that somebody started, not one it went on with by itself. */
export const lastBegun = (handouts: Pick<AgentConversationBoardPort["handouts"], "session">, session: string): string | null =>
  handouts.session(session)?.rounds.filter(round => !round.by_itself).at(-1)?.run_id ?? null;

/** What was said of a conversation's next round, while nobody has started one since. */
export const nextOf = (handouts: Pick<AgentConversationBoardPort["handouts"], "session">, session: string): AgentSessionNext | undefined => {
  const next = handouts.session(session)?.next;
  return next?.after === lastBegun(handouts, session) ? next : undefined;
};
