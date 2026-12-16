import { readFileSync } from "node:fs";

export const SETTINGS_REREAD_CLIENT_SCRIPT = readFileSync(new URL("../../dist/settings-reread.js", import.meta.url), "utf8");
