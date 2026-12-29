import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { renderHomePluginPage, type WorkbenchAppearancePorts } from "@molis-ai/molis-work-app-workbench";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { BASELINE_FONT, BASELINE_REGISTRY, BASELINE_SKIN, renderFontScope, renderMonoScope, renderSkinScopes } from "@molis-ai/molis-work-design-system";
import { localizeActionErrorResponse, localizeWebErrorMessage, readText, runWithPluginText } from "@molis-ai/molis-work-host-base";
import { shelfUiContribution } from "@molis-ai/molis-work-module-shelf/surface";
import { matchDeclaredPageRoute, type DeclaredPageRouteMatch } from "@molis-ai/molis-work-plugin-sdk";
import { escapeHtml, fontFaceRules } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installedAppearance, installedAppearanceChoices } from "@molis-ai/molis-work-service-appearance";
import { directoryEntryEnabled, pluginTextReader, type PluginDirectory, type PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { requestedStageInstallation, sameInstalledRelease } from "./installed-stage-identity.js";
import { localOwnerContext } from "./local-web-actions.js";
import { isPluginPageUrl, pageContextReader, pluginRouteControl, projectRouteControl } from "./plugin-actions-client.js";
import type { PluginContextValue } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { runningPluginDirectory } from "./plugin-directory.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { answerPluginRoute, PLUGIN_MANAGEMENT_OPERATIONS } from "./plugin-route-operations.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { captureRuntimeStageOwner, type RuntimeStageOwner } from "./project-plugin-stages.js";
import { projectPluginPlatform, projectPluginPlatforms, type ProjectPluginState } from "./project-plugin-state.js";
import { readLocalWebJson, sendLocalWebJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { htmlLang } from "./web-locale.js";

/** The project a Shelf route names: where its library is and whether it reaches the plugin (`projectPluginJudge`); null when there is none. */
export type ShelfRouteProjectPlugins = (projectId: string) => Promise<{
  readonly database_path: string;
  readonly display_name?: string;
  readonly workspace?: () => PluginContextValue<"workspace"> | null | Promise<PluginContextValue<"workspace"> | null>;
  reaches(pluginId: string): boolean;
} | null>;

/** A tagged lazy frame must not fall through to a different scope or an unbound page. */
function unavailableStage(response: ServerResponse, expected?: SurfaceInstallationRef): boolean {
  if (!expected) return false;
  const refused = localizeActionErrorResponse(new ActionError("actions.provider_changed", "Shelf provider changed", { text_key: "common.error.conflict" }));
  writeLocalJson(response, refused.status, refused.body);
  return true;
}

/**
 * Shelf's page (`/plugins/system.shelf`, `/side/system.shelf/<view>`) and its declared routes (`/api/platform/shelf/…`, which the web server rewrites to
 * `/api/plugins/system.shelf/…`), served from `ShelfPart`. Called only after the common local transport Host/Origin/token checks. Under a
 * project's path (`/projects/<id>/…`) a page or route runs in that project once it exists and reaches Shelf; the project comes from the path
 * alone. Without the prefix it runs in no project, as the person's own. Nobody turns Shelf off, restarts, upgrades or removes it (S-34): the
 * management operations are not its routes.
 */
export async function handleShelfHttp(
  request: IncomingMessage,
  response: ServerResponse,
  incomingUrl: URL,
  host: HostPersonEntry,
  controlToken: string,
  csp: string,
  projectPlugins?: ShelfRouteProjectPlugins,
  accountRegistration = false,
  appearance?: WorkbenchAppearancePorts,
): Promise<boolean> {
  const prefixed = /^\/projects\/([^/]+)(\/(?:api\/plugins\/[^/]+\/.*|side\/[^/]+\/[^/]+|plugins\/[^/]+))$/u.exec(incomingUrl.pathname);
  const url = prefixed ? new URL(prefixed[2]! + incomingUrl.search, incomingUrl) : incomingUrl;
  if (request.method === "POST" && /^\/api\/plugins\/[^/]+\/invalidate$/u.test(url.pathname)) return false;
  const sidePage = /^\/side\/([a-z0-9][a-z0-9.-]*)\/([a-z0-9-]+)$/u.exec(url.pathname);
  const page = sidePage ?? /^\/plugins\/([a-z0-9][a-z0-9.-]*)$/u.exec(url.pathname);
  const route = /^\/api\/plugins\/([^/]+)\//u.exec(url.pathname);
  if (!page && !route) return false;
  const pageAuthority = route ? pluginPageRequest(request) : undefined;
  const bound = pageAuthority?.installedRoute();
  if (bound?.projectId != null) return false;
  let expected: SurfaceInstallationRef | undefined;
  try { expected = page ? requestedStageInstallation(url) : undefined; }
  catch (error) { const refused = localizeActionErrorResponse(error); writeLocalJson(response, refused.status, refused.body); return true; }
  if (expected?.scope === "project") return false;
  const shelf = host.shelf;
  if (!shelf) return unavailableStage(response, expected);
  const pluginId = shelf.manifest.plugin_uuid;
  // A tagged lazy frame names an installation; Shelf is none, so such a frame never draws it.
  if (expected || (page ? page[1] !== pluginId : route![1] !== pluginId)) return unavailableStage(response, expected);
  const side = sidePage?.[2] ?? (page ? url.searchParams.get("side") : null);
  const sideView = side ? shelf.manifest.ui?.views?.find(view => view.slot === "side" && view.view_id === side) : undefined;
  if (side !== null && !sideView) { sendLocalWebRefusal(response, new ActionError("actions.missing", "Shelf endpoint missing", { text_key: "common.error.endpoint-not-found" })); return true; }
  const operation = route ? url.pathname.slice(`/api/plugins/${pluginId}/`.length) : "";
  if (PLUGIN_MANAGEMENT_OPERATIONS.has(operation)) {
    const missing = localizeActionErrorResponse(new ActionError("actions.missing", "Shelf endpoint missing", { text_key: "common.error.endpoint-not-found" }));
    writeLocalJson(response, missing.status, missing.body); return true;
  }
  const entry = { manifest: shelf.manifest };
  const pageLocale = () => ({ readText, htmlLang, accountRegistration, appearance: appearance?.current() });
  try { await shelf.ready(); }
  catch (error) {
    if (page) {
      const message = localizeWebErrorMessage(error, "common.error.plugin-unavailable");
      response.writeHead(503, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": csp, "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
      response.end(renderHomePluginPage(entry, null, message, controlToken, pageLocale(), true, sideView?.view_id));
    } else {
      const failure = error instanceof ActionError ? error : new ActionError("actions.plugin_unavailable", "Shelf startup failed", { text_key: "common.error.plugin-unavailable" });
      writeLocalJson(response, 503, localizeActionErrorResponse(failure).body);
    }
    return true;
  }
  if (bound && !sameInstalledRelease(bound.release, shelf.record)) return unavailableStage(response, { scope: "home", ...bound.release });
  let project: (LocalHostProjectReference & { display_name?: string; workspace?: () => PluginContextValue<"workspace"> | null | Promise<PluginContextValue<"workspace"> | null> }) | undefined;
  if (prefixed) {
    const found = await routeProject(prefixed[1]!, pluginId, projectPlugins);
    if (found instanceof ActionError) { const refused = localizeActionErrorResponse(found); writeLocalJson(response, refused.status, refused.body); return true; }
    project = found;
  }
  const contribution = shelf.contribution();
  if (page) {
    if (request.method !== "GET") { sendLocalWebJson(response, 405, { error: "Method not allowed" }); return true; }
    const slot = sideView ? "workbench.side" : "workbench.main";
    const view = contribution?.views?.find(view => (!sideView || view.descriptor.contribution_id === sideView.contribution_id)
      && view.descriptor.surfaces?.some(surface => surface.target_slot_id === slot));
    const surface = view?.descriptor.surfaces?.find(surface => surface.target_slot_id === slot);
    const source = shelf.lifecycle.activeInstance?.(pluginId)?.source?.();
    const html = source && view?.descriptor.contribution_id === shelfUiContribution.descriptor.contribution_id && surface
      ? runWithPluginText(source.activation, () => shelfUiContribution.render({
        contribution_id: view.descriptor.contribution_id, surface: surface.surface_id, model: shelfViewModel(),
      })) : null;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": csp, "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
    response.end(renderHomePluginPage(entry, html, null, controlToken, pageLocale(), false, sideView?.view_id, project));
    return true;
  }
  if (!contribution) {
    const missing = localizeActionErrorResponse(new ActionError("actions.missing", "Shelf plugin unavailable", { text_key: "common.error.plugin-unavailable" }));
    writeLocalJson(response, missing.status, missing.body); return true;
  }
  const abort = new AbortController();
  const stop = () => abort.abort(new ActionError("actions.cancelled", "Shelf request cancelled", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) stop(); };
  request.once("aborted", disconnected); response.once("close", disconnected);
  const plain = {
    ...pluginRouteControl(pageAuthority ? AbortSignal.any([abort.signal, pageAuthority.signal]) : abort.signal, () => {
      if (host.lifecycle() !== "running" || !shelf.installation(shelf.record.install_id)) {
        throw new ActionError("actions.plugin_unavailable", "Shelf installation unavailable", { text_key: "common.error.plugin-unavailable" });
      }
    }, pageAuthority?.assertCurrent),
    project_title: project?.display_name,
  };
  let routed: ReturnType<typeof projectRouteControl> | undefined;
  try {
    abort.signal.throwIfAborted();
    const projectRoot = project ? `/projects/${encodeURIComponent(project.project_id)}` : undefined;
    const context_reader = pageContextReader(request, url, {
      titleOf: target => isPluginPageUrl(target, pluginId)
        ? shelf.manifest.name
        : project?.display_name && (target.pathname === projectRoot || target.pathname === `${projectRoot}/`)
          ? project.display_name
          : null,
      ...(project?.workspace ? { workspace: project.workspace } : {}),
    });
    const caller = { ...await localOwnerContext(host, project), ...(context_reader ? { context_reader } : {}) };
    abort.signal.throwIfAborted();
    routed = projectRouteControl(plain, project?.project_id ?? null, project ? host.actionClient(project) : host.homeActionClient(), async () => {
      if (!project || !prefixed) return;
      const found = await routeProject(prefixed[1]!, pluginId, projectPlugins);
      if (found instanceof ActionError) throw found;
    }, caller, { id: randomUUID() }, pageAuthority);
    const handled = await answerPluginRoute({
      install_id: shelf.record.install_id,
      router: shelf.router(),
      holds: permission => shelf.lifecycle.installation(pluginId)?.holds(permission) === true,
      // Shelf refuses in its own words: the reader is its running activation, never what the answer says (`withPluginRefusalWords`).
      words: () => { const source = shelf.lifecycle.activeInstance?.(pluginId)?.source?.(); return source ? pluginTextReader(source.activation) : null; },
    }, request, response, url, LOCAL_PERSON_ACTOR_ID, {}, {
      platformWords: true,
      execution: routed?.control ?? plain,
      stop,
      readBody: async (request, maxBytes) => {
        // The route's own limit, or every plugin route's default (`PLUGIN_ROUTE_DEFAULT_BODY_BYTES`). Shelf also validates its input.
        try { return await readLocalWebJson(request, maxBytes); }
        catch (error) {
          if (error instanceof ActionError) throw error;
          throw new ActionError(error instanceof RangeError ? "actions.input_too_large" : "actions.input_invalid",
            "Invalid shelf request body", { text_key: error instanceof RangeError ? "common.error.too-large" : "common.error.invalid" });
        }
      },
    });
    if (!handled) sendLocalWebRefusal(response, new ActionError("actions.missing", "Shelf endpoint missing", { text_key: "common.error.endpoint-not-found" }));
  } finally { stop(); routed?.end(); request.off("aborted", disconnected); response.off("close", disconnected); }
  return true;
}

/**
 * The project the path names, while it exists and reaches Shelf; otherwise why not. Checked when the route starts and before each write.
 */
async function routeProject(segment: string, pluginId: string, projectPlugins: ShelfRouteProjectPlugins | undefined):
Promise<(LocalHostProjectReference & { display_name?: string; workspace?: () => PluginContextValue<"workspace"> | null | Promise<PluginContextValue<"workspace"> | null> }) | ActionError> {
  let projectId: string;
  try { projectId = decodeURIComponent(segment); } catch { return new ActionError("actions.missing", "Shelf project not found", { text_key: "common.error.not-found" }); }
  const found = projectPlugins ? await projectPlugins(projectId) : null;
  if (!found) return new ActionError("actions.missing", "Shelf project not found", { text_key: "common.error.not-found" });
  if (!found.reaches(pluginId)) return new ActionError("actions.plugin_disabled", "Shelf plugin disabled in project", { text_key: "common.error.plugin-disabled" });
  return { ...molisWorkHostProjectReference({ databasePath: found.database_path, projectId }), display_name: found.display_name, ...(found.workspace ? { workspace: found.workspace } : {}) };
}

/** What Shelf's view is drawn with: the page's own escaping and language. */
function shelfViewModel() {
  return { primitives: { escape: (value: unknown) => escapeHtml(String(value)), text: readText } };
}

export interface ProjectPageRoute extends DeclaredPageRouteMatch {
  readonly owner: RuntimeStageOwner;
  readonly directoryEntry: PluginDirectoryEntry;
}

/** The same per-partition installations supply the shell's entries, declared URLs and side tabs. */
export function partitionUiDirectory(state: ProjectPluginState, home?: string): PluginDirectory {
  return projectPluginPlatforms(state).flatMap(platform => runningPluginDirectory(platform.supervisor, home));
}

export function matchPageRoute(url: URL, state: ProjectPluginState, directory: PluginDirectory, shown: readonly string[]): ProjectPageRoute | null {
  const enabled = new Set(shown);
  for (const entry of directory) {
    if (!directoryEntryEnabled(entry, enabled)) continue;
    const platform = projectPluginPlatform(state, entry.plugin_id);
    const manifest = platform?.supervisor.manifest(entry.plugin_id);
    if (!manifest?.ui.page_routes?.length || manifest.plugin_uuid !== entry.plugin_id) continue;
    const match = matchDeclaredPageRoute([manifest], url.pathname, url.searchParams);
    if (!match) continue;
    const owner = captureRuntimeStageOwner(platform, "project", { manifest });
    if (owner) return { ...match, owner, directoryEntry: entry };
  }
  return null;
}

const appearanceRefKey = (ref: { readonly id: string; readonly revision: number }) => `${ref.id}@${ref.revision}`;

export function appearanceSheet(): string | null {
  const { skins, fonts } = installedAppearanceChoices();
  const baseSkin = appearanceRefKey(BASELINE_SKIN.ref);
  const baseFont = appearanceRefKey(BASELINE_FONT.ref);
  const parts: string[] = [];
  const emittedFonts = new Set<string>([baseFont]);

  for (const font of fonts) {
    const key = appearanceRefKey(font.ref);
    if (emittedFonts.has(key)) continue;
    const resolved = installedAppearance({ skin: BASELINE_SKIN.ref, font: { policy: "pinned", scheme: font.ref }, mono: font.ref });
    if (!resolved) continue;
    const faces = fontFaceRules(resolved.font, BASELINE_REGISTRY);
    if (!faces.ok) continue;
    if (faces.value) parts.push(faces.value);
    parts.push(renderFontScope(resolved.font), renderMonoScope(resolved.mono));
    emittedFonts.add(key);
  }

  const additional = skins.flatMap(skin => {
    if (appearanceRefKey(skin.ref) === baseSkin) return [];
    const resolved = installedAppearance({ skin: skin.ref, font: { policy: "follow-skin" }, mono: null });
    return resolved ? [resolved.skin] : [];
  });
  parts.push(renderSkinScopes(additional));

  const css = parts.filter(Boolean).join("\n");
  return css || null;
}
