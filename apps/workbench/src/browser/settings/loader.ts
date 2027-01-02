import { bindPluginEnableSettings, findPage, load, prepare, type SettingsContainer } from "./elements.js";

type Bind = (container?: SettingsContainer) => void;
declare global {
  var molisWorkBindPromptSettings: (container?: SettingsContainer, context?: { search: string }) => void;
  var molisWorkBindAssistantSettings: Bind;
  var molisWorkBindAgentDiagnostics: Bind;
  var molisWorkBindStorageSettings: Bind & { prepare(): Promise<void> };
  var molisWorkBindSubscriptionSettings: Bind & { prepare(): Promise<void> };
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
globalThis.molisWorkBindAgentDiagnostics = (container = document) => {
  const root = findPage(container, "[data-agent-diagnostics], [data-prompt-diagnostics]");
  if (root) load("diagnostics", root, (client) => client.mount(container));
};
globalThis.molisWorkBindStorageSettings = Object.assign((container: SettingsContainer = document) => {
  const root = findPage(container, "[data-storage-settings]");
  if (root) load("storage", root, (client) => client.mount(root));
}, { prepare: () => prepare("storage") });
globalThis.molisWorkBindSubscriptionSettings = Object.assign((container: SettingsContainer = document) => {
  const root = findPage(container, "[data-subscription-settings]");
  if (root) load("subscription", root, (client) => client.mount(root));
}, { prepare: () => prepare("subscription") });
// Without this enhancement both titled lists remain readable.
function bindHistory(container: SettingsContainer = document) {
  const root = findPage(container, "[data-history-views]");
  if (!root || root.dataset.bound) return;
  root.dataset.bound = "true";
  const buttons = root.querySelectorAll<HTMLButtonElement>("[data-history-view]");
  const choose = (id: string) => {
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.historyView === id));
    for (const list of root.querySelectorAll<HTMLElement>("[data-history-list]")) list.hidden = list.dataset.historyList !== id;
  };
  for (const button of buttons) button.addEventListener("click", () => choose(button.dataset.historyView!));
  choose("actions");
  root.querySelector<HTMLElement>("[data-view-switch]")!.hidden = false;
}
function bindDeleted(container: SettingsContainer = document) {
  const root = findPage(container, "[data-deleted-settings]");
  if (root) load("deleted", root, (client) => client.mount(root));
}
function bindUsage(container: SettingsContainer = document) {
  const root = findPage(container, "[data-usage-settings]");
  if (root) load("usage", root, (client) => client.mount(root));
}
function bindNotifications(container: SettingsContainer = document) {
  const root = findPage(container, "[data-notification-settings]");
  if (root) load("notifications", root, (client) => client.mount(root));
}
function bindChecks(container: SettingsContainer = document) {
  const root = findPage(container, "[data-checks]");
  if (root) load("checks", root, (client) => client.mount(root));
}
function bindNames(container: SettingsContainer = document) {
  const root = findPage(container, "[data-names-settings]");
  if (root) load("names", root, (client) => client.mount(root));
}
function bindProactive(container: SettingsContainer = document) {
  const root = findPage(container, "[data-proactive-settings]");
  if (root) load("proactive", root, (client) => client.mount(root));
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
  const root = findPage(container, "[data-project-manager], [data-project-create], [data-settings-embed], [data-project-sharing]");
  if (root) load("project", root, (client) => client.bindManager(container, address));
};

globalThis.molisWorkBindPluginEnableSettings();

globalThis.molisWorkBindProjectIdentity();
globalThis.molisWorkBindProjectManager();
globalThis.molisWorkBindProjectGuidance(document);
globalThis.molisWorkBindPromptSettings();
globalThis.molisWorkBindAssistantSettings();
globalThis.molisWorkBindAgentDiagnostics();
globalThis.molisWorkBindStorageSettings();
document.addEventListener("molis-work:settings-embed", (event) =>
  globalThis.molisWorkBindPluginTrustSettings((event as CustomEvent<{ root?: HTMLElement }>).detail?.root),
);
document.addEventListener("molis-work:settings-embed", event => {
  const root = (event as CustomEvent<{ root?: HTMLElement }>).detail?.root;
  globalThis.molisWorkBindSubscriptionSettings(root);
  bindHistory(root);
  bindDeleted(root);
  bindUsage(root);
  bindNotifications(root);
  bindChecks(root);
  bindNames(root);
  bindProactive(root);
});
const start = () => {
  globalThis.molisWorkBindPluginTrustSettings();
  globalThis.molisWorkBindSubscriptionSettings();
  bindHistory();
  bindDeleted();
  bindUsage();
  bindNotifications();
  bindChecks();
  bindNames();
  bindProactive();
};
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
else start();
