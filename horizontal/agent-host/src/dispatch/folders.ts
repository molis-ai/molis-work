import { agentRoundOver, type AgentRunPhase, type AgentRunRef, type AgentRunView, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "../index.js";
import type { DispatchSlots } from "./slots.js";

/** Nothing is being changed while a round only waits for the person's answer. */
const ASKS: readonly AgentRunPhase[] = ["awaiting-input", "paused"];

/** The project's folder a round may change files in; none for one that only reads, and for one in a worktree of its own. */
export function folderChangedBy({ frozen }: Pick<AgentRunView, "frozen">): string | undefined {
  const at = frozen.execution === "read-only" ? undefined : frozen.directories?.execution;
  return at?.kind === "folder" && frozen.directories!.read_write.includes(at.workspace_id) ? at.workspace_id : undefined;
}

/**
 * Tells the line which rounds are at work in which folder, whoever's they are: another AI tool on this computer, which nothing here can hold back once
 * it runs, begins in a folder only while none of them is (`DispatchSlots.behindRound`).
 */
export function followFolders(host: Pick<AgentHost, "hearBegun" | "adapter">, slots: () => DispatchSlots, failed: (run: string, error: unknown) => void): () => void {
  const follow = async (adapter: Pick<AgentRuntimeAdapter, "read" | "readSession" | "observe">, run: AgentRunRef): Promise<void> => {
    const place = folderChangedBy(await adapter.read(run));
    if (place === undefined) return;
    const { owner: { plugin_id } } = await adapter.readSession({ runtime_id: "prologue", session_id: run.session_id }), who = { session_id: run.session_id, plugin_id };
    let off: (() => void) | undefined, over = false;
    off = adapter.observe(run, view => {
      if (over) return;
      over = agentRoundOver(view);
      if (over || ASKS.includes(view.phase)) slots().departs(place, run.run_id); else slots().arrives(place, run.run_id, who);
      if (over) off?.();
    });
    if (over) off();
  };
  return host.hearBegun(run => { void follow(host.adapter("prologue"), run).catch(error => { failed(run.run_id, error); }); });
}
