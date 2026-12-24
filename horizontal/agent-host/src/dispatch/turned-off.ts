import { isTerminalAgentPhase, type AgentRunRef, type AgentRuntimeAdapter, type AgentSessionOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import { stopThere } from "./hand-over.js";
import { checked, inHandoutEffect, openSteps, partSteps } from "./parts.js";
import type { DispatchTakers } from "./port.js";

/** How long a round being stopped is waited for before its step ends all the same. */
const STOPS_WITHIN_MS = 10_000;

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
 * a conversation that was taken stays theirs. One part that cannot be stopped keeps no other going.
 */
export async function endHandedOut(adapter: AgentRuntimeAdapter, owner: AgentSessionOwner, { takers, over, failed }: TurnedOffPorts): Promise<void> {
  const { boards } = adapter.collaboration!, { handouts } = boards!, { project_id: space, actor_id } = owner;
  for (const giver of await handouts.parents(owner)) {
    const of = handouts.session(giver);
    if (!of?.board) continue;
    for (const { part_id, node_id } of handouts.of(giver)) try {
      const at = handouts.session(part_id), taken_as = at?.handed_from?.taken_as;
      if (!at) continue;
      over({ title: of.title }, { id: part_id, title: at.title });
      const open = async () => openSteps(partSteps(await boards!.read(of.board!), node_id));
      if (taken_as === undefined || !(await open()).length) continue;
      const control = checked(() => {});
      let stopped: AgentRunRef | undefined;
      await stopThere(adapter, { takers, actor_id }, { space, session_id: part_id, taken: { plugin_id: at.owner.plugin_id, session_id: taken_as } }, control, "part", run => { stopped = run; });
      if (stopped) await ended(adapter, stopped);
      for (const step of await open()) await inHandoutEffect(adapter, control, () => boards!.end({ taskboard_id: of.board!, node_id: step.node_id, note: "This subtask was stopped", actor_id }));
    } catch (error) { failed(part_id, error); }
  }
}

const ended = (adapter: Pick<AgentRuntimeAdapter, "observe">, run: AgentRunRef) => new Promise<void>(resolve => {
  let off = () => {};
  const done = () => { clearTimeout(timer); resolve(); queueMicrotask(() => off()); }, timer = setTimeout(done, STOPS_WITHIN_MS);
  off = adapter.observe(run, ({ phase }) => { if (isTerminalAgentPhase(phase)) done(); });
});
