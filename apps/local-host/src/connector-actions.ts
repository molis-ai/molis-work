import type { ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { connectorAccountActionProvider } from "@molis-ai/molis-work-service-connectors";
import { modelConnectionUsages, modelConnectionUsagesHandler, modelProviderSwitch, modelProviderSwitchHandler } from "./model-provider-setup.js";
import { webSearchActions, webSearchHandlers } from "./web-search-actions.js";

/** The connections' own actions, and those of the Host's two parts that work through a connection: the models' keys and the web search. */
export function connectionsActionProvider(...[home, ...rest]: Parameters<typeof connectorAccountActionProvider>): ActionProviderRegistration {
  const connections = connectorAccountActionProvider(home, ...rest);
  return {
    ...connections,
    definitions: [...connections.definitions, modelConnectionUsages, modelProviderSwitch, ...Object.values(webSearchActions)],
    handlers: [...connections.handlers, modelConnectionUsagesHandler(home), modelProviderSwitchHandler(home), ...webSearchHandlers(home)],
  };
}
