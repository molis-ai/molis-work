import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { WebSessions, webPageToken, webRequestAuthenticated, withWebSessionRequest } from "./web-sessions.js";
import { localEnvironmentName } from "./active-release-profile.js";
import { renderPersonalAccountEntry, renderAccountSameOriginEntry } from "@molis-ai/molis-work-app-workbench";
import { createLocalWebAssets } from "./web-assets.js";
import { createLocalHostWorkbenchRenderer } from "./workbench-renderer.js";
import { createSpaceWebServer, type SpaceWebSurface } from "./space-web-server.js";
import { runtimeSyncSurface } from "./runtime-sync-discovery.js";
import { ProjectDeletionService } from "./project-deletion-service.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { bindAccountHost, handleAccountHttp } from "./account-host.js";
import { projectOrNull } from "./catalog-lookup.js";
import { projectActionAvailability } from "./project-action-availability.js";
import { handleActionGatewayHttp } from "./action-gateway-http.js";
import { webProjectDeletionPorts } from "./project-deletion-service.js";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { MolisWorkPtyHost } from "@molis-ai/molis-work-service-runtime-host";
import type { PtySpawnRequest, PtySpawnResult } from "@molis-ai/molis-work-contracts/services/runtime-host";
import { workspaceRefFor } from "./agent-host-composition.js";
import { ensureSystemAgentService } from "./system-agent-service.js";
import { createMolisWorkLocalHost } from "./project-host.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { RuntimeIntegrationService } from "./installer/runtime-integration.js";
import { MolisWorkWebServiceManager } from "./installer/web-service.js";
import { resolveWebControlToken, sendWebHealth } from "./web-control-token.js";
import { sendUnhandledWebError, authorizeLocalWebRequest, finalizeLocalMutation, isTopLevelNavigation, parseLocalRequestUrl, refuseForeignRequest, refuseLocalWebRequest, requestHeader, type LocalMutationState, sendLocalWebRefusal } from "./web-http.js";
import { hostErrors } from "./host-errors.js";
import { platformPartUrl } from "./platform-part-routes.js";
import type { MolisWorkWebViewCache } from "./web-view.js";
import { activePtyCount, attachMolisWorkPtySocket } from "./pty-socket.js";
import { bindPluginTerminalHost } from "./plugin-terminal-service.js";
import { htmlLang, isWebLocale, localeSetCookie, resolveWebLocale, runWithLocale, safeNextPath } from "./web-locale.js";
import { appearanceForHome } from "./ui-locale-memory.js";
import { createAppearanceHttp, createWorkbenchAppearancePorts } from "./web-appearance.js";
import { installHostUiText } from "./ui-text-provider.js";
import { fixtureWebBoardOptions } from "./web-routing.js";
import { createLocalWebComposition, type LocalWebPlatform } from "./web-composition.js";
import type { WebCoreAttachments, WebServerOptions } from "./web-types.js";
import { handleMolisWorkWebRequest } from "./web-request.js";
import { assistantServiceFor } from "./assistant/assistant-http.js";
import { installedPagesPort } from "./assistant/assistant-pages.js";
import { attachWebAssistant } from "./web-assistant.js";
import { attachMolisWorkBrowserSocket } from "./browser/browser-socket.js";
import { handleBrowserHttp } from "./browser/browser-http.js";
import { handlePluginStudioSandboxPreviewHttp } from "./plugin-studio-sandbox-http.js";
import { createWebStorageResources } from "./web-storage-resources.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { createWebCatalogAccess } from "./web-catalog-access.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { assertCurrentHomeStorageOwner, closeHostResourceSteps, retainHomeStorageResources, retainInitializationCleanup } from "./home-storage-lifetime.js";
import { finishLeftOverDeletions } from "./web-deletion-sweep.js";
import { serviceProcessId } from "./web-runtime-settings.js";
import { installationDiagnostics } from "./web-project-presentation.js";
import { onHostWake } from "./host-presence.js";
import { handleLanguagePreference, languagePreview, requestLanguage } from "./web-ui-preference.js";
import { DEFAULT_HOST_PORT, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";

/** The origin the installation's listener answers on; an embedding that does not say where it listens is taken at the default port. */
function listeningOrigin(address: ReturnType<http.Server["address"]>): string {
  return loopbackOrigin(address && typeof address === "object" ? address.port : DEFAULT_HOST_PORT);
}

/** The native terminal, attached once the server exists; a Character launch made before that is refused. */
function nativeTerminal() {
  const terminal = { host: null as MolisWorkPtyHost | null, spawn: (request: PtySpawnRequest): PtySpawnResult => {
    if (!terminal.host) throw new Error("Native terminal not connected");
    return terminal.host.spawn(request);
  } };
  return terminal;
}

/** The language switch. Only top-level document navigations may reach /locale; sub-frames (iframe / <meta refresh>), embeds, objects, non-navigation fetches and plugin/context pages are refused (S-47, S-ui-locale-memory). */
function switchLocale(request: http.IncomingMessage, response: http.ServerResponse, url: URL, remember: (locale: unknown) => void): void {
  const fetchDest = requestHeader(request, "sec-fetch-dest")?.toLowerCase();
  const fetchMode = requestHeader(request, "sec-fetch-mode")?.toLowerCase();
  const fetchSite = requestHeader(request, "sec-fetch-site")?.toLowerCase();
  if (
    request.headers["x-molis-plugin-page"] !== undefined
    || request.headers["x-molis-context-page"] !== undefined
    || (fetchDest !== undefined && fetchDest !== "document")
    || (fetchMode !== undefined && fetchMode !== "navigate" && (fetchDest !== undefined || fetchSite !== undefined || fetchMode !== "cors"))
  ) {
    refuseLocalWebRequest(response, resolveWebLocale(request.headers.cookie, request.headers["accept-language"]));
    return;
  }
  const requested = url.searchParams.get("lang");
  if (request.headers["sec-fetch-site"] === "same-origin") remember(requested === "system" ? resolveWebLocale(null, request.headers["accept-language"]) : requested);
  const nextLocale = isWebLocale(requested)
    ? requested
    : requested === "system" ? requested : resolveWebLocale(request.headers.cookie, request.headers["accept-language"]);
  response.writeHead(302, {
    location: safeNextPath(url.searchParams.get("next")),
    "set-cookie": localeSetCookie(nextLocale),
    "cache-control": "no-store",
  });
  response.end();
}

function webWorkspaceFor(projectId: string, options: WebServerOptions, fixture: ReturnType<typeof fixtureWebBoardOptions>, home: string, withCatalog: LocalWebCatalogRunner) {
  const configuredRoot = () => {
    if (!options.projectRoot) return null;
    const canonical_path = fs.realpathSync(options.projectRoot);
    return {workspace_id: `configured:${projectId}`, canonical_path, realpath_verified: true, display_name: path.basename(canonical_path)};
  };
  if (fixture && projectId === fixture.projectId) return configuredRoot();
  return withCatalog({homeDirectory: home}, catalog => workspaceRefFor(catalog, projectId) ?? configuredRoot());
}

export function createLocalWebCoreFactory(platform: LocalWebPlatform) {
  function createMolisWorkWebServer(options: WebServerOptions = {}): SpaceWebSurface {
    // The text tools' context, once a process: a page's `t` finds the request's language and the owners' words through it (§8.3).
    installHostUiText();
    const storageHome = resolveConfiguredHome(options.homeDirectory);
    let catalogAccess: ReturnType<typeof createWebCatalogAccess> | undefined;
    const baseCatalog: LocalWebCatalogRunner = (settings, operation) => (catalogAccess?.withCatalog ?? platform.withCatalog)(settings, operation);
    let boundCatalog: LocalWebCatalogRunner | undefined;
    const withCatalog: LocalWebCatalogRunner = (settings, operation) => (boundCatalog ?? baseCatalog)(settings, operation);
    const serverOptions: WebServerOptions = { ...options, homeDirectory: storageHome };
    const listening = () => serverOptions.listener?.address() ?? null, origin = () => listeningOrigin(listening());
    const fixture = fixtureWebBoardOptions(serverOptions);
    const catalogAvailability = projectActionAvailability(withCatalog, storageHome);
    // Explicit single-database mode predates project installation records. Its
    // configured board is the authority; other project callers still use catalog policy.
    const teamWriteRefusal = (action: object) => serverOptions.teamReadOnly?.() && !("operation" in action && action.operation === "query")
      ? { available: false as const, kind: "conflict" as const, code: "TEAM_SYNC_READ_ONLY", reason: "Team sync is read-only", text_key: "common.error.sync-read-only" }
      : undefined;
    const actionAvailability = Object.assign((...args: Parameters<typeof catalogAvailability>) => {
      const [caller, action] = args;
      const refusal = teamWriteRefusal(action);
      if (refusal) return refusal;
      return fixture && caller.project_id === fixture.projectId
        ? { available: true as const } : catalogAvailability(caller, action);
    }, {
      snapshotForDiscovery: async (caller: Parameters<typeof catalogAvailability>[0]) => {
        const judge = fixture && caller.project_id === fixture.projectId
          ? () => ({ available: true as const }) : await catalogAvailability.snapshotForDiscovery(caller);
        return (...args: Parameters<typeof catalogAvailability>) => teamWriteRefusal(args[1]) ?? judge(...args);
      },
    });
    const pty = nativeTerminal();
    const localHost = serverOptions.localHost ?? createMolisWorkLocalHost({
      homeDirectory: storageHome, characterSpawn: pty.spawn,
      actionAvailability,
      sceneAvailability: actionAvailability,
      projectRoutePrefix: projectId => fixture && projectId === fixture.projectId ? "" : `/projects/${encodeURIComponent(projectId)}`,
      workspacesFor: (projectId) => withCatalog({ homeDirectory: storageHome }, catalog => catalog.listWorkspaceDirectory(projectId)),
      workspaceFor: projectId => webWorkspaceFor(projectId, serverOptions, fixture, storageHome, withCatalog),
      directoriesFor: projectId => withCatalog({ homeDirectory: storageHome }, catalog => catalog.projectDirectories(projectId)),
      prepareDirectory: (projectId, workspaceId, mode) => withCatalog({ homeDirectory: storageHome }, catalog => catalog.prepareWorkspaceDirectory(projectId, workspaceId, mode)),
    });
    const ownsLocalHost = !serverOptions.localHost;
    const completed = new Set<string>(), resources: Array<readonly [string, () => unknown]> = [];
    const cleanup = () => closeHostResourceSteps(completed, resources);
    let shutdown: (() => Promise<void>) | undefined;
    let releaseTransport: (() => void) | undefined;
    try {
    // The Host, including a borrowed one, cannot relinquish its lease while this transport still owns storage.
    boundCatalog = localHost.configurePersonalPlanning(storageHome, baseCatalog);
    const appearance = appearanceForHome(storageHome);
    const account = bindAccountHost(localHost, storageHome, serverOptions.account, serverOptions.assertAccountCurrent);
    releaseTransport = retainHomeStorageResources(localHost, () => shutdown ? shutdown() : cleanup());
    if (platform.openCatalog) catalogAccess = localHost.ensureWebCatalog(storageHome, platform.openCatalog);
    const runtimeIntegrations = serverOptions.runtimeIntegrationService ?? new RuntimeIntegrationService({ homeDirectory: storageHome });
    const webService = serverOptions.webServiceManager ?? new MolisWorkWebServiceManager({ homeDirectory: storageHome });
    const agents = ensureSystemAgentService(localHost, storageHome, withCatalog);
    const composition = createLocalWebComposition({ ...platform, withCatalog }, storageHome, serverOptions.accountRegistration ?? false,
      serverOptions.installationDiagnostics, createWorkbenchAppearancePorts(appearance));
    const { serveWorkbenchAsset } = composition;
    const controlToken = resolveWebControlToken(serverOptions);
    const appearanceHttp = createAppearanceHttp(appearance, localHost, controlToken, storageHome, serverOptions.assertAccountCurrent);
    resources.push(["appearance-changes", () => appearanceHttp.close()]);
    const sessions = serverOptions.webSessions ?? new WebSessions(storageHome);
    const mutationKeys = new Map<string, LocalMutationState>();
    const webViewCache: MolisWorkWebViewCache = new Map();
    const { periodicTasks: periodic } = composition;
    resources.push(["contextual-undos", () => composition.contextualUndoLifetime.abort()], ["periodic", () => periodic.stop()], ["host-wake", onHostWake(() => periodic.wake())]);
    const { im, browserHost, sites, computer, projectExists, activeScheduleCount } = createWebStorageResources({
      home: storageHome, cloudImLease:serverOptions.cloudImLease, onTeamRevoked:serverOptions.onTeamRevoked, teamReadOnly:serverOptions.teamReadOnly, localHost, withCatalog, fixture, periodic, webViewCache, resources, listening,
    });
    const activeWorkCount = (): number => {
      let inFlight = 0;
      for (const state of mutationKeys.values()) if (state === "in_flight") inFlight += 1;
      return activePtyCount(pty.host) + inFlight + agents.activeRunCount() + activeScheduleCount() + localHost.activeWorkCount();
    };
    const closed = new AbortController(), upgrades: Array<Parameters<WebCoreAttachments["onUpgrade"]>[0]> = [];
    const attachments: WebCoreAttachments = { onUpgrade: handler => { upgrades.push(handler); }, closed: closed.signal };
    const handleRequest = (request: http.IncomingMessage, response: http.ServerResponse): void => { void withWebSessionRequest(request, () => runWithMolisWorkHome(storageHome, () => withCallId(newCallId(), async () => {
      const requested = parseLocalRequestUrl(request.url);
      if (!requested) {
        if (!refuseForeignRequest(request, response)) {
          runWithLocale(resolveWebLocale(request.headers.cookie, request.headers["accept-language"]), () =>
            sendLocalWebRefusal(response, hostErrors.request_path_invalid("Invalid local request target", { key: "common.error.invalid" })),
          );
        }
        return;
      }
      // A platform part's address (`/api/platform/shelf/…`) is routed as its id inside; the inner spelling from outside is no address (null).
      const routed = platformPartUrl(requested);
      const url = routed ?? requested;
      try {
        // Every route (locale switch included) answers only a request addressed to this machine by a loopback name, and none can be framed by another origin (S-02, S-21).
        if (refuseForeignRequest(request, response)) return;
        if (routed === null) {
          const requestLocale = resolveWebLocale(request.headers.cookie, request.headers["accept-language"]);
          runWithLocale(requestLocale, () => sendLocalWebRefusal(response, new ActionError("actions.missing", "Unknown platform route", { text_key: "common.error.endpoint-not-found" })));
          return;
        }
        // Whatever reads the request itself further in (a POST's own path, the idempotency key's scope) sees the same inner address.
        if (routed !== requested) request.url = routed.pathname + routed.search;
        sessions.bind(request, controlToken, response);
        const preview = languagePreview(request, response, url, controlToken); if (preview === false) return;
        if (request.method === "GET" && url.pathname === "/locale") { switchLocale(request, response, url, appearance.locale.remember); return; }
        const locale = requestLanguage(request, preview);
        await runWithLocale(locale.tag, async () => {
          if (!authorizeLocalWebRequest(request, response, url, controlToken, mutationKeys)) return;
          if (localHost.lifecycle() !== "running") throw new Error("Local Host is closing");
          await pluginPagesFor(storageHome).bind(request, url, response, fixture?.projectId);
          if (await handleLanguagePreference(request, response, url, controlToken, appearance.locale.remember, serverOptions.assertAccountCurrent)) return;
          if (await appearanceHttp.handle(request, response, url)) return;
          if (await handleAccountHttp(request, response, url, account, serverOptions.isNativeAccountRequest)) return;
          if (request.method === "GET" && url.pathname === "/health" && catalogAccess) {
            const ready = listening() !== null && Boolean(pty.host) && (Boolean(fixture) || catalogAccess.ready);
            sendWebHealth(response, ready ? 200 : 503, {
              status: ready ? "ok" : "starting", process_id: process.pid,
              service_process_id: serviceProcessId(), desktop_tui: Boolean(pty.host),
              active_work: activeWorkCount(),
              ...(fixture ? { project_id: fixture.projectId } : { project_count: catalogAccess.projectCount }),
            }, controlToken, url.searchParams.get("challenge"));
            return;
          }
          if (await handleBrowserHttp(request, response, url, { browsers: browserHost, projectExists, sites, decideSite: decision => agents.decideSurfaceSite(decision) })) return;
          if (await handlePluginStudioSandboxPreviewHttp(request, response, url, storageHome, origin(), webPageToken(request))) return;
          if (await computer.handleHttp(request, response, url)) return;
          if (await im.handle(request, response, url, origin(), () => webRequestAuthenticated(request, controlToken))) return;
          if (await handleActionGatewayHttp(request, response, url, { home: storageHome, host: localHost, withCatalog,
            credentialHome: serverOptions.mcpCredentialHomeDirectory ?? storageHome, accountCurrent: serverOptions.assertAccountCurrent,
            deletion: webProjectDeletionPorts({ isPanelAlive: panelId => pty.host?.alive(panelId) ?? false, webViewCache, localHost }) })) return;
          if (serveWorkbenchAsset(request, response, url.pathname)) return;
          if (!pty.host) throw new Error("Terminal host not ready");
          await handleMolisWorkWebRequest(
            request,
            response,
            url,
            serverOptions,
            runtimeIntegrations,
            webService,
            webPageToken(request),
            webViewCache,
            pty.host,
            origin(),
            localHost,
            composition,
            agents.agentHost,
            () => agents.ready,
          );
        }, locale.source, preview !== null);
      } catch (error) {
        const documentNavigation = isTopLevelNavigation(request) && !/\/api(?:\/|$)/u.test(url.pathname) && !url.pathname.startsWith("/assets/");
        runWithLocale(resolveWebLocale(request.headers.cookie, request.headers["accept-language"]), () => sendUnhandledWebError(response, error, request, documentNavigation ? {
          render: () => composition.workbenchRenderer.renderServiceUnavailablePage(),
          csp: composition.PAGE_CSP,
        } : undefined));
      } finally {
        finalizeLocalMutation(response, mutationKeys);
      }
    }))); };
    // SSE is an active HTTP response, so its streams stop before a listener's connections are waited for. The side panel's browser is
    // asked to quit at once, not when the last connection ends: a shutdown that is cut short still leaves its sign-ins written.
    let disposal: Promise<void> | undefined;
    shutdown = () => disposal ??= (async () => {
      im.stop(); sessions.revokeScope(controlToken);
      await serverOptions.listener?.close?.();
      closed.abort();
      await cleanup();
    })().catch(error => { disposal = undefined; throw error; });
    attachMolisWorkBrowserSocket(attachments, controlToken, browserHost, { projectExists });
    computer.attach(attachments, controlToken);
    pty.host = attachMolisWorkPtySocket(attachments, controlToken, storageHome);
    closed.signal.addEventListener("abort", bindPluginTerminalHost(storageHome, pty.host, { webUrl: origin }), { once: true });
    // The Assistant's timed follow-ups run while this server runs: a due one starts a round; one missed while it was not
    // running is reported, never replayed late.
    const assistant = () => assistantServiceFor({ localHost, homeDirectory: storageHome, agentHost: agents.agentHost, agentReady: () => agents.ready, projectReference: async projectId => withCatalog({ homeDirectory: storageHome }, catalog => { const project = catalog.getProject(projectId);return molisWorkHostProjectReference({ databasePath: project.database_path, projectId }); }),
      projectTitle: async projectId => withCatalog({ homeDirectory: storageHome }, catalog => projectOrNull(catalog, projectId)?.display_name ?? null), pages: installedPagesPort(withCatalog, storageHome) }).service;
    attachWebAssistant(closed.signal, storageHome, assistant, agents, appearance.locale.lastUsed);
    if (!fixture && catalogAccess) finishLeftOverDeletions(closed.signal, storageHome, catalogAccess, periodic, serverOptions.deletionSweepMs);
    const core: SpaceWebSurface = {
      handleRequest,
      handleUpgrade(request, socket, head) {
        sessions.bind(request, controlToken);
        for (const handler of upgrades) handler(request, socket, head);
      },
      async close() {
        await shutdown!();
        releaseTransport?.();
        if (ownsLocalHost) await localHost.close();
      },
    };
    return Object.assign(runtimeSyncSurface(core, storageHome, localHost, withCatalog, operation=>{if(!catalogAccess)throw new Error('Sync project catalog not ready');return catalogAccess.read(operation);}), {
      matchesNativeAccountCallback: account.matchesNativeCallback, activeWorkCount,
      storageOwner: () => assertCurrentHomeStorageOwner(localHost, storageHome),
      projectSyncLifecycle: new ProjectDeletionService(withCatalog, webProjectDeletionPorts({ isPanelAlive: panelId => pty.host?.alive(panelId) ?? false, webViewCache, localHost })),
    });
    } catch (error) {
      if (!ownsLocalHost && !releaseTransport) throw error;
      throw retainInitializationCleanup(error, () => ownsLocalHost ? localHost.close() : (async () => { await (shutdown ? shutdown() : cleanup()); releaseTransport?.(); })(), "web_initialization_cleanup_failed");
    }
  }

  return createMolisWorkWebServer;
}

/** Installation entry: the account owner chooses the only active business Home. */
export function createLocalWebServerFactory(platform: LocalWebPlatform) {
  const createMolisWorkWebServer=createLocalWebCoreFactory(platform);
  const entryAssets=createLocalWebAssets({ptyClientFilePath:platform.ptyClientFilePath,renderer:createLocalHostWorkbenchRenderer(platform.desktopRenderer)});
  return (options: WebServerOptions = {}) => {
    const homeDirectory=resolveConfiguredHome(options.homeDirectory);
    const installation:WebServerOptions={...options,
      runtimeIntegrationService:options.runtimeIntegrationService??new RuntimeIntegrationService({homeDirectory}),
      webServiceManager:options.webServiceManager??new MolisWorkWebServiceManager({homeDirectory}),
      installationDiagnostics:options.installationDiagnostics??(projectCount=>installationDiagnostics(homeDirectory,projectCount)),
    };
    return createSpaceWebServer(installation, createMolisWorkWebServer, platform.withCatalog,{
    renderSameOriginEntry:renderAccountSameOriginEntry,
    render:(token,request,url,message)=>runWithLocale(resolveWebLocale(request.headers.cookie,request.headers['accept-language']),()=>renderPersonalAccountEntry(token,message,{htmlLang},platform.nativeDesktopBootstrapScript,url.searchParams.has('accountLogin'),localEnvironmentName())),
    asset:(request,response,url)=>runWithLocale(resolveWebLocale(request.headers.cookie,request.headers['accept-language']),()=>entryAssets.serveWorkbenchAsset(request,response,url.pathname)),
    });
  };

}
