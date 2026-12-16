import { readFileSync } from "node:fs";
import { FUNCTIONS_CLIENT_FACTORY_SCRIPT } from "./client.js";

const install = readFileSync(new URL("../../dist/judgment-bootstrap.js", import.meta.url), "utf8");
export const FUNCTIONS_SYSTEM_CLIENT_SCRIPT = `;${install}(${FUNCTIONS_CLIENT_FACTORY_SCRIPT});`;
