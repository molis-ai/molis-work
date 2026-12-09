import { readFileSync } from "node:fs";

/** Type-checked account UI, shared by the Workbench, settings and arrival pages. */
export const ACCOUNT_CLIENT_SCRIPT = readFileSync(new URL("../../dist/account-client.js", import.meta.url), "utf8");
