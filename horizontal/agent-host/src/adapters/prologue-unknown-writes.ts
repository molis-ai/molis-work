import { createPrologueError, type Effect, type ExactRef, type Runtime } from "@prologue/sdk";
import type { NodeHost } from "@prologue/sdk/node";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentConversationBoardPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentReviewRecoveryView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { calledBy, openedByPerson, openSteps, partSteps, theirOwn } from "../dispatch/parts.js";
import { agentErrors } from "../errors.js";
import { DELEGATION_TOOLS } from "../gateway-prompts.js";
import type { AgentReviewQueue } from "../reviews.js";
import { inspectReviewEffect } from "./prologue-checkpoints.js";
import { handedTo, type HandedTo } from "./prologue-work-lifetimes.js";
import type { RoundState, SettledStep } from "./prologue-node-kit.js";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";

/** What the person said of a write nobody knew the outcome of. Kept with the conversation the write held back, so its next round can be told. */
export interface SettledWrite {
  readonly happened: boolean;
  readonly actor_id: string;
  readonly at: string;
  readonly reason?: string;
}

/** The session at the head of a session's tree, and the round there that `run` comes of. */
async function topOf(index: Pick<SessionIndexStore, "peek" | "read">, session: string, run?: string): Promise<{ readonly session: string; readonly run: string | undefined }> {
  const seen = new Set<string>();
  for (let above; !seen.has(session) && (above = (await index.read(session) ?? index.peek(session))?.parent_run); { session_id: session, run_id: run } = above) seen.add(session);
  return { session, run };
}

/** The conversation at the head of a session's tree: what the runtime holds back while a write of any session in it is unknown. */
export const headOf = async (index: Pick<SessionIndexStore, "peek" | "read">, session: string): Promise<string> => (await topOf(index, session)).session;

/** What a person can still be asked about: a write that left, whose answer never came. A read needs no one. */
export const isUnknownWrite = (effect: Effect): boolean => effect.state === "reconcile-required" && effect.proposal.kind !== "read";

type SettledBy = Pick<Runtime, "effects" | "subagents">;

/** The calls that hand work out, call it back or take it back: they write nowhere but on the board. */
const ON_BOARD: readonly string[] = [DELEGATION_TOOLS.start, DELEGATION_TOOLS.follow, DELEGATION_TOOLS.stop];

/**
 * Whether what a call handed out, called back or took back came of it: the board says. Left there with nobody at it and nothing to begin it with, it did
 * not. Which step a call made is told by the call alone, never by its words: a round may hand out the same twice. Unknown where that, or the board, does not say.
 */
async function onBoard(runtime: SettledBy, { handouts, read }: Pick<AgentConversationBoardPort, "handouts" | "read">, { origin, subject }: Effect["proposal"]): Promise<boolean | undefined> {
  if (!origin?.session || !origin.toolCall || subject.what !== "tool" || typeof subject.input !== "string") return undefined;
  const named = (input: string) => JSON.parse(input) as { work_id?: string; pending_id?: string; subagent?: object }, { work_id, pending_id, subagent } = named(subject.input);
  // An id the round used for two calls names neither of them, nor does a question it answered twice.
  const { effects } = await runtime.effects.readRecovery({ session: origin.session });
  const same = effects.filter(({ proposal: { origin: by, subject: call } }) => by?.run === origin.run && (by?.toolCall === origin.toolCall
    || pending_id && call.what === "tool" && call.name === subject.name && typeof call.input === "string" && named(call.input).pending_id === pending_id));
  if (same.length !== 1) return undefined;
  // An answer to what it asks is the runtime's own to tell, and whose it was.
  if (pending_id) { const asked = runtime.effects.pendings.get({ kind: "pending", id: pending_id, revision: 1 }); return asked && asked.state === "settled" && asked.answeredBy?.session === origin.session && asked.answeredBy.run === origin.run; }
  // Of a helper that is there, or was sent on, nothing says by which call, or that it was not the person.
  if (subagent) return runtime.subagents.list().some(child => child.parentSession.id === origin.session && child.parentRun.id === origin.run) ? undefined : false;
  const helper = work_id && runtime.subagents.list().find(child => child.ref.id === work_id);
  if (helper) return subject.name === DELEGATION_TOOLS.follow && (helper.attempts?.length ?? 1) > 1 ? undefined : false;
  await handouts.load(origin.session);
  const board = handouts.session(origin.session)?.board, nodes = board ? await read(board) : [];
  if (subject.name === DELEGATION_TOOLS.stop) return handouts.of(origin.session).some(one => one.part_id === work_id && !openSteps(partSteps(nodes, one.node_id)).length);
  return handouts.of(origin.session).some(({ calls, pending }) => calls?.some(({ call_id, run_id, node_id }) => call_id === origin.toolCall && (run_id ?? origin.run) === origin.run
    && (pending?.node_id === node_id || nodes.some(step => step.node_id === node_id && step.attempted))));
}

/**
 * A call that hands work out, calls it back or takes it back, cut off before its answer: as the Host went down, or as its round was stopped and it did not
 * answer in time. It writes nowhere but here, so nobody is asked and nothing waits for an answer: the board says what became of it. `run`: of that round alone.
 */
export async function settleOnBoard({ runtime, state: { settledRuns } }: { readonly runtime: SettledBy; readonly state: Pick<RoundState, "settledRuns"> }, boards: Pick<AgentConversationBoardPort, "handouts" | "read">, run?: string): Promise<void> {
  for (const { ref, proposal, state } of runtime.effects.openEffects()) {
    if (state !== "reconcile-required" || run && proposal.origin?.run !== run || proposal.subject.what !== "tool" || !ON_BOARD.includes(proposal.subject.name)) continue;
    try {
      const done = await onBoard(runtime, boards, proposal);
      if (done === undefined) continue;
      // The runtime takes no word for what happened but in this form; its reason says whose word it is.
      await settledRuns.answered(ref.id, () => runtime.effects.reconcile(ref, { kind: done ? "person-confirmed-happened" : "known-not-happened", why: `The task board of this Host: ${done ? "it has what the call brought about" : "nothing of it was begun"}` }));
      const { run: of, toolCall } = proposal.origin ?? {};
      if (of) settledRuns.add(of, toolCall ? { call_id: toolCall, settled: { outcome: done ? "completed" : "failed", at: new Date().toISOString(), by: "board" } } : undefined);
    } catch { /* One that cannot be settled stays unknown, and keeps no other. */ }
  }
}

/** A timeout can leave only the call. A person's answer can also be recorded on the board, where it is the same fact. */
export async function confirmedSteps(events: readonly { readonly type: string; readonly name?: string; readonly call?: { readonly name: string } }[],
  said: readonly SettledStep[], board: () => Promise<readonly SettledStep[]>): Promise<SettledStep[]> {
  const called = events.some(event => ON_BOARD.includes((event.type === "tool-call" ? event.call?.name : event.name) ?? ""));
  const known = new Map<string, SettledStep | null>();
  for (const step of [...said, ...called ? await board() : []]) {
    const prior = known.get(step.call_id);
    if (prior === undefined) known.set(step.call_id, step);
    else if (prior?.settled.outcome !== step.settled.outcome) known.set(step.call_id, null);
  }
  return [...known.values()].filter(step => step !== null);
}

/**
 * What the execution record has of such calls of a session, by run: read back with its rounds after a restart, where a step that ended with nobody knowing is
 * one the board has settled since. The record keeps no time of that, so each is as old as its call. What waits for the person's word is not among them (`saidOfRuns`).
 */
export async function settledOnBoard(runtime: Pick<Runtime, "effects">, session: string): Promise<ReadonlyMap<string, readonly SettledStep[]>> {
  const runs = new Map<string, SettledStep[]>();
  for (const { state, preparedAtMs, proposal: { origin, subject } } of (await runtime.effects.readRecovery({ session })).effects) {
    if (!origin?.run || !origin.toolCall || subject.what !== "tool" || !ON_BOARD.includes(subject.name) || state !== "completed" && state !== "failed") continue;
    runs.set(origin.run, [...runs.get(origin.run) ?? [], { call_id: origin.toolCall, settled: { outcome: state, at: new Date(preparedAtMs).toISOString(), by: "board" } }]);
  }
  return runs;
}

/** Whether a conversation's tree writes nothing now because of such a write; answered at once while there is none at all. A session whose record cannot be read speaks for itself alone. */
export function heldByWrite(runtime: Pick<Runtime, "effects">, index: Pick<SessionIndexStore, "peek" | "read">, conversation: string): false | Promise<boolean> {
  const sessions = new Set(runtime.effects.openEffects().flatMap(effect => isUnknownWrite(effect) && effect.proposal.origin?.session || []));
  return sessions.size > 0 && Promise.all([...sessions].map(session => headOf(index, session).catch(() => session))).then(heads => heads.includes(conversation));
}

/** Where it is kept who works for whom. */
export interface WorkGroups {
  readonly index: Pick<SessionIndexStore, "peek" | "read">;
  readonly handedOut: Pick<AgentConversationBoardPort, "handouts" | "stepOf">;
}

/**
 * The conversation the person started that a round's work comes of, by the id it began with: up the round's own tree (`tree`: its head), and from there by whoever handed it
 * out, or by the conversation whose AI asked a plugin for it, whatever plugin runs it. What the person has going on for themselves there comes of that one, and a branch they made is
 * their own as well. None: it cannot be told. `through`: each conversation on the way, that of the tree first, by such an id.
 */
async function groupOf({ index, handedOut: { handouts, stepOf } }: WorkGroups, from: string, by: string | undefined): Promise<{ readonly tree?: string; readonly through?: readonly string[]; readonly group?: string }> {
  let { session, run } = await topOf(index, from, by), part: string | undefined;
  const tree = session, through: string[] = [];
  for (const seen = new Set<string>(); !seen.has(session);) {
    seen.add(session);
    const saved = await index.read(session), own = saved?.conversation ?? session;
    through.push(own);
    if (part !== undefined) { const handed = handouts.of(session).find(one => one.part_id === part); run = handed && calledBy(handed)?.run_id; }
    // A round without a record is nobody's own.
    const theirs = theirOwn({ handouts, stepOf }, session, run ?? ""), giver = saved?.handed_from && !theirs ? handouts.conversationOf(saved.handed_from.board) : null;
    if (giver === undefined) break;
    // Null as well once the conversation that handed it out was deleted.
    if (giver !== null) { part = session; session = giver; continue; }
    // One that went on in a fresh session has kept what it answered to, not that it began as a branch.
    const branched = saved?.forked_from ?? (own === session ? undefined : (await index.read(own))?.forked_from), asked = branched || openedByPerson(handouts.session(session)?.rounds ?? [], run ?? "") ? undefined : saved?.branch_of?.[0];
    if (!asked) return { tree, through, group: own };
    part = run = undefined; session = asked;
  }
  return { tree, through };
}

/**
 * Whether a round may write nothing now because nobody knows the outcome of a write of its group: the conversation the person started, all it handed out, and all that was
 * handed out in turn (`groupOf`). The runtime holds the round's own tree by itself and says so, but knows nothing of who handed what to whom, so its record is asked here for
 * the others, what it cannot read included. `to`: the conversations a step or a letter goes to, which the runtime takes for no write in its own tree either; within the group that is nothing new.
 */
export async function heldByGroup(runtime: Pick<Runtime, "effects">, groups: WorkGroups, session: string, run: string | undefined, to?: HandedTo): Promise<boolean> {
  const unknown = [...runtime.effects.openEffects().filter(isUnknownWrite).flatMap(({ proposal: { origin } }) => origin?.session ? [origin] : []), ...runtime.effects.unreadableRecords().filter(({ unknownOutcome }) => unknownOutcome)];
  if (!unknown.length) return false;
  const of = (id: string | undefined, round?: string): ReturnType<typeof groupOf> => id === undefined ? Promise.resolve({}) : groupOf(groups, id, round).catch(() => ({})), mine = await of(session, run);
  if (to && (await Promise.all([...to.sessions, ...to.board === undefined ? [] : [groups.handedOut.handouts.conversationOf(to.board)]].map(async id => id === session || !!id && mine.group !== undefined && (await of(id)).group === mine.group))).every(Boolean)) return false;
  const theirs = await Promise.all(unknown.map(one => of(one.session, one.run)));
  return theirs.some(({ tree, group }) => (to || tree === undefined || tree !== mine.tree) && (group === undefined || mine.group === undefined || group === mine.group));
}

/**
 * The heads of the trees with such a write in them that work for a conversation: it is on the way up from there (`groupOf`), and held for that. What is unknown in its own tree, or
 * in a session it went on from, says so itself.
 */
export async function unsettledBelow(runtime: Pick<Runtime, "effects">, groups: WorkGroups, conversation: string): Promise<readonly string[]> {
  const unknown = runtime.effects.openEffects().filter(isUnknownWrite).flatMap(({ proposal: { origin } }) => origin?.session ? [groupOf(groups, origin.session, origin.run).catch((): Awaited<ReturnType<typeof groupOf>> => ({}))] : []);
  if (!unknown.length) return [];
  const own = (await groups.index.read(conversation))?.conversation ?? conversation;
  return [...new Set((await Promise.all(unknown)).flatMap(({ tree, through }) => tree && through?.slice(1).includes(own) ? [tree] : []))];
}

/** The Host that sends nothing for a round held so (`heldByGroup`): asked last of all, after every approval and wait, of whatever tool it is. What no round does is the person's own act. */
export function holdDispatches(host: NodeHost, currentRuntime: () => Runtime | undefined, held: (session: string, run: string, to?: HandedTo) => Promise<boolean>, why: (run: string) => string): NodeHost {
  return { ...host, async openDispatch(input) {
    const proposal = currentRuntime()?.effects.get({ kind: "effect", id: input.policyReceipt, revision: 1 })?.proposal, { session, run } = proposal?.origin ?? {}, call = proposal?.subject;
    const to = call?.what === "tool" ? handedTo({ toolName: call.name, input: call.input }) : undefined;
    if (proposal && proposal.kind !== "read" && session && run && await held(session, run, to)) throw createPrologueError("EFFECT_PAUSED_FOR_RECONCILE", why(run));
    return host.openDispatch(input);
  } };
}

interface Deps { readonly runtime: Runtime; readonly state: Pick<RoundState, "settledRuns">; readonly index: Pick<SessionIndexStore, "peek" | "read" | "update"> }

/**
 * An agent's write whose outcome nobody knows: the runtime writes nothing more in the conversation's whole tree, and only the person can say
 * which it was (「已经发生／没有发生」). Their one press settles it. Nothing is sent again by either answer: doing it once more is a new
 * proposal, asked about like any other. A receipt that did arrive settles it by itself and leaves nothing to say.
 */
export function bindUnknownWrite({ runtime, state, index }: Deps, queue: AgentReviewQueue, review_id: string, ref: ExactRef<"effect">, closed: () => boolean): void {
  let answering = false;
  const look = async (): Promise<{ effect: Effect; unknown: boolean }> => {
    const { effect, dispatch } = await inspectReviewEffect(runtime, ref);
    if (!effect) throw agentErrors.review_unreadable("Cannot read the original operation record", { key: "workbench.agent-review.owner-unreadable" });
    return { effect, unknown: isUnknownWrite(effect) && dispatch.state === "unknown" };
  };
  const view = async (): Promise<AgentReviewRecoveryView> => {
    const { unknown } = await look(), receipt = queue.receipt(review_id)!;
    return { review_id, receipt, observation: null, can_confirm_happened: unknown, can_confirm_not_happened: unknown, can_acknowledge: false,
      message: { owner: "workbench", key: unknown ? "workbench.agent-review.unknown-write" : "workbench.agent-review.recovery-settled" } };
  };
  queue.registerRecoveryHandler(review_id, {
    async inspect() {
      if (closed()) throw agentErrors.runtime_closed("Cannot reconcile during shutdown", { key: "common.error.service-stopping" });
      return view();
    },
    async resolve(input, _observe, control) {
      if (closed()) throw agentErrors.runtime_closed("Cannot reconcile during shutdown", { key: "common.error.service-stopping" });
      if (input.action === "refresh") { control.assertCurrent(); return view(); }
      if (input.action !== "happened" && input.action !== "not-happened") throw agentErrors.recovery_refused("Invalid recovery action", { key: "workbench.agent-review.bad-recovery-action" });
      if (!input.actor_id.trim()) throw new ActionError("actions.input_invalid", "Missing actor for the answer", { text_key: "common.error.invalid" });
      if (answering) throw agentErrors.review_decision_pending("Another answer is being saved", { key: "workbench.agent-review.recovery-still-busy" });
      answering = true;
      try {
        const settled = () => agentErrors.recovery_refused("Operation outcome already settled", { key: "workbench.agent-review.recovery-settled" });
        const { effect, unknown } = await look();
        if (!unknown) throw settled();
        const { session, run, toolCall } = effect.proposal.origin ?? {}, happened = input.action === "happened", reason = input.reason?.trim();
        if (!session) throw settled();
        const said: SettledWrite = { happened, actor_id: input.actor_id, at: new Date().toISOString(), ...(reason ? { reason } : {}) };
        await control.beforeEffect();
        control.assertCurrent();
        // Who said it is kept first; without the settlement below it says nothing, and the next answer takes its place.
        await index.update(await headOf(index, session), saved => { (saved.settled_writes ??= {})[ref.id] = said; });
        control.assertCurrent();
        const why = JSON.stringify({ actor_id: said.actor_id, at: said.at, ...(reason ? { reason } : {}) });
        const now = await state.settledRuns.answered(ref.id, () => runtime.effects.reconcile(ref, happened ? { kind: "person-confirmed-happened", why } : { kind: "known-not-happened", why }));
        if (now.state !== "completed" && now.state !== "failed") throw agentErrors.review_unreadable("The answer was not taken by the execution record", { key: "workbench.agent-review.owner-unreadable" });
        settleSaid(queue, review_id, now, said);
        if (run) state.settledRuns.add(run, toolCall ? { call_id: toolCall, settled: outcomeOf(said) } : undefined);
        return view();
      } finally { answering = false; }
    },
  });
}

const outcomeOf = ({ happened, at }: SettledWrite): SettledStep["settled"] => ({ outcome: happened ? "completed" : "failed", at });

/** What the person said of the writes of a session's runs, by run: read back with them after a restart. */
export async function saidOfRuns(runtime: Pick<Runtime, "effects">, index: Pick<SessionIndexStore, "peek" | "read">, session: string): Promise<ReadonlyMap<string, readonly SettledStep[]>> {
  const runs = new Map<string, SettledStep[]>();
  for (const [id, said] of Object.entries((await index.read(await headOf(index, session)))?.settled_writes ?? {})) {
    const effect = runtime.effects.get({ kind: "effect", id, revision: 1 }), origin = effect?.proposal.origin;
    // Kept before the runtime took it: without its settlement it says nothing.
    if (origin?.session !== session || !origin.run || !origin.toolCall || effect!.state !== outcomeOf(said).outcome) continue;
    runs.set(origin.run, [...runs.get(origin.run) ?? [], { call_id: origin.toolCall, settled: outcomeOf(said) }]);
  }
  return runs;
}

/** What the person said of such writes since the conversation's last round began, for the next one: each write as the model proposed it. */
export function saidSinceLastRound(runtime: Pick<Runtime, "effects">, index: Pick<SessionIndex, "attempts" | "settled_writes">): object[] {
  const last = [...index.attempts].reverse().find(attempt => attempt.run_id)?.started_at ?? "";
  return Object.entries(index.settled_writes ?? {}).filter(([, said]) => said.at > last).flatMap(([id, said]) => {
    const effect = runtime.effects.get({ kind: "effect", id, revision: 1 }), subject = effect?.proposal.subject, { happened, at, reason } = said;
    // Kept before the runtime took it: where its own outcome came first, what they said is not what became of it.
    if (effect && effect.state !== outcomeOf(said).outcome) return [];
    return [{ ...(subject?.what === "tool" ? { tool: subject.name, input: subject.input } : { operation: effect?.proposal.summary ?? id }), happened, said_at: at, ...(reason ? { reason } : {}) }];
  });
}

/** What the person said, on the card: the effect as the execution record has it now, with who said it and when. */
export function settleSaid(queue: AgentReviewQueue, review_id: string, effect: Effect, said: SettledWrite): void {
  const ok = effect.state === "completed";
  queue.settle(review_id, ok ? { ok } : { ok, error: { code: "actions.execution_failed", text_key: "workbench.agent-review.said-not-happened" } });
  if (ok === said.happened) queue.recordReconciliation(review_id, { actor_id: said.actor_id, at: said.at, reason: said.reason ?? "" });
}
