import { readFileSync } from "node:fs";

/**
 * Plugin Studio's page client factory `(host) => ...`, bundled from `src/browser/` into
 * `dist/studio-client.js` when `@molis-ai/molis-work-plugin-studio` builds.
 */
export const AGENT_STUDIO_CLIENT_FACTORY_SCRIPT = readFileSync(new URL("./studio-client.js", import.meta.url), "utf8").trim();
