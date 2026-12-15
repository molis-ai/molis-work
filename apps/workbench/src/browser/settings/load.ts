import { settingsPath, type SettingsEntry } from "./assets.js";

interface Clients {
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
declare global {
  var molisWorkSettings: Clients;
}

const loading = new Map<SettingsEntry, Promise<void>>();
export function load<K extends SettingsEntry>(name: K, root: HTMLElement, mount: (client: Clients[K]) => void) {
  const ready = globalThis.molisWorkSettings?.[name];
  if (ready) return mount(ready);
  // Callers can also prepare a detached page. Only abandon pages removed during the download.
  const connected = root.isConnected;
  let pending = loading.get(name);
  if (!pending) {
    pending = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = settingsPath(name);
      script.onload = () => resolve();
      script.onerror = () => {
        loading.delete(name);
        script.remove();
        reject(new Error(globalThis.t.text("workbench.settings-directory.try-again-moment")));
      };
      document.head.append(script);
    });
    loading.set(name, pending);
  }
  void pending.then(
    () => {
      if (!connected || root.isConnected) mount(globalThis.molisWorkSettings[name]);
    },
    (failure) => {
      if (!root.isConnected) return;
      const toast = document.querySelector<HTMLElement>("[data-settings-toast], [data-toast]");
      if (toast) molisWorkRequest.toast(toast, failure);
    },
  );
}
