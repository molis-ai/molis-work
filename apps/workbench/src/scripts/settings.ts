import { readFileSync } from "node:fs";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { settingsEntries, settingsPath, type SettingsEntry } from "../browser/settings/assets.js";
import { CHARACTERS_SETTINGS_LOADER_SCRIPT } from "../characters/ui.js";
import { FUNCTIONS_SETTINGS_CLIENT_SCRIPT } from "../judgment-rules/client.js";
import { pluginSurfaceClients } from "../plugin-workbench.js";
import { HOME_SETTINGS_QUERY_EXTRAS, SETTINGS_ADDRESS_DEFAULTS } from "../platform-settings-registry.js";
import { EVALUATION_SETTINGS_LOADER_SCRIPT } from "../settings-capability-tabs.js";
import { KIT_SETTINGS_LOADER_SCRIPT } from "../settings-capability-tabs.js";
import { MEMORY_SETTINGS_CLIENT_SCRIPT } from "../settings-capability-tabs.js";
import { SYNC_SETTINGS_CLIENT_SCRIPT } from "../settings-sync.js";
import { WORK_RECORDS_SETTINGS_LOADER_SCRIPT } from "../settings-capability-tabs.js";
import {
  CONNECTORS_SETTINGS_CLIENT_SCRIPT,
  MCP_ACCESS_CLIENT_SCRIPT,
  MODEL_SETTINGS_CLIENT_SCRIPT,
  PROJECT_SETTINGS_CLIENT_SCRIPT,
  SETTINGS_REREAD_CLIENT_SCRIPT,
  SETTINGS_UPDATE_CLIENT_SCRIPT,
  SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT,
  WEB_SERVICE_SETTINGS_SCRIPT,
} from "./settings-bundles.js";

// Host-provided functions and surface descriptors are arguments of the compiled entry points.
const runtime = readFileSync(new URL("../../dist/settings-runtime.js", import.meta.url), "utf8").trim();
const frames = readFileSync(new URL("../../dist/settings-frames.js", import.meta.url), "utf8").trim();
const homeSettings = readFileSync(new URL("../../dist/home-model-settings.js", import.meta.url), "utf8").trim();

export const RUNTIME_PLAN_CLIENT_SCRIPT = `;${runtime}(${escapeHtml});`;
export const SETTINGS_PLUGIN_FRAME_CLIENT_SCRIPT = `;${frames}(${JSON.stringify(pluginSurfaceClients().map(({ id, plugin_id, bundle }) => [id, { id, plugin_id, bundle }]))}, ${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT});`;

export const SETTINGS_CLIENT_SCRIPT =
  SETTINGS_REREAD_CLIENT_SCRIPT +
  SETTINGS_PLUGIN_FRAME_CLIENT_SCRIPT +
  KIT_SETTINGS_LOADER_SCRIPT +
  CHARACTERS_SETTINGS_LOADER_SCRIPT +
  MODEL_SETTINGS_CLIENT_SCRIPT +
  WEB_SERVICE_SETTINGS_SCRIPT +
  PROJECT_SETTINGS_CLIENT_SCRIPT +
  RUNTIME_PLAN_CLIENT_SCRIPT +
  CONNECTORS_SETTINGS_CLIENT_SCRIPT +
  MEMORY_SETTINGS_CLIENT_SCRIPT +
  SETTINGS_UPDATE_CLIENT_SCRIPT +
  FUNCTIONS_SETTINGS_CLIENT_SCRIPT +
  MCP_ACCESS_CLIENT_SCRIPT +
  SYNC_SETTINGS_CLIENT_SCRIPT +
  WORK_RECORDS_SETTINGS_LOADER_SCRIPT +
  EVALUATION_SETTINGS_LOADER_SCRIPT +
  SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT;

// Both declarations come from the same settings address allowlist as the workbench.
export const HOME_MODEL_SETTINGS_CLIENT_SCRIPT = MODEL_SETTINGS_CLIENT_SCRIPT + CONNECTORS_SETTINGS_CLIENT_SCRIPT + `;
{
  const DEFAULTS = ${JSON.stringify(SETTINGS_ADDRESS_DEFAULTS.global)};
  const HOME_QUERY_EXTRAS = ${JSON.stringify(HOME_SETTINGS_QUERY_EXTRAS)};
  ${homeSettings}(DEFAULTS, HOME_QUERY_EXTRAS);
}`;

const settingsClients = new Map(
  (Object.keys(settingsEntries) as SettingsEntry[]).map((entry) => [settingsPath(entry), entry]),
);
export function settingsClientAsset(pathname: string): string | undefined {
  const entry = settingsClients.get(pathname);
  if (!entry) return;
  return readFileSync(new URL("../../dist/settings-" + entry + "-client.js", import.meta.url), "utf8");
}
