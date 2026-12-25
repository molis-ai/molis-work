import type { MemoryCaller } from "./support.js";
import { usedIn } from "./spaces.js";

/** What an AI was told in so many words since its round began, by conversation. */
export interface MemoryToldPort {
  begins(sessionId: string): void;
  note(caller: MemoryCaller, memoryIds: readonly string[]): void;
  /** The AI changed this one itself: what it was told of it is no news to it. */
  settle(caller: MemoryCaller, memoryId: string): void;
  of(sessionId: string): { caller: MemoryCaller; memory_ids: ReadonlySet<string> } | undefined;
}

/** One for the whole Host: each call has a service of its own. Nothing is kept past the round, so nothing is written down. */
export function createMemoryTold(): MemoryToldPort {
  const told = new Map<string, { caller: MemoryCaller; memory_ids: Set<string> }>();
  return {
    begins: id => { told.delete(id); },
    note: (caller, memoryIds) => {
      if (caller.person || !caller.session_id || !memoryIds.length) return;
      const { signal: _signal, ...reader } = caller, held = told.get(caller.session_id);
      told.set(caller.session_id, { caller: reader, memory_ids: new Set([...held?.memory_ids ?? [], ...memoryIds]) });
    },
    settle: (caller, memoryId) => { if (!caller.person && caller.session_id) told.get(caller.session_id)?.memory_ids.delete(memoryId); },
    of: id => told.get(id),
  };
}

/**
 * Whether a round may still send what it looked up (`list`). The runtime takes back a memory it put into a round itself, but not the answer of
 * a tool: once the person forgets one of these, takes the project off it, or closes its card or this reader, the round sends nothing more (C-09).
 */
export function toldStands(told: NonNullable<ReturnType<MemoryToldPort["of"]>>, now: {
  isForgotten(memoryId: string): boolean; bindable: readonly string[]; opens(memoryId: string): boolean; spacesOf(memoryId: string): readonly string[];
}): boolean {
  const { caller, memory_ids } = told;
  if (!memory_ids.size) return true;
  if (!caller.spaces?.every(space => now.bindable.includes(space))) return false;
  return [...memory_ids].every(id => !now.isForgotten(id) && now.opens(id) && usedIn(now.spacesOf(id), caller.spaces));
}
