import { PLACEMENT_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/placement";
import { ARTIFACT_ACTION_PERMISSIONS } from "@molis-ai/molis-work-module-artifacts";
import { homePermissionServiceNow } from "./home-side.js";
import { PLATFORM_SURFACES, type PlatformSurface } from "@molis-ai/molis-work-ui-host";
import { handleCharactersHttp, hostCharactersInvoke } from "./characters-http.js";
import { projectArtifactDeclaration } from "./declared-types.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { bindLocalWebActions, localWebActionContext } from "./local-web-actions.js";
import { matchesNativePluginPrefix } from "./native-plugin-http.js";
import { resolveConfiguredHome } from "./product-home.js";
import { handleSessionsHttp } from "./sessions-http.js";
import { handleShelfHttp } from "./shelf-part-http.js";
import type { CatalogRequestContext } from "./web-catalog-routes.js";
import { homeRouteProjectPlugins, type ProjectRuntimeContext } from "./web-project-context.js";
import { openLibraryOriginal } from "./version-bodies.js";
import type { WebRequestContext, WebRoute } from "./web-route-table.js";

/** Binding a route selects its caller. The handlers still check the requested action, page and live grants. */
const handlers = {
  "version-owner": ({ request, response, url, options, userActions, controlToken, composition, serverOptions, readArtifactDisplay, store, localHost, hostReference }: ProjectRuntimeContext) => {
    const homeDirectory = serverOptions.homeDirectory ?? resolveConfiguredHome();
    return composition.handleArtifactNativePluginHttp(request, response, url.pathname, {
      projectId: options.projectId, routePrefix: options.routePrefix ?? "",
      projectTitle: options.project?.display_name ?? "Molis Work",
      actions: userActions(ARTIFACT_ACTION_PERMISSIONS), controlToken,
      homeDirectory,
      offeredActions: original_file => userActions(ARTIFACT_ACTION_PERMISSIONS, { original_file }),
      // The person reads an original the 成果库 keeps as its own asset as any asset is read: asked of the permission service (C-11).
      openOriginal: async (version, original, signal) => openLibraryOriginal({ homeDirectory, permissions: () => homePermissionServiceNow(homeDirectory) },
        await localWebActionContext(localHost, hostReference, ARTIFACT_ACTION_PERMISSIONS, signal), version, original),
      // Each 成果 type's owner previews its own versions on its installation's grants (A4, V-21).
      ownerActions: permissions => userActions(permissions),
      placementReader: userActions([PLACEMENT_READ_PERMISSION]),
      typeFor: version => projectArtifactDeclaration(store.db, version), readArtifactDisplay,
      pageCsp: composition.PAGE_CSP,
    });
  },
  "person-action": ({ request, response, url, localHost, hostReference }: ProjectRuntimeContext) =>
    handleCharactersHttp(request, response, url, hostCharactersInvoke(localHost, hostReference)),
  "local-owner": (context: ProjectRuntimeContext | CatalogRequestContext) => {
    const project = "hostReference" in context ? context.hostReference : undefined;
    return handleSessionsHttp(context.request, context.response, context.url,
      signal => bindLocalWebActions(context.localHost, project, LOCAL_OWNER_PERMISSIONS, { signal }), project !== undefined);
  },
  manifest: (context: WebRequestContext) => handleShelfHttp(context.request, context.response, context.url,
    context.localHost, context.controlToken, context.composition.PAGE_CSP, homeRouteProjectPlugins(context),
    context.composition.accountRegistration, context.composition.appearance),
};

function shellRoute<Context extends { readonly url: URL }>(
  { id, prefixes }: Extract<PlatformSurface, { readonly id: string }>, handle: WebRoute<Context>["handle"],
): WebRoute<Context> {
  return { id, handle: context => prefixes.some(prefix => matchesNativePluginPrefix(context.url.pathname, prefix)) && handle(context) };
}

export const PLATFORM_SURFACE_ROUTES: readonly WebRoute<ProjectRuntimeContext>[] = PLATFORM_SURFACES
  .filter(surface => surface.scope !== "home-part").map(surface => shellRoute<ProjectRuntimeContext>(surface, handlers[surface.access]));

export const HOME_PLATFORM_SURFACE_ROUTES: readonly WebRoute<CatalogRequestContext>[] = PLATFORM_SURFACES
  .filter(surface => surface.scope === "project-or-home").map(surface => shellRoute<CatalogRequestContext>(surface, handlers[surface.access]));

/** Fixed Home parts resolve their own Manifest routes before the project runtime, including project-prefixed requests. */
export const HOSTED_PART_ROUTES: readonly WebRoute<WebRequestContext>[] = PLATFORM_SURFACES
  .filter(surface => surface.scope === "home-part").map(surface => ({ id: surface.provider_id, handle: handlers[surface.access] }));
