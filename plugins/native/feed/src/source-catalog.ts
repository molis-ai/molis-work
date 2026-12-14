import type { PluginConnectorSourceClient } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { accountSyncKind } from "./integration-key.js";
import type { FeedSourceCatalogView } from "./projection.js";

export async function feedSourceCatalog(connector: Pick<PluginConnectorSourceClient, "catalog">): Promise<FeedSourceCatalogView[]> {
  return (await connector.catalog())
    .filter(entry => entry.setup || accountSyncKind(entry.service_id, entry.integration_id) !== "connector")
    .map(entry => ({ id: entry.integration_id, name: entry.title!, setup: entry.setup, presentation: entry.presentation }));
}
