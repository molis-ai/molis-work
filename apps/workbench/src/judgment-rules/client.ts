import { readFileSync } from "node:fs";

export const FUNCTIONS_CLIENT_FACTORY_SCRIPT = readFileSync(new URL("../../dist/judgment-client.js", import.meta.url), "utf8");

const install = readFileSync(new URL("../../dist/judgment-bootstrap.js", import.meta.url), "utf8");
export const FUNCTIONS_SYSTEM_CLIENT_SCRIPT = `;${install}(${FUNCTIONS_CLIENT_FACTORY_SCRIPT});`;

export const FUNCTIONS_SETTINGS_CLIENT_SCRIPT = readFileSync(new URL("../../dist/judgment-connection.js", import.meta.url), "utf8");
