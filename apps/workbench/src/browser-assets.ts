import { readFileSync } from "node:fs";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  COMPOSER_LOADER_CLIENT_SCRIPT,
  COMPOSER_SWEEP_CLIENT_SCRIPT,
  CONTEXT_TOOLBAR_CLIENT_SCRIPT,
  DROP_ZONE_CLIENT_SCRIPT,
  FILE_PREVIEW_CLIENT_SCRIPT,
  INPUT_RECEIPTS_CLIENT_SCRIPT,
  INTERACTION_CLIENT_SCRIPT_TYPED_DATES,
} from "@molis-ai/molis-work-design-system";
import {
  FRAME_VISIBILITY_RELAY_SCRIPT,
  UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT,
  UI_REQUEST_CLIENT_SCRIPT,
} from "@molis-ai/molis-work-ui-host";
import { settingsEntries, settingsPath, type SettingsEntry } from "./browser/settings/assets.js";
import { CHARACTERS_SETTINGS_LOADER_SCRIPT } from "./characters/ui.js";
import { FUNCTIONS_SYSTEM_CLIENT_SCRIPT } from "./judgment-rules/client.js";
import { HOME_SETTINGS_QUERY_EXTRAS, SETTINGS_ADDRESS_DEFAULTS } from "./platform-settings-registry.js";
import { deferredSurfaceClients, pluginSurfaceClients } from "./plugin-workbench.js";
import {
  EVALUATION_SETTINGS_LOADER_SCRIPT,
  KIT_SETTINGS_LOADER_SCRIPT,
  MEMORY_SETTINGS_CLIENT_SCRIPT,
  WORK_RECORDS_SETTINGS_LOADER_SCRIPT,
} from "./settings-capability-tabs.js";
import { SYNC_SETTINGS_CLIENT_SCRIPT } from "./settings-sync.js";

export { STYLES, MORE_STYLES, RESPONSIVE_STYLES } from "./styles/base.js";
export {
  PROJECT_GUIDANCE_SETTINGS_STYLES,
  SETTINGS_STYLES,
  SETTINGS_IA_NAV_STYLES,
} from "./styles/settings.js";

const readDist = (file: string, trim = false): string => {
  const text = readFileSync(new URL("../dist/" + file, import.meta.url), "utf8");
  return trim ? text.trim() : text;
};

/** Type-checked account UI, shared by the Workbench, settings and arrival pages. */
export const ACCOUNT_CLIENT_SCRIPT = readDist("account-client.js");

/** The independent first-run and new-project page, from the first question to the adopted plan. */
export const CONTEXT_ONBOARDING_CLIENT = readDist("context-onboarding-client.js");

/** Built from the type-checked browser entry, before the workbench client is assembled. */
export const PERSONAL_ACCOUNT_CLIENT_SCRIPT = readDist("scripts/personal-account-client.js");
export const SESSION_CLIENT_SCRIPT = PERSONAL_ACCOUNT_CLIENT_SCRIPT + readDist("shell-subscribe.js");
export const CONTROL_CLIENT_SCRIPT = UI_REQUEST_CLIENT_SCRIPT + SESSION_CLIENT_SCRIPT;
export const ONBOARDING_DISMISS_CLIENT_SCRIPT = readDist("onboarding-dismiss.js");

/** Bundled browser programs for owner-unavailable copy, runtime panel, and automation/capability loaders. */
export const OWNER_UNAVAILABLE_COPY_CLIENT_SCRIPT = readDist("owner-unavailable-copy-client.js");
export const AUTOMATION_RECOMMENDATIONS_LOADER = readDist("automation-open.js", true);
export const CAPABILITY_ASSET_LOADER = readDist("capabilities-loader.js", true);

/** Bundled settings section and loader scripts built from `src/browser/` into `dist/`. */
export const CONNECTORS_SETTINGS_CLIENT_SCRIPT = readDist("settings-connectors-loader.js");
export const MCP_ACCESS_CLIENT_SCRIPT = readDist("settings-mcp-access.js");
export const MODEL_SETTINGS_CLIENT_SCRIPT = readDist("settings-models-loader.js");
export const PROJECT_SETTINGS_CLIENT_SCRIPT = readDist("settings-loader.js", true);
export const SETTINGS_REREAD_CLIENT_SCRIPT = readDist("settings-reread.js");
export const SETTINGS_UPDATE_CLIENT_SCRIPT = readDist("settings-update-client.js");
export const SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT = readDist("settings-view-height-client.js", true);
export const WEB_SERVICE_SETTINGS_SCRIPT = readDist("settings-web-service.js");
export const PROJECT_DIRECTORIES_CLIENT_SCRIPT = readDist("project-directories-client.js");

const capabilitiesSettings = readDist("capabilities-settings.js");

/** 能力's page scripts, loaded by the workbench the first time one of those pages opens in its settings (S6b). Each one
 * defines a binder the settings cover calls with the loaded page and the address it was opened at. */
export function capabilitiesClientSource(): string {
  return `${MCP_ACCESS_CLIENT_SCRIPT}${FUNCTIONS_SYSTEM_CLIENT_SCRIPT}${capabilitiesSettings}`;
}

let compiledCapabilitiesClient: string | undefined;
export function renderMolisWorkCapabilitiesClientScript(): string {
  return (compiledCapabilitiesClient ??= readDist("capabilities-client.js"));
}

// Host-provided functions and surface descriptors are arguments of the compiled entry points.
const runtime = readDist("settings-runtime.js", true);
const frames = readDist("settings-frames.js", true);
const homeSettings = readDist("home-model-settings.js", true);

export const RUNTIME_PLAN_CLIENT_SCRIPT = `;${runtime}(${escapeHtml});`;
const pluginFrame = (factory: string) => `;${frames}(${JSON.stringify(pluginSurfaceClients().map(({ id, plugin_id, bundle }) => [id, { id, plugin_id, bundle }]))}, ${factory});`;
export const SETTINGS_PLUGIN_FRAME_CLIENT_SCRIPT = pluginFrame(UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT);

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
  MCP_ACCESS_CLIENT_SCRIPT +
  SYNC_SETTINGS_CLIENT_SCRIPT +
  WORK_RECORDS_SETTINGS_LOADER_SCRIPT +
  EVALUATION_SETTINGS_LOADER_SCRIPT +
  SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT;

// Both declarations come from the same settings address allowlist as the workbench.
export const HOME_MODEL_SETTINGS_CLIENT_SCRIPT =
  MODEL_SETTINGS_CLIENT_SCRIPT +
  CONNECTORS_SETTINGS_CLIENT_SCRIPT +
  `;
{
  const DEFAULTS = ${JSON.stringify(SETTINGS_ADDRESS_DEFAULTS.global)};
  const HOME_QUERY_EXTRAS = ${JSON.stringify(HOME_SETTINGS_QUERY_EXTRAS)};
  ${homeSettings}(DEFAULTS, HOME_QUERY_EXTRAS);
}`;

const settingsClients = new Map(
  (Object.keys(settingsEntries) as SettingsEntry[]).map((entry) => [settingsPath(entry), entry]),
);
const settingsClientBodies = new Map<SettingsEntry, string>();
export function settingsClientAsset(pathname: string): string | undefined {
  const entry = settingsClients.get(pathname);
  if (!entry) return;
  let body = settingsClientBodies.get(entry);
  if (body === undefined) {
    body = readDist("settings-" + entry + "-client.js");
    settingsClientBodies.set(entry, body);
  }
  return body;
}

const shell = readDist("shell-client.js", true);
const packs = deferredSurfaceClients().map(({ id, plugin_id, bundle }) => ({ id, plugin_id, bundle }));

/** Only the host catalog and other packages' browser factories need to cross the build boundary. */
export const CLIENT_SCRIPT = `
;const mountShell = ${shell}, createMount = (${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT});
${CAPABILITY_ASSET_LOADER}${DROP_ZONE_CLIENT_SCRIPT}${COMPOSER_LOADER_CLIENT_SCRIPT}${COMPOSER_SWEEP_CLIENT_SCRIPT}
${SETTINGS_REREAD_CLIENT_SCRIPT}${pluginFrame("createMount")}${MODEL_SETTINGS_CLIENT_SCRIPT}${MEMORY_SETTINGS_CLIENT_SCRIPT}
${WORK_RECORDS_SETTINGS_LOADER_SCRIPT}${EVALUATION_SETTINGS_LOADER_SCRIPT}${KIT_SETTINGS_LOADER_SCRIPT}${CHARACTERS_SETTINGS_LOADER_SCRIPT}
;mountShell({
  mountPluginClient: createMount(),
  relay() { ${FRAME_VISIBILITY_RELAY_SCRIPT} },
  renderFilePreview: (() => { ${FILE_PREVIEW_CLIENT_SCRIPT} return renderFilePreview; })(),
  interaction: (${INTERACTION_CLIENT_SCRIPT_TYPED_DATES}), receipts: (${INPUT_RECEIPTS_CLIENT_SCRIPT}),
  toolbar: (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}),
  connectors() { ${CONNECTORS_SETTINGS_CLIENT_SCRIPT} },
  packs: ${JSON.stringify(packs)}
});
`;
