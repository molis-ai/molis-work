import type { SettingsEmbed } from "../elements.js";

type Client = typeof import("./entry.js");
declare global {
  var molisWorkMemorySettings: Client;
  var molisWorkBindMemorySettings: (container?: HTMLElement | Document, retain?: SettingsEmbed["retain"]) => void;
}

let loading: Promise<Client> | undefined;
function loadClient() {
  return (loading ??= new Promise<Client>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/assets/molis-work-settings-memory.js";
    script.onload = () => resolve(globalThis.molisWorkMemorySettings);
    script.onerror = () => {
      loading = undefined;
      script.remove();
      reject(new Error(globalThis.t.text("common.child.view-code-not-fetched")));
    };
    document.head.append(script);
  }));
}

function bind(root: HTMLElement, retain?: SettingsEmbed["retain"]) {
  if (root.dataset.memoryBound) return;
  root.dataset.memoryBound = "loading";
  void loadClient().then(
    (client) => {
      if (!root.isConnected) {
        delete root.dataset.memoryBound;
        return;
      }
      client.mount(root, retain);
      root.dataset.memoryBound = "1";
    },
    (failure) => {
      delete root.dataset.memoryBound;
      const error = root.querySelector<HTMLElement>("[data-memory-error]");
      if (!error) return;
      globalThis.molisWorkRequest.show(error, failure);
      error.hidden = false;
      const again = document.createElement("button");
      again.type = "button";
      again.className = "mw-btn mw-btn--secondary mw-btn--sm";
      again.textContent = globalThis.t.text("common.control.retry");
      again.addEventListener("click", () => { error.hidden = true; bind(root, retain); }, { once: true });
      error.append(" ", again);
    },
  );
}

globalThis.molisWorkBindMemorySettings = (container = document, retain) => {
  if (container instanceof HTMLElement && container.matches("[data-memory-settings]")) bind(container, retain);
  else container.querySelectorAll<HTMLElement>("[data-memory-settings]").forEach(root => bind(root, retain));
};
const start = () => globalThis.molisWorkBindMemorySettings();
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
else start();
export {};
