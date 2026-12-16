import { readFileSync } from "node:fs";
export const SYNC_INDICATOR_SCRIPT = readFileSync(new URL("../dist/sync-indicator-client.js", import.meta.url), "utf8").trim();
