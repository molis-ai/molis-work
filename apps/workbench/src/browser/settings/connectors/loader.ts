import { findPage, type SettingsContainer } from "../elements.js";
import { load, prepare } from "../load.js";
import { ownPage, type SettingsPage } from "../page.js";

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
