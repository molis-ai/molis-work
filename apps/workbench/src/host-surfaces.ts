import type { HostSurfaceRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { shelfSurface } from "@molis-ai/molis-work-module-shelf/surface";
import { studioSurface } from "@molis-ai/molis-work-plugin-studio/surface";
import { bindPlatformFrames } from "@molis-ai/molis-work-ui-host/platform-surfaces";
import { BUILTIN_PLUGIN_CATALOG } from "./builtin-plugins.js";

/**
 * The compiled-in catalog's Manifests are data the build wrote; frozen all the way down here, once, nothing can change one after a Host
 * compared it with an installation, and the Runtime works out its digest once (129-6 ③; goes with this catalog in 129-6 ④b).
 */
function freezeThroughout(value: object, seen = new Set<object>()): void {
  if (seen.has(value)) return;
  seen.add(value);
  // A part frozen only on its surface (an `Object.freeze([...])` list) is walked too: what is inside it is frozen as well.
  for (const child of Object.values(value)) if (typeof child === "object" && child !== null) freezeThroughout(child, seen);
  Object.freeze(value);
}
for (const { manifest } of BUILTIN_PLUGIN_CATALOG) freezeThroughout(manifest);

const { framed, hosted } = bindPlatformFrames(studioSurface, shelfSurface);
export const HOST_FRAMED_SURFACES: readonly HostSurfaceRegistration[] = framed.map(entry => entry.registration);

/** What the runtime runs, for settings, words, side tabs and owner states. The catalog alone is for what a person chooses. */
export const SHIPPED_WORKBENCH_PARTS: readonly HostSurfaceRegistration[] = [...BUILTIN_PLUGIN_CATALOG, ...hosted.map(entry => entry.registration)];

/** What the shell frames: the built-in plugins' workbench parts, then the platform's own framed surfaces. */
export const WORKBENCH_SURFACE_CATALOG: readonly HostSurfaceRegistration[] = [...BUILTIN_PLUGIN_CATALOG, ...HOST_FRAMED_SURFACES];
