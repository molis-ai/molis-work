import type { ActionCallContext, DeclaredChangeView } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { MemoryNameGiven } from "@molis-ai/molis-work-contracts/services/memory";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";

/** Something an AI may have named, or written (`memory-habits.ts`). */
export type NamedThing = Pick<MemoryNameGiven, "by" | "project_id" | "kind" | "id">;
/**
 * What an AI wrote of a thing by one action: all of it where the action made the thing, else what that action's own plugin tells of the change. `given`: texts a
 * model was given to work from, which stand in it as somebody else's.
 */
export interface AiWrote { readonly lines: "all" | DeclaredChangeView; readonly given?: readonly string[] }
/** `text`: whose words this put in it, "untold" where a model had a part in it and nothing says which are its own. `session_id`: the conversation an AI did it in. */
export interface ThingChange { readonly by: "person" | "ai"; readonly text: "person" | "untold" | AiWrote; readonly session_id?: string }
interface NamedThings { gone(thing: NamedThing): void; /** It came in changed from another device. */ synced(thing: NamedThing): void; changed(thing: NamedThing, change: ThingChange): void }
const watching = homeBinding<NamedThings>("memory-names");
export const bindNamedThings = (home: string, watch: NamedThings): (() => void) => watching.bind(home, watch);

/** It was deleted: what it was called goes with it. */
export function namedThingGone(home: string, thing: NamedThing): void {
  try { watching.get(home)?.gone(thing); } catch (error) { hostLog.warn("memory", "name_not_dropped", error); }
}
/** Another device changed it, and nobody here knows whose hand that was. */
export function namedThingSynced(home: string, thing: NamedThing): void {
  try { watching.get(home)?.synced(thing); } catch (error) { hostLog.warn("memory", "rename_not_noted", error); }
}
/** An action that ended well changed it: what is told is only whose hand it was. A plugin's own and the platform's are nobody's. */
export function namedThingChanged(home: string, thing: NamedThing, caller: ActionCallContext, how: { readonly wrote?: AiWrote; /** The action may have a model write, also where the person ran it. */ readonly by_model?: boolean } = {}): void {
  const by = isDirectLocalPerson(caller) ? "person" : ["assistant", "mcp_client", "scheduled_task", "workflow"].includes(caller.principal?.kind ?? "") || caller.runtime_session_id ? "ai" : undefined;
  if (by) try { watching.get(home)?.changed(thing, { by, text: by === "ai" || how.by_model ? how.wrote ?? "untold" : "person", ...(by === "ai" && caller.runtime_session_id ? { session_id: caller.runtime_session_id } : {}) }); } catch (error) { hostLog.warn("memory", "rename_not_noted", error); }
}
