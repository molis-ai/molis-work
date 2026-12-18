import type { PluginDefinition, PluginExecutor, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginRefusalDoor } from "./plugin-refusal-door.js";

export class NativePluginExecutor implements PluginExecutor {
  async start(definition: PluginDefinition, context: PluginStartContext) {
    const refusals = pluginRefusalDoor(pluginTextOwner(definition.manifest).prefix, context);
    return { contribution: await refusals.guard(() => definition.start(context)) };
  }

  async stop(definition: PluginDefinition, context: PluginStartContext): Promise<void> {
    const refusals = pluginRefusalDoor(pluginTextOwner(definition.manifest).prefix, context);
    await refusals.guard(() => definition.stop?.(context));
  }
}
