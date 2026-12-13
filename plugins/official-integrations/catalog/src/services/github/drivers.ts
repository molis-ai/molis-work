import type { IntegrationDrivers } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { createGithubIntegrationPlugin } from "./index.js";
import { readResearchRepository } from "./repository-read.js";

/** What GitHub asks of the Host, within the catalog's declaration (D3 A): its notifications source, and a published research library at a pinned revision. */
export const githubDrivers = {
  integrations: ({ provider, now }) => [createGithubIntegrationPlugin({ now, providerFor: provider("github") })],
  repository: { read: readResearchRepository },
} satisfies IntegrationDrivers;
