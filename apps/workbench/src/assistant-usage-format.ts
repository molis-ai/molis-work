import { readFileSync } from "node:fs";
// The Assistant still embeds the same formatters used directly by settings and diagnostics.
export const ASSISTANT_USAGE_FORMAT = readFileSync(new URL("../dist/assistant-usage-format-client.js", import.meta.url), "utf8").trim();
