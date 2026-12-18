import { settingsEntries, settingsPath, type SettingsEntry } from "../browser/settings/assets.js";
import { readFileSync } from "node:fs";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { KIT_SETTINGS_LOADER_SCRIPT } from "../settings-kit.js";
import { CHARACTERS_SETTINGS_LOADER_SCRIPT } from "../characters/client-asset.js";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { pluginSurfaceClients } from "../plugin-workbench.js";
import { SYNC_SETTINGS_CLIENT_SCRIPT } from "../settings-sync.js";
import { MEMORY_SETTINGS_CLIENT_SCRIPT } from "../settings-memory.js";
import { WORK_RECORDS_SETTINGS_LOADER_SCRIPT } from "../settings-work-records.js";
import { EVALUATION_SETTINGS_LOADER_SCRIPT } from "../settings-evaluation.js";
import { SETTINGS_UPDATE_CLIENT_SCRIPT } from "./settings-update.js";
import { MCP_ACCESS_CLIENT_SCRIPT } from "./mcp-access.js";
import { MODEL_SETTINGS_CLIENT_SCRIPT } from "./settings-models.js";
import { PROJECT_SETTINGS_CLIENT_SCRIPT } from "./project-settings.js";
import { WEB_SERVICE_SETTINGS_SCRIPT } from "./settings-web-service.js";
import { FUNCTIONS_SETTINGS_CLIENT_SCRIPT } from "../judgment-rules/settings-client.js";
import { CONNECTORS_SETTINGS_CLIENT_SCRIPT } from "./connectors-settings.js";
import { SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT } from "./settings-view-height.js";
import { SETTINGS_REREAD_CLIENT_SCRIPT } from "./settings-reread.js";

// Host-provided functions and surface descriptors are arguments of the compiled entry points.
const runtime = readFileSync(new URL("../../dist/settings-runtime.js", import.meta.url), "utf8").trim();
const frames = readFileSync(new URL("../../dist/settings-frames.js", import.meta.url), "utf8").trim();
export const RUNTIME_PLAN_CLIENT_SCRIPT = `;${runtime}(${escapeHtml});`;
export const SETTINGS_PLUGIN_FRAME_CLIENT_SCRIPT = `;${frames}(${JSON.stringify(pluginSurfaceClients().map(({ id, plugin_id, bundle, assets }) => [id, { id, plugin_id, bundle, assets }]))}, ${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT});`;
export const PLUGIN_SETTINGS_EDITOR = readFileSync(
  new URL("../../dist/settings-editor.js", import.meta.url),
  "utf8",
).trim();

export const SETTINGS_CLIENT_SCRIPT =
  SETTINGS_REREAD_CLIENT_SCRIPT +
  PLUGIN_SETTINGS_EDITOR +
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

const settingsClients = new Map(
  (Object.keys(settingsEntries) as SettingsEntry[]).map((entry) => [settingsPath(entry), entry]),
);
export function settingsClientAsset(pathname: string): string | undefined {
  const entry = settingsClients.get(pathname);
  if (!entry) return;
  return readFileSync(new URL("../../dist/settings-" + entry + "-client.js", import.meta.url), "utf8");
}
