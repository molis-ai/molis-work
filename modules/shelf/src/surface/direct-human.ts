import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";

/** Only a person acting directly may read sensitive Shelf copies (C-03). */
export function isDirectShelfHuman(caller: ActionCallContext): boolean {
  return caller.audience === "user"
    && isDirectHuman(caller)
    && !("parent_action" in caller && caller.parent_action)
    && !("enclosing_plugins" in caller && Array.isArray(caller.enclosing_plugins) && caller.enclosing_plugins.length > 0);
}
