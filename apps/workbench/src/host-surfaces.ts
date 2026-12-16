import type { HostSurfaceRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { shelfSurface } from "@molis-ai/molis-work-module-shelf/surface";
import { studioSurface } from "@molis-ai/molis-work-plugin-studio/surface";
import { bindPlatformFrames } from "@molis-ai/molis-work-ui-host/platform-surfaces";
import { BUILTIN_PLUGIN_CATALOG } from "./builtin-plugins.js";

const { framed, hosted } = bindPlatformFrames(studioSurface, shelfSurface);
export const HOST_FRAMED_SURFACES: readonly HostSurfaceRegistration[] = framed.map(entry => entry.registration);

/** What the runtime runs, for settings, words, side tabs and owner states. The catalog alone is for what a person chooses. */
export const SHIPPED_WORKBENCH_PARTS: readonly HostSurfaceRegistration[] = [...BUILTIN_PLUGIN_CATALOG, ...hosted.map(entry => entry.registration)];

/** What the shell frames: the built-in plugins' workbench parts, then the platform's own framed surfaces. */
export const WORKBENCH_SURFACE_CATALOG: readonly HostSurfaceRegistration[] = [...BUILTIN_PLUGIN_CATALOG, ...HOST_FRAMED_SURFACES];
