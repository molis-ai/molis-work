import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { builtinPluginByManifestId } from "./plugin-registry.js";
import { hostSurfaceByManifestId } from "./host-surfaces.js";
import { actionErrorResponse, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { pluginPageRequest, pluginPagesFor } from "./plugin-page-authority.js";
import { changePageWorkspace } from "./plugin-page-workspaces.js";
import { markSyncUnchanged, readLocalWebBody, sendLocalWebJson } from "./web-http.js";
import type { WebRequestContext } from "./web-route-table.js";
import { projectPluginPlatform, runningProjectPluginState } from "./project-plugins.js";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { runtimeSideView, runtimeStageOwner } from "./project-plugin-stages.js";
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
    throw new ActionError("actions.input_invalid", "舞台挂载无效");
  const { contribution_id, surface, target_slot_id } = mount as Record<string, unknown>;
  const { localHost } = context;
  const pluginId = typeof body.plugin_id === "string" ? body.plugin_id : undefined;
  if (target_slot_id === "workbench.settings") {
    const hostSurface = pluginId === undefined ? undefined : hostSurfaceByManifestId(pluginId);
    const builtinEntry = pluginId === undefined ? undefined : builtinPluginByManifestId(pluginId);
    const entry = builtinEntry ?? hostSurface;
    if (hostSurface) {
      const contribution = hostSurface.workbench?.contributions.find(item => item.descriptor.contribution_id === contribution_id
        && item.descriptor.kind === "settings-page"
        && item.descriptor.surfaces?.some(candidate => candidate.surface_id === surface && candidate.target_slot_id === "workbench.settings"));
      if (!contribution) throw new ActionError("actions.forbidden", "原设置页实例不可用");
      const settingsView = (hostSurface.manifest.ui.views ?? []).find(view => view.slot === "settings"
        && (view.contribution_id ?? hostSurface.manifest.plugin_uuid + "." + view.view_id) === contribution_id);
      const shelf = localHost.shelf;
      if (!shelf || shelf.manifest.plugin_uuid !== pluginId) throw new ActionError("actions.forbidden", "原设置页实例不可用");
      return {
        view_id: settingsView?.view_id,
        project_key: undefined,
        install_id: shelf.record.install_id,
        installation_generation: shelf.record.installation_generation,
        project_id: null,
        assertCurrent: () => {
          if (localHost.lifecycle() !== "running" || !localHost.shelf?.installation(shelf.record.install_id)) {
            throw new ActionError("actions.plugin_unavailable", "插件不可用");
          }
        },
      };
    }
    const resolved = project
      ? await localHost.withProject(project, async runtime => {
          const state = await runningProjectPluginState(runtime.store, project.project_id);
          const fromState = state && pluginId !== undefined ? projectPluginPlatform(state, pluginId) : null;
          const fromInstalled = pluginId !== undefined ? currentInstalledPluginHost(runtime.store, project.project_id)?.platformFor(pluginId) ?? null : null;
          return fromState ?? fromInstalled;
        })
      : null;
    const platform = resolved;
    const record = platform?.runtime.list().find(item => item.plugin_id === pluginId && item.state === "running");
    const manifest = entry?.manifest ?? (pluginId !== undefined ? platform?.supervisor.manifest(pluginId) : undefined);
    if (!project || !platform || !record || !manifest) throw new ActionError("actions.forbidden", "原设置页实例不可用");
    const settingsView = (manifest.ui.views ?? []).find(view => view.slot === "settings"
      && (view.contribution_id ?? manifest.plugin_uuid + "." + view.view_id) === contribution_id);
    if (entry) {
      const contribution = entry.workbench?.contributions.find(item => item.descriptor.contribution_id === contribution_id
        && item.descriptor.kind === "settings-page"
        && item.descriptor.surfaces?.some(candidate => candidate.surface_id === surface && candidate.target_slot_id === "workbench.settings"));
      if (!contribution) throw new ActionError("actions.forbidden", "原设置页实例不可用");
    } else {
      const liveContribution = platform.supervisor.contribution(pluginId!);
      const liveMatch = liveContribution?.kind === "app" && liveContribution.views?.some(item =>
        item.descriptor.contribution_id === contribution_id
        && item.descriptor.surfaces?.some(candidate => candidate.surface_id === surface && candidate.target_slot_id === "workbench.settings"));
      const manifestMatch = Boolean(settingsView && typeof surface === "string" && (surface === settingsView.view_id || surface === "settings"));
      if (!liveMatch && !manifestMatch) throw new ActionError("actions.forbidden", "原设置页实例不可用");
    }
    return {
      view_id: settingsView?.view_id,
      project_key: entry?.project_plugin_id ?? manifest.plugin_uuid,
      install_id: record.install_id,
      installation_generation: record.installation_generation,
      project_id: project.project_id,
      assertCurrent: () => {
        if (platform.runtime.get(record.install_id)?.installation_generation !== record.installation_generation) {
          throw new ActionError("actions.provider_changed", "原设置页实例已变化，请重新读取");
        }
      },
    };
  }
  const state = project ? await localHost.withProject(project, runtime => runningProjectPluginState(runtime.store, project.project_id)) : null;
  const platform = state && pluginId !== undefined ? projectPluginPlatform(state, pluginId) : null;
  const entry = pluginId === undefined ? undefined : builtinPluginByManifestId(pluginId);
  const manifest = pluginId === undefined ? undefined : platform?.supervisor.manifest(pluginId);
  const stage = entry ?? (manifest ? { project_plugin_id: manifest.plugin_uuid, manifest } : undefined);
  const side = stage && target_slot_id === "workbench.side" && typeof body.view_id === "string"
    ? runtimeSideView(platform, stage, body.view_id) : undefined;
  const owner = target_slot_id === "workbench.side" ? side?.owner : stage && runtimeStageOwner(state ?? {}, stage).owner;
  if (side && side.mount.surface !== surface) throw new ActionError("actions.forbidden", "原舞台实例不可用");
  if (!owner || owner.view.descriptor.contribution_id !== contribution_id
    || !owner.view.descriptor.surfaces?.some(item => item.surface_id === surface && item.target_slot_id === target_slot_id))
    throw new ActionError("actions.forbidden", "原舞台实例不可用");
  owner.assertCurrent();
  if (body.producer !== undefined && body.producer !== owner.producer)
    throw new ActionError("actions.provider_changed", "原舞台实例已变化，请重新读取");
  const reader = stageObjectAction(owner.entry.manifest);
  const manifestViews = owner.entry.manifest.ui.views ?? [];
  const opening = stageOpeningView(owner.entry.manifest);
  const slot = target_slot_id === "workbench.directory" ? "navigator" : target_slot_id === "workbench.side" ? "side" : undefined;
  const candidates = manifestViews.filter(view => view.slot === slot && (view.contribution_id ?? owner.entry.manifest.plugin_uuid + "." + view.view_id) === contribution_id);
  const mountedView = target_slot_id === "workbench.main" || target_slot_id === "workbench.overlay" ? opening
    : candidates.find(view => view.view_id === surface) ?? (candidates.length === 1 ? candidates[0] : undefined);
  return { view_id: mountedView?.view_id, project_key: owner.entry.project_plugin_id, install_id: owner.install_id, installation_generation: owner.installation_generation,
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
  const action = url.pathname === "/api/host/plugin-page-actions" && request.method === "POST";
  const drafts = url.pathname === "/api/host/plugin-page-drafts" && request.method === "POST";
  const files = url.pathname === "/api/host/plugin-page-files" && request.method === "POST";
  const check = url.pathname === "/api/host/plugin-page-check" && request.method === "POST";
  const workspace = url.pathname === "/api/host/plugin-page-workspaces" && request.method === "POST";
  const slot = url.pathname === "/api/host/plugin-page-slot" && request.method === "POST";
  const need = url.pathname === "/api/host/plugin-page-connection" && request.method === "POST";
  const install = url.pathname === "/api/host/plugin-page-install" && request.method === "POST";
  if (!realtime && !drafts && !invalidate && !install && !slot && !need && !workspace && !files && !action && !check && !(url.pathname === "/api/host/plugin-pages" && request.method === "POST") && !(close && request.method === "DELETE")) return false;
  try {
    if (!serverOptions.homeDirectory) throw new ActionError("actions.unavailable", "插件页面需要 Home");
    const pages = pluginPagesFor(serverOptions.homeDirectory);
    if (realtime) {
      const page = pluginPageRequest(request);
      const rooms = serverOptions.teamRealtime;
      const id = url.searchParams.get('stream');
      if (!rooms || !page?.project_id || project?.project_id !== page.project_id || !id)
        throw new ActionError('actions.forbidden', '需要当前团队项目页面');
      markSyncUnchanged(response);
      if (request.method === 'GET') {
        await rooms.open(page, id, url.searchParams.get('room') ?? '', Number(url.searchParams.get('after')), response);
      } else {
        const result = await rooms.send(page, id, await readLocalWebBody(request, 2 * 1024 * 1024));
        sendLocalWebJson(response, 200, result);
      }
      return true;
    }
    if (drafts) {
      const page = pluginPageRequest(request);
      if (!page || !request.headers['x-molis-context-page'] || (project?.project_id ?? null) !== page.project_id)
        throw new ActionError('actions.forbidden', '需要当前插件页面');
      const input = await readLocalWebBody(request, TEAM_PAGE_DRAFT_BODY_BYTES);
      await page.beforeEffect();
      sendLocalWebJson(response, 200, teamPageDraft(serverOptions.homeDirectory, page, input));
      return true;
    }
    if (invalidate) {
      const page = pluginPageRequest(request);
      if (!page || page.plugin_id !== invalidate[1]) throw new ActionError("actions.forbidden", "刷新需要该插件自己的页面授权");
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
        const failed = actionErrorResponse(error);
        const phase = failed.body.details?.install_phase === "start" ? "start" : body.operation === "confirm" ? "install" : "check";
        sendLocalWebJson(response, failed.status, { ...failed.body, details: { ...failed.body.details, install_phase: phase } });
      }
      return true;
    }
    if (need) { sendLocalWebJson(response, 200, await pageConnectionNeed(context, project, body)); return true; }
    if (slot) {
      sendLocalWebJson(response, 200, await pageConnectionSlot(context, project, body)); return true;
    }
    if (close) {
      if (!body || Object.keys(body).some(key => key !== "closing")) throw new ActionError("actions.input_invalid", "关闭请求无效");
      await pages.finish(close[1]!, body.closing as { reference: ActionReference; input: unknown } | undefined);
      sendLocalWebJson(response, 200, { closed: true }); return true;
    }
    if (workspace) { sendLocalWebJson(response, 200, await changePageWorkspace(context, project, body, shown)); return true; }
    if (check) {
      const page = pluginPageRequest(request);
      if (!page || !body || Object.keys(body).some(key => !["object_surface", "refresh_activation", "refresh_source"].includes(key))) throw new ActionError("actions.forbidden", "需要当前插件页面");
      await page.beforeEffect();
      if (body.refresh_activation !== undefined) {
        if (page.refreshOwner.generation !== body.refresh_activation)
          throw new ActionError("actions.forbidden", "插件的页面授权已变化");
        page.checkRefresh(body.refresh_source);
      }
      if (body.object_surface !== undefined) {
        if (typeof body.object_surface !== "string") throw new ActionError("actions.input_invalid", "表面无效");
        page.objectPresentation(body.object_surface);
      }
      sendLocalWebJson(response, 200, { current: true }); return true;
    }
    if (files) {
      const page = pluginPageRequest(request);
      if (!page) throw new ActionError("actions.forbidden", "文件操作需要当前插件页面");
      if (!body || Object.keys(body).some(key => key !== "paths") || !Array.isArray(body.paths)) throw new ActionError("actions.input_invalid", "文件请求无效");
      const paths = await page.resolveFiles(body.paths); page.assertCurrent();
      sendLocalWebJson(response, 200, { paths }); return true;
    }
    if (action) {
      const page = pluginPageRequest(request);
      if (!page) throw new ActionError("actions.forbidden", "动作入口需要当前插件页面");
      const availability = body?.mode === "availability";
      const keys = availability ? ["mode", "reference"] : ["reference", "input"];
      if (!isRecord(body) || Object.keys(body).some(key => !keys.includes(key)) || availability && !body.reference)
        throw new ActionError("actions.input_invalid", "动作请求无效");
      const beforeBackgroundEffect = async () => {
        const surface = hostSurfaceByManifestId(page.plugin_id);
        const key = page.project_key ?? (surface ? undefined : builtinPluginByManifestId(page.plugin_id)?.project_plugin_id);
        if (shown && key && !(await shown()).includes(key)) throw new ActionError("actions.plugin_disabled", "此项目未启用该插件");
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
      throw new ActionError("actions.input_invalid", "请选择插件");
    // A platform surface is in every project, so its page has no shown-list key.
    if (body.plugin_id === BUILDER_PLUGIN_ID) ensurePluginStudioPageActivation(serverOptions.homeDirectory, localHost);
    if (body.plugin_id === localHost.shelf?.manifest.plugin_uuid) await localHost.shelf.ready();
    const surface = hostSurfaceByManifestId(body.plugin_id);
    const settingsMount = isRecord(body.mount) && body.mount.target_slot_id === "workbench.settings";
    const preKey = surface ? undefined : builtinPluginByManifestId(body.plugin_id)?.project_plugin_id;
    if (settingsMount && project) {
      if (shown && preKey && !(await shown()).includes(preKey)) throw new ActionError("actions.plugin_disabled", "此项目未启用该插件");
      await localHost.inspectActions({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, permissions: [], audience: "user", principal: { kind: "human", entry: "workbench" } }, project);
    }
    const selected = await stagePageSelection(context, project, body);
    const key = selected?.project_key ?? preKey;
    const assertScope = async (readShown = shown) => {
      if (readShown && key && !(await readShown()).includes(key)) throw new ActionError("actions.plugin_disabled", "此项目未启用该插件");
    };
    await assertScope();
    if (project && !settingsMount) await localHost.inspectActions({actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, permissions: [], audience: "user", principal: { kind: "human", entry: "workbench" }}, project);
    await assertScope();
    sendLocalWebJson(response, 200, pages.open(body.plugin_id, project?.project_id ?? null, LOCAL_PERSON_ACTOR_ID, assertScope, selected, body.view_id));
  } catch (error) {
    if (response.headersSent || response.destroyed) return true;
    const failed = actionErrorResponse(error); sendLocalWebJson(response, failed.status, failed.body);
  }
  return true;
}
