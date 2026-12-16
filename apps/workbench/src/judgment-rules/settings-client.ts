import { readFileSync } from "node:fs";

export const FUNCTIONS_SETTINGS_CLIENT_SCRIPT = readFileSync(new URL("../../dist/judgment-connection.js", import.meta.url), "utf8");
