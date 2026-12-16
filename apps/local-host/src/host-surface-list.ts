import type { HostSurfaceRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { shelfSurface } from "@molis-ai/molis-work-module-shelf/surface";
import { studioSurface } from "@molis-ai/molis-work-plugin-studio/surface";
import { bindPlatformFrames } from "@molis-ai/molis-work-ui-host/platform-surfaces";

const { framed } = bindPlatformFrames(studioSurface, shelfSurface);
export type HostSurface = HostSurfaceRegistration & { readonly package_name: string };
export const HOST_SURFACE_REGISTRATIONS: readonly HostSurface[] = framed.map(({ registration, package_name }) => ({
  ...registration, package_name,
}));

/** ShelfPart needs its shipped Manifest and sync binding before the plugin catalog is checked. */
export const SHELF_SURFACE = HOST_SURFACE_REGISTRATIONS.find(entry => entry.manifest === shelfSurface.manifest)!;
