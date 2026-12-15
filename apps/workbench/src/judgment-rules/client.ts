import { readFileSync } from "node:fs";

export const FUNCTIONS_CLIENT_FACTORY_SCRIPT = readFileSync(new URL("../../dist/judgment-client.js", import.meta.url), "utf8");
