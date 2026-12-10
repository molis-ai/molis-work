import { providerWords } from "../../provider-words.js";
import { rssIntegrationManifest } from "./index.js";

/** The RSS integration's own words (`providers/rss/locales/`) in the reader's language, in every language its Manifest declares. */
export const rssSays = providerWords(() => rssIntegrationManifest, "rss");
