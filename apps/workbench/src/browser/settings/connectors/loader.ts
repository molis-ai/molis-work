import { findPage, load, ownPage, prepare, type SettingsContainer, type SettingsPage } from "../elements.js";

declare global {
  var molisWorkBindConnectorsSettings: typeof bind;
}

function bind(scope: SettingsContainer = document, page: SettingsPage = ownPage) {
  const root = findPage(scope, "[data-connectors-settings]");
  if (root) load("connectors", root, (client) => client.mount(root, page));
}
bind.prepare = () => prepare("connectors");

globalThis.molisWorkBindConnectorsSettings = bind;
bind(document);
