import type { ActionDefinition, ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginConnectionServiceDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";

export interface ServiceActions extends Pick<PluginConnectionServiceDeclaration, "additional_scopes" | "scope_upgrade"> {
  actions: readonly { definition: ActionDefinition; handler: ActionHandlerBinding }[];
}
// discover-actions.mjs supplies the static imports for this module after TypeScript emits its declarations. Only the Manifests read the
// whole map; each plugin's worker imports its own service's actions (plugin.ts).
export declare const services: ReadonlyMap<string, ServiceActions>;
