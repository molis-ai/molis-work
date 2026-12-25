import type { ActionDefinition, ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient, AgentMemoryTools } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_PROVIDER_ID, memoryActions, memoryLine } from "@molis-ai/molis-work-contracts/services/memory";

type Control = Parameters<AgentMemoryTools["list"]>[0];
const refOf = ({ capability_id }: { readonly capability_id: string }) => ({ capability_id, provider_id: MEMORY_PROVIDER_ID });

/**
 * What a plugin's round is given of the person's memory: to look up what is kept, and to ask to keep something. Both are the memory actions
 * the round's own call may use, asked again at each use, so what closes those to it (the plugin off here, its Character's tools, the person's
 * switches for AI work) closes these. `told`: which memories an answer has in it. What an Agent asks to keep only waits for the person: nothing here changes what is kept.
 */
export async function roundMemory(client: AgentActionClient, here: string | null, told?: (memoryIds: readonly string[]) => void): Promise<AgentMemoryTools | undefined> {
  const usable = async (action: ActionReference) => (await client.discoverOne?.(action))?.availability.available === true;
  const [reads, asks] = await Promise.all([usable(refOf(memoryActions.list)), usable(refOf(memoryActions.write))]);
  if (!reads) return undefined;
  const use = <Input, Output>(action: ActionDefinition<Input, Output>, input: Input, { signal }: Control) =>
    client.invoke(refOf(action), input, signal, { assert_current: () => signal.throwIfAborted() }) as Promise<Output>;
  return {
    async list(call, asked = {}) {
      const { directory, items } = await use(memoryActions.list, { states: ["active"], ...asked }, call);
      told?.(items.map(one => one.memory_id));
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
