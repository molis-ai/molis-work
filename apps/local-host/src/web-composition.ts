import type http from "node:http";
import type { Server } from "node:http";
import timers from "node:timers/promises";
import type { WorkbenchRenderer, WorkbenchRendererPorts } from "@molis-ai/molis-work-app-workbench";
import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";
import type { HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { readStorageSpace, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { createLocalArtifactHttp } from "./artifact-library-http.js";
import type { AssistantService } from "./assistant/assistant-service.js";
import { onAttentionChangeOf } from "./attention-changes.js";
import { lazyBrowserHost } from "./browser/browser-host.js";
import { BrowserSiteDecisions, registerBrowserSurfaces } from "./browser/browser-http.js";
import { locateBrowser } from "./browser/cdp.js";
import { createBrowserSurfaceDriver } from "./browser/surface-driver.js";
import { projectOrNull } from "./catalog-lookup.js";
import { CloudImClient } from "./cloud-im-client.js";
import { cloudServiceEndpoint } from "./cloud-service-endpoint.js";
import { installComputerDesk, type ComputerShelf } from "./computer/computer-http.js";
import { failInterruptedCliAuthorizations, registerConnectorDevicePolling } from "./connectors/oauth.js";
import { registerOnboardingStagingCleanup } from "./context-onboarding-service.js";
import { hostLog } from "./host-log.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { createLocalImServer } from "./im-server.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "./local-web-actions.js";
import { onPartitionReminder } from "./partition-plugin-scope.js";
import { createPeriodicTasks, type PeriodicTasks } from "./periodic-tasks.js";
import type { PersonalAccountLease } from "./personal-auth.js";
import type { MolisWorkProjectCatalog, MolisWorkProjectCatalogOptions } from "./project-catalog.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { createLocalWebAssets } from "./web-assets.js";
import { LOCAL_PAGE_CSP } from "./web-http.js";
import { runBackgroundWork, type WebLocale } from "./web-locale.js";
import { createLocalOnboardingHttp, createLocalProjectPagesHttp } from "./web-project-pages.js";
import { createLocalProjectSettingsHttp, projectDeletionLabels, type LocalWebCatalogRunner } from "./web-project-settings.js";
import { installationDiagnostics, type MolisWorkWebViewCache, type ResolvedWebBoardOptions, type WebServerOptions } from "./web-routing.js";
import { createLocalHostWorkbenchRenderer } from "./workbench-renderer.js";

export interface LocalWebPlatform {
  withCatalog: LocalWebCatalogRunner;
  openCatalog?(options: MolisWorkProjectCatalogOptions): Promise<MolisWorkProjectCatalog>;
  desktopRenderer: WorkbenchRendererPorts["desktop"];
  cliAvailability(): Promise<Record<string, boolean>>;
  nativeDesktopBootstrapScript: string;
  ptyClientFilePath(): string;
}

export function createLocalWebComposition(
  platform: LocalWebPlatform,
  home: string,
  accountRegistration = false,
  diagnostics: NonNullable<WebServerOptions["installationDiagnostics"]> = projectCount => installationDiagnostics(home, projectCount),
  appearance?: WorkbenchRendererPorts["appearance"],
) {
  const PAGE_CSP = LOCAL_PAGE_CSP;
  const { withCatalog } = platform;
  const workbenchRenderer: WorkbenchRenderer = createLocalHostWorkbenchRenderer(
    platform.desktopRenderer,
    accountRegistration,
    appearance,
    projectId => projectDeletionLabels(home, projectId).map(owner => owner.label),
  );
  const projectSettings = createLocalProjectSettingsHttp(withCatalog, diagnostics);
  const { servePtyClient, serveWorkbenchAsset } = createLocalWebAssets({ ptyClientFilePath: platform.ptyClientFilePath, renderer: workbenchRenderer });
  const handleArtifactNativePluginHttp = createLocalArtifactHttp();
  const projectPagesHttp = createLocalProjectPagesHttp({ withCatalog, renderer: workbenchRenderer, pageCsp: PAGE_CSP });
  const handleOnboarding = createLocalOnboardingHttp({
    withCatalog, renderOnboarding: workbenchRenderer.renderMolisWorkOnboarding,
    cliAvailability: platform.cliAvailability, pageCsp: PAGE_CSP,
  });
  const periodicTasks = createPeriodicTasks();
  failInterruptedCliAuthorizations(home);
  registerConnectorDevicePolling(home, periodicTasks);
  registerOnboardingStagingCleanup(home, periodicTasks);
  return {
    PAGE_CSP, accountRegistration, appearance, withCatalog, workbenchRenderer, desktopRenderer: platform.desktopRenderer, installationDiagnostics: diagnostics,
    desktopRuntimeAvailability: platform.cliAvailability,
    projectSettings, servePtyClient, serveWorkbenchAsset, handleArtifactNativePluginHttp, projectPagesHttp, handleOnboarding,
    /** Ends undo receipts from local control clients when this Web server closes. */
    contextualUndoLifetime: new AbortController(),
    /** This server's periodic tasks (W4-09): registered by their owners, listed in Settings › 诊断, stopped when the server closes. */
    periodicTasks,
  };
}
export type LocalWebComposition = ReturnType<typeof createLocalWebComposition>;

// --- Idle project sleep schedulers ---

const ROUND_MS = 30_000;
const PROJECT_IDLE_MS = 10 * 60_000;

/** Periodic idle-sleep pass over open projects: every round checks open unused projects against `idleMs` and puts idle ones to sleep. */
export function startWebProjectSchedulers(options: {
  localHost: MolisWorkLocalHost;
  homeDirectory: string;
  withCatalog?: LocalWebCatalogRunner;
  fixture: ResolvedWebBoardOptions | null;
  periodic: PeriodicTasks;
  changed?(databasePath: string): void;
  onError(error: unknown): void;
  idleMs?: number;
}) {
  const { localHost, fixture } = options;
  let stopped = false, stopping: Promise<void> | undefined, sleeping: Promise<void> | undefined;
  type OpenProject = ReturnType<typeof localHost.projects>[number];
  const offerSleep = async (project: OpenProject) => {
    if (fixture || stopped || project.state !== "ready") return;
    const idleMs = options.idleMs ?? PROJECT_IDLE_MS;
    const rest = localHost.projectRest?.(project.storage_key);
    if (rest && (rest.state !== "open" || rest.usedAt === undefined || Date.now() - rest.usedAt < idleMs)) return;
    try { await localHost.sleepIfIdle(project, idleMs); }
    catch (error) { if (!stopped) options.onError(error); }
  };
  const sleepIdle = () => {
    if (sleeping) return sleeping;
    const run = (async () => {
      for (const project of localHost.projects()) {
        if (stopped) return;
        await offerSleep(project);
      }
    })().finally(() => { if (sleeping === run) sleeping = undefined; });
    sleeping = run;
    return run;
  };
  const cancel = options.periodic.every({
    id: "projects.schedules",
    title: { key: "workbench.periodic-tasks.project-schedules" },
    owner: "local-host",
    intervalMs: ROUND_MS,
    run() {
      if (stopped) return;
      return sleepIdle();
    },
  });
  return {
    activeCount: () => (sleeping ? 1 : 0),
    stop: () => stopping ??= (async () => {
      stopped = true;
      cancel();
      await sleeping?.catch(() => undefined);
    })(),
  };
}

// --- Storage resources (IM, browser, computer desk) ---

function homeShelf(localHost: MolisWorkLocalHost): () => ComputerShelf {
  return () => {
    const client = localHost.homeActionClient();
    let caller: ReturnType<typeof localWebActionContext> | undefined;
    const current = () => caller ??= localWebActionContext(localHost, undefined, LOCAL_OWNER_PERMISSIONS);
    return {
      admit: async input => await client.invoke(await current(), { capability_id: "shelf.items.admit", provider_id: PLATFORM_RECEIVE_STATION }, input) as { item: { item_id: string } },
      remove: async itemId => client.invoke(await current(), { capability_id: "shelf.items.delete", provider_id: PLATFORM_RECEIVE_STATION }, { item_id: itemId }),
    };
  };
}

/** Actual Web owners, registered as soon as each exists so partial initialization has the same shutdown path. */
export function createWebStorageResources(options: {
  onTeamRevoked?: () => void;
  cloudImLease?: PersonalAccountLease;
  teamReadOnly?: () => boolean;
  home: string;
  localHost: MolisWorkLocalHost;
  withCatalog: LocalWebCatalogRunner;
  fixture: ResolvedWebBoardOptions | null;
  periodic: PeriodicTasks;
  webViewCache: MolisWorkWebViewCache;
  server(): Server;
  resources: Array<readonly [string, () => unknown]>;
}) {
  const { home, localHost, withCatalog, fixture, periodic, webViewCache, resources } = options;
  const projectSchedulers = startWebProjectSchedulers({
    localHost, homeDirectory: home, withCatalog, fixture, periodic,
    changed: database => webViewCache.delete(database),
    onError: error => hostLog.warn("schedule", "project_schedulers_not_started", error),
  });
  resources.unshift(["project-schedules", () => projectSchedulers.stop()]);
  const endpoint = options.cloudImLease && cloudServiceEndpoint()?.endpoint;
  const teamId = readStorageSpace(home)?.teamId ?? undefined;
  const cloud = endpoint && options.cloudImLease
    ? new CloudImClient(home, endpoint, options.cloudImLease, teamId, options.teamReadOnly, options.onTeamRevoked)
    : undefined;
  const im = createLocalImServer(home, async id => {
    if (fixture && id === fixture.projectId) {
      return { id, title: fixture.project?.display_name ?? "Molis Work", reference: molisWorkHostProjectReference({ projectId: id, databasePath: fixture.databasePath }) };
    }
    return withCatalog({ homeDirectory: home }, catalog => {
      const project = projectOrNull(catalog, id);
      return project ? { id: project.project_id, title: project.display_name, reference: molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path }) } : null;
    });
  }, localHost, cloud, Boolean(teamId));
  resources.push(["discussion", () => im.close()]);
  const browserHost = lazyBrowserHost(home, options.server);
  resources.push(["browser", () => browserHost.current()?.close()]);
  const sites = new BrowserSiteDecisions(home), drivers = new Map<string, HostSurfaceDriver>();
  const computer = installComputerDesk(localHost, home, periodic, homeShelf(localHost));
  resources.push(["computer", () => computer.close()]);
  const projectExists = async (id: string) => Boolean(fixture && id === fixture.projectId)
    || await withCatalog({ homeDirectory: home }, catalog => projectOrNull(catalog, id) !== null);
  const unregister = registerBrowserSurfaces(localHost, {
    siteDecisions: () => sites.list(),
    driverFor: async projectId => {
      if (!sites.assistantEnabled || !locateBrowser() || !await projectExists(projectId)) return null;
      let driver = drivers.get(projectId);
      if (!driver) drivers.set(projectId, driver = createBrowserSurfaceDriver(browserHost().page(projectId), origin => sites.blocked(origin), () => sites.assistantEnabled));
      return driver;
    },
  });
  resources.push(["browser-surfaces", unregister]);
  return { im, browserHost, sites, computer, projectExists, activeScheduleCount: projectSchedulers.activeCount };
}

// --- Background assistant & leftover deletion sweeps ---

/** Assistant background activity belongs to the serving Host, never to an open page or the request that started it. */
export function attachWebAssistant(server: Server, home: string, assistant: () => AssistantService,
  agents: { readonly ready: Promise<void>; readonly started: Promise<void> }, lastLocale: () => WebLocale): void {
  const stopped = new AbortController();
  server.once("close", () => stopped.abort());
  void runWithMolisWorkHome(home, async () => {
    if (!assistant().notices.hasTimedWork()) await agents.started;
    let warned = false;
    while (!stopped.signal.aborted) {
      try { await agents.ready; if (!stopped.signal.aborted && await assistant().notices.attachSchedule(stopped.signal)) return; }
      catch (error) { if (!warned) hostLog.warn("assistant", "reminders_not_attached", error); warned = true; }
      await timers.setTimeout(15_000, undefined, { signal: stopped.signal, ref: false });
    }
  }).catch(error => { if (!stopped.signal.aborted) hostLog.warn("assistant", "background_failed", error); });
  const look = <T>(fn: () => Promise<T>) => runWithMolisWorkHome(home, () => withCallId(newCallId(), () => runBackgroundWork(lastLocale(), fn)));
  let pending = new Set<string>(), catchUp = false, scanning = false;
  const changed = async (project?: string) => {
    if (project === undefined) catchUp = true;
    else pending.add(project);
    if (scanning) return;
    scanning = true;
    try {
      while ((catchUp || pending.size) && !stopped.signal.aborted) {
        const projects = catchUp ? undefined : pending;
        pending = new Set();
        catchUp = false;
        try { await look(() => assistant().notices.scanNewMaterial(projects)); }
        catch (error) { if (!stopped.signal.aborted) hostLog.warn("assistant", "new_material_scan_failed", error); }
      }
    } finally { scanning = false; }
  };
  const off = onAttentionChangeOf(project => { if (project !== null) void changed(project); });
  server.once("close", off);
  void agents.started.then(() => changed()).catch(error => { if (!stopped.signal.aborted) hostLog.warn("assistant", "background_failed", error); });
  const stopReminders = onPartitionReminder(home, reminder => look(async () => { assistant().followUps.tellReminder(reminder); }));
  server.once("close", stopReminders);
}

/** Deletions other processes left pending wait for owners only a Host has: the Agent runtime's memory and the search index. */
export function finishLeftOverDeletions(server: http.Server, home: string, catalog: { warm(): Promise<unknown>; withCatalog: LocalWebCatalogRunner }, periodic: PeriodicTasks, intervalMs = 60_000): void {
  let closed = false, running = false, warned = "";
  const finish = async () => {
    if (closed || running) return;
    running = true;
    try { await runWithMolisWorkHome(home, () => catalog.withCatalog({ homeDirectory: home }, opened => opened.projectDeletion.finishAll())); }
    catch (error) {
      const kind = `${error instanceof Error ? error.name : typeof error}:${String((error as { code?: unknown } | null)?.code ?? "")}`;
      if (!closed && kind !== warned) { warned = kind; hostLog.warn("projects", "leftover_deletion_unfinished", error); }
    } finally { running = false; }
  };
  const cancel = periodic.every({ id: "projects.deletions", title: { key: "workbench.periodic-tasks.project-deletions" }, owner: "local-host", intervalMs, run: finish });
  server.once("close", () => { closed = true; cancel(); });
  void catalog.warm().then(finish, () => undefined);
}
