import type { IntegrationDrivers } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { createGmailIntegrationPlugin, GMAIL_OAUTH_CALLBACK_ALIAS } from "./index.js";
import { createGmailProvider } from "./provider.js";
import { GMAIL_MAILBOX_DRIVER } from "./recent-mail.js";
import { GMAIL_MARK } from "./mark.js";

/** What Gmail asks of the Host, within the catalog's declaration (D3 A): its inbox source, its account, the OAuth return address its client was registered under, and recent mail for onboarding. */
export const gmailDrivers = {
  integrations: ({ provider, now }) => [createGmailIntegrationPlugin({ now, providerFor: provider("gmail") })],
  accounts: { gmail: { check: "source", source: ({ token, fetch }) => createGmailProvider({ accessToken: token, fetchImpl: fetch, allowFixture: false }) } },
  marks: { gmail: GMAIL_MARK },
  oauth_callback_aliases: [GMAIL_OAUTH_CALLBACK_ALIAS],
  mailbox: GMAIL_MAILBOX_DRIVER,
} satisfies IntegrationDrivers;
