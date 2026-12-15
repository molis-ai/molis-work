import { readFileSync } from "node:fs";

export const CHOOSER_CLIENT_SCRIPT = readFileSync(new URL("../../dist/chooser-client.js", import.meta.url), "utf8");
