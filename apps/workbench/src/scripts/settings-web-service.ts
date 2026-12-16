import { readFileSync } from "node:fs";

export const WEB_SERVICE_SETTINGS_SCRIPT = readFileSync(new URL("../../dist/settings-web-service.js", import.meta.url), "utf8");
