import type { MemoryNameGiven } from "@molis-ai/molis-work-contracts/services/memory";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";

/** Something an AI may have named with the person's habits at hand (`memory-habits.ts`). */
export type NamedThing = Pick<MemoryNameGiven, "by" | "project_id" | "kind" | "id">;
const dropping = homeBinding<(thing: NamedThing) => void>("memory-names");
export const bindNamedThings = (home: string, drop: (thing: NamedThing) => void): (() => void) => dropping.bind(home, drop);

/** It was deleted: what it was called goes with it. */
export function namedThingGone(home: string, thing: NamedThing): void {
  try { dropping.get(home)?.(thing); } catch (error) { hostLog.warn("memory", "name_not_dropped", error); }
}
