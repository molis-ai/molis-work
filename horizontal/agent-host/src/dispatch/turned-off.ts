import { isTerminalAgentPhase, type AgentRunRef, type AgentRuntimeAdapter, type AgentSessionOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import { stopThere } from "./hand-over.js";
import { checked, inHandoutEffect, openSteps, partSteps } from "./parts.js";
import { within } from "../within.js";
import type { DispatchTakers } from "./port.js";

/** How long the next part waits for one to end, from the asking of its plugin to stop it to the end of that round. */
const ENDS_WITHIN_MS = 10_000;

/** What ending the parts of a plugin that is off needs of the Host. */
export interface TurnedOffPorts {
  readonly takers: Pick<DispatchTakers, "control">;
  /** What the person was told of a part is over. */
  over(of: { readonly title: string }, part: { readonly id: string; readonly title: string }): void;
  failed(part: string, error: unknown): void;
}

/**
 * A plugin was turned off, taken out of the project or removed: what others took of its work and are still at ends (C-09), whether or not anything of it
 * runs now. What its own roles are at ends with its installation. Nothing any of them asks is waited for any more, and what the person has going on in
 * a conversation that was taken stays theirs. One part that cannot be stopped, or whose plugin does not answer, keeps no other going: it is said, and what
 * comes of it later still ends its step.
 */
export async function endHandedOut(adapter: AgentRuntimeAdapter, owner: AgentSessionOwner, ports: TurnedOffPorts): Promise<void> {
  const { handouts } = adapter.collaboration!.boards!;
  for (const giver of await handouts.parents(owner)) for (const { part_id, node_id } of handouts.of(giver)) {
    try { await within(ENDS_WITHIN_MS, () => endPart(adapter, owner, giver, part_id, node_id, ports)); } catch (error) { ports.failed(part_id, error); }
  }
}

async function endPart(adapter: AgentRuntimeAdapter, { project_id: space, actor_id }: AgentSessionOwner, giver: string, part_id: string, node_id: string, { takers, over }: TurnedOffPorts): Promise<void> {
  const boards = adapter.collaboration!.boards!, of = boards.handouts.session(giver), at = boards.handouts.session(part_id), taken_as = at?.handed_from?.taken_as;
  if (!of?.board || !at) return;
  over({ title: of.title }, { id: part_id, title: at.title });
  const open = async () => openSteps(partSteps(await boards.read(of.board!), node_id));
  if (taken_as === undefined || !(await open()).length) return;
  const control = checked(() => {});
  let stopped: AgentRunRef | undefined;
  await stopThere(adapter, { takers, actor_id }, { space, session_id: part_id, taken: { plugin_id: at.owner.plugin_id, session_id: taken_as } }, control, "part", run => { stopped = run; });
  if (stopped) await ended(adapter, stopped);
  for (const step of await open()) await inHandoutEffect(adapter, control, () => boards.end({ taskboard_id: of.board!, node_id: step.node_id, note: "This subtask was stopped", actor_id }));
}

const ended = (adapter: Pick<AgentRuntimeAdapter, "observe">, run: AgentRunRef) => new Promise<void>(resolve => {
  let off = () => {};
  off = adapter.observe(run, ({ phase }) => { if (isTerminalAgentPhase(phase)) { resolve(); queueMicrotask(() => off()); } });
});
