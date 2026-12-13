import type { ActionCallContext, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import { SEARCH_PROVIDER_ID, searchActions } from "@molis-ai/molis-work-contracts/services/search";

/**
 * Sole trusted platform parent action allowed for direct-human Shelf reads (Ruling A1 / P1-02):
 * `⌘K` (`system.search` / `search.open`) opening a hit directly on behalf of the local person.
 * Every other parent action, plugin enclosure, delegation, scene binding, or non-human caller is refused.
 */
function isAllowedShelfParentAction(parent: unknown): boolean {
  if (parent === undefined) return true;
  if (!parent || typeof parent !== "object") return false;
  const candidate = parent as Partial<ExactActionReference>;
  return candidate.provider_id === SEARCH_PROVIDER_ID && candidate.capability_id === searchActions.open.capability_id;
}

/** Only a person acting directly (or via trusted `system.search` `search.open`) may read sensitive Shelf copies (C-03). */
export function isDirectShelfHuman(caller: ActionCallContext): boolean {
  return caller.audience === "user"
    && isDirectHuman(caller)
    && !caller.calling_plugin_uuid
    && isAllowedShelfParentAction("parent_action" in caller ? caller.parent_action : undefined)
    && !("enclosing_plugins" in caller && Array.isArray(caller.enclosing_plugins) && caller.enclosing_plugins.length > 0);
}
