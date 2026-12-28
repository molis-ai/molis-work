import { CHARACTER_PLUGIN_ID } from "@molis-ai/molis-work-contracts/modules/characters";
import type { HostSurfaceRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { PLATFORM_RECEIVE_STATION, type OwnedTextRef, type UiViewGroup, type UiViewHue } from "@molis-ai/molis-work-contracts/platform/ui";
import { MEMORY_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/memory";
import { SESSIONS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/sessions";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PLATFORM_SURFACE_CLIENT_PATHS, PLATFORM_SURFACE_SEARCH_ROWS } from "./platform-client-paths.js";
export { PLATFORM_SURFACE_CLIENT_PATHS } from "./platform-client-paths.js";

interface Navigation {
  readonly glyph: PluginIconName;
  readonly hue: UiViewHue;
  readonly label: OwnedTextRef;
  /** Only pages with this placement are offered alongside plugins in the picker and the new-tab menu. */
  readonly picker?: { readonly group: UiViewGroup; readonly order: number; readonly hint: OwnedTextRef };
}

type ShellPage = {
  readonly id: string;
  readonly provider_id: string;
  readonly accepts_objects: boolean;
  readonly prefixes: readonly `/${string}`[];
  readonly scope: "project" | "project-or-home";
  readonly access: "version-owner" | "person-action" | "local-owner";
  readonly navigation?: Navigation;
  readonly search_row?: { readonly selector: string; readonly attribute: string };
} & ({ readonly mount: "fragment" } | {
  readonly mount: "deferred" | "settings";
  readonly client: { readonly path: `/assets/${string}.js` };
});

interface HomePart {
  readonly provider_id: string;
  readonly mount: "frame";
  readonly scope: "home-part";
  readonly access: "manifest";
  readonly package_name: string;
}

/**
 * The shell and Local Host read the same placements, mounts and HTTP authority. A framed Home part uses its
 * Manifest's own key, views, routes and grants. Only pages drawn directly by the shell reserve a separate id.
 */
export const PLATFORM_SURFACES = [
  {
    id: "artifacts", provider_id: "system.artifacts", mount: "fragment", accepts_objects: true,
    navigation: { glyph: "package", hue: "pink",
      label: { owner: "workbench", key: "workbench.artifacts.navigation-name" },
      picker: { group: "make", order: 60, hint: { owner: "workbench", key: "workbench.artifacts.navigation-hint" } } },
    scope: "project", prefixes: ["/artifacts", "/api/artifacts"], access: "version-owner",
  },
  {
    id: "characters", provider_id: CHARACTER_PLUGIN_ID, mount: "settings", accepts_objects: false,
    client: { path: PLATFORM_SURFACE_CLIENT_PATHS.characters },
    search_row: PLATFORM_SURFACE_SEARCH_ROWS.characters,
    scope: "project", prefixes: ["/api/platform/characters"], access: "person-action",
  },
  {
    id: "sessions", provider_id: SESSIONS_PROVIDER_ID, mount: "deferred", accepts_objects: true,
    navigation: { glyph: "history", hue: "indigo",
      label: { owner: "workbench", key: "workbench.sessions.navigation-name" },
      picker: { group: "make", order: 65, hint: { owner: "workbench", key: "workbench.sessions.navigation-hint" } } },
    client: { path: PLATFORM_SURFACE_CLIENT_PATHS.sessions },
    search_row: PLATFORM_SURFACE_SEARCH_ROWS.sessions,
    scope: "project-or-home", prefixes: ["/api/sessions"], access: "local-owner",
  },
  {
    // Its data is the memory service's own `/api/memory`, the same in every project: there is no route of its own here.
    id: "memory", provider_id: MEMORY_PROVIDER_ID, mount: "deferred", accepts_objects: false,
    navigation: { glyph: "note", hue: "indigo", label: { owner: "workbench", key: "workbench.memory-page.title" } },
    client: { path: PLATFORM_SURFACE_CLIENT_PATHS.memory },
    scope: "project-or-home", prefixes: [], access: "local-owner",
  },
  {
    provider_id: PLATFORM_RECEIVE_STATION, mount: "frame",
    scope: "home-part", access: "manifest", package_name: "@molis-ai/molis-work-module-shelf",
  },
] as const satisfies readonly (ShellPage | HomePart)[];

export type PlatformSurface = typeof PLATFORM_SURFACES[number];
type ShellSurface = Extract<PlatformSurface, ShellPage>;
export type PlatformSurfaceId = ShellSurface["id"];
export type PlatformSurfaceClient = Extract<PlatformSurface, { readonly client: unknown }>;
export type PlatformSurfaceClientPath = PlatformSurfaceClient["client"]["path"];

/** A reserved shell key. Manifest ids are checked for collisions in the Host's catalog. */
export function platformSurface(id: string): ShellSurface | undefined {
  return PLATFORM_SURFACES.find((surface): surface is ShellSurface => "id" in surface && surface.id === id);
}

/** Keep the original registrations for the shell's identity checks. Studio is framed separately and has no Home part. */
export function bindPlatformFrames(studio: HostSurfaceRegistration, ...sources: HostSurfaceRegistration[]) {
  const hosted = PLATFORM_SURFACES.filter(surface => surface.mount === "frame").map(({ provider_id, package_name }) => {
    const registration = sources.find(entry => entry.manifest.plugin_uuid === provider_id);
    if (!registration) throw new Error(`Missing platform surface for ${provider_id}`);
    return { registration, package_name };
  });
  const framed = [{ registration: studio, package_name: "@molis-ai/molis-work-plugin-studio" }, ...hosted];
  return { framed, hosted };
}
