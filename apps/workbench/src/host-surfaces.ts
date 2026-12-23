import type { HostSurfaceRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { shelfSurface } from "@molis-ai/molis-work-module-shelf/surface";
import { studioSurface } from "@molis-ai/molis-work-plugin-studio/surface";
import { bindPlatformFrames } from "@molis-ai/molis-work-ui-host/platform-surfaces";
const { framed, hosted } = bindPlatformFrames(studioSurface, shelfSurface);
export const HOST_FRAMED_SURFACES: readonly HostSurfaceRegistration[] = framed.map(entry => entry.registration);

/** Platform-owned parts only. Plugin pages and their files arrive from the Host with an installation. */
export const HOSTED_SURFACES: readonly HostSurfaceRegistration[] = hosted.map(entry => entry.registration);
