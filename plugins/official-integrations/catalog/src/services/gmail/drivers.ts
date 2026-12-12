import type { IntegrationDrivers } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { createGmailIntegrationPlugin } from "./index.js";
import { createGmailProvider } from "./provider.js";
import { GMAIL_MAILBOX_DRIVER } from "./recent-mail.js";

/** What Gmail asks of the Host, within the catalog's declaration (D3 A): its inbox source, its account, and recent mail for onboarding. */
export const gmailDrivers = {
  integrations: ({ provider, now }) => [createGmailIntegrationPlugin({ now, providerFor: provider("gmail") })],
  accounts: { gmail: { check: "source", source: ({ token, fetch }) => createGmailProvider({ accessToken: token, fetchImpl: fetch, allowFixture: false }) } },
  mailbox: GMAIL_MAILBOX_DRIVER,
} satisfies IntegrationDrivers;
