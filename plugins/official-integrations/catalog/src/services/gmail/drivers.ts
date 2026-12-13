import type { IntegrationDrivers } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { createGmailIntegrationPlugin } from "./index.js";
import { GMAIL_MAILBOX_DRIVER } from "./recent-mail.js";

/** What Gmail asks of the Host, within the catalog's declaration (D3 A): its inbox source, and recent mail for onboarding. */
export const gmailDrivers = {
  integrations: ({ provider, now }) => [createGmailIntegrationPlugin({ now, providerFor: provider("gmail") })],
  mailbox: GMAIL_MAILBOX_DRIVER,
} satisfies IntegrationDrivers;
