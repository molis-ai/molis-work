import { bindActionHandler, type ActionHandlerBinding, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONTEXT_ITEM_IDS, PLUGIN_CONTEXT_PROVIDER_ID, pluginContextActions, pluginTurnAction, type PluginContextItem, type PluginContextRead } from "@molis-ai/molis-work-contracts/platform/plugin-context";

/**
 * The context column of the action directory (`plugin-context.ts`). It keeps nothing and knows no owner: each item is read through the
 * reader the entry of this call was given (`context_reader`). Who may read is the permission service's answer, asked before this runs and
 * again once the item is read, so a switch the person turns off meanwhile holds (C-09).
 */
export function pluginContextProvider(): ActionProviderRegistration {
  const bind = <K extends PluginContextItem>(id: K): ActionHandlerBinding => bindActionHandler(pluginContextActions[id], async (page, caller) => {
    const read = caller.context_reader?.[id] as PluginContextRead<K> | undefined, value = await read?.(page, caller.actor_id) ?? null;
    await caller.beforeEffect();
    return { value };
  });
  return { provider: { provider_id: PLUGIN_CONTEXT_PROVIDER_ID, title: "Context", title_text: { owner: "workbench", key: "workbench.provider.context" }, kind: "system" },
    definitions: [...Object.values(pluginContextActions), pluginTurnAction],
    handlers: [...PLUGIN_CONTEXT_ITEM_IDS.map(bind), bindActionHandler(pluginTurnAction, async (_input, caller) => ({ value: await caller.context_reader?.turn?.() ?? null }))] };
}
