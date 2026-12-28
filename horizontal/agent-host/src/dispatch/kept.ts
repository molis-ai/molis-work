import type { AgentConversationBoardPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentRoundOver, type AgentRunPhase, type AgentRunRef, type AgentRuntimeAdapter, type AgentSubagentsCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { takenFor } from "./hand-over.js";

/**
 * Has a plugin run in its project until released, started when it only sleeps. Null for one that is turned off, taken out of the project or gone, and
 * as `giver` for one whose AI may not work now: it is not started, and nothing of what it handed out goes on (C-09). It throws where a start failed.
 */
export type KeepUp = (space: string, plugin_id: string, as: "giver" | "taker") => Promise<Lease | null>;
interface Lease { release(): void }
export interface PartKeeper {
  /** The Host releases its leases before the Runtime it reads is closed. This is independent of a plugin going to sleep. */
  readonly closing: AbortSignal;
  readonly keepUp: KeepUp;
  /** A plugin that is on could not be started for a round, or a round of one that is off not be stopped. */
  failed(session: string, error: unknown): void;
  /** Whether a conversation was opened for work that another plugin's own call sent there (`services.agents`). */
  sentFor?(session: string): boolean;
}

/** The round stands still until the person does something, which can take days. */
const WAITS_FOR_PERSON: readonly AgentRunPhase[] = ["awaiting-input", "awaiting-review", "paused"];

/** The helpers a round sent off work on after its reply, under the same plugin (S-agent-handout): settled once none of them does. */
async function helpersOver(subagents: AgentSubagentsCapability | undefined, run: AgentRunRef, closing: AbortSignal): Promise<void> {
  if (!subagents?.subscribe || closing.aborted) return;
  const open = async () => (await subagents.list(run)).some(({ state }) => state === "running");
  let off: (() => void) | undefined, finish: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      finish = resolve;
      closing.addEventListener("abort", finish, { once: true });
      const look = () => { if (finish && !closing.aborted) void open().then(going => { if (!going) resolve(); }, reject); };
      const watch = async () => {
        if (!await open() || closing.aborted) return resolve();
        const detach = await subagents.subscribe!(run, look);
        // Closing or the last result may arrive before the subscription handle.
        if (!finish || closing.aborted) return detach();
        off = detach;
        look();
      };
      void watch().catch(reject);
    });
  } finally {
    if (finish) closing.removeEventListener("abort", finish);
    finish = undefined;
    off?.();
  }
}

/**
 * Who a round needs there while it is on: the plugin whose conversation it runs in, which nobody else keeps once nobody uses the project, and whose going
 * would cut it; and, for a round of a part another plugin took (`part`), the one that handed it out, which hears what it asks and how it ends. That one is
 * let go while the round waits for the person, and is there again as soon as it goes on. The Host starts every round, whatever led to it, so this holds
 * for all of them.
 */
export async function keptFor(boards: AgentConversationBoardPort | undefined, keeper: PartKeeper, session: string, { space, plugin_id, part }: { readonly space: string; readonly plugin_id: string; readonly part: boolean }) {
  const { keepUp: keep, closing } = keeper;
  const from = part && boards ? await takenFor(boards, session) : undefined;
  const giver = from && (() => keep(space, from.plugin_id, "giver")), taker = await keep(space, plugin_id, "taker").catch(() => undefined);
  let up: Promise<Lease | null | undefined> | undefined;
  try {
    const held = giver && await giver();
    if (held === null) throw agentErrors.delegation_ended("The plugin this part is for is off", { key: "workbench.agent-host.error.grant-ended" });
    up = held && Promise.resolve(held);
  } catch (error) { taker?.release(); throw error; }
  const replaceGiver = (next?: typeof up) => {
    const previous = up;
    up = next;
    void previous?.then(lease => lease?.release());
  };
  return {
    /** The round did not start. */
    release() { replaceGiver(); taker?.release(); },
    /** Until it is over. The giver is asked for anew at the start and at each turn the round takes: turned off meanwhile, the round is stopped. */
    follow(adapter: Pick<AgentRuntimeAdapter, "observe" | "control" | "subagents">, run: AgentRunRef): void {
      const failed = (error: unknown) => keeper.failed(run.session_id, error);
      let last: string | undefined, over = false, off = () => {};
      off = adapter.observe(run, view => {
        const { phase } = view, now = agentRoundOver(view) ? "over" : WAITS_FOR_PERSON.includes(phase) ? "waits" : "works";
        if (over || now === last) return;
        last = now; over = now === "over";
        replaceGiver(giver?.().then(held => { if (held === null && !over) void adapter.control(run, { kind: "stop" }).catch(failed); return held; }, error => { failed(error); return undefined; }));
        if (now !== "works") replaceGiver();
        if (over) { off(); void helpersOver(adapter.subagents, run, closing).catch(failed).finally(() => taker?.release()); }
      });
      if (over) off();
    },
  };
}
