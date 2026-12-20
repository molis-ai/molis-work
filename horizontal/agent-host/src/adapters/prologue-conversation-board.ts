import { randomUUID } from "node:crypto";
import type { ExactRef, Runtime } from "@prologue/sdk";
import type { AgentProjectConversation, AgentProjectConversationOverlap } from "@molis-ai/molis-work-contracts/services/agent-host";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "../errors.js";
import { hostStarting } from "./prologue-collaboration.js";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";

type Board = ReturnType<Runtime["boards"]["get"]>;
type Node = Board["nodes"][number];

/** One board per conversation, one per project, opened by key: the same key opens the same board, across restarts. The session is the conversation's first. */
export const conversationBoardKey = (session: string) => `molis-conversation:${session}`;
export const projectBoardKey = (project: string) => `molis-project:${project}`;
const CONVERSATION = "molis-conversation:", PROJECT = "molis-project:";
/** Finished cells a conversation's board keeps for the person to look back on; the project board keeps none. */
const CONVERSATION_KEEP_FINISHED = 64;
export const ENDED_CELL: readonly Node["state"][] = ["succeeded", "failed", "cancelled"];
const NOT_OURS: readonly unknown[] = ["TASKBOARD_CONFLICT", "TASKBOARD_STALE_GENERATION"];
export const boardRef = (id: string) => ({ kind: "task-board", id, revision: 1 }) as ExactRef<"task-board">;
const codeOf = (error: unknown) => (error as { code?: unknown } | undefined)?.code;

/** What a conversation's latest main round covers: the directory it runs in, the files it named or wrote. */
export interface ConversationScope {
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
export interface ConversationScopeStore {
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
export type BoardOwner = { kind: "conversation"; session: string; project: string } | { kind: "project"; project: string };

/**
 * The one permission question a board rule asks the Host: may the calling conversation read or write a board of this
 * project. The Host answers it with its unified permission check; this module never decides it itself.
 */
export interface BoardPermissionRequest {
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
  const unfinished = (board: Board) => board.nodes.some(node => !ENDED_CELL.includes(node.state));
  /** Conversations being ended: what they had in hand is dropped, not done, whoever syncs their project cell meanwhile. */
  const closing = new Set<string>();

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
      const saved = await indexOf(session), mine = await conversation(session), board = runtime.boards.get(mine);
      const ref = await projectBoard(projectId), cell = runtime.boards.get(ref).nodes.find(node => node.id === mine.id);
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
    /**
     * The project's conversations, newest first: running while a main round runs, waiting for another conversation while
     * a queued round's cell is unfinished, waiting for the person while other cells are; with what overlaps a given scope.
     */
    async read(projectId: string, probe?: { session_id?: string; directory: string; paths: string[] }): Promise<{ items: AgentProjectConversation[]; overlaps: AgentProjectConversationOverlap[] }> {
      const held = await scopesOf(projectId), cells = runtime.boards.get(await projectBoard(projectId)).nodes, items: AgentProjectConversation[] = [];
      for (const [session, scope] of Object.entries(held)) {
        const saved = await index.read(session).catch(() => undefined);
        if (!saved) continue;
        const mine = await conversation(session), cell = cells.find(node => node.id === mine.id);
        const queued = scope.queue && runtime.boards.get(mine).nodes.find(node => node.id === scope.queue!.cell && !ENDED_CELL.includes(node.state));
        const state = live(session) ? "running" : queued ? "waiting-conversation" : cell && !ENDED_CELL.includes(cell.state) ? "waiting-person" : "idle";
        items.push({ session_id: session, title: scope.title ?? saved.title, doing: scope.task, state, directory: scope.directory,
          paths: [...new Set([...scope.paths, ...scope.touched])], updated_at_ms: cell?.reports.at(-1)?.atMs ?? 0,
          ...(queued ? { waits_for: [scope.queue!.after], ...(scope.queue!.wait_id ? { wait_id: scope.queue!.wait_id } : {}) } : {}) });
      }
      items.sort((a, b) => b.updated_at_ms - a.updated_at_ms);
      const overlaps = probe ? items.flatMap(conversation => {
        if (conversation.session_id === probe.session_id || conversation.state === "idle" || conversation.directory !== probe.directory) return [];
        const paths = overlapping(probe.paths, conversation.paths);
        return paths.length ? [{ conversation, paths }] : [];
      }) : [];
      return { items, overlaps };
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
    /** The cell a queued round waits in, by its wait; none once given up or for another conversation. */
    async queuedCell(session: string, waitId: string): Promise<string | undefined> {
      const scope = (await scopesOf((await indexOf(session)).owner.project_id))[session];
      return scope?.queue?.wait_id === waitId ? scope.queue.cell : undefined;
    },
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
    /** A queued round given up (by its wait, or by its cell before the wait was armed): its cell is cancelled, and the wait on it with it. */
    async release(projectId: string, by: { wait_id: string } | { session: string; cell: string }, person: string, note: string): Promise<void> {
      const held = await scopesOf(projectId);
      const session = "wait_id" in by ? Object.keys(held).find(one => held[one]!.queue?.wait_id === by.wait_id) : by.session;
      const cell = session && ("wait_id" in by ? held[session]!.queue!.cell : by.cell);
      if (!session || !cell) return;
      const ref = await conversation(session), node = runtime.boards.get(ref).nodes.find(one => one.id === cell);
      if (node && !ENDED_CELL.includes(node.state)) await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: cell, by: undefined,
        human: { kind: "human", id: person }, override: true, note, atMs: Date.now(), to: "cancelled" });
      await serial(projectId, async () => {
        const now = await scopesOf(projectId), scope = now[session];
        if (scope?.queue?.cell !== cell) return;
        delete scope.queue;
        await persist(projectId, now);
      });
      await project.sync(projectId, session);
    },
  };

  return {
    owner: (board: string): BoardOwner | undefined => owners.get(board),
    /** The conversation's board; the same key reopens it, and after a reset its first use makes it again. */
    open: (session: string) => conversation(session),
    /** The project's board. */
    projectBoard,
    /**
     * Where a round of this conversation stands: on a cell whose wait is over (its continuation, or one the runtime claimed
     * to ask the Host to start it while that ask lasts), under its request key; else on a cell it holds on another
     * conversation's board (a part of a work handed to it), whose round ends with it; else on its own board alone. The runtime claims
     * the continuation as the round starts and gives it back if the start fails.
     */
    async bindingFor(session: string): Promise<{ board: string; node?: string; requestKey?: string }> {
      const saved = await indexOf(session), ref = await conversation(session);
      // Cells this conversation holds on another conversation's board (a part of a work handed to it), latest last.
      const elsewhere = runtime.boards.assignedTo(saved.ref).filter(held => held.ref.id !== ref.id && owners.get(held.ref.id)?.kind === "conversation");
      for (const board of [runtime.boards.get(ref), ...elsewhere.map(held => runtime.boards.get(held.ref))]) {
        for (const node of board.nodes) {
          const continuation = node.continuation;
          const asked = continuation?.state === "claimed" && continuation.claim?.mode === "start" && hostStarting(runtime, continuation.requestKey);
          if (!(continuation?.state === "eligible" || asked) || continuation!.target.session.id !== session) continue;
          // A key a refused start already used starts nothing else under it (the SDK takes the same key only for the same
          // start): that continuation is set aside — handed to its own holder, which cancels it — and the round goes on
          // without it; what the wait brought is already in the session.
          if (!asked && await runtime.findAgentStart(continuation!.requestKey).then(found => found !== undefined, () => true)) {
            await runtime.boards.handOver({ ref: board.ref, nodeId: node.id, from: node.assignee, to: node.assignee, scope: { node: node.id, generation: node.generation },
              note: tryUiText("workbench.agent-host.board.continuation-skipped") ?? "The follow-up turn could not start; continuing without it", atMs: Date.now() }).catch(() => undefined);
            continue;
          }
          return { board: board.ref.id, node: node.id, requestKey: continuation!.requestKey };
        }
      }
      const handed = elsewhere.flatMap(held => held.nodes.filter(node => ["ready", "running", "waiting"].includes(node.state)).map(node => ({ board: held.ref.id, node: node.id }))).at(-1);
      return handed ?? { board: ref.id };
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
