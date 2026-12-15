import { findPage, type SettingsContainer } from "../elements.js";
import { load } from "../load.js";

function bind(scope: SettingsContainer) {
  const root = findPage(scope, "[data-sync-settings]");
  if (root) load("sync", root, (client) => client.mount(root));
}
export function bindSync() {
  bind(document);
  document.addEventListener("molis-work:settings-embed", (event) =>
    bind((event as CustomEvent<{ root?: HTMLElement }>).detail?.root || document),
  );
}
