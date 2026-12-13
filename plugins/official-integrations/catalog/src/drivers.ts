import { bilibili } from "./material-sites/bilibili.js";
import { xiaohongshu } from "./material-sites/xiaohongshu.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IntegrationDrivers } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { CATALOG_CONNECTORS } from "./catalog.js";
import { externalDocumentErrors, readExternalDocument, type ExternalDocumentSource } from "./document-import.js";
import { createCatalogIntegrationPlugin } from "./index.js";
import { githubDrivers } from "./services/github/drivers.js";
import { gmailDrivers } from "./services/gmail/drivers.js";
import { rssDrivers } from "./services/rss/drivers.js";

/** The documents' refusal of a credential, by its own code. */
const DOCUMENT_REFUSED = externalDocumentErrors.needs_auth("").code;

/** The catalog's own services: Manifest declarations and test-override provider slot; production runs in `extension-entry.ts`. */
const catalogIntegrations: NonNullable<IntegrationDrivers["integrations"]> = ({ provider, now }) =>
  CATALOG_CONNECTORS.map(({ id: connectorId }) => createCatalogIntegrationPlugin({ connectorId, now, providerFor: provider(connectorId) }));

/**
 * What the official integrations declare the Host does for their services (D3 A, D5-07: one package): their integrations, listed RSS,
 * GitHub, Gmail and then the catalog's own; documents; public-feed pulls, a published research library, and recent mail for onboarding.
 */
export const drivers: IntegrationDrivers = Object.freeze({
  integrations: ports => [
    ...rssDrivers.integrations(),
    ...githubDrivers.integrations(ports),
    ...gmailDrivers.integrations(ports),
    ...catalogIntegrations(ports),
  ],
  material_sites: { bilibili, xiaohongshu },
  documents: {
    read: ({ source, url }, ports) => readExternalDocument({ source: source as ExternalDocumentSource, url }, ports),
    refused: error => error instanceof ActionError && error.code === DOCUMENT_REFUSED,
  },
  public_feed: rssDrivers.public_feed,
  repository: githubDrivers.repository,
  mailbox: gmailDrivers.mailbox,
} satisfies IntegrationDrivers);

