import { createKeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import type { ExactRef, Runtime } from "@prologue/sdk";
import type { AgentFollowedNews, AgentFollowedSession, AgentFollowedSessionsCapability, AgentFollowedState, AgentFollowingConversation } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isPartStep } from "../dispatch/parts.js";
import { ENDED_CELL, type ConversationBoards } from "./prologue-conversation-board.js";
import { followedOf, followedRef } from "./prologue-followed-cell.js";
import type { SessionIndexStore } from "./prologue-session-index.js";

type State = ReturnType<Runtime["boards"]["get"]>["nodes"][number]["state"];

const CELL: Record<AgentFollowedState, State> = { running: "running", waiting: "blocked", held: "ready", unknown: "needs-reconciliation" };

/** The board lets a cell move only along its own lines, so some of these pass through another state on the way. */
export function towards(from: State, to: State): State {
  if (to === "cancelled" || from === "waiting") return to;
  if (from === "running") return to === "ready" ? "waiting" : to;
  return from === "ready" ? "running" : "ready";
}

export const RACED: readonly unknown[] = ["TASKBOARD_CONFLICT", "TASKBOARD_STALE_GENERATION"];

export type ToldSessions = ReadonlyMap<string, AgentFollowedSession & AgentFollowedNews>;

/**
 * The tasks that stand for sessions of other tools the person follows (115-6). The cell is the only record that a session is on a board. A step
 * that was handed to a tool is held by its session just so, and is none of these: it ends with what was handed out (`prologue-outside-steps.ts`).
 */
export function followedSessionsPort(runtime: Runtime, boards: ConversationBoards, index: SessionIndexStore, told: Map<string, AgentFollowedSession & AgentFollowedNews>, changed: () => void): AgentFollowedSessionsCapability {
  const queue = createKeyedQueue();
  /** A session's changes land in the order they were told. */
  const inTurn = <T>({ session_key }: AgentFollowedSession, work: () => Promise<T>): Promise<T> => queue.run(session_key, work);
  /** The task on the conversation's board, and the one the project's board mirrors it with. */
  const cells = (session: AgentFollowedSession) => runtime.boards.assignedTo(followedRef(session)).flatMap(({ ref, nodes }) => nodes.flatMap(node => isPartStep(node.id) ? [] : [{ ref, id: node.id }]));
  const move = async (ref: ExactRef<"task-board">, id: string, to: State, note: string) => {
    for (let tries = 0;;) {
      const board = runtime.boards.get(ref), node = board.nodes.find(one => one.id === id);
      if (!node || node.state === to || ENDED_CELL.includes(node.state)) return;
      const next = towards(node.state, to);
      try {
        if (next === to) await runtime.boards.report({ ref, expectedVersion: board.version, nodeId: id, by: undefined, app: true, note, atMs: Date.now(), to });
        else await runtime.boards.transition({ ref, nodeId: id, to: next, scope: { node: id, generation: node.generation } });
      } catch (error) {
        if (!RACED.includes((error as { code?: unknown }).code) || ++tries > 3) throw error;
      }
    }
  };
  const described = async (session: string): Promise<AgentFollowingConversation | undefined> => {
    const saved = await index.read(session);
    return saved && { project_id: saved.owner.project_id, plugin_id: saved.owner.plugin_id, session_id: session, title: await boards.project.title(saved.owner.project_id, session) ?? saved.title };
  };
  return {
    list: async () => runtime.boards.refs().filter(ref => boards.owner(ref.id)?.kind === "conversation").flatMap(ref => runtime.boards.get(ref).nodes.flatMap(node => {
      const session = ENDED_CELL.includes(node.state) || isPartStep(node.id) ? undefined : followedOf(node);
      return session ? [session] : [];
    })),
    async find(session) {
      for (const { ref } of cells(session)) {
        const owner = boards.owner(ref.id);
        if (owner?.kind === "conversation") return described(owner.session);
      }
      return undefined;
    },
    async handedBy(session) {
      for (const { ref, nodes } of runtime.boards.assignedTo(followedRef(session))) {
        const owner = nodes.some(node => isPartStep(node.id)) ? boards.owner(ref.id) : undefined;
        if (owner?.kind === "conversation") return described(owner.session);
      }
      return undefined;
    },
    async latest(project_id, plugin_ids) {
      const found = await boards.project.latest(project_id, plugin_ids);
      return found === undefined ? undefined : described(found);
    },
    follow: (session, on) => inTurn(session, async () => {
      const ref = await boards.open(on.session_id), id = `external-${session.session_key}`;
      for (let tries = 0;;) {
        const board = runtime.boards.get(ref), known = board.nodes.find(node => node.id === id);
        try {
          if (!known) await runtime.boards.add({ ref, expectedVersion: board.version, nodes: [{ id, title: on.title, dependsOn: [], onFailure: "block-for-human", assignee: followedRef(session) }] });
          else if (known.state === "cancelled") await runtime.boards.retry({ ref, expectedVersion: board.version, nodeId: id, note: "Followed again by the person", atMs: Date.now() });
          break;
        } catch (error) { if (!RACED.includes((error as { code?: unknown }).code) || ++tries > 3) throw error; }
      }
      await boards.project.sync((await index.read(on.session_id))!.owner.project_id, on.session_id);
      for (const cell of cells(session)) await move(cell.ref, cell.id, CELL[on.state], `Session of another tool, followed by the person: ${on.state}`);
    }),
    report: (session, state) => inTurn(session, async () => {
      for (const { ref, id } of cells(session)) await move(ref, id, CELL[state], `Session of another tool, followed by the person: ${state}`);
    }),
    tell({ entry_id, session_key }, { tool, new_count }) {
      const before = told.get(session_key);
      if (before?.tool === tool && before.new_count === new_count) return;
      told.set(session_key, { entry_id, session_key, tool, new_count });
      changed();
    },
    unfollow: session => inTurn(session, async () => {
      for (const { ref, id } of cells(session)) await move(ref, id, "cancelled", "No longer followed");
    }),
  };
}
