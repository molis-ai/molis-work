import { readFileSync } from "node:fs";

export const AUTOMATION_RECOMMENDATIONS_LOADER = readFileSync(new URL("../../../dist/automation-open.js", import.meta.url), "utf8").trim();
export const CAPABILITY_ASSET_LOADER = readFileSync(new URL("../../../dist/capabilities-loader.js", import.meta.url), "utf8").trim();
