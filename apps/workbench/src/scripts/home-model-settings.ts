import { readFileSync } from "node:fs";
import { HOME_SETTINGS_QUERY_EXTRAS, SETTINGS_ADDRESS_DEFAULTS } from "../settings-address-params.js";
import { MODEL_SETTINGS_CLIENT_SCRIPT } from "./settings-models.js";
import { CONNECTORS_SETTINGS_CLIENT_SCRIPT } from "./connectors-settings.js";

const homeSettings = readFileSync(new URL("../../dist/home-model-settings.js", import.meta.url), "utf8").trim();

// Both declarations come from the same settings address allowlist as the workbench.
export const HOME_MODEL_SETTINGS_CLIENT_SCRIPT = MODEL_SETTINGS_CLIENT_SCRIPT + CONNECTORS_SETTINGS_CLIENT_SCRIPT + `;
{
  const DEFAULTS = ${JSON.stringify(SETTINGS_ADDRESS_DEFAULTS.global)};
  const HOME_QUERY_EXTRAS = ${JSON.stringify(HOME_SETTINGS_QUERY_EXTRAS)};
  ${homeSettings}(DEFAULTS, HOME_QUERY_EXTRAS);
}`;
