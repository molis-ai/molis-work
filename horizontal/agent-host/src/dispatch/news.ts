import type { WorkExecutorNews } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentConversationBoardPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { isTerminalAgentPhase, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { openThere } from "./hand-over.js";
import { openedByPerson } from "./parts.js";
import type { DispatchConversation, DispatchTakers } from "./port.js";
import type { DispatchReturns } from "./returns.js";

/**
 * What there is to tell the person of a part now, and is the platform's to tell, for the conversation that handed it out: a question that
 * conversation cannot answer itself, a wait that goes on only by the person's word, and how an exchange the person started in it ended. How the
 * work itself ended goes back to that conversation, whose own end is told by its plugin. Null for all else, and for what the plugin that
 * took the part tells (`WorkExecutorRunStart.caller_tells`).
 */
export async function newsOfPart({ adapter, boards, returns, takers }: { readonly adapter: AgentRuntimeAdapter; readonly boards: AgentConversationBoardPort; readonly returns: DispatchReturns; readonly takers?: DispatchTakers }, part: DispatchConversation): Promise<WorkExecutorNews | null> {
  const { latest_run } = await adapter.readSession({ runtime_id: "prologue", session_id: part.session_id! });
  if (!latest_run) return null;
  const { ref: { run_id }, phase, awaiting_input: [asked] } = latest_run, over = isTerminalAgentPhase(phase), open = over ? await openThere(adapter, part.space, part.session_id!) : undefined, wait = open?.wait;
  // Another round began meanwhile: it is heard of its own.
  if (open && !wait) return null;
  const waits: WorkExecutorNews | null = phase === "awaiting-input" && asked ? await returns.asksPerson(part) ? { what: "asks", key: `asks:${run_id}:${asked.pending_id}:${asked.pending_revision ?? 0}` } : null
    : wait?.held && !wait.decided ? { what: "held", key: `held:${wait.wait_id}` } : null;
  if (part.taken) return waits && (await takers!.read(part.space, part.taken)).for_caller ? waits : null;
  // One the person stopped is no news to them.
  if (waits || wait || !over || phase === "stopped" || !openedByPerson(boards.handouts.session(part.session_id!)?.rounds ?? [])) return waits;
  return { what: phase === "completed" ? "done" : "unfinished", key: `round-done:${run_id}` };
}
