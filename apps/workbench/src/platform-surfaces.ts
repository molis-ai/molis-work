import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PLATFORM_SURFACES, PLATFORM_SURFACE_CLIENT_PATHS, type PlatformSurfaceClientPath } from "@molis-ai/molis-work-ui-host";
import { renderMolisWorkCharactersClientScript } from "./characters/client-asset.js";
import { workbenchNavigationLabel } from "./navigation-label.js";
import { renderMolisWorkSessionsClientScript } from "./sessions/client-asset.js";

/** Only shell pages with a rail placement enter the tab directory. Framed views come from the Manifest. */
export const PLATFORM_NAVIGATION = PLATFORM_SURFACES.filter(surface => "navigation" in surface).map(surface => ({
  id: surface.id, accepts_objects: surface.accepts_objects, ...surface.navigation,
  search_row: "search_row" in surface ? surface.search_row : undefined,
}));

type NavigationId = typeof PLATFORM_NAVIGATION[number]["id"];
const navigation = (id: NavigationId) => PLATFORM_NAVIGATION.find(entry => entry.id === id)!;

export function platformNavigationLabel(id: NavigationId): string {
  const { label } = navigation(id);
  return workbenchNavigationLabel(label.key, () => say.text(label));
}

export const platformNavigationHint = (id: NavigationId) => say.text(navigation(id).hint);

/** Bind only the programs here. Their URLs and when to load them belong to the surface. */
const programs: Readonly<Record<PlatformSurfaceClientPath, () => string>> = {
  [PLATFORM_SURFACE_CLIENT_PATHS.characters]: renderMolisWorkCharactersClientScript,
  [PLATFORM_SURFACE_CLIENT_PATHS.sessions]: renderMolisWorkSessionsClientScript,
};

export function platformSurfaceClientScript(path: PlatformSurfaceClientPath): string {
  return programs[path]();
}
