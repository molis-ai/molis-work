import type { PluginConnectorSourceClient } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { FeedSourceCatalogView } from "./projection.js";

export async function feedSourceCatalog(connector: Pick<PluginConnectorSourceClient, "catalog">): Promise<FeedSourceCatalogView[]> {
  return (await connector.catalog()).flatMap(entry => entry.setup ? [{
    id: entry.integration_id, name: entry.title!, setup: entry.setup, presentation: entry.presentation,
  }] : []);
}
