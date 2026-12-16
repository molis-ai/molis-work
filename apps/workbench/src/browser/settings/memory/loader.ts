// The settings cover passes its own search string. The workbench URL can name a different session.
type Client = typeof import("./entry.js");
declare global {
  var molisWorkMemorySettings: Client;
  var molisWorkBindMemorySettings: (container?: HTMLElement | Document, context?: { search: string }) => void;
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
      reject(new Error(globalThis.t.text("workbench.settings-memory.reading-did-not-finish-reload-try-again")));
    };
    document.head.append(script);
  }));
}

function bind(root: HTMLElement, search: string) {
  if (root.dataset.memoryBound) return;
  root.dataset.memoryBound = "loading";
  void loadClient().then(
    (client) => {
      if (!root.isConnected) {
        delete root.dataset.memoryBound;
        return;
      }
      client.mount(root, search);
      root.dataset.memoryBound = "1";
    },
    (failure) => {
      delete root.dataset.memoryBound;
      if (!root.isConnected) return;
      const error = root.querySelector<HTMLElement>("[data-memory-error]")!;
      globalThis.molisWorkRequest.show(error, failure);
      error.hidden = false;
      root.querySelector("[data-memory-reload]")!.addEventListener("click", () => bind(root, search), { once: true });
    },
  );
}

globalThis.molisWorkBindMemorySettings = (container = document, context = location) => {
  if (container instanceof HTMLElement && container.matches("[data-memory-settings]")) bind(container, context.search);
  else container.querySelectorAll<HTMLElement>("[data-memory-settings]").forEach((root) => bind(root, context.search));
};
const start = () => globalThis.molisWorkBindMemorySettings();
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
else start();
export {};
