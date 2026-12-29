import { mountCharacters } from "./client.js";

/** The factories the workbench's deferred loader finds by plugin bundle (`globalThis.molisWorkbenchPluginFactories`). */
type PluginFactories = Record<string, (host: object) => void>;
const page = globalThis as { molisWorkbenchPluginFactories?: PluginFactories };
page.molisWorkbenchPluginFactories ||= {};
page.molisWorkbenchPluginFactories.characters = () => mountCharacters();
mountCharacters();
document.addEventListener("molis-work:settings-embed", () => mountCharacters());
