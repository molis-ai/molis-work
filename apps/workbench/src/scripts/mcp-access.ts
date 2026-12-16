import { readFileSync } from "node:fs";

export const MCP_ACCESS_CLIENT_SCRIPT = readFileSync(new URL("../../dist/settings-mcp-access.js", import.meta.url), "utf8");
