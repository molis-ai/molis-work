import { CHARACTERS_CLIENT_PATH } from "../../client-directory.js";
import { showRoleRetry } from "./common.js";

function failed(script: HTMLScriptElement) {
  script.remove();
  for (const root of document.querySelectorAll<HTMLElement>("[data-characters]:not([data-characters-mounted])")) {
    const builtin = root.querySelector<HTMLElement>("[data-character-builtin]");
    if (builtin) builtin.hidden = true;
    showRoleRetry(root.querySelector<HTMLElement>("[data-character-body]")!, () => {
      if (builtin) builtin.hidden = false;
      load();
    });
  }
}

// The role bundle can be on the page already; its terminal script loads on demand when a terminal opens.
function load() {
  if (!document.querySelector("[data-characters]")) return;
  const loaded = (globalThis as { molisWorkbenchPluginFactories?: Record<string, (host: object) => void> }).molisWorkbenchPluginFactories?.characters;
  if (loaded) {
    if (document.querySelector("[data-characters]:not([data-characters-mounted])")) loaded({});
    return;
  }
  if (document.querySelector("script[data-characters-client]")) return;
  const script = document.createElement("script");
  script.src = CHARACTERS_CLIENT_PATH;
  script.dataset.charactersClient = "";
  script.onerror = () => failed(script);
  document.head.append(script);
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", load);
else load();
document.addEventListener("molis-work:settings-embed", load);
