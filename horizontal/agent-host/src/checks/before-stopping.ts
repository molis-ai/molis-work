import { AGENT_UNSETTLED_COMMANDS_TOLD, type AgentUnsettledItem } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { unsettledKey, unsettledWork, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { pieceFrom, readPiece, type WorkPorts } from "./work-rounds.js";
import { commandsOf, type WorkStandings } from "./work-standing.js";

/**
 * The look before a conversation's round ends (115-7): what the records still show of the files changed since the person last wrote. It is told to the
 * model once for each thing, and the model decides. Nobody is asked, nothing is run and no model judges it.
 */

/** One that only answers with what was known before the change says nothing new: it goes along with the rest, and asks for no reply alone. */
const asksForOne = (item: AgentUnsettledItem) => item.what !== "command" || !item.failed_before;

/** `more`: how many commands besides did not succeed, where there are too many to name. */
export interface Unsettled { readonly items: readonly AgentUnsettledItem[]; readonly more?: number }

/** What is to be said now, and none of what was said already in this piece of work. No items: the round may end. */
export async function unsettledNow(ports: WorkPorts, standings: Pick<WorkStandings, "before">, { session_id, run_id }: AgentRunRef): Promise<Unsettled> {
  const rounds = (await ports.rounds(session_id)).filter(one => !one.refused), at = rounds.findIndex(one => one.run_id === run_id);
  if (at < 0) return { items: [] };
  const from = pieceFrom(rounds, at), read = await readPiece(ports, session_id, rounds.slice(from, at + 1)), stopped = read.some(one => one.stopped);
  // Each with what stood before it, as the page has it: the same round is told of alike in both.
  const work = await Promise.all(read.map(async one => { const before = await standings.before(one.run.ref, commandsOf(one)); return before ? { ...one, run: { ...one.run, before } } : one; }));
  const said = work.flatMap(({ run }, round) => run.turns.flatMap(({ reminder, sequence }) => reminder?.kind === "unsettled" ? [{ ...reminder, round, sequence: sequence ?? Infinity }] : [])), told = new Set(said.flatMap(({ items }) => items.map(unsettledKey)));
  // Once there were too many commands to name, the model goes by its own steps for those it had run by then: naming the next few each time it ends would
  // keep it from ending. One it has run since is news.
  const counted = said.filter(one => one.more).at(-1), since = (command: string) => !counted || work.some(({ run, children = [] }, round) => round > counted.round && [run, ...children.map(child => child.run)].some(({ activity }) => activity.some(item => item.target === command))
    || round === counted.round && run.activity.some(item => item.target === command && (item.sequence ?? -1) > counted.sequence));
  // Looking at the changes may be what they stopped, so nothing is asked to be run after it, as after a command they declined.
  const items = unsettledWork(work).filter(item => !told.has(unsettledKey(item)) && !(stopped && item.what === "unchecked") && !(item.what === "command" && !since(item.command)));
  if (!items.some(asksForOne)) return { items: [] };
  // The newest matter most, and those that had failed before least.
  const commands = items.filter(item => item.what === "command"), named = new Set([...commands].reverse().sort((one, other) => Number(asksForOne(other)) - Number(asksForOne(one))).slice(0, AGENT_UNSETTLED_COMMANDS_TOLD));
  const more = commands.length - named.size;
  return { items: items.filter(item => item.what !== "command" || named.has(item)), ...(more ? { more } : {}) };
}
