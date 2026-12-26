import { agentRoundOver, type AgentRunRef, type AgentRuntimeAdapter, type AgentSessionOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import { stopThere } from "./hand-over.js";
import { checked, inHandoutEffect, openSteps, partSteps, unsent } from "./parts.js";
import { within } from "../within.js";
import type { DispatchTakers } from "./port.js";

/** How long a part is waited for, from the asking of its plugin to stop it to the end of that round. */
const ENDS_WITHIN_MS = 10_000;

/** What ending the parts of a plugin that is off needs of the Host. */
export interface TurnedOffPorts {
  readonly takers: Pick<DispatchTakers, "control">;
  /**
   * Whether a plugin is off in that project now: turned off, taken out of it or removed; for the one that handed a part out also when the person no longer
   * lets its AI work. One that only sleeps is not, nor one that waits to be let work again on what it took: that is held for the person there.
   */
  isOff(plugin: Pick<AgentSessionOwner, "plugin_id" | "project_id">, as: "giver" | "taker"): boolean;
  /** What the person was told of a part, for the conversation of `giver` that handed it out, is over. */
  over(giver: AgentSessionOwner, of: { readonly title: string }, part: { readonly id: string; readonly title: string }): void;
  failed(part: string, error: unknown): void;
}

/**
 * Where a plugin's AI may work no more, what it handed to another plugin is stopped there (C-09), and what a plugin that is off had taken did not get done, so
 * that whoever handed it out waits for it no more: whether or not anything of it runs now. What its own roles are at ends
 * with its rounds. What the person has going on in a conversation that was taken stays theirs. Answers one look at all of them. A part that cannot be
 * stopped, or whose plugin does not answer, keeps no other going: it is said, and what comes of it later still ends its step.
 */
export function partsOfTurnedOff(adapter: AgentRuntimeAdapter, ports: TurnedOffPorts): () => Promise<void> {
  const { handouts } = adapter.collaboration!.boards!;
  /** The parts being ended, one ending of each at a time: whether it is to be looked at once more after that. */
  const ending = new Map<string, boolean>();
  const end = async (at: Taken): Promise<void> => {
    const key = JSON.stringify([at.giver, at.node_id]), busy = ending.has(key);
    ending.set(key, busy);
    if (busy) return;
    try {
      do { ending.set(key, false); await within(ENDS_WITHIN_MS, () => endPart(adapter, at, ports)); } while (ending.get(key));
    } catch (error) { ports.failed(at.part, error); } finally { ending.delete(key); }
  };
  return async () => { await Promise.all((await handouts.taken()).map(end)); };
}

type Taken = Awaited<ReturnType<NonNullable<NonNullable<AgentRuntimeAdapter["collaboration"]>["boards"]>["handouts"]["taken"]>>[number];

async function endPart(adapter: AgentRuntimeAdapter, { giver, part, node_id }: Taken, { takers, isOff, over }: TurnedOffPorts): Promise<void> {
  const boards = adapter.collaboration!.boards!, { handouts } = boards, of = handouts.session(giver), at = handouts.session(part);
  if (!of?.board || !at?.handed_from?.taken_as) return;
  const { owner, board } = of, handedOut = isOff(owner, "giver"), taken = isOff(at.owner, "taker"), control = checked(() => {});
  if (!handedOut && !taken) return;
  if (handedOut) over(owner, { title: of.title }, { id: part, title: at.title });
  // One that is off has nothing left running that could be asked to stop.
  if (!taken) {
    let stopped: AgentRunRef | undefined;
    await stopThere(adapter, { takers, actor_id: owner.actor_id }, { space: owner.project_id, session_id: part, taken: { plugin_id: at.owner.plugin_id, session_id: at.handed_from.taken_as } }, control, "part", run => { stopped = run; });
    if (stopped) await ended(adapter, stopped);
  }
  for (const step of openSteps(partSteps(await boards.read(board), node_id)))
    await inHandoutEffect(adapter, control, () => boards.end({ taskboard_id: board, node_id: step.node_id, note: "This subtask was stopped", ...(handedOut ? { actor_id: owner.actor_id } : { failed: true as const }) }));
  const waiting = handouts.of(giver).find(one => one.node_id === node_id && one.pending);
  if (waiting) await handouts.write(giver, waiting.part_id, now => now && unsent(now));
}

const ended = (adapter: Pick<AgentRuntimeAdapter, "observe">, run: AgentRunRef) => new Promise<void>(resolve => {
  let off = () => {};
  off = adapter.observe(run, view => { if (agentRoundOver(view)) { resolve(); queueMicrotask(() => off()); } });
});
