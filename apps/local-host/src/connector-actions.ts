import type { ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { connectorAccountActionProvider, connectorPluginSlotSwitch, connectorPluginSlotUsages, connectorSetupAction } from "@molis-ai/molis-work-service-connectors";
import { modelConnectionUsages, modelConnectionUsagesHandler, modelProviderSwitch, modelProviderSwitchHandler } from "@molis-ai/molis-work-service-models";
import { webSearchActions, webSearchHandlers } from "./web-search-actions.js";

type Named = { readonly capability_id: string };
const placed = <T extends Named>(list: readonly T[], before: Named, ...added: readonly T[]): T[] =>
  list.flatMap(item => item.capability_id === before.capability_id ? [...added, item] : [item]);

/**
 * The connections' own actions, and those of the Host's two parts that work through a connection: the models' keys and the web search. A
 * model stands before the plugins: the page of an account lists its uses, and a switch moves them, in the order the actions are given here.
 */
export function connectionsActionProvider(...[home, ...rest]: Parameters<typeof connectorAccountActionProvider>): ActionProviderRegistration {
  const connections = connectorAccountActionProvider(home, ...rest);
  return {
    ...connections,
    definitions: placed(placed(placed(connections.definitions, connectorPluginSlotUsages, modelConnectionUsages), connectorPluginSlotSwitch, modelProviderSwitch),
      connectorSetupAction, ...Object.values(webSearchActions)),
    handlers: [...connections.handlers, modelConnectionUsagesHandler(home), modelProviderSwitchHandler(home), ...webSearchHandlers(home)],
  };
}
