import { findPage, type SettingsContainer } from "./elements.js";
import { load, prepare } from "./load.js";
import { mount as bindPluginEnableSettings } from "./plugins/enable.js";

type Bind = (container?: SettingsContainer) => void;
declare global {
  var molisWorkBindPromptSettings: (container?: SettingsContainer, context?: { search: string }) => void;
  var molisWorkBindAssistantSettings: Bind;
  var molisWorkBindWebSearchSettings: Bind;
  var molisWorkBindAgentDiagnostics: Bind;
  var molisWorkBindStorageSettings: Bind & { prepare(): Promise<void> };
  var molisWorkBindPluginTrustSettings: Bind;
  var molisWorkBindPluginEnableSettings: Bind;
  var molisWorkBindProjectGuidance: (scope?: SettingsContainer, options?: { search?: string }) => void;
  var molisWorkBindProjectDirectories: Bind | undefined;
  var molisWorkBindProjectIdentity: Bind;
  var molisWorkBindProjectManager: (container?: SettingsContainer, address?: { hash: string }) => void;
}

// settings-reread passes the cover's address. Only a standalone page uses the document's own address.
globalThis.molisWorkBindPromptSettings = (container = document, context) => {
  const root = findPage(container, "[data-prompt-settings]");
  if (root) load("prompts", root, (client) => client.mount(root, context));
};
globalThis.molisWorkBindAssistantSettings = (container = document) => {
  const root = findPage(container, "[data-assistant-settings]");
  if (root) load("assistant", root, (client) => client.mount(root));
};
globalThis.molisWorkBindWebSearchSettings = (container = document) => {
  const root = findPage(container, "[data-web-search-settings]");
  if (root) load("webSearch", root, (client) => client.mount(root));
};
globalThis.molisWorkBindAgentDiagnostics = (container = document) => {
  const root = findPage(container, "[data-agent-diagnostics], [data-prompt-diagnostics]");
  if (root) load("diagnostics", root, (client) => client.mount(container));
};
globalThis.molisWorkBindStorageSettings = Object.assign((container: SettingsContainer = document) => {
  const root = findPage(container, "[data-storage-settings]");
  if (root) load("storage", root, (client) => client.mount(root));
}, { prepare: () => prepare("storage") });
function bindUsage(container: SettingsContainer = document) {
  const root = findPage(container, "[data-usage-settings]");
  if (root) load("usage", root, (client) => client.mount(root));
}
globalThis.molisWorkBindPluginTrustSettings = (container = document) => {
  const selector = "[data-plugin-trust-settings]";
  const roots =
    "matches" in container && container.matches(selector)
      ? [container]
      : container.querySelectorAll<HTMLElement>(selector);
  for (const root of roots) load("plugins", root, (client) => client.mount(root));
};
// The Host renders an active button. Bind it before a first click can be lost to a module download.
globalThis.molisWorkBindPluginEnableSettings = (container = document) => bindPluginEnableSettings(container);
globalThis.molisWorkBindProjectGuidance = (container = document, options) => {
  const root = findPage(container, "[data-guidance-editor]");
  if (root) load("guidance", root, (client) => client.mount(container, options));
};
globalThis.molisWorkBindProjectIdentity = (container = document) => {
  globalThis.molisWorkBindProjectDirectories?.(container);
  const root = findPage(container, "[data-project-rename], [data-project-runtime], [data-project-delete-dialog]");
  if (root) load("project", root, (client) => client.bindIdentity(container));
  const personal = findPage(container, "[data-personal-cross-space]");
  if (personal) load("crossSpace", personal, (client) => client.mount(personal));
};
globalThis.molisWorkBindProjectManager = (container = document, address) => {
  const root = findPage(container, "[data-project-manager], [data-project-create], [data-settings-embed]");
  if (root) load("project", root, (client) => client.bindManager(container, address));
};

globalThis.molisWorkBindPluginEnableSettings();
globalThis.molisWorkBindProjectIdentity();
globalThis.molisWorkBindProjectManager();
globalThis.molisWorkBindProjectGuidance(document);
globalThis.molisWorkBindPromptSettings();
globalThis.molisWorkBindAssistantSettings();
globalThis.molisWorkBindWebSearchSettings();
globalThis.molisWorkBindAgentDiagnostics();
globalThis.molisWorkBindStorageSettings();
document.addEventListener("molis-work:settings-embed", (event) =>
  globalThis.molisWorkBindPluginTrustSettings((event as CustomEvent<{ root?: HTMLElement }>).detail?.root),
);
document.addEventListener("molis-work:settings-embed", event => bindUsage((event as CustomEvent<{ root?: HTMLElement }>).detail?.root));
const start = () => { globalThis.molisWorkBindPluginTrustSettings(); bindUsage(); };
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
else start();
