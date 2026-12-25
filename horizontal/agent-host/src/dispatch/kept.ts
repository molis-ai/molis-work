import type { AgentConversationBoardPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { isTerminalAgentPhase, type AgentRunPhase, type AgentRunRef, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { takenFor } from "./hand-over.js";

/**
 * Has a plugin run in its project until released, started when it only sleeps. Null for one that is turned off, taken out of the project or gone, and
 * as `giver` for one that may start no rounds: it is not started, and nothing of what it handed out goes on (C-09). It throws where a start failed.
 */
export type KeepUp = (space: string, plugin_id: string, as: "giver" | "taker") => Promise<Lease | null>;
interface Lease { release(): void }
export interface PartKeeper { readonly keepUp: KeepUp; /** A plugin that is on could not be started for a round, or a round of one that is off not be stopped. */ failed(session: string, error: unknown): void }

/** The round stands still until the person does something, which can take days. */
const WAITS_FOR_PERSON: readonly AgentRunPhase[] = ["awaiting-input", "awaiting-review", "paused"];

/**
 * Who a round in a conversation another plugin took needs there while it is on: the plugin that does it, which nobody else keeps with the project
 * closed; and, for a round of the part, the one that handed it out, which hears what it asks and how it ends. That one is let go while the round waits
 * for the person, and is there again as soon as it goes on. The Host starts every such round, whatever led to it, so this holds for all of them.
 */
export async function keptFor(boards: AgentConversationBoardPort, keep: KeepUp, session: string, { space, plugin_id, part }: { readonly space: string; readonly plugin_id: string; readonly part: boolean }) {
  // Whose part it is has to be told for one of its rounds. What the person starts there themselves is theirs all the same.
  const from = await takenFor(boards, session).catch(error => { if (part) throw error; return undefined; });
  if (!from) return undefined;
  const giver = part ? () => keep(space, from.plugin_id, "giver") : undefined, taker = await keep(space, plugin_id, "taker").catch(() => undefined);
  let up: Promise<Lease | null | undefined> | undefined;
  try {
    const held = giver && await giver();
    if (held === null) throw agentErrors.delegation_ended("The plugin this part is for is off", { key: "workbench.agent-host.error.grant-ended" });
    up = held && Promise.resolve(held);
  } catch (error) { taker?.release(); throw error; }
  const letGo = (held = up) => { if (held === up) up = undefined; void held?.then(lease => lease?.release()); };
  return {
    /** The round did not start. */
    release() { letGo(); taker?.release(); },
    /** Until it is over. The giver is asked for anew at the start and at each turn the round takes: turned off meanwhile, the round is stopped. */
    follow(adapter: Pick<AgentRuntimeAdapter, "observe" | "control">, run: AgentRunRef, failed: (error: unknown) => void): void {
      let last: string | undefined, over = false, off = () => {};
      off = adapter.observe(run, ({ phase }) => {
        const now = isTerminalAgentPhase(phase) ? "over" : WAITS_FOR_PERSON.includes(phase) ? "waits" : "works";
        if (over || now === last) return;
        last = now; over = now === "over";
        const before = up;
        up = giver?.().then(held => { if (held === null && !over) void adapter.control(run, { kind: "stop" }).catch(failed); return held; }, error => { failed(error); return undefined; });
        letGo(before);
        if (now !== "works") letGo();
        if (over) { taker?.release(); off(); }
      });
      if (over) off();
    },
  };
}
