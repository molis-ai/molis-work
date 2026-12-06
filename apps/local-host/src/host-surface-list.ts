import type { HostSurfaceRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { shelfSurface, shelfSyncDocument } from "@molis-ai/molis-work-module-shelf/surface";
import { studioSurface } from "@molis-ai/molis-work-plugin-studio/surface";

/** A platform surface with the package its words and client assets come from. */
export type HostSurface = HostSurfaceRegistration & { readonly package_name: string };

/** Shelf's surface: the platform part the Host mounts itself (`ShelfPart`, 113-4), whose declaration the platform reads like a shipped part's. */
export const SHELF_SURFACE: HostSurface = { ...shelfSurface, sync: { ...shelfSurface.sync, copies: { ...shelfSyncDocument, statusScope: 'document' } }, package_name: "@molis-ai/molis-work-module-shelf" };

/**
 * The platform's own surfaces the shell frames like a plugin's page (47-1 C): the plugin studio, and Shelf, which the Host mounts in the
 * Home (44B, decision 66; 113-4). Not plugins: no catalog, settings, market, project membership or install a person makes; their
 * declaration gives their page its requests and words, their prompts their owner, and their data the stores and sync collections they
 * always had. Kept apart from host-surfaces.ts so the plugin registry can name Shelf without importing that file.
 */
export const HOST_SURFACE_REGISTRATIONS: readonly HostSurface[] = [
  { ...studioSurface, package_name: "@molis-ai/molis-work-plugin-studio" },
  SHELF_SURFACE,
];
