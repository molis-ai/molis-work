import type { ExactRef, Runtime } from "@prologue/sdk";
import { agentErrors } from "../errors.js";
import { hostStarting } from "./prologue-collaboration.js";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";

type Board = ReturnType<Runtime["boards"]["get"]>;
type Node = Board["nodes"][number];

/** One board per conversation, one per project, opened by key: the same key opens the same board, across restarts. */
export const conversationBoardKey = (session: string) => `molis-conversation:${session}`;
export const projectBoardKey = (project: string) => `molis-project:${project}`;
const CONVERSATION = "molis-conversation:", PROJECT = "molis-project:";
/** Finished cells a conversation's board keeps for the person to look back on; the project board keeps none. */
const CONVERSATION_KEEP_FINISHED = 64;
export const ENDED_CELL: readonly Node["state"][] = ["succeeded", "failed", "cancelled"];
const NOT_OURS: readonly unknown[] = ["TASKBOARD_CONFLICT", "TASKBOARD_STALE_GENERATION"];
export const boardRef = (id: string) => ({ kind: "task-board", id, revision: 1 }) as ExactRef<"task-board">;
const codeOf = (error: unknown) => (error as { code?: unknown } | undefined)?.code;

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
export function createConversationBoards(runtime: Runtime, index: SessionIndexStore) {
  const owners = new Map<string, BoardOwner>();
  const opening = new Map<string, Promise<ExactRef<"task-board">>>();
  const open = (key: string, keepFinished: number, owner: BoardOwner) => {
    let held = opening.get(key);
    if (!held) {
      held = runtime.boards.open({ key, keepFinished }).then(board => { owners.set(board.ref.id, owner); return board.ref; });
      opening.set(key, held);
      held.catch(() => opening.delete(key));
    }
    return held;
  };
  const indexOf = async (session: string) => {
    const saved = await index.read(session);
    if (!saved) throw agentErrors.session_unknown("这段对话读不到，不能打开它的任务板");
    return saved;
  };
  const conversation = async (session: string) => open(conversationBoardKey(session), CONVERSATION_KEEP_FINISHED,
    { kind: "conversation", session, project: (await indexOf(session)).owner.project_id });
  const projectBoard = (project: string) => open(projectBoardKey(project), 0, { kind: "project", project });
  const unfinished = (board: Board) => board.nodes.some(node => !ENDED_CELL.includes(node.state));

  /** End a cell the App keeps (a conversation's cell on the project board), retrying the board's own version races. */
  const settleCell = async (ref: ExactRef<"task-board">, nodeId: string, to: "succeeded" | "cancelled", note: string) => {
    for (let tries = 0; ; tries++) {
      const node = runtime.boards.get(ref).nodes.find(one => one.id === nodeId);
      if (!node || ENDED_CELL.includes(node.state)) return;
      try {
        if (to === "succeeded" && node.state !== "running")
          await runtime.boards.transition({ ref, nodeId, to: "running", scope: { node: nodeId, generation: node.generation } });
        await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId, by: undefined, app: true, note, atMs: Date.now(), to });
        return;
      } catch (error) { if (!NOT_OURS.includes(codeOf(error)) || tries >= 2) throw error; }
    }
  };

  const project = {
    /**
     * The project board's cell for this conversation: there while the conversation's board has unfinished cells, gone when
     * it has none. Its id is the conversation board's id, so an AI that reads the project board can name that board.
     */
    async sync(projectId: string, session: string): Promise<void> {
      const saved = await indexOf(session), mine = await conversation(session), board = runtime.boards.get(mine);
      const ref = await projectBoard(projectId), cell = runtime.boards.get(ref).nodes.find(node => node.id === mine.id);
      if (unfinished(board)) {
        if (cell && !ENDED_CELL.includes(cell.state)) return;
        for (let tries = 0; ; tries++) {
          try {
            await runtime.boards.add({ ref, expectedVersion: runtime.boards.get(ref).version, nodes: [{ id: mine.id,
              title: saved.title.slice(0, 120) || "对话", dependsOn: [], onFailure: "block-for-human", assignee: saved.ref }] });
            return;
          } catch (error) { if (codeOf(error) !== "TASKBOARD_CONFLICT" || tries >= 2) throw error; }
        }
      }
      if (cell) await settleCell(ref, cell.id, "succeeded", "这段对话手上的事都办完了");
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
     * to ask the Host to start it while that ask lasts), under its request key; else on the board alone. The runtime claims
     * the continuation as the round starts and gives it back if the start fails.
     */
    async bindingFor(session: string): Promise<{ board: string; node?: string; requestKey?: string }> {
      const ref = await conversation(session);
      for (const node of runtime.boards.get(ref).nodes) {
        const continuation = node.continuation;
        const asked = continuation?.state === "claimed" && continuation.claim?.mode === "start" && hostStarting(runtime, continuation.requestKey);
        if ((continuation?.state === "eligible" || asked) && continuation!.target.session.id === session)
          return { board: ref.id, node: node.id, requestKey: continuation!.requestKey };
      }
      return { board: ref.id };
    },
    async read(session: string): Promise<Board> { return runtime.boards.get(await conversation(session)); },
    /** This conversation's board and its project's board, by id (opaque), for the round's dynamic context. */
    async ids(session: string): Promise<{ conversation: string; project: string }> {
      const saved = await indexOf(session);
      return { conversation: (await conversation(session)).id, project: (await projectBoard(saved.owner.project_id)).id };
    },
    /** The person cancels one cell of their own conversation's board: reversible, it stays on the board as cancelled. */
    async cancelCell(session: string, nodeId: string, actor: string): Promise<void> {
      const ref = await conversation(session), node = runtime.boards.get(ref).nodes.find(one => one.id === nodeId);
      if (!node) throw agentErrors.collaboration_unknown("这张任务板上没有这一格");
      if (ENDED_CELL.includes(node.state)) return;
      await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId, by: undefined,
        human: { kind: "human", id: actor }, override: true, note: "你取消了这一格", atMs: Date.now(), to: "cancelled" });
      await project.sync((await indexOf(session)).owner.project_id, session);
    },
    /**
     * A conversation ends (its last tab closed, archived or deleted): every unfinished cell is cancelled and its project
     * cell taken down. Only the board: stopping the round is the caller's, before this.
     */
    async end(session: string): Promise<{ cancelled: Array<{ node: string; title: string }> }> {
      const saved = await indexOf(session), ref = await conversation(session), before = runtime.boards.get(ref);
      const open = before.nodes.filter(node => !ENDED_CELL.includes(node.state));
      if (open.length) await runtime.boards.cancelBoard({ ref, expectedVersion: before.version });
      await project.sync(saved.owner.project_id, session);
      return { cancelled: open.map(node => ({ node: node.id, title: node.title })) };
    },
    /** A conversation is deleted: its board goes, and so does its cell on the project board. */
    async remove(session: string): Promise<void> {
      const saved = await indexOf(session), ref = await conversation(session), projectRef = await projectBoard(saved.owner.project_id);
      await settleCell(projectRef, ref.id, "cancelled", "这段对话已删除");
      await runtime.boards.remove(ref);
      owners.delete(ref.id); opening.delete(conversationBoardKey(session));
    },
    /** A project is deleted: its board goes. Each conversation's board went with its own `remove`. */
    async removeProject(projectId: string): Promise<void> {
      const ref = await projectBoard(projectId);
      await runtime.boards.remove(ref);
      owners.delete(ref.id); opening.delete(projectBoardKey(projectId));
    },
    /**
     * After the Host starts: board events live only in the process, so every conversation board is matched with its
     * project cell again. Boards are found by their keys; a conversation the index no longer has is left alone.
     */
    async resync(): Promise<Array<{ board: string; error: string }>> {
      const failures: Array<{ board: string; error: string }> = [];
      for (const ref of runtime.boards.refs()) {
        const key = runtime.boards.get(ref).key;
        if (key.startsWith(PROJECT)) { owners.set(ref.id, { kind: "project", project: key.slice(PROJECT.length) }); continue; }
        if (!key.startsWith(CONVERSATION)) continue;
        const session = key.slice(CONVERSATION.length), saved = await index.read(session).catch(() => undefined);
        if (!saved) continue;
        owners.set(ref.id, { kind: "conversation", session, project: saved.owner.project_id });
        opening.set(key, Promise.resolve(ref));
        try { await project.sync(saved.owner.project_id, session); }
        catch (error) { failures.push({ board: ref.id, error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }); }
      }
      return failures;
    },
    project,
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
