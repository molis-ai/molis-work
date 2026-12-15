import { settingsPath, type SettingsEntry } from "./assets.js";

interface Clients {
  models: typeof import("./models/entry.js");
  connectors: typeof import("./connectors/entry.js");
  assistant: typeof import("./assistant/entry.js");
  prompts: typeof import("./prompts.js");
  diagnostics: typeof import("./diagnostics.js");
  webSearch: typeof import("./web-search.js");
  plugins: typeof import("./plugins/entry.js");
  enable: typeof import("./plugins/enable.js");
  guidance: typeof import("./project/guidance.js");
  project: typeof import("./project/entry.js");
  crossSpace: typeof import("./cross-space.js");
  sync: typeof import("./sync/entry.js");
}

// Keep the synchronous path for an already opened section. Concurrent requests share
// the module download, while a failed load leaves a later visit free to try again.
const loaded: Partial<Clients> = {};
const loading = new Map<SettingsEntry, Promise<void>>();

export function prepare<K extends SettingsEntry>(name: K): Promise<void> {
  let pending = loading.get(name);
  if (!pending) {
    pending = import(settingsPath(name)).then(
      (client: Clients[K]) => {
        loaded[name] = client;
      },
      () => {
        loading.delete(name);
        throw new Error(globalThis.t.text("workbench.settings-directory.try-again-moment"));
      },
    );
    loading.set(name, pending);
  }
  return pending;
}

export function load<K extends SettingsEntry>(name: K, root: HTMLElement, mount: (client: Clients[K]) => void) {
  const ready = loaded[name];
  if (ready) return mount(ready);
  const connected = root.isConnected;
  void prepare(name).then(
    () => {
      if (!connected || root.isConnected) mount(loaded[name]!);
    },
    (failure) => {
      if (!root.isConnected) return;
      const toast = document.querySelector<HTMLElement>("[data-settings-toast], [data-toast]");
      if (toast) molisWorkRequest.toast(toast, failure);
    },
  );
}
