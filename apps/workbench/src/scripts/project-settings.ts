import { readFileSync } from "node:fs";

// This loader is shared by the Workbench, global settings, and the standalone project settings page.
export const PROJECT_SETTINGS_CLIENT_SCRIPT = readFileSync(new URL("../../dist/settings-loader.js", import.meta.url), "utf8").trim();
