import type { WorkExecutorNews, WorkExecutorTelling } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentConversationBoardPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { endedOnUnknownWrite, isTerminalAgentPhase, stoppedByPerson, type AgentRunRef, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { openThere } from "./hand-over.js";
import { openedByPerson } from "./parts.js";
import type { DispatchConversation, DispatchTakers } from "./port.js";
import type { DispatchReturns } from "./returns.js";

/**
 * What there is to tell the person of a conversation as it stands: what its latest round asks, that it goes on only by their word, or how it
 * ended (`run`: the round that is said of). Nothing while it goes on or waits for something of its own, and nothing the person did themselves: a
 * round they stopped, what they said became of a write nobody knew the outcome of, and what they gave up that it waited for, on whichever page.
 */
export async function newsHere(adapter: Pick<AgentRuntimeAdapter, "readSession" | "collaboration">, space: string, session_id: string): Promise<{ readonly news: WorkExecutorNews; readonly run: AgentRunRef; /** Since when it is so. */ readonly at: string; /** The person has to look at it before it goes on. */ readonly look_first?: true } | undefined> {
  const { latest_run } = await adapter.readSession({ runtime_id: "prologue", session_id });
  if (!latest_run) return undefined;
  const { ref: run, phase, awaiting_input: [asked] } = latest_run, at = latest_run.ended_at ?? latest_run.started_at;
  if (phase === "awaiting-input") return asked && { run, at, news: { what: "asks", key: `asks:${run.run_id}:${asked.pending_id}:${asked.pending_revision ?? 0}` } };
  // Broken off in the middle of something: the person has to look at it before anything of it goes on. That is not its end, which is told of its own.
  if (phase === "reconcile-required") return { run, at, news: { what: "unfinished", key: `look-first:${run.run_id}` }, look_first: true };
  if (!isTerminalAgentPhase(phase)) return undefined;
  const open = await openThere(adapter, space, session_id), wait = open?.wait;
  if (wait) return wait.held && !wait.decided ? { run: { session_id, run_id: wait.run_id ?? run.run_id }, at: wait.settled_at ?? at, news: { what: "held", key: `held:${wait.wait_id}` } } : undefined;
  // Another round began meanwhile: it is heard of its own. One the person stopped is no news to them; one the Host stopped is.
  if (open || stoppedByPerson(latest_run) || endedOnUnknownWrite(latest_run)) return undefined;
  const boards = adapter.collaboration?.boards, handouts = boards?.handouts;
  await handouts?.load(session_id);
  const of = handouts?.session(session_id);
  if ((of?.rounds.at(-1)?.given_up ?? "") > at) return undefined;
  // As a round ends, its step says that it waits a moment before there is a wait to read.
  if (of?.board && (await boards!.read(of.board)).some(step => step.attempt_run === run.run_id && step.continuation?.state === "armed")) return undefined;
  return { run, at, news: { what: phase === "completed" ? "done" : "unfinished", key: `round-done:${run.run_id}` } };
}

/** Whether that is among what whoever started the round said it tells itself (`WorkExecutorRunStart.caller_tells`). */
export const callerTells = ({ what }: Pick<WorkExecutorNews, "what">, tells: readonly WorkExecutorTelling[]): boolean => tells.includes(what === "asks" || what === "held" ? "asks" : "end");

/**
 * What there is to tell the person of a part now, and is the platform's to tell, for the conversation that handed it out: a question that
 * conversation cannot answer itself, a wait that goes on only by the person's word, and how an exchange the person started in it ended. How the
 * work itself ended goes back to that conversation, whose own end is told by its plugin. Null for all else, and for what the plugin that
 * took the part tells (`WorkExecutorRunStart.caller_tells`).
 */
export async function newsOfPart({ adapter, boards, returns, takers }: { readonly adapter: AgentRuntimeAdapter; readonly boards: AgentConversationBoardPort; readonly returns: DispatchReturns; readonly takers?: DispatchTakers }, part: DispatchConversation): Promise<WorkExecutorNews | null> {
  const { news, look_first } = await newsHere(adapter, part.space, part.session_id!) ?? {}, waits = news?.what === "asks" || news?.what === "held";
  if (news?.what === "asks" && !await returns.asksPerson(part)) return null;
  // One broken off in the middle of something is looked at by the person before anything goes on, there or above: nobody else tells them of it.
  if (look_first) return news!;
  if (part.taken) {
    // What it waited for is over and it did not go on: only that plugin knows whether it still may.
    if (!waits && (news || !(await openThere(adapter, part.space, part.session_id!))?.wait?.settled_at)) return null;
    const { for_caller } = await takers!.read(part.space, part.taken);
    return for_caller && callerTells(for_caller, ["asks"]) ? news ?? for_caller : null;
  }
  if (!news) return null;
  return waits || openedByPerson(boards.handouts.session(part.session_id!)?.rounds ?? []) ? news : null;
}
