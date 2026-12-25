import type { ActionDefinition, ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient, AgentMemoryTools } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_PROVIDER_ID, memoryActions, memoryLine } from "@molis-ai/molis-work-contracts/services/memory";

type Control = Parameters<AgentMemoryTools["list"]>[0];
const refOf = ({ capability_id }: { readonly capability_id: string }) => ({ capability_id, provider_id: MEMORY_PROVIDER_ID });

/**
 * What a plugin's round is given of the person's memory: to look up what is kept, and to ask to keep something. Both are the memory actions
 * the round's own call may use, asked again at each use, so what closes those to it (the plugin off here, its Character's tools, the person's
 * switches for AI work) closes these. What an Agent asks to keep only waits for the person: nothing here changes what is kept.
 */
export async function roundMemory(client: AgentActionClient, here: string | null): Promise<AgentMemoryTools | undefined> {
  const usable = async (action: ActionReference) => (await client.discoverOne?.(action))?.availability.available === true;
  const [reads, asks] = await Promise.all([usable(refOf(memoryActions.list)), usable(refOf(memoryActions.write))]);
  if (!reads) return undefined;
  const use = <Input, Output>(action: ActionDefinition<Input, Output>, input: Input, { signal }: Control) =>
    client.invoke(refOf(action), input, signal, { assert_current: () => signal.throwIfAborted() }) as Promise<Output>;
  return {
    async list(call, asked = {}) {
      const { directory, items } = await use(memoryActions.list, { states: ["active"], ...asked }, call);
      return { ...(directory ? { directory } : {}), items: items.map(one => memoryLine(one, here)) };
    },
    ...(asks ? { async remember(asked: Parameters<NonNullable<AgentMemoryTools["remember"]>>[0], call: Control) {
      const { outcome, candidate, memory, incognito } = await use(memoryActions.write, asked, call);
      if (candidate) return { memory_id: "", candidate_id: candidate.candidate_id, note: "memoryWaits" as const };
      if (incognito) return { memory_id: "", note: "memoryIncognito" as const };
      if (outcome === "refused" || !memory) throw new ActionError("memory.forbidden", "Memory service refused the write", { text_key: "common.error.forbidden" });
      if (memory.state === "active") return { memory_id: memory.memory_id, note: "memoryDuplicate" as const };
      return { memory_id: memory.memory_id, note: "memoryDisabled" as const };
    } } : {}),
  };
}

/** What a round and its sub-tasks were shown of the person's memories by looking them up. */
export interface RoundLookups {
  /** The memory tools of the round, or of one of its sub-tasks, noting what each look-up answered with. */
  through(tools: AgentMemoryTools, of?: "sub-task"): AgentMemoryTools;
  /** Throws once the person took one of them back from this round. */
  assertCurrent(): void;
}

/**
 * The runtime takes back a memory it put into a round itself, but not the answer of a tool: once the person takes back one that was looked up,
 * the round and its sub-tasks send nothing more (C-09). Kept with the round, never by conversation: a sub-task may outlive its round, and the
 * next round of that conversation answers only for what it looks up itself.
 */
export function roundLookups(assertCurrent: ((memoryIds: readonly string[]) => void) | undefined): RoundLookups {
  const own = new Set<string>(), handed = new Set<string>();
  return {
    through: (tools, of) => {
      const { erase } = tools, held = of ? handed : own;
      return { ...tools, shown: ids => { for (const id of ids) held.add(id); },
        // Taken out on the person's asking in this very round, which goes on to say so with what is left; a sub-task that looked it up has the words still.
        ...(erase ? { erase: async (...asked: Parameters<typeof erase>) => { const result = await erase(...asked);
          if (result.erased) { held.delete(asked[0].memory_id); if (result.memory_id) held.add(result.memory_id); } return result; } } : {}) };
    },
    assertCurrent: () => { if (own.size || handed.size) assertCurrent?.([...new Set([...own, ...handed])]); },
  };
}
