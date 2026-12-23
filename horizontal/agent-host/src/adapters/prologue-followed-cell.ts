import type { Runtime } from "@prologue/sdk";
import type { AgentBoardTaskState, AgentFollowedSession } from "@molis-ai/molis-work-contracts/services/agent-host";

type Node = ReturnType<Runtime["boards"]["get"]>["nodes"][number];

const PREFIX = "external-session:";

/**
 * Who holds the cell of a followed session: that session, which the runtime does not know. Held by someone, the cell is no
 * round's to take up, report on or hand over; the runtime finds it again by this holder.
 */
export const followedRef = ({ entry_id, session_key }: AgentFollowedSession) => ({ kind: "session" as const, id: `${PREFIX}${entry_id}:${session_key}`, revision: 1 });

export function followedOf({ assignee }: Pick<Node, "assignee">): AgentFollowedSession | undefined {
  if (assignee?.kind !== "session" || !assignee.id.startsWith(PREFIX)) return undefined;
  const [entry_id, session_key] = assignee.id.slice(PREFIX.length).split(":");
  return { entry_id: entry_id!, session_key: session_key! };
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
