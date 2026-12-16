import { readFileSync } from "node:fs";

export const CONNECTORS_SETTINGS_CLIENT_SCRIPT = readFileSync(new URL("../../dist/settings-connectors-loader.js", import.meta.url), "utf8");
