import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { buildRegistration } from "./plugin-registry.js";
import { hasStoredPackage } from "./installed-release.js";
import { runningInstallationMatches, sameInstalledRelease } from "./installed-stage-identity.js";
import { hostSurfaceByManifestId } from "./host-surfaces.js";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { pluginPageRequest, pluginPagesFor } from "./plugin-page-authority.js";
import { changePageWorkspace } from "./plugin-page-workspaces.js";
import { markSyncUnchanged, readLocalWebBody, respondLocalWebRefusal, sendLocalWebJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import type { WebRequestContext } from "./web-route-table.js";
import { followPluginRun } from "./plugin-run-stream.js";
import { followPluginBoard } from "./plugin-board-stream.js";
import { projectPluginPlatform, runningProjectPluginState } from "./project-plugins.js";
import { runtimeSideView, runtimeStageOwner, stageEntryFor } from "./project-plugin-stages.js";
import { pageConnectionSlot } from "./plugin-connection-slots-http.js";
import { pageConnectionNeed } from "./plugin-connection-need-http.js";
import { PAGE_INSTALL_MAX_BYTES, pagePackageInstall } from "./plugin-page-install-http.js";
import { stageObjectAction } from "@molis-ai/molis-work-app-workbench";
import { stageOpeningView } from "@molis-ai/molis-work-contracts/platform/plugin";
import { TEAM_PAGE_DRAFT_BODY_BYTES, teamPageDraft } from './team-page-drafts.js';
import { handlePageLocales } from "./web-ui-locales.js";
import { localWebActionContext } from "./local-web-actions.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { BUILDER_PLUGIN_ID } from "@molis-ai/molis-work-plugin-studio";
import { ensurePluginStudioPageActivation } from "./plugin-studio-surface-page.js";

/** The person this authenticated page request belongs to, as the Host's own local entry builds them, for the life of the page. */
const pagePerson = (context: WebRequestContext, project: LocalHostProjectReference | undefined, signal: AbortSignal): Promise<ActionCallContext> =>
  localWebActionContext(context.localHost, project, LOCAL_OWNER_PERMISSIONS, signal);

/** Resolve the same running stage half as rendering; the request names a surface, never an installation. */
async function stagePageSelection(context: WebRequestContext, project: LocalHostProjectReference | undefined, body: Record<string, unknown>) {
  const mount = body.mount;
  if (mount === undefined) return undefined;
  if (!mount || typeof mount !== "object" || Array.isArray(mount)
    || Object.keys(mount).some(key => !["contribution_id", "surface", "target_slot_id"].includes(key)))
    throw new ActionError("actions.input_invalid", "Invalid stage mount", { text_key: "common.error.invalid" });
  const { contribution_id, surface, target_slot_id } = mount as Record<string, unknown>;
  const { localHost } = context;
  const pluginId = body.plugin_id;
  if (typeof pluginId !== "string") throw new ActionError("actions.input_invalid", "Missing or invalid plugin selection", { text_key: "workbench.plugin-page.error.choose-plugin" });
  if (target_slot_id === "workbench.settings") {
    const hostSurface = hostSurfaceByManifestId(pluginId);
    if (hostSurface) {
      const contribution = hostSurface.workbench?.contributions.find(item => item.descriptor.contribution_id === contribution_id
        && item.descriptor.kind === "settings-page"
        && item.descriptor.surfaces?.some(candidate => candidate.surface_id === surface && candidate.target_slot_id === "workbench.settings"));
      if (!contribution) throw new ActionError("actions.forbidden", "Settings contribution is unavailable", { text_key: "workbench.plugin-page.error.settings-unavailable" });
      const settingsView = (hostSurface.manifest.ui.views ?? []).find(view => view.slot === "settings"
        && (view.contribution_id ?? hostSurface.manifest.plugin_uuid + "." + view.view_id) === contribution_id);
      const shelf = localHost.shelf;
      if (!shelf || shelf.manifest.plugin_uuid !== pluginId) throw new ActionError("actions.forbidden", "Settings installation is unavailable", { text_key: "workbench.plugin-page.error.settings-unavailable" });
      return {
        view_id: settingsView?.view_id,
        install_id: shelf.record.install_id,
        installation_generation: shelf.record.installation_generation,
        project_id: null,
        assertCurrent: () => {
          if (localHost.lifecycle() !== "running" || !localHost.shelf?.installation(shelf.record.install_id)) {
            throw new ActionError("actions.plugin_unavailable", "Settings plugin is no longer available", { text_key: "common.error.plugin-unavailable" });
          }
        },
      };
    }
    const state = project && await localHost.withProject(project, runtime => runningProjectPluginState(runtime.store, project.project_id));
    const platform = state && projectPluginPlatform(state, pluginId);
    const active = platform?.supervisor.activeInstance(pluginId);
    const source = active?.source?.();
    const record = active && platform?.runtime.get(active.install_id);
    if (!project || !platform || !source || !record || source.manifest.plugin_uuid !== pluginId || !runningInstallationMatches(record, source)) throw new ActionError("actions.forbidden", "Settings installation is unavailable", { text_key: "workbench.plugin-page.error.settings-unavailable" });
    const manifest = source.manifest;
    const entry = !hasStoredPackage(record) && buildRegistration(manifest);
    const settingsView = (manifest.ui.views ?? []).find(view => view.slot === "settings"
      && (view.contribution_id ?? manifest.plugin_uuid + "." + view.view_id) === contribution_id);
    if (entry) {
      const contribution = entry.workbench?.contributions.find(item => item.descriptor.contribution_id === contribution_id
        && item.descriptor.kind === "settings-page"
        && item.descriptor.surfaces?.some(candidate => candidate.surface_id === surface && candidate.target_slot_id === "workbench.settings"));
      if (!contribution) throw new ActionError("actions.forbidden", "Settings contribution is unavailable", { text_key: "workbench.plugin-page.error.settings-unavailable" });
    } else {
      const liveContribution = active.contribution;
      const liveMatch = liveContribution?.views?.some(item =>
        item.descriptor.contribution_id === contribution_id
        && item.descriptor.surfaces?.some(candidate => candidate.surface_id === surface && candidate.target_slot_id === "workbench.settings"));
      const manifestMatch = Boolean(settingsView && typeof surface === "string" && (surface === settingsView.view_id || surface === "settings"));
      if (!liveMatch && !manifestMatch) throw new ActionError("actions.forbidden", "Settings contribution is unavailable", { text_key: "workbench.plugin-page.error.settings-unavailable" });
    }
    return {
      view_id: settingsView?.view_id,
      install_id: record.install_id,
      installation_generation: record.installation_generation,
      project_id: project.project_id,
      assertCurrent: () => {
        const current = platform.runtime.get(record.install_id), producer = active.source?.();
        if (!active.active() || !producer || !sameInstalledRelease(record, current) || !runningInstallationMatches(current, producer)) {
          throw new ActionError("actions.provider_changed", "Settings provider changed", { text_key: "workbench.plugin-page.error.changed" });
        }
      },
    };
  }
  const state = project ? await localHost.withProject(project, runtime => runningProjectPluginState(runtime.store, project.project_id)) : null;
  const platform = state && projectPluginPlatform(state, pluginId);
  const stage = state && stageEntryFor(state, pluginId);
  const side = stage && target_slot_id === "workbench.side" && typeof body.view_id === "string"
    ? runtimeSideView(platform, stage, body.view_id) : undefined;
  const owner = target_slot_id === "workbench.side" ? side?.owner : state && stage && runtimeStageOwner(state, stage).owner;
  if (side && side.mount.surface !== surface) throw new ActionError("actions.forbidden", "Stage mount no longer matches the active view", { text_key: "workbench.plugin-page.error.unavailable" });
  if (!owner || owner.view.descriptor.contribution_id !== contribution_id
    || !owner.view.descriptor.surfaces?.some(item => item.surface_id === surface && item.target_slot_id === target_slot_id))
    throw new ActionError("actions.forbidden", "Stage mount no longer matches the active view", { text_key: "workbench.plugin-page.error.unavailable" });
  owner.assertCurrent();
  if (body.producer !== undefined && body.producer !== owner.producer)
    throw new ActionError("actions.provider_changed", "Stage provider changed", { text_key: "workbench.plugin-page.error.changed" });
  const reader = stageObjectAction(owner.entry.manifest);
  const manifestViews = owner.entry.manifest.ui.views ?? [];
  const opening = stageOpeningView(owner.entry.manifest);
  const slot = target_slot_id === "workbench.directory" ? "navigator" : target_slot_id === "workbench.side" ? "side" : undefined;
  const candidates = manifestViews.filter(view => view.slot === slot && (view.contribution_id ?? owner.entry.manifest.plugin_uuid + "." + view.view_id) === contribution_id);
  const mountedView = target_slot_id === "workbench.main" || target_slot_id === "workbench.overlay" ? opening
    : candidates.find(view => view.view_id === surface) ?? (candidates.length === 1 ? candidates[0] : undefined);
  return { view_id: mountedView?.view_id, install_id: owner.install_id, installation_generation: owner.installation_generation,
    project_id: owner.scope === "home" ? null : project?.project_id ?? null, assertCurrent: owner.assertCurrent,
    ...(typeof surface === "string" && typeof target_slot_id === "string" && owner.view.descriptor.slots.some(slot => slot.accepts_forms?.length)
      ? { surfaceSlotSource: { contribution_id: owner.view.descriptor.contribution_id, surface, target_slot_id, producer: owner.producer,
        slots: owner.view.descriptor.slots, installation: owner.installation } } : {}),
    ...(reader ? { objectPresentation: { permissions: [...reader.action.permissions], surfaces: (owner.view.descriptor.surfaces ?? []).filter(item => item.target_slot_id === "workbench.main" && item.format === "declarative-html").map(item => item.surface_id) } } : {}) };
}

/** Only the trusted shell calls this, after the owner transport checks. It never hands the returned id to plugin JavaScript. */
export async function handlePluginPageHttp(context: WebRequestContext, project?: LocalHostProjectReference,
  shown?: () => Promise<readonly string[]>): Promise<boolean> {
  const { request, response, url, localHost, serverOptions } = context;
  if (url.pathname === "/api/ui/locales") { await handlePageLocales(context, project?.project_id ?? null, shown); return true; }
  const invalidate = request.method === "POST" && /^\/api\/plugins\/([^/]+)\/invalidate$/u.exec(url.pathname);
  const close = /^\/api\/host\/plugin-pages\/([^/]+)$/u.exec(url.pathname);
  const realtime = url.pathname === '/api/host/plugin-realtime' && (request.method === 'GET' || request.method === 'POST');
  const runStream = url.pathname === '/api/host/plugin-run-stream' && request.method === 'GET';
  const boardStream = url.pathname === '/api/host/plugin-board-stream' && request.method === 'GET';
  const action = url.pathname === "/api/host/plugin-page-actions" && request.method === "POST";
  const drafts = url.pathname === "/api/host/plugin-page-drafts" && request.method === "POST";
  const files = url.pathname === "/api/host/plugin-page-files" && request.method === "POST";
  const check = url.pathname === "/api/host/plugin-page-check" && request.method === "POST";
  const workspace = url.pathname === "/api/host/plugin-page-workspaces" && request.method === "POST";
  const slot = url.pathname === "/api/host/plugin-page-slot" && request.method === "POST";
  const need = url.pathname === "/api/host/plugin-page-connection" && request.method === "POST";
  const install = url.pathname === "/api/host/plugin-page-install" && request.method === "POST";
  if (!realtime && !runStream && !boardStream && !drafts && !invalidate && !install && !slot && !need && !workspace && !files && !action && !check && !(url.pathname === "/api/host/plugin-pages" && request.method === "POST") && !(close && request.method === "DELETE")) return false;
  try {
    if (!serverOptions.homeDirectory) throw new ActionError("actions.unavailable", "Plugin pages require a Home", { text_key: "common.error.unavailable" });
    const pages = pluginPagesFor(serverOptions.homeDirectory);
    if (realtime) {
      const page = pluginPageRequest(request);
      const rooms = serverOptions.teamRealtime;
      const id = url.searchParams.get('stream');
      if (!rooms || !page?.project_id || project?.project_id !== page.project_id || !id)
        throw new ActionError('actions.forbidden', 'Realtime requires the current team project page', { text_key: 'common.error.forbidden' });
      markSyncUnchanged(response);
      if (request.method === 'GET') {
        await rooms.open(page, id, url.searchParams.get('room') ?? '', Number(url.searchParams.get('after')), response,
          lifetime => localHost.observeProjectActivity(project, lifetime));
      } else {
        const result = await rooms.send(page, id, await readLocalWebBody(request, 2 * 1024 * 1024));
        sendLocalWebJson(response, 200, result);
      }
      return true;
    }
    if (runStream) {
      // A page follows a round of its own plugin's session: frames as they change, checked before each one (plugin-run-stream.ts).
      const page = pluginPageRequest(request);
      const runtime = url.searchParams.get('runtime'), session = url.searchParams.get('session'), run = url.searchParams.get('run');
      if (!page || (project?.project_id ?? null) !== page.project_id || !runtime || !session || !run)
        throw new ActionError('actions.forbidden', 'Run stream requires the current plugin page', { text_key: 'common.error.forbidden' });
      markSyncUnchanged(response);
      await context.agentReady();
      await followPluginRun(page, context.agentHost.adapter(runtime), { runtime_id: runtime, session_id: session }, { session_id: session, run_id: run }, response);
      return true;
    }
    if (boardStream) {
      // A page follows the task board of its own plugin's conversation: the whole board as it changes, checked before each frame (plugin-board-stream.ts).
      const page = pluginPageRequest(request);
      const runtime = url.searchParams.get('runtime'), session = url.searchParams.get('session');
      if (!page || (project?.project_id ?? null) !== page.project_id || !runtime || !session)
        throw new ActionError('actions.forbidden', 'Board stream requires the current plugin page', { text_key: 'common.error.forbidden' });
      markSyncUnchanged(response);
      await context.agentReady();
      await followPluginBoard(page, context.agentHost.adapter(runtime), { runtime_id: runtime, session_id: session }, response);
      return true;
    }
    if (drafts) {
      const page = pluginPageRequest(request);
      if (!page || !request.headers['x-molis-context-page'] || (project?.project_id ?? null) !== page.project_id)
        throw new ActionError('actions.forbidden', 'Draft access requires the current plugin page', { text_key: 'common.error.forbidden' });
      const input = await readLocalWebBody(request, TEAM_PAGE_DRAFT_BODY_BYTES);
      await page.beforeEffect();
      sendLocalWebJson(response, 200, teamPageDraft(serverOptions.homeDirectory, page, input));
      return true;
    }
    if (invalidate) {
      const page = pluginPageRequest(request);
      if (!page || page.plugin_id !== invalidate[1]) throw new ActionError("actions.forbidden", "Refresh requires a page of the requesting plugin", { text_key: "common.error.forbidden" });
      const target = await readLocalWebBody(request);
      await page.beforeEffect();
      page.checkRefresh(undefined);
      pages.events.invalidate(page.refreshOwner, target, page.origin_page);
      sendLocalWebJson(response, 200, {}); return true;
    }
    // A package rides in the install sheet's preview (as large as the settings door takes one); every other body is small.
    const body = await readLocalWebBody(request, ...(install ? [PAGE_INSTALL_MAX_BYTES] : []));
    if (install) {
      try { sendLocalWebJson(response, 200, await pagePackageInstall(context, project, body)); }
      catch (error) {
        respondLocalWebRefusal({ respond: (status, refusal) => {
          const phase = refusal.details?.install_phase === "start" ? "start" : body.operation === "confirm" ? "install" : "check";
          writeLocalJson(response, status, { ...refusal, details: { ...refusal.details, install_phase: phase } });
        } }, error);
      }
      return true;
    }
    if (need) { sendLocalWebJson(response, 200, await pageConnectionNeed(context, project, body)); return true; }
    if (slot) {
      sendLocalWebJson(response, 200, await pageConnectionSlot(context, project, body)); return true;
    }
    if (close) {
      if (!body || Object.keys(body).some(key => key !== "closing")) throw new ActionError("actions.input_invalid", "Invalid plugin page close request", { text_key: "common.error.invalid" });
      await pages.finish(close[1]!, body.closing as { reference: ActionReference; input: unknown } | undefined);
      sendLocalWebJson(response, 200, { closed: true }); return true;
    }
    if (workspace) { sendLocalWebJson(response, 200, await changePageWorkspace(context, project, body, shown)); return true; }
    if (check) {
      const page = pluginPageRequest(request);
      if (!page || !body || Object.keys(body).some(key => !["object_surface", "refresh_activation", "refresh_source"].includes(key))) throw new ActionError("actions.forbidden", "Page check requires the current plugin page", { text_key: "common.error.forbidden" });
      await page.beforeEffect();
      if (body.refresh_activation !== undefined) {
        if (page.refreshOwner.generation !== body.refresh_activation)
          throw new ActionError("actions.forbidden", "Plugin page authority changed", { text_key: "workbench.plugin-page.error.access" });
        page.checkRefresh(body.refresh_source);
      }
      if (body.object_surface !== undefined) {
        if (typeof body.object_surface !== "string") throw new ActionError("actions.input_invalid", "Invalid object surface", { text_key: "common.error.invalid" });
        page.objectPresentation(body.object_surface);
      }
      sendLocalWebJson(response, 200, { current: true }); return true;
    }
    if (files) {
      const page = pluginPageRequest(request);
      if (!page) throw new ActionError("actions.forbidden", "File access requires the current plugin page", { text_key: "common.error.forbidden" });
      if (!body || Object.keys(body).some(key => key !== "paths") || !Array.isArray(body.paths)) throw new ActionError("actions.input_invalid", "Invalid page file request", { text_key: "common.error.invalid" });
      const paths = await page.resolveFiles(body.paths); page.assertCurrent();
      sendLocalWebJson(response, 200, { paths }); return true;
    }
    if (action) {
      const page = pluginPageRequest(request);
      if (!page) throw new ActionError("actions.forbidden", "Action invocation requires the current plugin page", { text_key: "common.error.forbidden" });
      const availability = body?.mode === "availability";
      const keys = availability ? ["mode", "reference"] : ["reference", "input"];
      if (!isRecord(body) || Object.keys(body).some(key => !keys.includes(key)) || availability && !body.reference)
        throw new ActionError("actions.input_invalid", "Invalid page action request", { text_key: "common.error.invalid" });
      const beforeBackgroundEffect = async () => {
        if (shown && !hostSurfaceByManifestId(page.plugin_id) && !(await shown()).includes(page.plugin_id)) throw new ActionError("actions.plugin_disabled", "Plugin is disabled in this project", { text_key: "common.error.plugin-disabled" });
      };
      const beforeEffect = async () => { page.assertCurrent(); await beforeBackgroundEffect(); await page.beforeEffect(); };
      // The person is the one this authenticated request belongs to, in the project the page was opened in and no other.
      const person = (project?.project_id ?? null) === page.project_id
        ? () => pagePerson(context, project, page.signal) : undefined;
      const control = { project_id: page.project_id, signal: page.signal, assertCurrent: page.assertCurrent, beforeEffect, beforeBackgroundEffect, ...(person ? { person } : {}) };
      const result = await page.invoke({ ...control, reference: body.reference as ActionReference, input: body.input, ...(availability ? { mode: "availability" } : {}) });
      sendLocalWebJson(response, 200, result); return true;
    }
    if (!body || Object.keys(body).some(key => !["plugin_id", "mount", "producer", "view_id"].includes(key)) || typeof body.plugin_id !== "string"
      || body.view_id !== undefined && typeof body.view_id !== "string"
      || body.producer !== undefined && (typeof body.producer !== "string" || body.mount === undefined))
      throw new ActionError("actions.input_invalid", "Missing or invalid plugin selection", { text_key: "workbench.plugin-page.error.choose-plugin" });
    // A platform surface is in every project, so its page has no shown-list key.
    if (body.plugin_id === BUILDER_PLUGIN_ID) ensurePluginStudioPageActivation(serverOptions.homeDirectory, localHost);
    if (body.plugin_id === localHost.shelf?.manifest.plugin_uuid) await localHost.shelf.ready();
    const pluginId = body.plugin_id;
    const settingsMount = isRecord(body.mount) && body.mount.target_slot_id === "workbench.settings";
    const assertScope = async (readShown = shown) => {
      if (readShown && !hostSurfaceByManifestId(pluginId) && !(await readShown()).includes(pluginId)) throw new ActionError("actions.plugin_disabled", "Plugin is disabled in this project", { text_key: "common.error.plugin-disabled" });
    };
    if (settingsMount && project) {
      await assertScope();
      await localHost.inspectActions({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, permissions: [], audience: "user", principal: { kind: "human", entry: "workbench" } }, project);
    }
    const selected = await stagePageSelection(context, project, body);
    await assertScope();
    if (project && !settingsMount) await localHost.inspectActions({actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, permissions: [], audience: "user", principal: { kind: "human", entry: "workbench" }}, project);
    await assertScope();
    sendLocalWebJson(response, 200, pages.open(body.plugin_id, project?.project_id ?? null, LOCAL_PERSON_ACTOR_ID, assertScope, selected, body.view_id));
  } catch (error) {
    if (response.headersSent || response.destroyed) return true;
    sendLocalWebRefusal(response, error);
  }
  return true;
}
