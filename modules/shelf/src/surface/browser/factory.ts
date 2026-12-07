import { shelfClient } from "./client.js";
import { shelfSettingsClient } from "./settings/factory.js";
import type { ShelfHost } from "./types.js";

/** The bundle's entry. It runs inside the factory `(host) => { … }` that src/client.ts wraps around it, so `host` is the factory's own. */
declare const host: ShelfHost;
if (host.root.matches("[data-shelf-settings]") || host.root.querySelector("[data-shelf-settings]")) shelfSettingsClient(host);
else shelfClient(host);
