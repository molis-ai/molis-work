import type { IntegrationDrivers } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { CATALOG_CONNECTORS } from "./catalog.js";
import { createCatalogIntegrationPlugin } from "./index.js";
import { createGithubIntegrationPlugin } from "./services/github/index.js";
import { createGmailIntegrationPlugin } from "./services/gmail/index.js";
import { createRssIntegrationPlugin } from "./services/rss/index.js";

/** The catalog's own services: Manifest declarations and test-override provider slot; production runs in `extension-entry.ts`. */
const catalogIntegrations: NonNullable<IntegrationDrivers["integrations"]> = ({ provider, now }) =>
  CATALOG_CONNECTORS.map(({ id: connectorId }) => createCatalogIntegrationPlugin({ connectorId, now, providerFor: provider(connectorId) }));

export const drivers: IntegrationDrivers = Object.freeze({
  integrations: ports => [
    createRssIntegrationPlugin(),
    createGithubIntegrationPlugin({ now: ports.now, providerFor: ports.provider("github") }),
    createGmailIntegrationPlugin({ now: ports.now, providerFor: ports.provider("gmail") }),
    ...catalogIntegrations(ports),
  ],
} satisfies IntegrationDrivers);
