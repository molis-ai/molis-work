import { randomUUID } from "node:crypto";
import type { ExactRef, Runtime } from "@prologue/sdk";
import type { AgentProjectConversation, AgentProjectConversationOverlap, AgentRunRef, AgentStepContinuationReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "../errors.js";
import { hostStarting } from "./prologue-collaboration.js";
import { endStep, handedOutUnder, isWorkPart, isWorkRoot } from "./prologue-work-graphs.js";
import { personsOwn, unsent } from "../dispatch/parts.js";
import { followedOf, followedRef } from "./prologue-followed-cell.js";
import { planOfCell, type SessionIndex, type SessionIndexStore } from "./prologue-session-index.js";
import { askPerson } from "./prologue-person-asks.js";
import type { AgentReviewQueue } from "../reviews.js";
import { DELEGATION_TOOLS, TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import type { RoundState } from "./prologue-node-kit.js";

type Board = ReturnType<Runtime["boards"]["get"]>;

type Node = Board["nodes"][number];

/** One board per conversation, one per project, opened by key: the same key opens the same board, across restarts. The session is the conversation's first. */
const conversationBoardKey = (session: string) => `molis-conversation:${session}`;

const projectBoardKey = (project: string) => `molis-project:${project}`;

const CONVERSATION = "molis-conversation:", PROJECT = "molis-project:";

/** Finished cells a conversation's board keeps for the person to look back on; the project board keeps none. */
const CONVERSATION_KEEP_FINISHED = 64;

export const ENDED_CELL: readonly Node["state"][] = ["succeeded", "failed", "cancelled"];

const NOT_OURS: readonly unknown[] = ["TASKBOARD_CONFLICT", "TASKBOARD_STALE_GENERATION"];

/** A step this session holds that a round of it can take up. */
const standing = (session: string, { state, assignee }: Node) => ["ready", "running", "waiting"].includes(state) && assignee?.kind === "session" && assignee.id === session;

/** What a round about to start says of itself: the wait it was started for, and that it opens in the person's own words. */
interface RoundOpens { readonly wait?: string | undefined; readonly theirs?: boolean }

const codeOf = (error: unknown) => (error as { code?: unknown } | undefined)?.code;

/** What a conversation's latest main round covers: the directory it runs in, the files it named or wrote. */
interface ConversationScope {
  run_id?: string;
  /** The name the latest round gave the conversation (a conversation made under a placeholder is shown by it). */
  title?: string;
  task: string;
  directory: string;
  paths: string[];
  touched: string[];
  /** While its next round waits for another conversation: the cell that waits, whom it waits for, and the wait. */
  queue?: { cell: string; after: string; wait_id?: string };
}

/** Where the scopes live: one record per project, by conversation, beside the Host's other records. */
interface ConversationScopeStore {
  load(project: string): Promise<Record<string, ConversationScope>>;
  save(project: string, scopes: Record<string, ConversationScope>): Promise<void>;
}

const FILE = /(?:^|[\s`'"(（「【：:，,；;@])((?:[\p{L}\p{M}\p{N}_.@-]+\/)*[\p{L}\p{M}\p{N}_@-][\p{L}\p{M}\p{N}_.@-]*\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|json|md|mdx|css|scss|html|vue|svelte|py|rs|go|java|kt|swift|rb|php|c|cc|cpp|h|hpp|yml|yaml|toml|sh|sql|txt|csv))(?=$|[\s`'")）」】：:，,。；;!?！？]|#)/gu;

const FOLDER = /(?:^|[\s`'"(（「【：:，,；;@])((?:[\p{L}\p{M}\p{N}_.@-]+\/)+)(?=$|[\s`'")）」】：:，,。；;])/gu;

/** The files and folders a task or plan names, as relative paths (a folder ends with "/"). */
export function workPaths(text: string): string[] {
  const found = new Set<string>();
  for (const pattern of [FILE, FOLDER]) {
    for (const match of text.matchAll(pattern)) {
      const path = match[1]!.replace(/^\.\//, "");
      if (!path || path.startsWith("/") || path.includes("..") || /^https?:/.test(path)) continue;
      found.add(path);
    }
  }
  return [...found];
}

/** Two paths overlap when they are the same file, or one is a folder holding the other. */
function overlapping(a: readonly string[], b: readonly string[]): string[] {
  const hit = new Set<string>();
  for (const left of a) for (const right of b) {
    if (left === right || left.endsWith("/") && right.startsWith(left)) hit.add(right);
    else if (right.endsWith("/") && left.startsWith(right)) hit.add(left);
  }
  return [...hit];
}

/** Whose a board is, as its key says. Kept for every board this process opened or found again after a restart. */
type BoardOwner = { kind: "conversation"; session: string; project: string } | { kind: "project"; project: string };

/**
 * The one permission question a board rule asks the Host: may the calling conversation read or write a board of this
 * project. The Host answers it with its unified permission check; this module never decides it itself.
 */
interface BoardPermissionRequest {
  readonly caller: SessionIndex["owner"];
  readonly target: { readonly kind: BoardOwner["kind"]; readonly project: string };
  readonly action: "read" | "write";
}

export type BoardPermission = (request: BoardPermissionRequest) => boolean;

/**
 * Conversation boards and project boards (the user's 12-01 plan): a conversation's AI keeps its own work on its own
 * board; the project's board carries one cell per conversation that has unfinished work there, kept by the Host.
 */
export function createConversationBoards(runtime: Runtime, index: SessionIndexStore, store: ConversationScopeStore,
  /** Whether a conversation has a main round running now. */
  live: (session: string) => boolean) {
  const owners = new Map<string, BoardOwner>();
  const conversationOf = (board: string): string | null | undefined => {
    const owner = owners.get(board);
    // A conversation's board goes with it. One that is there and nobody is known to have is not told of.
    return owner ? owner.kind === "conversation" ? owner.session : undefined : runtime.boards.refs().some(ref => ref.id === board) ? undefined : null;
  };
  const scopes = new Map<string, Record<string, ConversationScope>>();
  const writes = new Map<string, Promise<unknown>>();
  // One project's scopes change one after another.
  const serial = <T>(projectId: string, work: () => Promise<T>): Promise<T> => {
    const next = (writes.get(projectId) ?? Promise.resolve()).catch(() => undefined).then(work);
    writes.set(projectId, next.catch(() => undefined));
    return next;
  };
  const scopesOf = async (projectId: string) => {
    let held = scopes.get(projectId);
    if (!held) {
      held = await store.load(projectId);
      scopes.set(projectId, held);
    }
    return held;
  };
  // Saves go through the Host's write fence: one it refuses (its caller no longer current) leaves the scopes as stored, so the
  // cached copy, already changed in place, is dropped and the next read loads them again.
  const persist = async (projectId: string, held: Record<string, ConversationScope>): Promise<void> => {
    try {
      await store.save(projectId, held);
    } catch (error) {
      scopes.delete(projectId);
      throw error;
    }
  };
  const opening = new Map<string, Promise<ExactRef<"task-board">>>();
  const open = (key: string, keepFinished: number, owner: BoardOwner) => {
    let held = opening.get(key);
    if (!held) {
      held = runtime.boards.open({ key, keepFinished }).then(board => {
        owners.set(board.ref.id, owner);
        return board.ref;
      });
      opening.set(key, held);
      held.catch(() => opening.delete(key));
    }
    return held;
  };
  const indexOf = async (session: string) => {
    const saved = await index.read(session);
    if (!saved) throw agentErrors.session_unknown("Cannot load the session for its task board", { key: "workbench.agent-host.error.board-unavailable" });
    return saved;
  };
  const conversation = async (session: string) => {
    const saved = await indexOf(session);
    return open(conversationBoardKey(saved.conversation ?? session), CONVERSATION_KEEP_FINISHED, { kind: "conversation", session, project: saved.owner.project_id });
  };
  const projectBoard = (project: string) => open(projectBoardKey(project), 0, { kind: "project", project });
  /**
   * A session of another tool ends no work of the conversation's: whoever waits for the conversation does not wait for it. Nor is the cell that
   * holds a work's rounds together (`isWorkRoot`) a step of it: it stays as long as the conversation does, with nothing left to do.
   */
  const unfinished = (board: Board) => board.nodes.some(node => !ENDED_CELL.includes(node.state) && !followedOf(node) && !isWorkRoot(node, node.assignee?.id ?? ""));
  /** The project's board has a cell of its own for each followed session, for as long as a conversation there follows it. */
  const mirror = async (ref: ExactRef<"task-board">, board: Board) => {
    for (const node of board.nodes) {
      const session = followedOf(node);
      if (!session) continue;
      const followed = runtime.boards.assignedTo(followedRef(session)).some(held => owners.get(held.ref.id)?.kind === "conversation"), there = runtime.boards.get(ref).nodes.some(one => one.id === node.id);
      if (!followed && there) await settleCell(ref, node.id, "cancelled", "No longer followed");
      else if (followed && !there) await addCell(ref, { id: node.id, title: node.title, dependsOn: [], onFailure: "block-for-human", assignee: followedRef(session) });
    }
  };
  /** One cell, through the board's own version races; one that is there by now is fine. */
  const addCell = async (ref: ExactRef<"task-board">, cell: Parameters<Runtime["boards"]["add"]>[0]["nodes"][number]) => {
    for (let tries = 0; ; tries++) {
      try { await runtime.boards.add({ ref, expectedVersion: runtime.boards.get(ref).version, nodes: [cell] }); return; }
      catch (error) {
        if (runtime.boards.get(ref).nodes.some(node => node.id === cell.id)) return;
        if (codeOf(error) !== "TASKBOARD_CONFLICT" || tries >= 2) throw error;
      }
    }
  };
  /** Conversations being ended: what they had in hand is dropped, not done, whoever syncs their project cell meanwhile. */
  const closing = new Set<string>();
  /** The queued round a conversation's start took out of the queue, by its wait, until a round of it is accepted. */
  const taken = new Map<string, string>();

  /**
   * End a cell the App keeps (a conversation's cell on the project board), retrying the board's own version races. One that
   * another end took down meanwhile (the project board keeps no finished cell) is ended already. A round queued behind it
   * sees how it ended: the board keeps a finished cell a wait still watches until that wait is over.
   */
  const settleCell = async (ref: ExactRef<"task-board">, nodeId: string, to: "succeeded" | "cancelled", note: string) => {
    for (let tries = 0; ; tries++) {
      const node = runtime.boards.get(ref).nodes.find(one => one.id === nodeId);
      if (!node || ENDED_CELL.includes(node.state)) return;
      try {
        if (to === "succeeded" && node.state !== "running")
          await runtime.boards.transition({ ref, nodeId, to: "running", scope: { node: nodeId, generation: node.generation } });
        await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId, by: undefined, app: true, note, atMs: Date.now(), to });
        return;
      } catch (error) {
        if (codeOf(error) === "TASKBOARD_NOT_FOUND" && !runtime.boards.get(ref).nodes.some(one => one.id === nodeId)) return;
        if (!NOT_OURS.includes(codeOf(error)) || tries >= 2) throw error;
      }
    }
  };

  /** Handed out and done by the plugin itself: it is nobody's conversation but the one that handed it out. */
  const isPart = ({ handed_from }: Pick<SessionIndex, "handed_from">) => handed_from !== undefined && !handed_from.taken_as;
  const project = {
    /** The title supplied by the conversation's round for this project. */
    async title(projectId: string, session: string): Promise<string | undefined> {
      return (await scopesOf(projectId))[session]?.title;
    },
    /**
     * The project board's cell for this conversation: unfinished cells, or a live round another conversation needs
     * to wait on. A live round by itself stays in the conversation list (TB-04). Its id is the board's id, so an
     * AI that reads the project board can name that board, and another conversation can queue behind it.
     */
    async sync(projectId: string, session: string, reserveWait = false): Promise<void> {
      const saved = await indexOf(session);
      // A part is on the board of the conversation that handed it out, and that one is the project's. One another plugin took is a conversation of that plugin's as well.
      if (isPart(saved)) return;
      const mine = await conversation(session), board = runtime.boards.get(mine);
      const ref = await projectBoard(projectId), cell = runtime.boards.get(ref).nodes.find(node => node.id === mine.id);
      await mirror(ref, board);
      const title = await project.title(projectId, session) ?? saved.title;
      const neededForWait = live(session) && (reserveWait || Object.values(await scopesOf(projectId)).some(scope => scope.queue?.after === session));
      if (!closing.has(session) && (neededForWait || unfinished(board))) {
        if (cell && !ENDED_CELL.includes(cell.state)) return;
        for (let tries = 0; ; tries++) {
          try {
            await runtime.boards.add({ ref, expectedVersion: runtime.boards.get(ref).version, nodes: [{ id: mine.id,
              title: title || (tryUiText("workbench.agent-host.board.conversation") ?? "Conversation"), dependsOn: [], onFailure: "block-for-human", assignee: saved.ref }] });
            return;
          } catch (error) { if (codeOf(error) !== "TASKBOARD_CONFLICT" || tries >= 2) throw error; }
        }
      }
      // A conversation ended with work in hand did not finish it: a round queued behind it is held for the person.
      if (cell) await settleCell(ref, cell.id, closing.has(session) ? "cancelled" : "succeeded",
        closing.has(session)
          ? tryUiText("workbench.agent-host.board.closed-cancelled") ?? "This conversation ended and unfinished work was cancelled"
          : tryUiText("workbench.agent-host.board.closed-done") ?? "All work in this conversation finished");
    },
    /** The sessions of the conversations that have a cell of their own on the project's board, read from that board alone. */
    async inHand(projectId: string): Promise<string[]> {
      const { nodes } = runtime.boards.get(await projectBoard(projectId));
      return [...new Set(nodes.filter(node => !ENDED_CELL.includes(node.state) && !followedOf(node))
        .flatMap(node => [conversationOf(node.id), node.assignee?.id]).filter(id => typeof id === "string"))];
    },
    /**
     * The project's conversations, newest first: running while a main round runs, waiting for another conversation while
     * a queued round's cell is unfinished, waiting for the person while other cells are; with what overlaps a given scope.
     */
    async read(projectId: string, probe?: { session_id?: string; directory: string; paths: string[] }): Promise<{ items: AgentProjectConversation[]; overlaps: AgentProjectConversationOverlap[] }> {
      const held = await scopesOf(projectId), cells = runtime.boards.get(await projectBoard(projectId)).nodes, items: AgentProjectConversation[] = [], parts: Array<{ of: string | undefined; scope: ConversationScope }> = [];
      for (const [session, scope] of Object.entries(held)) {
        const saved = await index.read(session).catch(() => undefined);
        if (!saved) continue;
        // A part a conversation handed out is that conversation's work, and so are the files it works on.
        if (isPart(saved)) { parts.push({ of: conversationOf(saved.handed_from!.board) ?? undefined, scope }); continue; }
        const mine = await conversation(session), cell = cells.find(node => node.id === mine.id);
        const { nodes } = runtime.boards.get(mine), queued = scope.queue && nodes.find(node => node.id === scope.queue!.cell && !ENDED_CELL.includes(node.state));
        // A session of another tool goes on by itself: only one that asks is the person's.
        const inHand = cell && !ENDED_CELL.includes(cell.state) || nodes.some(node => followedOf(node) && node.state === "blocked");
        const state = live(session) ? "running" : queued ? "waiting-conversation" : inHand ? "waiting-person" : "idle";
        items.push({ session_id: session, title: scope.title ?? saved.title, doing: scope.task, state, directory: scope.directory,
          paths: [...new Set([...scope.paths, ...scope.touched])], updated_at_ms: cell?.reports.at(-1)?.atMs ?? 0,
          ...(queued ? { waits_for: [scope.queue!.after], ...(scope.queue!.wait_id ? { wait_id: scope.queue!.wait_id } : {}) } : {}) });
      }
      for (const { of, scope } of parts) {
        const item = items.find(one => one.session_id === of && one.directory === scope.directory);
        if (item) item.paths = [...new Set([...item.paths, ...scope.paths, ...scope.touched])];
      }
      items.sort((a, b) => b.updated_at_ms - a.updated_at_ms);
      const overlaps = probe ? items.flatMap(conversation => {
        if (conversation.session_id === probe.session_id || conversation.state === "idle" || conversation.directory !== probe.directory) return [];
        const paths = overlapping(probe.paths, conversation.paths);
        return paths.length ? [{ conversation, paths }] : [];
      }) : [];
      return { items, overlaps };
    },
    /** Among these plugins' conversations here that are still open, the one a round last started in. */
    async latest(projectId: string, plugins: readonly string[]): Promise<string | undefined> {
      const found: SessionIndex[] = [];
      for (const session of Object.keys(await scopesOf(projectId))) {
        const saved = await index.read(session).catch(() => undefined);
        if (saved && !saved.continued_by && !isPart(saved) && plugins.includes(saved.owner.plugin_id)) found.push(saved);
      }
      const startedAt = ({ attempts }: SessionIndex) => Date.parse(attempts.at(-1)?.started_at ?? "") || 0;
      for (const saved of found.sort((a, b) => startedAt(b) - startedAt(a))) {
        if ((await runtime.sessions.open(saved.ref))?.state === "active") return saved.ref.id;
      }
      return undefined;
    },
    /**
     * A main round begins: what it covers becomes its conversation's scope, and the conversation has something in hand.
     * The scope carries the task's text, so `stillCurrent` (it throws once the round's caller is no longer current, C-09)
     * is checked again in the project's queue right before the write: waiting behind another write can take any time.
     */
    async begin(session: string, round: { run_id: string; title?: string; task: string; directory: string; paths: string[] }, stillCurrent: () => void): Promise<void> {
      const projectId = (await indexOf(session)).owner.project_id;
      await serial(projectId, async () => {
        const held = await scopesOf(projectId), before = held[session];
        stillCurrent();
        const title = round.title ?? before?.title;
        held[session] = { run_id: round.run_id, ...(title ? { title } : {}), task: round.task, directory: round.directory, paths: [...round.paths],
          touched: before?.directory === round.directory ? before.touched : [] };
        await persist(projectId, held);
      });
      await project.sync(projectId, session);
    },
    /** A main round ended: its project cell stays only while the conversation's board still has unfinished cells. */
    async ended(session: string): Promise<void> {
      await project.sync((await indexOf(session)).owner.project_id, session);
    },
    /** A file a conversation's round is about to write joins its scope. */
    async touch(session: string, path: string): Promise<void> {
      const projectId = (await indexOf(session)).owner.project_id;
      await serial(projectId, async () => {
        const held = await scopesOf(projectId), scope = held[session];
        if (!scope || scope.touched.includes(path) || scope.paths.includes(path)) return;
        scope.touched = [...scope.touched, path];
        await persist(projectId, held);
      });
    },
    /**
     * The person holds a conversation's next round back until another conversation (`after`, its session) has nothing in
     * hand: a cell on its own board, which the queue's wait hangs on the other's cell on the project board.
     */
    async queueCell(session: string, input: { after: string; task: string; directory: string; paths: string[]; person: string }): Promise<{ board: ExactRef<"task-board">; cell: string; target: { board: string; node: string; title: string } }> {
      const saved = await indexOf(session), projectId = saved.owner.project_id, projectRef = await projectBoard(projectId);
      const other = await index.read(input.after).catch(() => undefined);
      if (!other || other.owner.project_id !== projectId || input.after === session) throw agentErrors.session_unknown("Wait target is not another session in this project", { key: "workbench.agent-host.error.wait-other-session" });
      await project.sync(projectId, input.after, true);
      const theirs = await conversation(input.after), target = runtime.boards.get(projectRef).nodes.find(node => node.id === theirs.id);
      if (!target || ENDED_CELL.includes(target.state)) throw agentErrors.collaboration_conflict("Wait target has no active work", { key: "workbench.agent-host.error.wait-finished" });
      const ref = await conversation(session), cell = `queue-${randomUUID().slice(0, 12)}`;
      await runtime.boards.add({ ref, expectedVersion: runtime.boards.get(ref).version, nodes: [{ id: cell,
        title: tryUiText("workbench.agent-host.board.wait-title", { title: target.title }) ?? `Wait for "${target.title}" to finish first`, dependsOn: [], onFailure: "block-for-human", assignee: saved.ref }] });
      await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: cell, by: undefined, human: { kind: "human", id: input.person }, override: true,
        note: tryUiText("workbench.agent-host.board.wait-note", { title: target.title }) ?? `You chose to wait for "${target.title}" to finish first`, atMs: Date.now() });
      await serial(projectId, async () => {
        const held = await scopesOf(projectId);
        held[session] = { task: input.task, directory: input.directory, paths: [...input.paths], touched: held[session]?.touched ?? [],
          queue: { cell, after: input.after } };
        await persist(projectId, held);
      });
      await project.sync(projectId, session);
      return { board: ref, cell, target: { board: projectRef.id, node: target.id, title: target.title } };
    },
    /**
     * A start takes the round the person queued out of the queue (its cell is settled, its wait goes with it), so nothing starts it a
     * second time. False when it is not there to take: given up, already started, or another conversation's. The same start may ask
     * again after the runtime refused it before a run existed; `queueStarted` ends that.
     */
    async takeQueued(session: string, waitId: string, person: string, note: string): Promise<boolean> {
      if (taken.get(session) === waitId) return true;
      if (!await project.release((await indexOf(session)).owner.project_id, { wait_id: waitId, session }, person, note)) return false;
      taken.set(session, waitId);
      return true;
    },
    /** A round of this conversation was accepted: what a start took out of the queue is used up. */
    queueStarted(session: string): void { taken.delete(session); },
    /** The queue's wait is armed: it is what the person gives up later. */
    async armed(session: string, waitId: string): Promise<AgentProjectConversation | undefined> {
      const projectId = (await indexOf(session)).owner.project_id;
      await serial(projectId, async () => {
        const held = await scopesOf(projectId), scope = held[session];
        if (!scope?.queue) return;
        scope.queue = { ...scope.queue, wait_id: waitId };
        await persist(projectId, held);
      });
      return (await project.read(projectId)).items.find(item => item.session_id === session);
    },
    /**
     * A queued round leaves the queue, given up or taken by its start (by its wait, or by its cell before the wait was armed): its cell
     * is cancelled, and the wait on it with it. One after another in the project, so of two who want it only the first has it: false
     * when it was not in the queue any more, or its conversation had ended.
     */
    async release(projectId: string, by: { wait_id: string; session?: string } | { session: string; cell: string }, person: string, note: string): Promise<boolean> {
      const left = await serial(projectId, async () => {
        const held = await scopesOf(projectId);
        const session = by.session ?? Object.keys(held).find(one => held[one]!.queue?.wait_id === (by as { wait_id: string }).wait_id);
        const queue = session === undefined ? undefined : held[session]?.queue;
        if (!session || !queue || ("cell" in by ? queue.cell !== by.cell : queue.wait_id !== by.wait_id)) return undefined;
        const ref = await conversation(session);
        let open = false;
        for (let tries = 0; ; tries++) {
          const board = runtime.boards.get(ref), node = board.nodes.find(one => one.id === queue.cell);
          if (!node || ENDED_CELL.includes(node.state)) break;
          try {
            await runtime.boards.report({ ref, expectedVersion: board.version, nodeId: queue.cell, by: undefined, human: { kind: "human", id: person }, override: true, note, atMs: Date.now(), to: "cancelled" });
            open = true;
            break;
          } catch (error) { if (codeOf(error) !== "TASKBOARD_CONFLICT" || tries >= 2) throw error; }
        }
        const now = await scopesOf(projectId);
        delete now[session]?.queue;
        await persist(projectId, now);
        return { session, open };
      });
      if (left) await project.sync(projectId, left.session);
      return left?.open ?? false;
    },
  };

  /** The boards of other conversations this one holds steps on: a part handed to it, its call-backs, and what the person asked of it from there. */
  const elsewhere = (saved: SessionIndex, own: ExactRef<"task-board">) => runtime.boards.assignedTo(saved.ref).filter(held => held.ref.id !== own.id && owners.get(held.ref.id)?.kind === "conversation");
  /**
   * What was handed to this conversation and is not done ends, as the person `actor_id` did (or, without one, the conversation that handed it out): the
   * one there waits for it no more. Its input, where it waited for its turn, is nobody's to send. `on`: that step alone. Answers how many ended.
   */
  const endParts = async (session: string, actor_id: string | undefined, note: string, on?: { readonly board: string; readonly node: string }): Promise<number> => {
    const saved = await indexOf(session), own = await conversation(session);
    // One the app was killed over is held by whoever handed it out since: whose it is its last round says, and its board this conversation's record.
    const from = saved.handed_from?.board, boards = new Set([...elsewhere(saved, own).map(({ ref }) => ref.id), ...(from && owners.get(from)?.kind === "conversation" ? [from] : [])]);
    const mine = (node: Node) => isWorkPart({ ...node, assignee: node.attempts.at(-1)?.session ?? node.assignee }, session);
    const open = [...boards].flatMap(board => runtime.boards.get({ kind: "task-board", id: board, revision: 1 }).nodes.filter(node => mine(node) && !ENDED_CELL.includes(node.state) && (!on || on.board === board && on.node === node.id)).map(({ id: node }) => ({ board, node })));
    for (const { board, node } of open) {
      await endStep(runtime, { taskboard_id: board, node_id: node, note, ...(actor_id ? { actor_id } : {}) });
      const giver = conversationOf(board);
      if (giver) await index.handouts.load(giver);
      const sent = giver ? index.handouts.of(giver).find(one => one.pending?.node_id === node) : undefined;
      if (giver && sent) await index.handouts.write(giver, sent.part_id, now => now?.pending?.node_id === node ? unsent(now) : now);
    }
    return open.length;
  };

  const stepsOf = (board: Board) => board.nodes.map(node => ({ ref: board.ref, node }));
  /**
   * The steps of others' boards a round of this conversation may stand on, latest last. One that opens in the person's own words in a conversation another
   * plugin took is their business there (`roundOfPart`): it takes no step of the part's that waits for its turn, only one they had added for it from above
   * (`placeRound`), or goes on from what the part waits for.
   */
  const handedSteps = (saved: SessionIndex, own: ExactRef<"task-board">, { theirs }: RoundOpens) => elsewhere(saved, own).flatMap(held => stepsOf(runtime.boards.get(held.ref)))
    .filter(({ node }) => !theirs || !saved.handed_from?.taken_as || node.attempts.length > 0 || personsOwn({ node_id: node.id }));
  /** What a step goes on from now, by a round of this session: over, or claimed by the runtime to ask the Host to start it while that ask lasts. `wait`: that one alone. */
  const goesOn = (session: string, { continuation }: Node, wait: string | undefined) => {
    const asked = continuation?.state === "claimed" && continuation.claim?.mode === "start" && hostStarting(runtime, continuation.requestKey);
    return (continuation?.state === "eligible" || asked) && continuation!.target.session.id === session && (wait === undefined || continuation!.wait.ref.id === wait) ? continuation : undefined;
  };
  const used = async ({ state, requestKey }: NonNullable<Node["continuation"]>) => state === "eligible" && await runtime.findAgentStart(requestKey).then(found => found !== undefined, () => true);

  return {
    endParts,
    owner: (board: string): BoardOwner | undefined => owners.get(board),
    /** The conversation a board is of: null once that was deleted. */
    conversationOf,
    /** The board a conversation has, once one was opened for it. */
    boardOf: (session: string): string | undefined => { for (const [board, owner] of owners) if (owner.kind === "conversation" && owner.session === session) return board; return undefined; },
    /** The conversation's board; the same key reopens it, and after a reset its first use makes it again. */
    open: (session: string) => conversation(session),
    /** The project's board. */
    projectBoard,
    /**
     * Where a round of this conversation stands: on a cell whose wait is over (its continuation, or one the runtime claimed
     * to ask the Host to start it while that ask lasts), under its request key; else on a cell it holds on another
     * conversation's board (a part of a work handed to it), whose round ends with it; else on its own board alone. The runtime claims
     * the continuation as the round starts and gives it back if the start fails. `wait` names the one the round takes up when it was
     * started for it: another cell's may be over too.
     */
    async bindingFor(session: string, opens: RoundOpens = {}): Promise<{ board: string; node?: string; requestKey?: string }> {
      const saved = await indexOf(session), ref = await conversation(session), handed = handedSteps(saved, ref, opens);
      for (const { ref: board, node } of [...stepsOf(runtime.boards.get(ref)), ...handed]) {
        const continuation = goesOn(session, node, opens.wait);
        if (!continuation) continue;
        // A key a refused start already used starts nothing else under it (the SDK takes the same key only for the same
        // start): that continuation is set aside — handed to its own holder, which cancels it — and the round goes on
        // without it; what the wait brought is already in the session.
        if (await used(continuation)) {
          await runtime.boards.handOver({ ref: board, nodeId: node.id, from: node.assignee, to: node.assignee, scope: { node: node.id, generation: node.generation },
            note: tryUiText("workbench.agent-host.board.continuation-skipped") ?? "The follow-up turn could not start; continuing without it", atMs: Date.now() }).catch(() => undefined);
          continue;
        }
        return { board: board.id, node: node.id, requestKey: continuation.requestKey };
      }
      const at = handed.filter(({ node }) => standing(session, node)).at(-1);
      return at ? { board: at.ref.id, node: at.node.id } : { board: ref.id };
    },
    async read(session: string): Promise<Board> { return runtime.boards.get(await conversation(session)); },
    /** The conversation goes on in `to`: from now its board, what its rounds cover and who queued behind it are that session's. */
    async moved(from: string, to: string): Promise<void> {
      const saved = await indexOf(to), ref = await conversation(to), project = saved.owner.project_id;
      owners.set(ref.id, { kind: "conversation", session: to, project });
      await serial(project, async () => {
        const held = await scopesOf(project), scope = held[from];
        if (!scope) return;
        held[to] = scope;
        delete held[from];
        for (const other of Object.values(held)) if (other.queue?.after === from) other.queue.after = to;
        await persist(project, held);
      });
    },
    /** This conversation's board and its project's board, by id (opaque), for the round's dynamic context. */
    async ids(session: string): Promise<{ conversation: string; project: string }> {
      const saved = await indexOf(session);
      return { conversation: (await conversation(session)).id, project: (await projectBoard(saved.owner.project_id)).id };
    },
    /** Read-only board id this round stands on (its parent work's board when delegated, else its own conversation board). */
    async boardFor(session: string, opens: RoundOpens = {}): Promise<string> {
      const saved = await indexOf(session), ref = await conversation(session), handed = handedSteps(saved, ref, opens);
      for (const { ref: board, node } of [...stepsOf(runtime.boards.get(ref)), ...handed]) {
        const continuation = goesOn(session, node, opens.wait);
        if (continuation && !await used(continuation)) return board.id;
      }
      return handed.filter(({ node }) => standing(session, node)).at(-1)?.ref.id ?? ref.id;
    },
    /**
     * A conversation ends (its last tab closed, archived or deleted): the caller's `stopRound` stops its running round (the
     * board never stops a run), then every unfinished cell is cancelled and its project cell cancelled with them, so a round
     * queued behind it is held for the person rather than started. The round's own end, syncing meanwhile, cancels it too.
     */
    async end(session: string, stopRound: () => Promise<void>): Promise<{ cancelled: Array<{ cell: string; title: string }> }> {
      closing.add(session);
      try {
        await stopRound();
        const saved = await indexOf(session), ref = await conversation(session);
        await endParts(session, saved.owner.actor_id, tryUiText("workbench.agent-host.board.closed-cancelled") ?? "This conversation ended and unfinished work was cancelled");
        let open: Node[] = [];
        for (let tries = 0;; tries++) {
          const before = runtime.boards.get(ref);
          open = before.nodes.filter(node => !ENDED_CELL.includes(node.state));
          if (!open.length) break;
          try {
            await runtime.boards.cancelBoard({ ref, expectedVersion: before.version });
            break;
          } catch (error) {
            if (codeOf(error) !== "TASKBOARD_CONFLICT" || tries >= 2) throw error;
          }
        }
        await project.sync(saved.owner.project_id, session);
        return { cancelled: open.map(node => ({ cell: node.id, title: node.title })) };
      } finally { closing.delete(session); }
    },
    /** A conversation is deleted, after its `end` cancelled its project cell: its board goes. */
    async remove(session: string): Promise<void> {
      const saved = await indexOf(session), ref = await conversation(session);
      await runtime.boards.remove(ref);
      owners.delete(ref.id);
      opening.delete(conversationBoardKey(saved.conversation ?? session));
      await serial(saved.owner.project_id, async () => {
        const held = await scopesOf(saved.owner.project_id);
        if (held[session]) {
          delete held[session];
          await persist(saved.owner.project_id, held);
        }
      });
    },
    /** A project is deleted: its board goes. Each conversation's board went with its own `remove`. */
    async removeProject(projectId: string): Promise<void> {
      const ref = await projectBoard(projectId);
      await runtime.boards.remove(ref);
      owners.delete(ref.id);
      opening.delete(projectBoardKey(projectId));
      await serial(projectId, async () => {
        scopes.set(projectId, {});
        await persist(projectId, {});
      });
    },
    /**
     * After the Host starts: board events live only in the process, so every conversation board is matched with its
     * project cell again. Boards are found by their keys; a conversation the index no longer has is left alone.
     */
    async resync(): Promise<Array<{ board: string; error: string }>> {
      const resyncFailures: Array<{ board: string; error: string }> = [];
      for (const ref of runtime.boards.refs()) {
        const key = runtime.boards.get(ref).key;
        if (key.startsWith(PROJECT)) {
          owners.set(ref.id, { kind: "project", project: key.slice(PROJECT.length) });
          continue;
        }
        if (!key.startsWith(CONVERSATION)) continue;
        let saved = await index.read(key.slice(CONVERSATION.length)).catch(() => undefined);
        while (saved?.continued_by) saved = await index.read(saved.continued_by).catch(() => undefined);
        if (!saved) continue;
        owners.set(ref.id, { kind: "conversation", session: saved.ref.id, project: saved.owner.project_id });
        opening.set(key, Promise.resolve(ref));
        try { await project.sync(saved.owner.project_id, saved.ref.id); }
        catch (error) {
          const code = codeOf(error);
          resyncFailures.push({ board: ref.id, error: typeof code === "string" ? code : "Board resync failed" });
        }
      }
      return resyncFailures;
    },
    project,
    /**
     * Keeps each project cell in step with its conversation's board: every change to a conversation board syncs that
     * conversation's cell (the project board's own changes are the App's and need no echo). Failures are reported, not thrown.
     */
    follow(onError: (board: string, error: unknown) => void): () => void {
      return runtime.boards.subscribe(event => {
        const owner = owners.get(event.board);
        if (owner?.kind === "conversation") void project.sync(owner.project, owner.session).catch(error => onError(event.board, error));
      });
    },
    /** A board changed: whose it was, for a scoped refresh (one conversation, or one project), never a broadcast. */
    watch(listener: (target: { kind: "conversation" | "project"; id: string }) => void): () => void {
      return runtime.boards.subscribe(event => {
        const owner = owners.get(event.board);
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
        const caller = index.peek(who.session.id), owner = owners.get(board);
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
  input: { node?: string; id?: string; title?: string; state?: string; idempotencyKey?: string; instruction?: string; work_id?: string; pending_id?: string; facts?: unknown },
  workTitle: (workId: string) => Promise<string | undefined>): Promise<AgentStepContinuationReviewDocument | undefined> {
  // An answer to what a work asked begins nothing: that step is under way.
  if (tool === REPORT_STEP && input.state !== "running" || input.pending_id !== undefined || input.facts !== undefined) return undefined;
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
 * a no, a stopped round or a closed queue does not, and the round takes up none.
 */
export function registerStepPause(deps: { readonly runtime: Runtime; readonly index: Pick<SessionIndexStore, "read">; readonly conversationBoards: ConversationBoards;
  readonly state: Pick<RoundState, "heldSteps" | "activeRuns" | "personAsks" | "stepLets" | "gatewayRuns">; readonly queue: AgentReviewQueue }): void {
  const { runtime, index, conversationBoards, state } = deps;
  // Per round, the finished step the person said yes after: what the round takes up next under that yes is not asked again.
  const approved = new Map<string, string>();
  // In-flight review per (run, finished step) so concurrent calls share one card.
  const pending = new Map<string, Promise<boolean>>();
  const ask = async (saved: SessionIndex, run: AgentRunRef, document: AgentStepContinuationReviewDocument) => {
    let letBegin: (() => void) | undefined;
    return (await askPerson(deps, saved.owner, run, { about: "step", document, target: document.next.title,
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
