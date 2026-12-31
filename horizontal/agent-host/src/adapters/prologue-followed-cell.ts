import type { Runtime } from "@prologue/sdk";
import type { AgentOutsideHolder } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentBoardTaskState } from "@molis-ai/molis-work-contracts/services/agent-host";

type Node = ReturnType<Runtime["boards"]["get"]>["nodes"][number];

const PREFIX = "external-session:", WAITING = "waiting.";

/**
 * Who holds the cell of a session of another tool, be that one the person follows or one a part is done in: that session, which the runtime does
 * not know. Held by someone, the cell is no round's to take up, report on or hand over; the runtime finds it again by this holder.
 */
export const followedRef = ({ entry_id, session_key, waiting }: AgentOutsideHolder) => ({ kind: "session" as const, id: `${PREFIX}${entry_id}:${waiting ? WAITING : ""}${session_key}`, revision: 1 });

export function followedOf({ assignee }: Pick<Node, "assignee">): AgentOutsideHolder | undefined {
  if (assignee?.kind !== "session" || !assignee.id.startsWith(PREFIX)) return undefined;
  const [entry_id, key] = assignee.id.slice(PREFIX.length).split(":") as [string, string];
  return key.startsWith(WAITING) ? { entry_id, session_key: key.slice(WAITING.length), waiting: true } : { entry_id, session_key: key };
}

/** Where a followed session stands, from its cell; nothing once it is followed no more. */
export function followedState(node: Node): AgentBoardTaskState | undefined {
  switch (node.state) {
    case "running": case "waiting": return "running";
    case "blocked": return "waiting";
    case "needs-reconciliation": return "unknown";
    case "not-started": case "ready": return "held";
    default: return undefined;
  }
}

export type CellState = ReturnType<Runtime["boards"]["get"]>["nodes"][number]["state"];

/** The board lets a cell move only along its own lines, so some of these pass through another state on the way. */
export function towards(from: CellState, to: CellState): CellState {
  if (to === "cancelled" || from === "waiting") return to;
  if (from === "running") return to === "ready" ? "waiting" : to;
  return from === "ready" ? "running" : "ready";
}

export const RACED: readonly unknown[] = ["TASKBOARD_CONFLICT", "TASKBOARD_STALE_GENERATION"];
