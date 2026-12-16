import { readFileSync } from "node:fs";

export const MODEL_SETTINGS_CLIENT_SCRIPT = readFileSync(new URL("../../dist/settings-models-loader.js", import.meta.url), "utf8");
