import { studioClient } from "./studio-client.js";
import type { StudioHost } from "./types.js";

/** The bundle's entry: runs inside `(host) => { ... }` wrapped by esbuild banner/footer. */
declare const host: StudioHost;
studioClient(host);
