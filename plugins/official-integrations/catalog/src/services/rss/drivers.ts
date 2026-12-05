import type { IntegrationDrivers } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { createRssPublicFeedDriver } from "./driver.js";
import { createRssIntegrationPlugin } from "./index.js";

/** What RSS asks of the Host, within the catalog's declaration (D3 A, M10): its source, and public-feed pulls, YouTube channel feeds and custom feeds included. */
export const rssDrivers = {
  integrations: ({ now }) => [createRssIntegrationPlugin({ now })],
  public_feed: createRssPublicFeedDriver,
} satisfies IntegrationDrivers;
