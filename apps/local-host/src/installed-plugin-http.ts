import type { IncomingMessage, ServerResponse } from 'node:http';
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginExecutionControl } from '@molis-ai/molis-work-contracts/platform/plugin';
import { actionErrorResponse, isPluginUuid } from "@molis-ai/molis-work-plugin-sdk";
import { escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { describePluginTablesRefusal, rollbackHrefFor } from "./home-unavailable-owners.js";
import { installedPageSelection, pluginPageRequest } from "./plugin-page-authority.js";
import { installedRepairStage, installedStageSurface } from './installed-stage-section.js';
import { FRAME_PARAM, FRAME_VALUE } from './installed-release-shape.js';
import { INSTALLED_PLUGIN_BUNDLE, INSTALLED_PLUGIN_PAGE_CLASS, installedStageSection, renderInstalledPluginBody, renderPluginDocumentShell,
  type PluginDirectoryEntry, type UnavailablePluginStage } from './workbench-renderer.js';
import { assertStageInstallation, installedStageIdentity, installedStageReleaseMatches, requestedStageInstallation, sameInstalledRelease } from './installed-stage-identity.js';
import { captureWebSessionAuthority, shellPageRead } from './web-sessions.js';
import { LOCAL_PAGE_CSP, readLocalWebBody, refuseLocalWebRequest, requestAbortSignal, requestHost, sendLocalWebJson } from './web-http.js';
import { htmlLang } from "./web-locale.js";
import { ensureInstalledPlugins, type InstalledPluginHostOptions } from './installed-plugin-host.js';
import { codeClientRequest, installedCodeClient, installedPluginWords, installedPluginPage } from "./installed-plugin-page.js";
import { captureRuntimeStageOwner } from './project-plugin-stages.js';

/**
 * A project's installed signed packages as pages and calls (47-1: the platform's, not the studio's). Each page frames the package's
 * installed renderer over its sandboxed backend, and every call goes to that package's own process through the project's platform.
 */
export interface InstalledPluginHttpOptions extends Omit<InstalledPluginHostOptions, 'homeDirectory'> {
  /** Without a Home there is nothing installed: the stages are none and a page or call is refused. */
  homeDirectory?: string;
  accountRegistration?: boolean;
  pageCsp?: string;
}

/** An installed plugin's stage in the workbench, the name it was published under, and what its Manifest declares (the page's plugin directory). */
export interface InstalledPluginStage {
  pluginId: string; surface: string; label: string; directory: PluginDirectoryEntry;
  stage?: string; unavailable?: UnavailablePluginStage;
}

/**
 * The project's installed packages as workbench stages beside the built-in ones. Each stage frames the plugin's installed page (host
 * renderer, sandboxed backend) and loads only when opened. A disabled or quarantined plugin's failed database upgrade keeps the Host's
 * upgrade card with its own directory entry.
 */
export async function installedPluginStages(options: InstalledPluginHttpOptions): Promise<InstalledPluginStage[]> {
  if (!options.homeDirectory) return [];
  const home = options.homeDirectory;
  const installed = await ensureInstalledPlugins({ ...options, homeDirectory: home }), prefix = options.routePrefix ?? '';
  return installed.records().flatMap((item): InstalledPluginStage[] => {
    const damaged = installed.recovery.damaged(item);
    const repair = damaged && installedRepairStage(damaged, "project", prefix);
    if (repair) return [{ pluginId: item.plugin_id, surface: repair.unavailable.surface, label: repair.directory.name, ...repair }];
    const release = installed.releaseFor(item.plugin_id);
    if (!release) return [];
    const surface = installedStageSurface(release), words = installedPluginWords(release), label = words.name;
    const directory: PluginDirectoryEntry = { id: surface, plugin_id: item.plugin_id, chosen: false, ...words };
    // A package's own tables are in the project library (`databases.project`) or in the partition's own library of it (`databases.partition`,
    // batch 109-3); either one that stopped over an upgrade draws the card.
    const tables = release.packaged?.manifest.databases;
    if ((item.state === 'disabled' || item.state === 'crashed') && item.last_error_code && (tables?.project || tables?.partition) &&
        release.packaged?.manifest.ui.views?.some(view => view.slot === 'stage')) {
      const failure = installed.recoveryErrors.get(item.plugin_id);
      const code = item.last_error_code;
      const upgrade = describePluginTablesRefusal(home, item.plugin_id, options.store.path, { code });
      if (upgrade) return [{ pluginId: item.plugin_id, surface, label, directory, unavailable: {
        surface, label, scope: 'project', reason: failure ?? '', plugin_id: item.plugin_id, code,
        upgrade: { title: label, reason: upgrade.reason, diagnostic_id: upgrade.diagnostic_id, rollback_href: rollbackHrefFor(home, upgrade.reason),
          reload_href: upgrade.reason === 'upgrade_activation_failed' ? `${prefix}/settings/plugins` : null },
      } }];
    }
    // One that did not come back (its approval gone, its start refused) keeps its entry, and its stage is the Host's placeholder saying why, as
    // the Home's was (RAC-2623). One switched off leaves the tool bar (RAC-2622, RAC-2622.1).
    const reason = installed.recoveryErrors.get(item.plugin_id);
    const code = installed.recoveryErrors.code(item.plugin_id) ?? null;
    if (reason !== undefined && item.state !== 'disabled' && item.state !== 'quarantined'
        && words.ui.views.some(view => view.slot === 'stage')) {
      return [{ pluginId: item.plugin_id, surface, label, directory, unavailable: { surface, label, scope: 'project', reason, plugin_id: item.plugin_id, code, restart: null } }];
    }
    if (item.state !== 'running' || installed.recoveryErrors.has(item.plugin_id)
        || !installedStageReleaseMatches(item, release, installed.platformFor(item.plugin_id).supervisor.manifest(item.plugin_id))) return [];
    return [{ pluginId: item.plugin_id, surface, label, directory, stage: installedStageSection({ pluginId: item.plugin_id, surface, label, prefix, icon: words.ui.views.find(view => view.slot === 'stage')?.icon, installation: installedStageIdentity("project", item) }) }];
  });
}

/**
 * The page a signed package installed in the Home draws its stage with, framed by the workbench (`?frame=workbench`): the same
 * renderer a project's installed plugin uses, with every call going to the package's own sandboxed process through the Home's
 * route. The page keeps the Home activation; a verified project entrance additionally binds its triggering project (S-15, S-107).
 */
export function renderHomePackageDocument(input: Omit<Parameters<typeof installedPluginPage>[0], 'prefix' | 'scope'> & {
  controlToken: string; accountRegistration?: boolean; projection?: boolean;
}) {
  const { release, projectId } = input, pluginId = release.pluginId;
  const prefix = projectId ? '/projects/' + encodeURIComponent(projectId) : '';
  const document = installedPluginPage({ ...input, scope: 'home', prefix });
  return input.projection ? document : renderPluginDocumentShell({ id: pluginId, plugin_id: pluginId, bundle: INSTALLED_PLUGIN_BUNDLE, lang: htmlLang(),
    title: installedPluginWords(release).name, accountRegistration: input.accountRegistration, html: renderInstalledPluginBody(pluginId), project_id: projectId ?? '',
    route_prefix: prefix, control_token: input.controlToken, ...document });
}

function recoveryHtml(error: string): string {
  return '<main class="' + INSTALLED_PLUGIN_PAGE_CLASS + '"><h1>' + escapeHtml(uiText.text("workbench.installed-plugin.recovery-title")) + '</h1><p role="alert" translate="no">'
    + escapeHtml(error) + '</p><p>' + escapeHtml(uiText.text("workbench.installed-plugin.recovery-hint")) + '</p></main>';
}

/**
 * `/plugins/<id>/client.mjs?v=<sha256>`: the page code of a code package running in this project, exactly as installed. The plugin's frame
 * has an opaque origin, so its module request is cross-origin: it is answered only to a script load from an opaque origin (`Origin: null`,
 * `codeClientRequest`), with `Access-Control-Allow-Origin: null`, so a web page cannot read the file or learn the plugin is installed. The
 * address must name the installed file's hash and carry this Host's key for it (`codeClientKey`), which only the workbench's own page read
 * hands out; an address for another or a changed file, or without the key, finds nothing.
 */
async function serveInstalledClient(request: IncomingMessage, response: ServerResponse, url: URL, options: InstalledPluginHttpOptions, pluginId: string, controlToken: string) {
  const missing = () => { response.writeHead(404, { 'cache-control': 'no-store', vary: 'Origin' }); response.end(); return true; };
  // Checked before anything about the plugin is looked at, so a page that is not a plugin frame learns nothing from the answer.
  if (!codeClientRequest(request.headers) || !options.homeDirectory) return missing();
  const installed = await ensureInstalledPlugins({ ...options, homeDirectory: options.homeDirectory });
  const record = installed.records().find(item => item.plugin_id === pluginId);
  if (!record || record.state !== 'running') return missing();
  const release = installed.releaseFor(pluginId);
  if (!installedStageReleaseMatches(record, release, installed.platformFor(pluginId).supervisor.manifest(pluginId))) return missing();
  const body = installedCodeClient(release, { version: url.searchParams.get('v'), key: url.searchParams.get('k'), controlToken });
  if (!body) return missing();
  response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'content-length': body.byteLength,
    'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'access-control-allow-origin': 'null', vary: 'Origin' });
  response.end(body);
  return true;
}

/** `/plugins/<id>` (the installed page) and `/api/plugins/<id>/call` for a package installed in this project; anything else is not ours. */
export async function handleInstalledPluginHttp(request: IncomingMessage, response: ServerResponse, url: URL, options: InstalledPluginHttpOptions, controlToken: string): Promise<boolean> {
  const installedPage = /^\/plugins\/([^/]+)$/u.exec(url.pathname);
  const installedCall = /^\/api\/plugins\/([^/]+)\/call$/u.exec(url.pathname);
  const installedClient = /^\/plugins\/([^/]+)\/client\.mjs$/u.exec(url.pathname);
  const pluginId = (installedPage ?? installedCall ?? installedClient)?.[1];
  if (!pluginId || !isPluginUuid(pluginId)) return false;
  const method = request.method ?? 'GET', prefix = options.routePrefix ?? '';
  if (installedClient) return method === 'GET' ? serveInstalledClient(request, response, url, options, pluginId, controlToken) : false;
  // The page is a frame document: opened directly, it opens the workbench at its surface instead (specs/artifact-positioning S3).
  const framed = url.searchParams.get(FRAME_PARAM) === FRAME_VALUE;
  const projection = installedPage && framed && request.headers.accept === 'application/json';
  if (projection && (method !== 'GET' || !shellPageRead(request, 'http://' + requestHost(request)))) {
    refuseLocalWebRequest(response);
    return true;
  }
  const pageAuthority = pluginPageRequest(request), disconnected = requestAbortSignal(request, response);
  const signal = pageAuthority ? AbortSignal.any([pageAuthority.signal, disconnected.signal]) : disconnected.signal;
  const currentSession = captureWebSessionAuthority();
  const assertCurrent = () => {
    currentSession();
    signal.throwIfAborted();
    pageAuthority?.assertCurrent();
  };
  // A native workbench request has already passed the shared local control guard; its live request owns this execution.
  const execution: PluginExecutionControl = { signal, assert_authority_current: assertCurrent, beforeEffect: async () => {
    assertCurrent();
    await pageAuthority?.beforeEffect();
    assertCurrent();
  } };
  const refuse = (status: number, key: string) => {
    sendLocalWebJson(response, status, { error: uiText.text(key) });
    return true;
  };
  const sendHtml = (html: string) => {
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': options.pageCsp ?? LOCAL_PAGE_CSP,
      'x-content-type-options': 'nosniff',
    });
    response.end(html);
    return true;
  };
  try {
    if (!options.homeDirectory) throw new ActionError('actions.unavailable', '安装插件需要本机数据目录');
    const expected = installedPage && method === 'GET' ? requestedStageInstallation(url) : undefined;
    if (expected?.scope === "home") throw new ActionError("actions.provider_changed", "原舞台安装已变化，请重新打开");
    const installed = await ensureInstalledPlugins({ ...options, homeDirectory: options.homeDirectory });
    assertCurrent();
    const current = () => installed.records().find(item => item.plugin_id === pluginId);
    const record = current();
    if (expected) assertStageInstallation("project", record, expected);
    if (!record) return false;
    if (installedCall && method === 'POST') {
      const bound = pageAuthority?.installedRoute();
      if (bound && (bound.projectId !== options.projectId || !sameInstalledRelease(bound.release, record)))
        throw new ActionError("actions.provider_changed", "原页面安装已变化，请重新打开");
      const result = await installed.platformFor(pluginId).router().dispatch({ method: 'POST', pathname: '/api/plugins/' + pluginId + '/call', actor_id: options.actorId ?? 'web-user', query: {}, execution, body: await readLocalWebBody(request) });
      if (!result) return refuse(409, "workbench.installed-plugin.not-running");
      sendLocalWebJson(response, result.status, result.body);
      return true;
    }
    if (!installedPage || method !== 'GET') return false;
    const damage = !framed && installed.recovery.damaged(record);
    const repair = damage && installedRepairStage(damage, "project", prefix);
    if (repair) {
      response.writeHead(302, { location: prefix + '/?openSurface=' + encodeURIComponent(repair.unavailable.surface), 'cache-control': 'no-store' });
      response.end();
      return true;
    }
    const release = installed.releaseFor(pluginId);
    const manifest = installed.platformFor(pluginId).supervisor.manifest(pluginId);
    if (!installedStageReleaseMatches(record, release, manifest)) {
      if (expected) throw new ActionError("actions.provider_changed", "原舞台安装已变化，请重新打开");
      return refuse(404, "workbench.installed-plugin.not-found");
    }
    if (!framed) {
      response.writeHead(302, { location: prefix + '/?openSurface=' + encodeURIComponent(installedStageSurface(release)), 'cache-control': 'no-store' });
      response.end();
      return true;
    }
    const recoveryError = installed.recoveryErrors.get(pluginId);
    if (recoveryError) return sendHtml(recoveryHtml(recoveryError));
    // The page belongs to the exact installation its stage drew, with that stage's declared object slots.
    assertStageInstallation("project", current(), expected ?? installedStageIdentity("project", record));
    const owner = manifest && captureRuntimeStageOwner(installed.platformFor(pluginId) as typeof installed.platform, "project", { project_plugin_id: installedStageSurface(release), manifest });
    if (!owner) throw new ActionError("actions.provider_changed", "原舞台实例已变化，请重新打开");
    assertCurrent();
    const document = installedPluginPage({ home: options.homeDirectory, actorId: options.actorId ?? 'web-user', projectId: options.projectId,
      prefix, release, controlToken, scope: 'project', running: current, selection: installedPageSelection(record, options.projectId, current, owner) });
    if (projection) {
      sendLocalWebJson(response, 200, document);
      return true;
    }
    return sendHtml(renderPluginDocumentShell({ id: pluginId, plugin_id: pluginId, bundle: INSTALLED_PLUGIN_BUNDLE, lang: htmlLang(),
      title: installedPluginWords(release).name, html: renderInstalledPluginBody(pluginId), project_id: options.projectId, route_prefix: prefix, control_token: controlToken,
      accountRegistration: options.accountRegistration, ...document }));
  } catch (error) {
    // A refusal answers in the action shape, its status from its kind (packages/plugin-sdk/src/errors.ts).
    const refused = actionErrorResponse(error);
    sendLocalWebJson(response, refused.status, refused.body);
    return true;
  } finally {
    disconnected.dispose();
  }
}
