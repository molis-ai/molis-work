import { githubLocales } from "../../locale-files.js";
import { providerWords } from "../../provider-words.js";
import { githubIntegrationManifest } from "./index.js";

/** GitHub's own words (`providers/github/locales/`) in the reader's language, in every language its Manifest declares. */
export const githubSays = providerWords(() => githubIntegrationManifest, githubLocales);
