import { AGENT_UNSETTLED_COMMANDS_TOLD, type AgentUnsettledItem } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { unsettledKey, unsettledWork, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { brokenBefore, pieceFrom, readPiece, type WorkPorts } from "./work-rounds.js";

/**
 * The look before a conversation's round ends (115-7): what the records still show of the files changed since the person last wrote. It is told to the
 * model once for each thing, and the model decides. Nobody is asked, nothing is run and no model judges it.
 */

/** One that only answers with what was known before the change says nothing new: it goes along with the rest, and asks for no reply alone. */
const asksForOne = (item: AgentUnsettledItem) => item.what !== "command" || !item.failed_before;

/** `more`: how many commands besides did not succeed, where there are too many to name. */
export interface Unsettled { readonly items: readonly AgentUnsettledItem[]; readonly more?: number }

/** What is to be said now, and none of what was said already in this piece of work. No items: the round may end. */
export async function unsettledNow(ports: WorkPorts, { session_id, run_id }: AgentRunRef): Promise<Unsettled> {
  const rounds = (await ports.rounds(session_id)).filter(one => !one.refused), at = rounds.findIndex(one => one.run_id === run_id);
  if (at < 0) return { items: [] };
  const from = pieceFrom(rounds, at), work = await readPiece(ports, session_id, rounds.slice(from, at + 1)), stopped = work.some(one => one.stopped);
  const said = work.flatMap(({ run }) => run.turns.flatMap(({ reminder }) => reminder?.kind === "unsettled" ? [reminder] : [])), told = new Set(said.flatMap(({ items }) => items.map(unsettledKey)));
  // Looking at the changes may be what they stopped, so nothing is asked to be run after it, as after a command they declined. Once there were too many
  // commands to name, the model goes by its own steps for them: naming the next few each time it ends would keep it from ending.
  const left = unsettledWork(work).filter(item => !told.has(unsettledKey(item)) && !(stopped && item.what === "unchecked") && !(item.what === "command" && said.some(one => one.more)));
  const known = left.flatMap(item => item.what === "command" && item.failed_before ? [item.command] : []);
  const broken = known.length ? await brokenBefore(ports, session_id, rounds, from, known, work.at(-1)?.run.frozen.directory?.canonical_path) : undefined;
  const items = left.map((item): AgentUnsettledItem => { if (item.what !== "command" || !broken?.has(item.command)) return item; const { failed_before: _theirs, ...own } = item; return own; });
  if (!items.some(asksForOne)) return { items: [] };
  // The newest matter most, and those that had failed before least.
  const commands = items.filter(item => item.what === "command"), named = new Set([...commands].reverse().sort((one, other) => Number(asksForOne(other)) - Number(asksForOne(one))).slice(0, AGENT_UNSETTLED_COMMANDS_TOLD));
  const more = commands.length - named.size;
  return { items: items.filter(item => item.what !== "command" || named.has(item)), ...(more ? { more } : {}) };
}
