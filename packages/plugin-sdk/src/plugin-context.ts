import type { BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONTEXT_PROVIDER_ID, pluginContextActions, pluginTurnAction, type PluginContextItem, type PluginContextValue, type PluginTurnFacts } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isActionError } from "./errors.js";

/**
 * Reads one item of what the person is working on, from inside the action that is running for them. `null`: there is no such thing here
 * (no AI turn, or a turn without it). `undefined`: the person keeps it from this plugin; go on without it and do not ask again in a loop.
 * `conversation`, `files` and `materials` come in pages.
 */
export async function readPluginContext<K extends PluginContextItem>(actions: Pick<BoundActionClient, "invoke">, item: K, page: PageRequest = {}): Promise<PluginContextValue<K> | null | undefined> {
  try {
    return (await actions.invoke({ ...pluginContextActions[item], provider_id: PLUGIN_CONTEXT_PROVIDER_ID }, page)).value;
  } catch (error) {
    if (isActionError(error, "actions.plugin_permission")) return undefined;
    throw error;
  }
}

/**
 * Reads the current turn's model, reply language and time zone (`context.turn.read`). Returns `null` outside a turn.
 */
export async function readPluginTurn(actions: Pick<BoundActionClient, "invoke">): Promise<PluginTurnFacts | null> {
  return (await actions.invoke({ ...pluginTurnAction, provider_id: PLUGIN_CONTEXT_PROVIDER_ID }, {})).value;
}
