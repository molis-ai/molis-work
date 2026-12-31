import { isDeepStrictEqual } from "node:util";
import type { ExactRef, Runtime } from "@prologue/sdk";
import type { AgentConversationBoardPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { ENDED } from "./prologue-board-nodes.js";
import { followedOf, followedRef } from "./prologue-followed-cell.js";
import { RACED, towards } from "./prologue-followed-sessions.js";

/**
 * A step handed to another AI tool on this computer (S-agent-handover). No round of the runtime's ever stands on it, so nothing here ends it by itself:
 * whoever runs the tool says what became of it, and what waits for the step goes on from that like from any part that ends.
 */
export async function moveOutsideStep(runtime: Runtime, { taskboard_id, node_id, to, note, by, person }: Parameters<AgentConversationBoardPort["outside"]>[0], now: () => number): Promise<boolean> {
  const ref = { kind: "task-board", id: taskboard_id, revision: 1 } as ExactRef<"task-board">;
  for (let tries = 0;;) {
    const board = runtime.boards.get(ref), node = board.nodes.find(one => one.id === node_id), scope = node && { node: node_id, generation: node.generation };
    if (!node || !scope || !followedOf(node) || ENDED.includes(node.state)) return false;
    const holder = by && followedRef(by);
    try {
      if (holder && !isDeepStrictEqual(followedOf(node), followedOf({ assignee: holder }))) {
        await runtime.boards.handOver({ ref, nodeId: node_id, from: node.assignee, to: holder, scope, note, atMs: now() });
        continue;
      }
      if (node.state === to) return true;
      const next = towards(node.state, to);
      if (next !== to) await runtime.boards.transition({ ref, nodeId: node_id, to: next, scope });
      else await runtime.boards.report({ ref, expectedVersion: board.version, nodeId: node_id, by: undefined, note, atMs: now(), to, ...(person ? { human: { kind: "human" as const, id: person }, override: true } : { app: true }) });
      if (next === to) return true;
    } catch (error) {
      if (!RACED.includes((error as { code?: unknown }).code) || ++tries > 3) throw error;
    }
  }
}
