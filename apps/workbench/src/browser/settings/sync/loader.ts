import { findPage, load, type SettingsContainer, type SettingsEmbed } from "../elements.js";

function bind(scope: SettingsContainer, retain?: SettingsEmbed["retain"]) {
  const root = findPage(scope, "[data-sync-settings]");
  if (root) load("sync", root, (client) => client.mount(root, retain));
}
export function bindSync() {
  bind(document);
  document.addEventListener("molis-work:settings-embed", (event) => {
    const embed = (event as CustomEvent<SettingsEmbed>).detail;
    bind(embed.root, embed.retain);
  });
}
