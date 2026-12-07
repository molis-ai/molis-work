import { readFileSync } from "node:fs";

/**
 * The framed Goals client (`workbench.clientFactory`): a function expression `(host) => void` mounted inside
 * the plugin's opaque `srcdoc` iframe with standard `UiPluginClientHost` ports. Bundled from `src/browser/factory.ts`.
 */
export const GOALS_CLIENT_FACTORY_SCRIPT = readFileSync(new URL("./goals-client.js", import.meta.url), "utf8").trim();
