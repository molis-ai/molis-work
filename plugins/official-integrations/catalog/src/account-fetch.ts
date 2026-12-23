import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createAccountFetch } from "@molis-ai/molis-work-plugin-sdk";

/**
 * A worker's plugin definition, frozen. The Host checks the Manifest when it reads the package, so the worker does not check it again
 * (`definePlugin` would, and would bring the SDK's declaration checks into every plugin's bundle).
 */
export function pluginDefinition(definition: PluginDefinition): PluginDefinition {
  return Object.freeze(definition);
}

/** Routes provider HTTP calls strictly through `control.account.request(...)` so secrets never enter the worker. */
export const accountFetch = createAccountFetch;
