import { actionReachesNetwork, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_FILE_IMPORT_ACTION } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { MAINLINE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/mainline";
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

/**
 * The parts of the platform that keep all they work on in the Home they run in: work items, and documents. Nothing else of the platform's own is done
 * in a room for a draft. A Host in an empty Home still runs on the person's computer, and what reads that (the rule files and conversations of other
 * AI tools, folders, programs) does not always say so in a permission: what is not known to stay inside stays out.
 */
const KEEPS_TO_ITS_HOME: ReadonlySet<string> = new Set([MAINLINE_PROVIDER_ID, ARTIFACT_FILE_IMPORT_ACTION.provider_id]);

/**
 * Whether nothing of what an action does can be tried in a room: it leaves the room or looks at this computer, it is about more than the one space
 * a room has (`space`, or a look from the personal space into the others), or it is not the person's to call, in whose name a room is asked.
 */
export const untriedInRoom = (view: ActionView): boolean => roomExternalReachOf(view) !== null || view.action.permissions.some(closedInRoom)
  || view.provider.kind === "system" && (!KEEPS_TO_ITS_HOME.has(view.provider.provider_id) || view.action.permissions.some(permission => permission.startsWith("workspace:")))
  || view.action.space !== undefined || view.capability_id.startsWith("mainline.elsewhere.") || !view.action.audiences.includes("user");
