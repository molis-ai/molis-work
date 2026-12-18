import { gmailLocales } from "../../locale-files.js";
import { providerWords } from "../../provider-words.js";
import { gmailIntegrationManifest } from "./index.js";

/** Gmail's own words (`providers/gmail/locales/`) in the reader's language, in every language its Manifest declares. */
export const gmailSays = providerWords(() => gmailIntegrationManifest, gmailLocales);
