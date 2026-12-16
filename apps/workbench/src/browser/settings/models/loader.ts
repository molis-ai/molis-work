import { load, prepare } from "../load.js";
import type { SettingsContainer } from "../elements.js";
import type { ModelOptions } from "../page.js";

declare global {
  var molisWorkBindModelSettings: typeof bind;
}

let otherTabs: BroadcastChannel | null = null;

function bind(scope: SettingsContainer, options: ModelOptions = {}) {
  const roots = [...scope.querySelectorAll<HTMLElement>("[data-model-settings]")];
  if ("matches" in scope && scope.matches("[data-model-settings]")) roots.push(scope);
  for (const root of roots) load("models", root, (client) => client.mount(root, options, otherTabs));
}
bind.prepare = () => prepare("models");

if (!globalThis.molisWorkBindModelSettings) {
  try {
    otherTabs = new BroadcastChannel("molis-work:model-ready");
  } catch {
    /* A channel is optional. */
  }
  globalThis.molisWorkBindModelSettings = bind;
  document.addEventListener("molis-work:settings-embed", (event) =>
    bind((event as CustomEvent<{ root: HTMLElement }>).detail.root),
  );
  bind(document);
}
