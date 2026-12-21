import { CHARACTERS_CLIENT_PATH } from "../../characters/client-path.js";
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

// The task picker may already have brought in the role bundle without its terminal.
function load() {
  if (!document.querySelector("[data-characters]")) return;
  if (!("molisPageTerminal" in globalThis) && !document.querySelector('script[src$="/desktop/pty-client.js"]')) {
    const terminal = document.createElement("script");
    terminal.src = "/desktop/pty-client.js";
    terminal.onload = load;
    terminal.onerror = () => failed(terminal);
    document.head.append(terminal);
    return;
  }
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
