import type { ExactRef, Runtime } from "@prologue/sdk";
import type { AgentRunRef, AgentStepContinuationReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "../errors.js";
import { hostStarting } from "./prologue-collaboration.js";
import { addedByPerson, isJobStep, isWorkPart, isWorkRoot } from "./prologue-board-nodes.js";
import { endStep, handedOutUnder } from "./prologue-work-graphs.js";
import type { WaitCancellation } from "./prologue-wait-views.js";
import { personsOwn, unsent } from "../dispatch/parts.js";
import { planOfCell, sameSessionOwner, type SessionIndex, type SessionIndexStore } from "./prologue-session-index.js";
import { askPerson } from "./prologue-person-asks.js";
import type { AgentReviewQueue } from "../reviews.js";
import { DELEGATION_TOOLS, TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import type { RoundState } from "./prologue-node-kit.js";
import {
  type Board,
  type BoardOwner,
  type BoardPermission,
  type BoardRegistryContext,
  codeOf,
  CONVERSATION,
  conversationBoardKey,
  type ConversationScopeStore,
  createBoardRegistryContext,
  createProjectBoardProjection,
  ENDED_CELL,
  type Node,
  PROJECT,
  projectBoardKey,
  workPaths,
} from "./prologue-conversation-board-project.js";

export { ENDED_CELL, workPaths, type BoardPermission };

/** A step this session holds that a round of it can take up. */
const standing = (session: string, { state, assignee }: Node) => ["ready", "running", "waiting"].includes(state) && assignee?.kind === "session" && assignee.id === session;

/** What a round about to start says of itself: the wait it was started for, and that it opens in the person's own words. */
interface RoundOpens { readonly wait?: string | undefined; readonly theirs?: boolean }

const stepsOf = (board: Board) => board.nodes.map(node => ({ ref: board.ref, node }));

/** The boards of other conversations this one holds steps on: a part handed to it, its call-backs, and what the person asked of it from there. */
const elsewhereBoards = (ctx: BoardRegistryContext, saved: SessionIndex, own: ExactRef<"task-board">) =>
  ctx.runtime.boards.assignedTo(saved.ref).filter(held => held.ref.id !== own.id && ctx.owners.get(held.ref.id)?.kind === "conversation");

/**
 * The steps of others' boards a round of this conversation may stand on, latest last. One that opens in the person's own words in a conversation another
 * plugin took is their business there (`roundOfPart`): it takes no step of the part's that waits for its turn, only one they had added for it from above
 * (`placeRound`), or goes on from what the part waits for.
 */
const handedStepsFor = (ctx: BoardRegistryContext, saved: SessionIndex, own: ExactRef<"task-board">, { theirs }: RoundOpens) =>
  elsewhereBoards(ctx, saved, own).flatMap(held => stepsOf(ctx.runtime.boards.get(held.ref)))
    .filter(({ node }) => !theirs || !saved.handed_from?.taken_as || node.attempts.length > 0 || personsOwn({ node_id: node.id }));

/** What a step goes on from now, by a round of this session: over, or claimed by the runtime to ask the Host to start it while that ask lasts. `wait`: that one alone. */
const goesOnContinuation = (runtime: Runtime, session: string, { continuation }: Node, wait: string | undefined) => {
  const asked = continuation?.state === "claimed" && continuation.claim?.mode === "start" && hostStarting(runtime, continuation.requestKey);
  return (continuation?.state === "eligible" || asked) && continuation!.target.session.id === session && (wait === undefined || continuation!.wait.ref.id === wait) ? continuation : undefined;
};

const continuationUsed = (runtime: Runtime, { state, requestKey }: NonNullable<Node["continuation"]>) =>
  state === "eligible" && runtime.findAgentStart(requestKey).then(found => found !== undefined, () => true);

/**
 * What was handed to this conversation and is not done ends, as the person `actor_id` did (or, without one, the conversation that handed it out): the
 * one there waits for it no more. Its input, where it waited for its turn, is nobody's to send. `on`: that step alone. `before`: told right before the first
 * ends, if any does. Answers how many ended.
 */
async function endConversationParts(
  ctx: BoardRegistryContext,
  session: string,
  actor_id: string | undefined,
  note: string,
  on?: WaitCancellation,
  before?: () => Promise<void>,
): Promise<number> {
  const saved = await ctx.indexOf(session), own = await ctx.conversation(saved);
  on?.check();
  // One the app was killed over is held by whoever handed it out since: whose it is its last round says, and its board this conversation's record.
  const from = saved.handed_from?.board;
  const boards = new Set([...elsewhereBoards(ctx, saved, own).map(({ ref }) => ref.id), ...(from && ctx.owners.get(from)?.kind === "conversation" ? [from] : [])]);
  const mine = (node: Node) => isWorkPart({ ...node, assignee: node.attempts.at(-1)?.session ?? node.assignee }, session);
  const open = [...boards].flatMap(board => ctx.runtime.boards.get({ kind: "task-board", id: board, revision: 1 }).nodes
    .filter(node => mine(node) && !ENDED_CELL.includes(node.state) && (!on || on.board === board && on.node === node.id))
    .map(({ id: node }) => ({ board, node })));
  if (open.length) await before?.();
  for (const { board, node } of open) {
    await endStep(ctx.runtime, { taskboard_id: board, node_id: node, note, ...(actor_id ? { actor_id } : {}) }, undefined, on);
    const giver = ctx.conversationOf(board);
    if (giver) await ctx.index.handouts.load(giver);
    const sent = giver ? ctx.index.handouts.of(giver).find(one => one.pending?.node_id === node) : undefined;
    if (giver && sent) await ctx.index.handouts.write(giver, sent.part_id, now => now?.pending?.node_id === node
      && (!on || now.pending.generation === on.generation && now.pending.parent_session === giver) ? unsent(now) : now);
  }
  return open.length;
}

async function findConversationBinding(ctx: BoardRegistryContext, session: string, opens: RoundOpens): Promise<{ board: string; node?: string; requestKey?: string }> {
  const saved = await ctx.indexOf(session), ref = await ctx.conversation(saved), handed = handedStepsFor(ctx, saved, ref, opens);
  for (const { ref: board, node } of [...stepsOf(ctx.runtime.boards.get(ref)), ...handed]) {
    const continuation = goesOnContinuation(ctx.runtime, session, node, opens.wait);
    if (!continuation) continue;
    // A key a refused start already used starts nothing else under it (the SDK takes the same key only for the same
    // start): that continuation is set aside — handed to its own holder, which cancels it — and the round goes on
    // without it; what the wait brought is already in the session.
    if (await continuationUsed(ctx.runtime, continuation)) {
      await ctx.runtime.boards.handOver({ ref: board, nodeId: node.id, from: node.assignee, to: node.assignee, scope: { node: node.id, generation: node.generation },
        note: tryUiText("workbench.agent-host.board.continuation-skipped") ?? "The follow-up turn could not start; continuing without it", atMs: Date.now() }).catch(() => undefined);
      continue;
    }
    return { board: board.id, node: node.id, requestKey: continuation.requestKey };
  }
  const at = handed.filter(({ node }) => standing(session, node)).at(-1);
  return at ? { board: at.ref.id, node: at.node.id } : { board: ref.id };
}

async function readConversationBoardFor(ctx: BoardRegistryContext, session: string, opens: RoundOpens): Promise<string> {
  const saved = await ctx.indexOf(session), ref = await ctx.conversation(saved), handed = handedStepsFor(ctx, saved, ref, opens);
  for (const { ref: board, node } of [...stepsOf(ctx.runtime.boards.get(ref)), ...handed]) {
    const continuation = goesOnContinuation(ctx.runtime, session, node, opens.wait);
    if (continuation && !await continuationUsed(ctx.runtime, continuation)) return board.id;
  }
  return handed.filter(({ node }) => standing(session, node)).at(-1)?.ref.id ?? ref.id;
}

async function endConversationBoard(
  ctx: BoardRegistryContext,
  syncProject: (projectId: string, session: string) => Promise<void>,
  closing: Set<string>,
  session: string,
  stopRound: () => Promise<void>,
): Promise<{ cancelled: Array<{ cell: string; title: string }> }> {
  closing.add(session);
  try {
    await stopRound();
    const saved = await ctx.indexOf(session), ref = await ctx.conversation(saved);
    await endConversationParts(ctx, session, saved.owner.actor_id, tryUiText("workbench.agent-host.board.closed-cancelled") ?? "This conversation ended and unfinished work was cancelled");
    let open: Node[] = [];
    for (let tries = 0; ; tries++) {
      const before = ctx.runtime.boards.get(ref);
      open = before.nodes.filter(node => !ENDED_CELL.includes(node.state));
      if (!open.length) break;
      try {
        await ctx.runtime.boards.cancelBoard({ ref, expectedVersion: before.version });
        break;
      } catch (error) {
        if (codeOf(error) !== "TASKBOARD_CONFLICT" || tries >= 2) throw error;
      }
    }
    await syncProject(saved.owner.project_id, session);
    return { cancelled: open.map(node => ({ cell: node.id, title: node.title })) };
  } finally { closing.delete(session); }
}

/** One conversation, in either direction. A successor is saved first. A retry can still be about to
 * publish the predecessor's forward link, but an existing one must agree. */
export async function* conversationSegments(index: Pick<SessionIndexStore, "read">, first: SessionIndex, direction: "continues" | "continued_by") {
  const seen = new Set<string>(), root = first.conversation ?? first.ref.id;
  const invalid = () => agentErrors.history_invalid("Invalid conversation session chain", { key: "workbench.prologue.error.history-damaged" });
  for (let saved = first; ; ) {
    seen.add(saved.ref.id);
    yield saved;
    const id = saved[direction];
    if (id === undefined) {
      if (direction === "continues" && saved.ref.id !== root) throw invalid();
      return;
    }
    if (!id || seen.has(id)) throw invalid();
    const next = await index.read(id);
    if (!next || (next.conversation ?? next.ref.id) !== root || !sameSessionOwner(first.owner, next.owner)) throw invalid();
    if (direction === "continued_by" ? next.continues !== saved.ref.id : next.continued_by !== undefined && next.continued_by !== saved.ref.id) throw invalid();
    saved = next;
  }
}

async function resyncConversationBoards(
  ctx: BoardRegistryContext,
  syncProject: (projectId: string, session: string) => Promise<void>,
): Promise<Array<{ board: string; error: string }>> {
  const resyncFailures: Array<{ board: string; error: string }> = [];
  for (const ref of ctx.runtime.boards.refs()) {
    const key = ctx.runtime.boards.get(ref).key;
    if (key.startsWith(PROJECT)) {
      ctx.owners.set(ref.id, { kind: "project", project: key.slice(PROJECT.length) });
      continue;
    }
    if (!key.startsWith(CONVERSATION)) continue;
    try {
      const first = await ctx.index.read(key.slice(CONVERSATION.length));
      if (!first) continue;
      if (first.continues !== undefined || (first.conversation ?? first.ref.id) !== first.ref.id)
        throw agentErrors.history_invalid("Board key does not name the first session", { key: "workbench.prologue.error.history-damaged" });
      let saved = first;
      for await (const segment of conversationSegments(ctx.index, first, "continued_by")) saved = segment;
      ctx.owners.set(ref.id, { kind: "conversation", session: saved.ref.id, project: saved.owner.project_id });
      ctx.opening.set(key, Promise.resolve(ref));
      await syncProject(saved.owner.project_id, saved.ref.id);
    }
    catch (error) {
      const code = codeOf(error);
      resyncFailures.push({ board: ref.id, error: typeof code === "string" ? code : "Board resync failed" });
    }
  }
  return resyncFailures;
}

/**
 * Conversation boards and project boards (the user's 12-01 plan): a conversation's AI keeps its own work on its own
 * board; the project's board carries one cell per conversation that has unfinished work there, kept by the Host.
 */
export function createConversationBoards(runtime: Runtime, index: SessionIndexStore, store: ConversationScopeStore,
  /** Whether a conversation has a main round running now. */
  live: (session: string) => boolean) {
  const ctx = createBoardRegistryContext(runtime, index, store);
  /** Conversations being ended: what they had in hand is dropped, not done, whoever syncs their project cell meanwhile. */
  const closing = new Set<string>();
  /** The queued round a conversation's start took out of the queue, by its wait, until a round of it is accepted. */
  const taken = new Map<string, string>();
  const project = createProjectBoardProjection(ctx, live, closing, taken);
  const open = async (session: string) => ctx.conversation(await ctx.indexOf(session));

  return {
    endParts: (session: string, actor_id: string | undefined, note: string, on?: WaitCancellation, before?: () => Promise<void>) =>
      endConversationParts(ctx, session, actor_id, note, on, before),
    owner: (board: string): BoardOwner | undefined => ctx.owners.get(board),
    /** The conversation a board is of: null once that was deleted. */
    conversationOf: ctx.conversationOf,
    /** The board a conversation has, once one was opened for it. */
    boardOf: (session: string): string | undefined => { for (const [board, owner] of ctx.owners) if (owner.kind === "conversation" && owner.session === session) return board; return undefined; },
    /** The conversation's board; the same key reopens it, and after a reset its first use makes it again. */
    open,
    /** The project's board. */
    projectBoard: ctx.projectBoard,
    /**
     * Where a round of this conversation stands: on a cell whose wait is over (its continuation, or one the runtime claimed
     * to ask the Host to start it while that ask lasts), under its request key; else on a cell it holds on another
     * conversation's board (a part of a work handed to it), whose round ends with it; else on its own board alone.
     */
    bindingFor: (session: string, opens: RoundOpens = {}) => findConversationBinding(ctx, session, opens),
    async read(session: string): Promise<Board> { return runtime.boards.get(await open(session)); },
    /** The conversation goes on in `to`: from now its board, what its rounds cover and who queued behind it are that session's. */
    async moved(from: string, to: string): Promise<void> {
      const saved = await ctx.indexOf(to), ref = await ctx.conversation(saved), projectId = saved.owner.project_id;
      ctx.owners.set(ref.id, { kind: "conversation", session: to, project: projectId });
      await ctx.serial(projectId, async () => {
        const held = await ctx.scopesOf(projectId), scope = held[from];
        if (!scope) return;
        held[to] = scope;
        delete held[from];
        for (const other of Object.values(held)) if (other.queue?.after === from) other.queue.after = to;
        await ctx.persist(projectId, held);
      });
    },
    /** This conversation's board and its project's board, by id (opaque), for the round's dynamic context. */
    async ids(session: string): Promise<{ conversation: string; project: string }> {
      const saved = await ctx.indexOf(session);
      return { conversation: (await ctx.conversation(saved)).id, project: (await ctx.projectBoard(saved.owner.project_id)).id };
    },
    /** Read-only board id this round stands on (its parent work's board when delegated, else its own conversation board). */
    boardFor: (session: string, opens: RoundOpens = {}) => readConversationBoardFor(ctx, session, opens),
    /** A conversation ends (its last tab closed, archived or deleted): stops its running round, cancels unfinished cells and project cell. */
    end: (session: string, stopRound: () => Promise<void>) => endConversationBoard(ctx, project.sync, closing, session, stopRound),
    /** A conversation is deleted, after its `end` cancelled its project cell: its board goes. */
    async remove(session: string): Promise<void> {
      const saved = await ctx.indexOf(session), ref = await ctx.conversation(saved);
      await runtime.boards.remove(ref);
      ctx.owners.delete(ref.id);
      ctx.opening.delete(conversationBoardKey(saved.conversation ?? session));
      await ctx.serial(saved.owner.project_id, async () => {
        const held = await ctx.scopesOf(saved.owner.project_id);
        if (held[session]) {
          delete held[session];
          await ctx.persist(saved.owner.project_id, held);
        }
      });
    },
    /** A project is deleted: its board goes. Each conversation's board went with its own `remove`. */
    async removeProject(projectId: string): Promise<void> {
      const ref = await ctx.projectBoard(projectId);
      await runtime.boards.remove(ref);
      ctx.owners.delete(ref.id);
      ctx.opening.delete(projectBoardKey(projectId));
      await ctx.serial(projectId, async () => {
        ctx.scopes.set(projectId, {});
        await ctx.persist(projectId, {});
      });
    },
    resync: () => resyncConversationBoards(ctx, project.sync),
    project,
    /**
     * Keeps each project cell in step with its conversation's board: every change to a conversation board syncs that
     * conversation's cell (the project board's own changes are the App's and need no echo). Failures are reported, not thrown.
     */
    follow(onError: (board: string, error: unknown) => void): () => void {
      return runtime.boards.subscribe(event => {
        const owner = ctx.owners.get(event.board);
        if (owner?.kind === "conversation") void project.sync(owner.project, owner.session).catch(error => onError(event.board, error));
      });
    },
    /** A board changed: whose it was, for a scoped refresh (one conversation, or one project), never a broadcast. */
    watch(listener: (target: { kind: "conversation" | "project"; id: string }) => void): () => void {
      return runtime.boards.subscribe(event => {
        const owner = ctx.owners.get(event.board);
        if (owner) listener(owner.kind === "conversation" ? { kind: "conversation", id: owner.session } : { kind: "project", id: owner.project });
      });
    },
    /**
     * The runtime's board rule (`createRuntime({ boardAccess })`). It decides nothing itself: it finds whose the calling
     * conversation and the board are, then asks the Host's permission check. Unknown either way, or the project board
     * written by a model, is refused; the project board is written by the App alone.
     */
    access(permission: BoardPermission) {
      return (who: { session: ExactRef<"session"> }, board: string, action: "read" | "write"): boolean => {
        const caller = index.peek(who.session.id), owner = ctx.owners.get(board);
        if (!caller || !owner || owner.kind === "project" && action === "write") return false;
        return permission({ caller: caller.owner, target: { kind: owner.kind, project: owner.project }, action });
      };
    },
  };
}

export type ConversationBoards = ReturnType<typeof createConversationBoards>;

/**
 * How a round begins a step of its board: it takes one up itself, hands a new or ready one to a sub-task or to a work of its own, has such a
 * work do more, or, standing on a step already (a work's own, a part's), reports one under it running.
 */
const TAKE_UP_STEP = "board-open", REPORT_STEP = "board-report", BEGINS_STEP = [TAKE_UP_STEP, "dispatch-subagent", DELEGATION_TOOLS.start, DELEGATION_TOOLS.follow, REPORT_STEP];

/** When the person last started a round here: steps finished after that were not followed by their word. A round that went on by itself is not one. */
const personSpoke = (index: SessionIndex) => Date.parse([...index.attempts].reverse().find(attempt => attempt.run_id && !attempt.by_itself)?.started_at ?? "") || 0;

/** This conversation's own session and the sub-tasks it handed steps to: a step any of them finished was this conversation's. */
const ownSessions = (index: SessionIndex) => new Set([index.ref.id,
  ...index.attempts.flatMap(attempt => [...(attempt.child_openings ?? []).map(opening => opening.session.id), ...Object.keys(attempt.subagent_nodes ?? {})])]);

/** What a helper that is called back was handed, as its step says. */
const helperStep = (runtime: Runtime, id: string) => {
  const at = runtime.subagents.list().find(child => child.ref.id === id)?.authority;
  return at && runtime.boards.get(at.board).nodes.find(node => node.id === at.node)?.title;
};

/**
 * The step this call would begin and the one finished before it, or undefined when it begins none or nothing was finished since the person
 * spoke. A dispatch names a step only when it hands over a ready one; otherwise its instruction says what the new step is. A work handed out
 * gets its step once it starts, so until then it goes by its title; one asked for more goes by its own (`workTitle`).
 */
async function nextStep(runtime: Runtime, boards: ConversationBoards, index: SessionIndex, run: string, tool: string | undefined,
  input: { node?: string; id?: string; title?: string; state?: string; idempotencyKey?: string; instruction?: string; work_id?: string; text?: unknown; pending_id?: string; facts?: unknown },
  workTitle: (workId: string) => Promise<string | undefined>): Promise<AgentStepContinuationReviewDocument | undefined> {
  // An answer to what a work asked begins nothing, nor do the person's words passed on to one at work: that step is under way.
  if (tool === REPORT_STEP && input.state !== "running" || input.pending_id !== undefined || input.facts !== undefined || tool === DELEGATION_TOOLS.follow && input.text === undefined) return undefined;
  // A part's round stands on the board of the work that handed it out, and its steps are there.
  const at = runtime.boards.attemptOf({ kind: "run", id: run, revision: 1 }), { nodes } = at ? runtime.boards.get(at.board) : await boards.read(index.ref.id);
  const held = nodes.find(node => node.id === at?.node && !ENDED_CELL.includes(node.state)), cell_id = input.node ?? input.id ?? input.idempotencyKey ?? input.work_id ?? input.title, step = nodes.find(node => node.id === cell_id);
  // The board refuses a second step to a round that holds one, and a report to a round that holds none: nobody is asked about those.
  if (tool === TAKE_UP_STEP ? held : tool === REPORT_STEP && (!held || !step || step.state === "running" || ENDED_CELL.includes(step.state))) return undefined;
  const since = personSpoke(index), own = ownSessions(index), work = held && isWorkRoot(held, index.ref.id);
  const [finished] = nodes.filter(node => ENDED_CELL.includes(node.state) && (node.endedAtMs ?? 0) > since && node.assignee?.kind === "session"
    && (own.has(node.assignee.id) || work && isWorkPart(node, node.assignee.id))).sort((a, b) => b.endedAtMs! - a.endedAtMs!);
  if (!finished) return undefined;
  const title = input.work_id ? await workTitle(input.work_id) : input.title ?? step?.title ?? input.instruction;
  return cell_id && title ? { kind: "step-continuation", finished: { cell_id: finished.id, title: finished.title }, next: { cell_id, title } } : undefined;
}

/**
 * A conversation set to ask before each next step (`step_pause_mode`): once a step is finished, the round stands still at the next one until
 * the person answers in the review queue. A yes lets it continue subsequent steps after that finished step until a newer step finishes;
 * a no, a stopped round or a closed queue does not, and the round takes up none. A yes may also end the asking for this conversation, as when
 * the person switches it off.
 */
export function registerStepPause(deps: { readonly runtime: Runtime; readonly index: Pick<SessionIndexStore, "read" | "update">; readonly conversationBoards: ConversationBoards;
  readonly state: Pick<RoundState, "heldSteps" | "activeRuns" | "personAsks" | "stepLets" | "gatewayRuns">; readonly queue: AgentReviewQueue }): void {
  const { runtime, index, conversationBoards, state } = deps;
  // Per round, the finished step the person said yes after: what the round takes up next under that yes is not asked again.
  const approved = new Map<string, string>();
  // In-flight review per (run, finished step) so concurrent calls share one card.
  const pending = new Map<string, Promise<boolean>>();
  const ask = async (saved: SessionIndex, run: AgentRunRef, document: AgentStepContinuationReviewDocument) => {
    let letBegin: (() => void) | undefined;
    return (await askPerson(deps, saved.owner, run, { about: "step", document, target: document.next.title,
      noMore: () => index.update(run.session_id, held => { delete held.step_pause_mode; }),
      standing: async takeBack => {
        state.stepLets.set(run.session_id, letBegin = () => takeBack(true));
        // Switched off while the question was being put: nobody would take it back.
        if ((await index.read(run.session_id).catch(() => saved))?.step_pause_mode !== "ask_before_next_step") letBegin();
      },
      // Answered: switching the pause off from here on changes nothing about this step.
      over: () => { if (letBegin && state.stepLets.get(run.session_id) === letBegin) state.stepLets.delete(run.session_id); } })).yes;
  };
  runtime.hooks.register({ id: "molis-step-pause", event: "tool-before", toolFilter: BEGINS_STEP, timeoutMs: Infinity, handler: async ({ toolName, origin, input }) => {
    const saved = origin?.session && origin.run ? await index.read(origin.session) : undefined;
    if (!saved || saved.parent_run || saved.step_pause_mode !== "ask_before_next_step") return { kind: "allow" };
    const run = { session_id: saved.ref.id, run_id: origin!.run! }, held = () => ({ kind: "deny" as const, why: toolReply(TOOL_PROMPTS.stepHeld, state.activeRuns.get(run.run_id)?.selectPrompt) });
    const step = await nextStep(runtime, conversationBoards, saved, run.run_id, toolName, input as Parameters<typeof nextStep>[5],
      async id => (await state.gatewayRuns.get(saved.ref.id)?.client.delegate?.status({ work_ids: [id] }))?.[0]?.title ?? helperStep(runtime, id)), after = step?.finished?.cell_id;
    if (!step || !after) return { kind: "allow" };
    if (state.heldSteps.has(run.run_id)) return held();
    if (approved.get(run.run_id) === after) return { kind: "allow" };
    const key = `${run.run_id}\0${after}`;
    let waiting = pending.get(key);
    if (!waiting) {
      waiting = (async () => {
        try {
          const yes = await ask(saved, run, step);
          const current = state.activeRuns.get(run.run_id);
          if (yes && current?.signal && !current.signal.aborted) {
            try { current.assertAuthority(); } catch {
              if (state.activeRuns.has(run.run_id)) state.heldSteps.add(run.run_id);
              return false;
            }
            if (current.signal.aborted) return false;
            const hadApproved = approved.has(run.run_id);
            approved.set(run.run_id, after);
            if (!hadApproved) current.signal.addEventListener("abort", () => approved.delete(run.run_id), { once: true });
            return true;
          }
          if (state.activeRuns.has(run.run_id)) state.heldSteps.add(run.run_id);
          return false;
        } finally {
          if (pending.get(key) === waiting) pending.delete(key);
        }
      })();
      pending.set(key, waiting);
    }
    return (await waiting) ? { kind: "allow" } : held();
  } });
}

/**
 * A plan the person confirmed is theirs: the AI changes neither the order of its steps nor who does them, puts none of them down and adds none among
 * them. What it listed itself it rearranges as the work turns out.
 */
export function registerPlanKept({ runtime, state }: { readonly runtime: Runtime; readonly state: Pick<RoundState, "activeRuns"> }): void {
  const boardNodes = (board: unknown, run: string | undefined): ReadonlyMap<string, Node> => {
    const read = (ref: ExactRef<"task-board">): Node[] => {
      try { return [...runtime.boards.get(ref).nodes]; } catch { return []; }
    };
    const named = typeof board === "string" ? read({ kind: "task-board", id: board, revision: 1 }) : [];
    const nodes = named.length || !run ? named : (() => {
      const at = runtime.boards.attemptOf({ kind: "run", id: run, revision: 1 });
      return at ? read(at.board) : [];
    })();
    return new Map(nodes.map(one => [one.id, one]));
  };
  const isProtected = (id: string, byId: ReadonlyMap<string, Node>): boolean => {
    const existing = byId.get(id);
    return Boolean(planOfCell(id)) || isJobStep({ id }) || addedByPerson(existing ?? ({ id } as Node));
  };
  const hasProtectedAncestor = (start: string, byId: ReadonlyMap<string, Node>): boolean => {
    const seen = new Set<string>();
    for (let id: string | undefined = start; id && !seen.has(id); id = byId.get(id)?.parent) {
      seen.add(id);
      if (isProtected(id, byId)) return true;
    }
    return false;
  };
  runtime.hooks.register({ id: "molis-plan-kept", event: "tool-before", blocking: true, toolFilter: ["board-revise"], handler: ({ input, origin }) => {
    const { board, node, change, parent } = (input ?? {}) as { board?: unknown; node?: unknown; change?: unknown; parent?: unknown };
    const byId = boardNodes(board, origin?.run);
    const blocked = typeof node === "string" && isProtected(node, byId)
      || change === "add" && typeof parent === "string" && hasProtectedAncestor(parent, byId);
    return blocked ? { kind: "deny", why: toolReply(TOOL_PROMPTS.planKept, origin?.run === undefined ? undefined : state.activeRuns.get(origin.run)?.selectPrompt) } : { kind: "allow" };
  } });
}

/**
 * A step the AI reported blocked waits for the person or for something outside, and the board lets nobody take up a blocked step. So when
 * this conversation takes its own up again, because what it waited for is here, the Host makes it ready first. Only a step it was working
 * on when it blocked: one that is blocked because a step before it failed stays the person's, and so do a confirmed plan's. The runtime
 * asks every hook, one that refused before this one included, so the round is looked at once more right before the board is written (C-09).
 */
export function registerStepResume({ runtime, index, conversationBoards, state }: { readonly runtime: Runtime; readonly index: Pick<SessionIndexStore, "read">; readonly conversationBoards: ConversationBoards;
  readonly state: Pick<RoundState, "heldSteps" | "activeRuns"> }): void {
  runtime.hooks.register({ id: "molis-step-resume", event: "tool-before", toolFilter: [TAKE_UP_STEP], handler: async ({ origin, input }) => {
    const { node: id } = input as { node?: unknown }, run = origin?.run;
    const saved = typeof id === "string" && !planOfCell(id) && origin?.session && run ? await index.read(origin.session) : undefined;
    if (!run || !saved || saved.parent_run) return { kind: "allow" };
    const { ref, nodes } = await conversationBoards.read(saved.ref.id), step = nodes.find(node => node.id === id);
    // The step this round holds comes first: until it has ended, the board refuses another one anyway.
    if (nodes.some(node => !ENDED_CELL.includes(node.state) && node.attempts.some(attempt => attempt.run?.id === run && attempt.generation === node.generation))) return { kind: "allow" };
    if (step?.state !== "blocked" || step.assignee?.kind !== "session" || step.assignee.id !== saved.ref.id || !step.attempts.some(attempt => attempt.generation === step.generation)) return { kind: "allow" };
    const current = state.activeRuns.get(run);
    try { current?.assertAuthority(); } catch { return { kind: "allow" }; }
    if (current && !current.signal?.aborted && !state.heldSteps.has(run))
      await runtime.boards.transition({ ref, nodeId: step.id, to: "ready", scope: { node: step.id, generation: step.generation } });
    return { kind: "allow" };
  } });
}

/**
 * What a round handed out from the step it holds may fail and be done another way: another helper, or the round itself. The board then lets that step
 * succeed only once the failed one is put down, which an AI whose plan the person confirms has no tool for. So as a round reports the step it holds as
 * done, the Host puts down what was handed out under it and failed, with the round's own note. A failed step of a plan, or one of the person's, still
 * keeps the step above from being done. Looked at once more right before the board is written, as above (C-09).
 */
export function registerHandedOutPutDown({ runtime, state }: { readonly runtime: Runtime; readonly state: Pick<RoundState, "activeRuns"> }): void {
  runtime.hooks.register({ id: "molis-handed-out-put-down", event: "tool-before", toolFilter: [REPORT_STEP], handler: async ({ origin, input }) => {
    const report = input as { board?: unknown; node?: unknown; state?: unknown; note?: unknown }, run = origin?.run, allow = { kind: "allow" as const };
    const at = run && report.state === "succeeded" && typeof report.note === "string" ? runtime.boards.attemptOf({ kind: "run", id: run, revision: 1 }) : undefined;
    if (!run || !at || report.node !== at.node || report.board !== at.board.id) return allow;
    const { nodes } = runtime.boards.get(at.board), held = nodes.find(node => node.id === at.node), under = nodes.filter(node => node.parent === at.node);
    if (held?.state !== "running" || held.generation !== at.generation || held.assignee?.kind !== "session" || under.some(node => !ENDED_CELL.includes(node.state))) return allow;
    for (const node of handedOutUnder(runtime, at.board.id, held)) {
      const current = state.activeRuns.get(run);
      try { current?.assertAuthority(); } catch { return allow; }
      if (!current || current.signal?.aborted) return allow;
      await runtime.boards.abandon({ ref: at.board, expectedVersion: runtime.boards.get(at.board).version, nodeId: node.id, note: report.note as string, atMs: Date.now(),
        session: held.assignee, scope: { node: held.id, generation: held.generation } });
    }
    return allow;
  } });
}
