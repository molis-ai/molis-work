import { actionReachesNetwork, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { externalEffectOf } from "@molis-ai/molis-work-service-evaluation";
import { hostServiceEffect } from "./plugin-callers.js";

/** A permission with which something leaves the room: the network, an account of the person's, or another program on this computer. */
export const leavesRoom = (permission: string): boolean => {
  const effect = hostServiceEffect(permission);
  return effect === "exec" || effect === "external_send" || permission === "web_search:query" || permission === "local:network"
    || ["network.", "network:", "connector.", "connectors:"].some(prefix => permission.startsWith(prefix));
};

/** What a room gives nobody: what leaves it, and a look at this computer itself, which is the person's whatever Home asks. */
export const closedInRoom = (permission: string): boolean => leavesRoom(permission) || hostServiceEffect(permission) === "local_read";

/**
 * Determines whether an action can reach outside the room (`S-evaluation-isolation`, `S-studio-sandbox-contained`):
 * blocks all external reachability even when `effect === "read"` (what the platform itself counts as reaching the network,
 * `actionReachesNetwork`, or a permission that does or that runs another program), plus anything `externalEffectOf` blocks.
 */
export function roomExternalReachOf(view: ActionView | undefined): string | null {
  const effectBlock = externalEffectOf(view);
  if (effectBlock) return effectBlock;
  if (!view) return "isolated_replay_blocks_undeclared_action";
  if (view.action.external === true) return "evaluation_room_blocks_external_declared_action";
  if (view.provider.kind === "mcp") return "evaluation_room_blocks_mcp_action";
  if (actionReachesNetwork(view) || view.action.permissions.some(leavesRoom)) return "evaluation_room_blocks_external_permissioned_action";
  return null;
}

/** Whether an action does in a room nothing of what it does for the person: it leaves the room, or looks at this computer. */
export const untriedInRoom = (view: ActionView): boolean => roomExternalReachOf(view) !== null || view.action.permissions.some(closedInRoom);
