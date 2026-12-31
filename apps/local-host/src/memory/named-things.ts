import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { MemoryNameGiven } from "@molis-ai/molis-work-contracts/services/memory";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";

/** Something an AI may have named (`memory-habits.ts`). */
export type NamedThing = Pick<MemoryNameGiven, "by" | "project_id" | "kind" | "id">;
interface NamedThings { gone(thing: NamedThing): void; changed(thing: NamedThing, by: "person" | "ai"): void }
const watching = homeBinding<NamedThings>("memory-names");
export const bindNamedThings = (home: string, watch: NamedThings): (() => void) => watching.bind(home, watch);

/** It was deleted: what it was called goes with it. */
export function namedThingGone(home: string, thing: NamedThing): void {
  try { watching.get(home)?.gone(thing); } catch (error) { hostLog.warn("memory", "name_not_dropped", error); }
}
/** An action that ended well changed it: what is told is only whose hand it was. A plugin's own and the platform's are nobody's. */
export function namedThingChanged(home: string, thing: NamedThing, caller: ActionCallContext): void {
  const by = isDirectLocalPerson(caller) ? "person" : ["assistant", "mcp_client", "scheduled_task", "workflow"].includes(caller.principal?.kind ?? "") || caller.runtime_session_id ? "ai" : undefined;
  if (by) try { watching.get(home)?.changed(thing, by); } catch (error) { hostLog.warn("memory", "rename_not_noted", error); }
}
