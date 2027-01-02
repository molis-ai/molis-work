import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { renderAccountSameOriginEntry, renderPersonalAccountEntry } from "@molis-ai/molis-work-app-workbench";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { DEFAULT_HOST_PORT, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import { hostErrors, runWithLocale, webPageToken, webRequestAuthenticated, WebSessions, withWebSessionRequest, type UpgradeHandler } from "@molis-ai/molis-work-host-base";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import type { MolisWorkPtyHost } from "@molis-ai/molis-work-service-runtime-host";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { bindAccountHost, handleAccountHttp } from "./account-host.js";
import { handleActionGatewayHttp } from "./action-gateway-http.js";
import { localEnvironmentName } from "./active-release-profile.js";
import { workspaceRefFor } from "./agent-host-composition.js";
import { bindHomeAssistant, assistantServiceFor } from "./assistant/assistant-http.js";
import { attachMolisWorkBrowserSocket, handleBrowserHttp } from "./browser/browser-http.js";
import { browserConversations } from "./browser/browser-pages.js";
import { projectOrNull } from "./catalog-lookup.js";
import { computerRoundStop } from "./computer/computer-http.js";
import { assertCurrentHomeStorageOwner, closeHostResourceSteps, retainHomeStorageResources, retainInitializationCleanup } from "./home-storage-lifetime.js";
import { onHostWake } from "./host-endpoint.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import type { RuntimeIntegrationService, MolisWorkWebServiceManager } from "@molis-ai/molis-work-service-installer";
import { hostInstaller } from "./host-installer.js";
import { platformPartUrl } from "./platform-sync-catalog.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { handlePluginStudioCopyHttp } from "./plugin-studio/copy-http.js";
import { handlePluginStudioSandboxPreviewHttp } from "./plugin-studio/preview.js";
import { handlePluginStudioQaViewHttp } from "./plugin-studio/qa-view.js";
import { bindTerminalHost } from "./terminal-launch.js";
import { appearanceForHome, resolveConfiguredHome } from "./product-home.js";
import { ProjectDeletionService, webProjectDeletionPorts } from "./project-deletion-service.js";
import { createMolisWorkLocalHost, type MolisWorkLocalHost } from "./project-host.js";
import { projectActionAvailability } from "./project-plugin-state.js";
import { activePtyCount, attachMolisWorkPtySocket } from "./pty-socket.js";
import { runtimeSyncSurface } from "./runtime-sync-discovery.js";
import { createSpaceWebServer, type SpaceWebSurface } from "./space-web-server.js";
import { ensureSystemAgentService } from "./system-agent-service.js";
import { installHostUiText } from "./ui-text-provider.js";
import { createAppearanceHttp, createWorkbenchAppearancePorts, handleLanguagePreference, languagePreview, requestLanguage } from "./web-appearance.js";
import { createLocalWebAssets } from "./web-assets.js";
import { attachServiceWatches, attachWebAssistant, createLocalWebComposition, createWebStorageResources, finishLeftOverDeletions, type LocalWebComposition, type LocalWebPlatform } from "./web-composition.js";
import { resolveWebControlToken, sendWebHealth } from "./web-control-token.js";
import { authorizeLocalWebRequest, finalizeLocalMutation, isTopLevelNavigation, parseLocalRequestUrl, refuseForeignRequest, refuseLocalWebRequest, requestHeader, sendLocalWebRefusal, sendUnhandledWebError, type LocalMutationState } from "./web-http.js";
import { htmlLang, isWebLocale, localeSetCookie, resolveWebLocale, safeNextPath } from "./web-locale.js";
import { PROJECTS_PROVIDER_ID, type LocalWebCatalogRunner } from "./web-project-settings.js";
import { handleMolisWorkWebRequest } from "./web-request.js";
import { fixtureWebBoardOptions, installationDiagnostics, type createWebCatalogAccess, type MolisWorkWebViewCache, type ResolvedWebBoardOptions, type WebCoreAttachments, type WebServerOptions } from "./web-routing.js";
import { serviceProcessId } from "./web-runtime-settings.js";
import { createLocalHostWorkbenchRenderer } from "./workbench-renderer.js";
import { noteWorkbenchAccount } from "./workbench-vote.js";

/** The origin the installation's listener answers on; an embedding that does not say where it listens is taken at the default port. */
function listeningOrigin(address: ReturnType<http.Server["address"]>): string {
  return loopbackOrigin(address && typeof address === "object" ? address.port : DEFAULT_HOST_PORT);
}

/** The language switch. Only top-level document navigations may reach /locale (S-47, S-ui-locale-memory). */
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

function webWorkspaceFor(projectId: string, options: WebServerOptions, fixture: ResolvedWebBoardOptions | null, home: string, withCatalog: LocalWebCatalogRunner) {
  const configuredRoot = () => {
    if (!options.projectRoot) return null;
    const canonical_path = fs.realpathSync(options.projectRoot);
    return { workspace_id: `configured:${projectId}`, canonical_path, realpath_verified: true, display_name: path.basename(canonical_path) };
  };
  if (fixture && projectId === fixture.projectId) return configuredRoot();
  return withCatalog({ homeDirectory: home }, catalog => workspaceRefFor(catalog, projectId) ?? configuredRoot());
}

function buildWebActionAvailability(
  withCatalog: LocalWebCatalogRunner,
  storageHome: string,
  serverOptions: WebServerOptions,
  fixture: ResolvedWebBoardOptions | null,
) {
  const catalogAvailability = projectActionAvailability(withCatalog, storageHome);
  const teamWriteRefusal = (action: Parameters<typeof catalogAvailability>[1]) =>
    serverOptions.teamReadOnly?.()
      && !("operation" in action && action.operation === "query")
      && action.provider.provider_id !== PROJECTS_PROVIDER_ID
      ? { available: false as const, kind: "conflict" as const, code: "TEAM_SYNC_READ_ONLY", reason: "Team sync is read-only", text_key: "common.error.sync-read-only" }
      : undefined;
  return Object.assign((...args: Parameters<typeof catalogAvailability>) => {
    const [caller, action] = args;
    const refusal = teamWriteRefusal(action);
    if (refusal) return refusal;
    return fixture && caller.project_id === fixture.projectId ? { available: true as const } : catalogAvailability(caller, action);
  }, {
    snapshotForDiscovery: async (caller: Parameters<typeof catalogAvailability>[0]) => {
      const judge = fixture && caller.project_id === fixture.projectId
        ? () => ({ available: true as const }) : await catalogAvailability.snapshotForDiscovery(caller);
      return (...args: Parameters<typeof catalogAvailability>) => teamWriteRefusal(args[1]) ?? judge(...args);
    },
  });
}

interface CoreRequestEnv {
  readonly storageHome: string;
  readonly serverOptions: WebServerOptions;
  readonly fixture: ResolvedWebBoardOptions | null;
  readonly localHost: MolisWorkLocalHost;
  readonly withCatalog: LocalWebCatalogRunner;
  readonly catalogAccess: ReturnType<typeof createWebCatalogAccess> | undefined;
  readonly appearance: ReturnType<typeof appearanceForHome>;
  readonly appearanceHttp: ReturnType<typeof createAppearanceHttp>;
  readonly account: ReturnType<typeof bindAccountHost>;
  readonly runtimeIntegrations: RuntimeIntegrationService;
  readonly webService: MolisWorkWebServiceManager;
  readonly agents: ReturnType<typeof ensureSystemAgentService>;
  readonly composition: LocalWebComposition;
  readonly controlToken: string;
  readonly sessions: WebSessions;
  readonly mutationKeys: Map<string, LocalMutationState>;
  readonly webViewCache: MolisWorkWebViewCache;
  /** Bound once the server listens (`attachMolisWorkPtySocket`). */
  readonly pty: { host: MolisWorkPtyHost | null };
  readonly storageResources: ReturnType<typeof createWebStorageResources>;
  readonly activeWorkCount: () => number;
  readonly listening: () => ReturnType<http.Server["address"]>;
  readonly origin: () => string;
}

function createCoreRequestHandler(env: CoreRequestEnv): (request: http.IncomingMessage, response: http.ServerResponse) => Promise<void> {
  const {
    storageHome, serverOptions, fixture, localHost, withCatalog, catalogAccess, appearance, appearanceHttp, account,
    runtimeIntegrations, webService, agents, composition, controlToken, sessions, mutationKeys, webViewCache, pty,
    storageResources: { im, browserHost, sites, computer, voice, projectExists }, activeWorkCount, listening, origin,
  } = env;
  const signedIn = serverOptions.cloudImLease && { lease: serverOptions.cloudImLease, ...(serverOptions.assertAccountCurrent ? { assertCurrent: serverOptions.assertAccountCurrent } : {}) };
  return (request, response) => withWebSessionRequest(request, () => runWithMolisWorkHome(storageHome, () => withCallId(newCallId(), async () => {
    if (signedIn) noteWorkbenchAccount(request, signedIn);
    const requested = parseLocalRequestUrl(request.url);
    if (!requested) {
      if (!refuseForeignRequest(request, response)) {
        runWithLocale(resolveWebLocale(request.headers.cookie, request.headers["accept-language"]), () =>
          sendLocalWebRefusal(response, hostErrors.request_path_invalid("Invalid local request target", { key: "common.error.invalid" })));
      }
      return;
    }
    const routed = platformPartUrl(requested), url = routed ?? requested;
    try {
      if (refuseForeignRequest(request, response)) return;
      if (routed === null) {
        const requestLocale = resolveWebLocale(request.headers.cookie, request.headers["accept-language"]);
        runWithLocale(requestLocale, () => sendLocalWebRefusal(response, new ActionError("actions.missing", "Unknown platform route", { text_key: "common.error.endpoint-not-found" })));
        return;
      }
      if (routed !== requested) request.url = routed.pathname + routed.search;
      sessions.bind(request, controlToken, response);
      const preview = languagePreview(request, response, url, controlToken);
      if (preview === false) return;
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
            status: ready ? "ok" : "starting", process_id: process.pid, service_process_id: serviceProcessId(),
            desktop_tui: Boolean(pty.host), active_work: activeWorkCount(),
            ...(fixture ? { project_id: fixture.projectId } : { project_count: catalogAccess.projectCount }),
          }, controlToken, url.searchParams.get("challenge"));
          return;
        }
        if (await handleBrowserHttp(request, response, url, { browsers: browserHost, projectExists, sites, host: localHost, assertAccountCurrent: serverOptions.assertAccountCurrent })) return;
        if (await handlePluginStudioSandboxPreviewHttp(request, response, url, storageHome, origin(), webPageToken(request), true)) return;
        if (await handlePluginStudioCopyHttp(request, response, url, storageHome, localHost)) return;
        if (handlePluginStudioQaViewHttp(request, response, url, storageHome)) return;
        if (await computer.handleHttp(request, response, url, { host: localHost, assertAccountCurrent: serverOptions.assertAccountCurrent })) return;
        if (await voice.handleHttp(request, response, url, { host: localHost, assertAccountCurrent: serverOptions.assertAccountCurrent })) return;
        if (await im.handle(request, response, url, origin(), () => webRequestAuthenticated(request, controlToken))) return;
        if (await handleActionGatewayHttp(request, response, url, {
          home: storageHome, host: localHost, withCatalog, credentialHome: serverOptions.mcpCredentialHomeDirectory ?? storageHome,
          accountCurrent: serverOptions.assertAccountCurrent,
          deletion: webProjectDeletionPorts({ isPanelAlive: panelId => pty.host?.alive(panelId) ?? false, webViewCache, localHost }),
        })) return;
        if (composition.serveWorkbenchAsset(request, response, url.pathname)) return;
        if (!pty.host) throw new Error("Terminal host not ready");
        await handleMolisWorkWebRequest(
          request, response, url, serverOptions, runtimeIntegrations, webService, webPageToken(request),
          webViewCache, pty.host, origin(), localHost, composition, agents.agentHost, () => agents.ready,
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
  })));
}

function createMolisWorkWebCore(platform: LocalWebPlatform, options: WebServerOptions = {}): SpaceWebSurface {
  installHostUiText();
  const storageHome = resolveConfiguredHome(options.homeDirectory);
  let catalogAccess: ReturnType<typeof createWebCatalogAccess> | undefined;
  const baseCatalog: LocalWebCatalogRunner = (settings, operation) => (catalogAccess?.withCatalog ?? platform.withCatalog)(settings, operation);
  let boundCatalog: LocalWebCatalogRunner | undefined;
  const withCatalog: LocalWebCatalogRunner = (settings, operation) => (boundCatalog ?? baseCatalog)(settings, operation);
  const serverOptions: WebServerOptions = { ...options, homeDirectory: storageHome };
  const listening = () => serverOptions.listener?.address() ?? null, origin = () => listeningOrigin(listening());
  const fixture = fixtureWebBoardOptions(serverOptions);
  const actionAvailability = buildWebActionAvailability(withCatalog, storageHome, serverOptions, fixture);
  const pty: CoreRequestEnv["pty"] = { host: null };
  const localHost = serverOptions.localHost ?? createMolisWorkLocalHost({
    homeDirectory: storageHome,
    actionAvailability,
    projectRoutePrefix: projectId => fixture && projectId === fixture.projectId ? "" : `/projects/${encodeURIComponent(projectId)}`,
    workspacesFor: projectId => withCatalog({ homeDirectory: storageHome }, catalog => catalog.listWorkspaceDirectory(projectId)),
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
    boundCatalog = localHost.configurePersonalPlanning(storageHome, baseCatalog);
    const appearance = appearanceForHome(storageHome);
    const account = bindAccountHost(localHost, storageHome, serverOptions.account, serverOptions.assertAccountCurrent);
    releaseTransport = retainHomeStorageResources(localHost, () => shutdown ? shutdown() : cleanup());
    if (platform.openCatalog) catalogAccess = localHost.ensureWebCatalog(storageHome, platform.openCatalog);
    const runtimeIntegrations = serverOptions.runtimeIntegrationService ?? hostInstaller.runtimeIntegrations({ homeDirectory: storageHome });
    const webService = serverOptions.webServiceManager ?? hostInstaller.webService({ homeDirectory: storageHome });
    const agents = ensureSystemAgentService(localHost, storageHome, withCatalog);
    const composition = createLocalWebComposition({ ...platform, withCatalog }, storageHome, serverOptions.accountRegistration ?? false,
      serverOptions.installationDiagnostics, createWorkbenchAppearancePorts(appearance));
    const controlToken = resolveWebControlToken(serverOptions);
    const appearanceHttp = createAppearanceHttp(appearance, localHost, controlToken, storageHome, serverOptions.assertAccountCurrent);
    resources.push(["appearance-changes", () => appearanceHttp.close()]);
    const sessions = serverOptions.webSessions ?? new WebSessions(storageHome);
    const mutationKeys = new Map<string, LocalMutationState>();
    const webViewCache: MolisWorkWebViewCache = new Map();
    const { periodicTasks: periodic } = composition;
    resources.push(["contextual-undos", () => composition.contextualUndoLifetime.abort()], ["periodic", () => periodic.stop()], ["host-wake", onHostWake(() => periodic.wake())]);
    const storageResources = createWebStorageResources({
      home: storageHome, cloudImLease: serverOptions.cloudImLease, accountName: serverOptions.accountName, onTeamRevoked: serverOptions.onTeamRevoked, teamReadOnly: serverOptions.teamReadOnly,
      localHost, withCatalog, fixture, periodic, webViewCache, resources, listening,
      ...(serverOptions.voiceHelper ? { voiceHelper: serverOptions.voiceHelper } : {}),
      endComputerRound: computerRoundStop({ ready: () => agents.ready, assistant: () => assistant(), runtime: () => agents.agentHost.adapter("prologue") }),
    });
    const activeWorkCount = (): number => {
      let inFlight = 0;
      for (const state of mutationKeys.values()) if (state === "in_flight") inFlight += 1;
      return activePtyCount(pty.host) + inFlight + agents.activeRunCount() + storageResources.activeScheduleCount() + localHost.activeWorkCount();
    };
    const closed = new AbortController(), upgrades: UpgradeHandler[] = [];
    const attachments: WebCoreAttachments = { onUpgrade: handler => { upgrades.push(handler); }, closed: closed.signal };
    const handleRequest = createCoreRequestHandler({
      storageHome, serverOptions, fixture, localHost, withCatalog, catalogAccess, appearance, appearanceHttp, account,
      runtimeIntegrations, webService, agents, composition, controlToken, sessions, mutationKeys, webViewCache, pty,
      storageResources, activeWorkCount, listening, origin,
    });
    // SSE is an active HTTP response, so its streams stop before a listener's connections are waited for. The side panel's browser is
    // asked to quit at once, not when the last connection ends: a shutdown that is cut short still leaves its sign-ins written.
    let disposal: Promise<void> | undefined;
    shutdown = () => disposal ??= (async () => {
      storageResources.im.stop(); sessions.revokeScope(controlToken);
      await serverOptions.listener?.close?.();
      closed.abort();
      await cleanup();
    })().catch(error => { disposal = undefined; throw error; });
    attachMolisWorkBrowserSocket(attachments, controlToken, storageResources.browserHost, { projectExists: storageResources.projectExists, conversations: browserConversations(agents) });
    storageResources.computer.attach(attachments, controlToken, async session => {
      await agents.ready;
      return (await agents.agentHost.adapter("prologue").conversationOf?.(session))?.title || null;
    });
    storageResources.voice.attach(attachments, controlToken);
    pty.host = attachMolisWorkPtySocket(attachments, controlToken, storageHome);
    closed.signal.addEventListener("abort", bindTerminalHost(storageHome, pty.host, { webUrl: origin }), { once: true });
    const assistant = () => assistantServiceFor({
      localHost, homeDirectory: storageHome, agentHost: agents.agentHost, agentReady: () => agents.ready,
      projectReference: async projectId => withCatalog({ homeDirectory: storageHome }, catalog => { const project = catalog.getProject(projectId); return molisWorkHostProjectReference({ databasePath: project.database_path, projectId }); }),
      projectTitle: async projectId => withCatalog({ homeDirectory: storageHome }, catalog => projectOrNull(catalog, projectId)?.display_name ?? null),
    }).service;
    closed.signal.addEventListener("abort", bindHomeAssistant(storageHome, assistant), { once: true });
    attachWebAssistant(closed.signal, storageHome, assistant, agents, appearance.locale.lastUsed, periodic);
    attachServiceWatches(storageHome, () => localHost.permissions?.service, appearance.locale.lastUsed, periodic);
    if (!fixture && catalogAccess) finishLeftOverDeletions(closed.signal, storageHome, catalogAccess, periodic, serverOptions.deletionSweepMs);
    const core: SpaceWebSurface = {
      handleRequest,
      handleUpgrade(request, socket, head) {
        sessions.bind(request, controlToken);
        return upgrades.some(handler => handler(request, socket, head));
      },
      async close() {
        await shutdown!();
        releaseTransport?.();
        if (ownsLocalHost) await localHost.close();
      },
    };
    return Object.assign(runtimeSyncSurface(core, storageHome, localHost, withCatalog, operation => {
      if (!catalogAccess) throw new Error("Sync project catalog not ready");
      return catalogAccess.read(operation);
    }), {
      matchesNativeAccountCallback: account.matchesNativeCallback, activeWorkCount,
      storageOwner: () => assertCurrentHomeStorageOwner(localHost, storageHome),
      projectSyncLifecycle: new ProjectDeletionService(withCatalog, webProjectDeletionPorts({ isPanelAlive: panelId => pty.host?.alive(panelId) ?? false, webViewCache, localHost })),
    });
  } catch (error) {
    if (!ownsLocalHost && !releaseTransport) throw error;
    throw retainInitializationCleanup(error, () => ownsLocalHost ? localHost.close() : (async () => { await (shutdown ? shutdown() : cleanup()); releaseTransport?.(); })(), "web_initialization_cleanup_failed");
  }
}

export function createLocalWebCoreFactory(platform: LocalWebPlatform) {
  return (options: WebServerOptions = {}): SpaceWebSurface => createMolisWorkWebCore(platform, options);
}

/** Installation entry: the account owner chooses the only active business Home. */
export function createLocalWebServerFactory(platform: LocalWebPlatform) {
  const createMolisWorkWebServer = createLocalWebCoreFactory(platform);
  const entryAssets = createLocalWebAssets({ ptyClientFilePath: platform.ptyClientFilePath, renderer: createLocalHostWorkbenchRenderer(platform.desktopRenderer) });
  return (options: WebServerOptions = {}) => {
    const homeDirectory = resolveConfiguredHome(options.homeDirectory);
    const installation: WebServerOptions = {
      ...options,
      runtimeIntegrationService: options.runtimeIntegrationService ?? hostInstaller.runtimeIntegrations({ homeDirectory }),
      webServiceManager: options.webServiceManager ?? hostInstaller.webService({ homeDirectory }),
      installationDiagnostics: options.installationDiagnostics ?? (projectCount => installationDiagnostics(homeDirectory, projectCount)),
    };
    return createSpaceWebServer(installation, createMolisWorkWebServer, platform.withCatalog, {
      renderSameOriginEntry: renderAccountSameOriginEntry,
      render: (token, request, url, message, methods) => runWithLocale(resolveWebLocale(request.headers.cookie, request.headers["accept-language"]), () => renderPersonalAccountEntry(token, message, { htmlLang }, platform.nativeDesktopBootstrapScript, url.searchParams.has("accountLogin") || url.searchParams.get("accountEntry") === "1", localEnvironmentName(), undefined, methods)),
      asset: (request, response, url) => runWithLocale(resolveWebLocale(request.headers.cookie, request.headers["accept-language"]), () => entryAssets.serveWorkbenchAsset(request, response, url.pathname)),
    });
  };
}
