import type { Server } from "node:http";
import timers from "node:timers/promises";
import type { WorkbenchRenderer, WorkbenchRendererPorts } from "@molis-ai/molis-work-app-workbench";
import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";
import type { HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { hostLog, runBackgroundWork, outsideCaller } from "@molis-ai/molis-work-host-base";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { createBrowserSurfaceDriver, createPersonPageLook, homeBrowser, lazyBrowserHost, locateBrowser, type BrowserPage } from "@molis-ai/molis-work-service-browser";
import { readStorageSpace, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { createLocalArtifactHttp } from "./artifact-library-http.js";
import type { AssistantService } from "@molis-ai/molis-work-service-assistant";
import { onAttentionChangeOf } from "@molis-ai/molis-work-service-attention";
import { BrowserSiteDecisions, registerBrowserSurfaces } from "./browser/browser-http.js";
import { projectOrNull } from "./catalog-lookup.js";
import { CloudImClient, cloudServiceEndpoint } from "./cloud-im-client.js";
import { installComputerDesk, type ComputerShelf } from "./computer/computer-http.js";
import { installVoiceInput } from "./voice/voice-http.js";
import type { VoiceHelperPort } from "@molis-ai/molis-work-service-voice";
import { failInterruptedCliAuthorizations, registerConnectorDevicePolling } from "@molis-ai/molis-work-service-connectors";
import { registerOnboardingStagingCleanup } from "./context-onboarding-service.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { discussionProvider } from "./discussion-actions.js";
import { createLocalImServer } from "./im-server.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "./local-web-actions.js";
import { onPartitionReminder } from "./partition-plugin-scope.js";
import { bringBackWhenDue } from "./notifications/http.js";
import { tellReminder, withPersonNotices } from "./notifications/person-notices.js";
import { createPeriodicTasks, type PeriodicTasks } from "./periodic-tasks.js";
import { projectDeletedRegistrar } from "./project-deleted-hooks.js";
import type { PersonalAccountLease } from "./personal-auth.js";
import type { MolisWorkProjectCatalog, MolisWorkProjectCatalogOptions } from "./project-catalog.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { partitionHeldUntil } from "./partition-platform-services.js";
import type { HostPersonEntry, HostProjects } from "./project-host-ports.js";
import { keepProjectLines } from "./project-lines.js";
import { createLocalWebAssets } from "./web-assets.js";
import { LOCAL_PAGE_CSP } from "./web-http.js";
import type { WebLocale } from "./web-locale.js";
import { createLocalOnboardingHttp, createLocalProjectPagesHttp } from "./web-project-pages.js";
import { hearForPlugins } from "./plugin-service-watches.js";
import { createLocalProjectSettingsHttp, projectDeletionLabels, type LocalWebCatalogRunner } from "./web-project-settings.js";
import { installationDiagnostics, type MolisWorkWebViewCache, type ResolvedWebBoardOptions, type WebServerOptions } from "./web-routing.js";
import { createLocalHostWorkbenchRenderer } from "./workbench-renderer.js";

/** How often the sessions of followed projects are looked at. With nothing followed a round ends at once. */
const SESSIONS_FOLLOW_EVERY_MS = 60_000;

export interface LocalWebPlatform {
  withCatalog: LocalWebCatalogRunner;
  openCatalog?(options: MolisWorkProjectCatalogOptions): Promise<MolisWorkProjectCatalog>;
  desktopRenderer: WorkbenchRendererPorts["desktop"];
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
    pageCsp: PAGE_CSP,
  });
  const periodicTasks = createPeriodicTasks();
  failInterruptedCliAuthorizations(home);
  registerConnectorDevicePolling(home, periodicTasks);
  registerOnboardingStagingCleanup(home, periodicTasks);
  return {
    PAGE_CSP, accountRegistration, appearance, withCatalog, workbenchRenderer, desktopRenderer: platform.desktopRenderer, installationDiagnostics: diagnostics,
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
  localHost: HostProjects;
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

function homeShelf(localHost: HostPersonEntry): () => ComputerShelf {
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
  accountName?: () => string | undefined;
  teamReadOnly?: () => boolean;
  home: string;
  localHost: MolisWorkLocalHost;
  withCatalog: LocalWebCatalogRunner;
  fixture: ResolvedWebBoardOptions | null;
  periodic: PeriodicTasks;
  webViewCache: MolisWorkWebViewCache;
  listening(): ReturnType<Server["address"]>;
  /** `computerRoundStop`. */
  endComputerRound(sessionId: string): Promise<void>;
  readonly voiceHelper?: VoiceHelperPort;
  resources: Array<readonly [string, () => unknown]>;
}) {
  const { home, localHost, withCatalog, fixture, periodic, webViewCache, resources } = options;
  const projectSchedulers = startWebProjectSchedulers({
    localHost, homeDirectory: home, withCatalog, fixture, periodic,
    changed: database => webViewCache.delete(database),
    onError: error => hostLog.warn("schedule", "project_schedulers_not_started", error),
  });
  resources.unshift(["project-schedules", () => projectSchedulers.stop()]);
  if (!fixture) keepProjectLines(localHost, home, periodic);
  if (!fixture) periodic.every({ id: "sessions.follow", title: { key: "workbench.periodic-tasks.sessions-follow" }, owner: "sessions", intervalMs: SESSIONS_FOLLOW_EVERY_MS,
    run: signal => localHost.sessions?.service.follows.check(signal, project => partitionHeldUntil(home, project) !== null) });
  const endpoint = options.cloudImLease && cloudServiceEndpoint()?.endpoint;
  const space = readStorageSpace(home), teamId = space?.teamId ?? undefined;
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
  }, localHost, cloud, Boolean(teamId), options.accountName && { name: options.accountName, own: space?.kind === "personal" });
  const removeDiscussion = localHost.actionRegistry().registerProvider(discussionProvider(im));
  resources.push(["discussion", () => { removeDiscussion(); im.close(); }]);
  const browserHost = lazyBrowserHost(home, options.listening, () => homeBrowser(home));
  resources.push(["browser", () => browserHost.current()?.close()]);
  const sites = new BrowserSiteDecisions(home), drivers = new WeakMap<BrowserPage, HostSurfaceDriver>();
  const unregisterBrowserDeletion = projectDeletedRegistrar(home).register({
    id: "browser", label: null, alive: () => localHost.lifecycle() === "running",
    clear: projectId => browserHost.current()?.closeProject(projectId, page => drivers.get(page)?.close()),
  });
  resources.push(["browser-deletion", unregisterBrowserDeletion]);
  const computer = installComputerDesk(localHost, home, periodic, homeShelf(localHost), options.endComputerRound);
  resources.push(["computer", () => computer.close()]);
  const voice = installVoiceInput(localHost, home, options.voiceHelper);
  resources.push(["voice", () => voice.close()]);
  const projectExists = async (id: string) => Boolean(fixture && id === fixture.projectId)
    || await withCatalog({ homeDirectory: home }, catalog => projectOrNull(catalog, id) !== null);
  const unregister = registerBrowserSurfaces(localHost, {
    driverFor: async (projectId, conversation) => {
      if (!sites.enabled || !locateBrowser() || !await projectExists(projectId)) return null;
      const page = browserHost().page(projectId, conversation);
      let driver = drivers.get(page);
      if (!driver) drivers.set(page, driver = createBrowserSurfaceDriver(page, origin => sites.blocked(origin), () => sites.enabled));
      return driver;
    },
    off: () => !sites.enabled,
    handBack(projectId, conversation) { browserHost.current()?.existingPage(projectId, conversation)?.handBack(); },
    personPage(projectId) {
      const page = sites.enabled ? browserHost.current()?.existingPage(projectId) : undefined;
      if (!page?.opened) return null;
      let look = drivers.get(page);
      if (!look) drivers.set(page, look = createPersonPageLook(page, origin => sites.blocked(origin), () => sites.enabled));
      return look;
    },
    async conversationOver(projectId, conversation) {
      const page = browserHost.current()?.existingPage(projectId, conversation);
      if (!page) return;
      await drivers.get(page)?.close();
      await browserHost.current()?.closePage(projectId, conversation);
    },
  });
  resources.push(["browser-surfaces", unregister]);
  return { im, browserHost, sites, computer, voice, projectExists, activeScheduleCount: projectSchedulers.activeCount };
}

// --- Background assistant & leftover deletion sweeps ---

/** What plugins wait for in outside services (S-97): none is asked while no plugin waits. */
export function attachServiceWatches(home: string, permissions: Parameters<typeof hearForPlugins>[1], lastLocale: () => WebLocale, periodic: PeriodicTasks): void {
  periodic.every({ id: "plugins.service-watches", title: { key: "workbench.periodic-tasks.plugins-service-watches" }, owner: "plugins", intervalMs: 120_000,
    run: async signal => { await outsideCaller(() => runWithMolisWorkHome(home, () => withCallId(newCallId(), () => runBackgroundWork(lastLocale(), () => hearForPlugins(home, permissions, signal))))); } });
}

/** Assistant background activity belongs to the serving Host, never to an open page or the request that started it. */
export function attachWebAssistant(closed: AbortSignal, home: string, assistant: () => AssistantService,
  agents: { readonly ready: Promise<void>; readonly started: Promise<void> }, lastLocale: () => WebLocale, periodic: PeriodicTasks): void {
  void runWithMolisWorkHome(home, async () => {
    if (!assistant().notices.hasTimedWork()) await agents.started;
    let warned = false;
    while (!closed.aborted) {
      try { await agents.ready; if (!closed.aborted && await assistant().notices.attachSchedule(closed)) return; }
      catch (error) { if (!warned) hostLog.warn("assistant", "reminders_not_attached", error); warned = true; }
      await timers.setTimeout(15_000, undefined, { signal: closed, ref: false });
    }
  }).catch(error => { if (!closed.aborted) hostLog.warn("assistant", "background_failed", error); });
  const look = <T>(fn: () => Promise<T>) => outsideCaller(() =>
    runWithMolisWorkHome(home, () => withCallId(newCallId(), () => runBackgroundWork(lastLocale(), fn))));
  // What a conversation waits for and nobody reports: a file, the thing of a plugin that does not say what changes.
  periodic.every({ id: "assistant.waited-things", title: { key: "workbench.periodic-tasks.assistant-waited-things" }, owner: "assistant", intervalMs: 60_000,
    run: async signal => { await agents.ready; await look(() => assistant().changeWaits.lookAfter({ signal })); } });
  // What it waits for in an outside service (S-97): none is asked while nobody waits.
  periodic.every({ id: "assistant.waited-messages", title: { key: "workbench.periodic-tasks.assistant-waited-messages" }, owner: "assistant", intervalMs: 120_000,
    run: async signal => { await agents.ready; await look(() => assistant().changeWaits.hearServices({ signal })); } });
  let pending = new Set<string>(), catchUp = false, scanning = false;
  const changed = async (project?: string) => {
    if (project === undefined) catchUp = true;
    else pending.add(project);
    if (scanning) return;
    scanning = true;
    try {
      while ((catchUp || pending.size) && !closed.aborted) {
        const projects = catchUp ? undefined : pending;
        pending = new Set();
        catchUp = false;
        try { await look(() => assistant().notices.scanNewMaterial(projects)); }
        catch (error) { if (!closed.aborted) hostLog.warn("assistant", "new_material_scan_failed", error); }
      }
    } finally { scanning = false; }
  };
  const off = onAttentionChangeOf(project => { if (project !== null) void changed(project); });
  closed.addEventListener("abort", off, { once: true });
  void agents.started.then(() => changed()).catch(error => { if (!closed.aborted) hostLog.warn("assistant", "background_failed", error); });
  const stopReminders = onPartitionReminder(home, reminder => look(async () => { withPersonNotices(home, true, notices => tellReminder(notices, reminder)); }));
  closed.addEventListener("abort", stopReminders, { once: true });
  closed.addEventListener("abort", bringBackWhenDue(home), { once: true });
  try { withPersonNotices(home, false, notices => notices.all.prune()); }
  catch (error) { hostLog.warn("notifications", "old_not_pruned", error); }
}

/** Deletions other processes left pending wait for owners only a Host has: the Agent runtime's memory and the search index. */
export function finishLeftOverDeletions(closed: AbortSignal, home: string, catalog: { warm(): Promise<unknown>; withCatalog: LocalWebCatalogRunner }, periodic: PeriodicTasks, intervalMs = 60_000): void {
  let running = false, warned = "";
  const finish = async () => {
    if (closed.aborted || running) return;
    running = true;
    try { await runWithMolisWorkHome(home, () => catalog.withCatalog({ homeDirectory: home }, opened => opened.projectDeletion.finishAll())); }
    catch (error) {
      const kind = `${error instanceof Error ? error.name : typeof error}:${String((error as { code?: unknown } | null)?.code ?? "")}`;
      if (!closed.aborted && kind !== warned) { warned = kind; hostLog.warn("projects", "leftover_deletion_unfinished", error); }
    } finally { running = false; }
  };
  const cancel = periodic.every({ id: "projects.deletions", title: { key: "workbench.periodic-tasks.project-deletions" }, owner: "local-host", intervalMs, run: finish });
  closed.addEventListener("abort", cancel, { once: true });
  void catalog.warm().then(finish, () => undefined);
}
