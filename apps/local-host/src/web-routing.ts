import type { VoiceHelperPort } from "@molis-ai/molis-work-service-voice";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { MolisWorkWebView, WebInstallationDiagnostics, WebProjectNavigation, WebSettingsProject } from "@molis-ai/molis-work-app-workbench";
import { ActionError, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { inLanguagePreview, type UpgradeHandler, type WebSessions } from "@molis-ai/molis-work-host-base";
import { expectingRefusal } from "@molis-ai/molis-work-kernel";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { MolisWorkPtyHost } from "@molis-ai/molis-work-service-runtime-host";
import { sqliteErrorName } from "@molis-ai/molis-work-storage";
import type { AccountHostOptions } from "./account-host.js";
import { projectOrNull } from "./catalog-lookup.js";
import { isOwnedInstaller, type RuntimeIntegrationService, type MolisWorkWebServiceManager } from "@molis-ai/molis-work-service-installer";
import type { PersonalAccountLease } from "./personal-auth.js";
import { isPersonalSpace } from "./personal-space.js";
import type { DirectorySelection } from "./plugin-directory-service.js";
import type { PluginRealtimeRooms } from "./plugin-stage-data-http.js";
import { BUILTIN_PLUGIN_IDS } from "./plugin-registry.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { MolisWorkProjectCatalog, MolisWorkProjectCatalogOptions, MolisWorkProjectRecord } from "./project-catalog.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import type { LocalWebComposition } from "./web-composition.js";
import { currentLocale } from "./web-locale.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

export type { MolisWorkWebView };

export interface WebServerOptions {
  onTeamRevoked?: () => void;
  cloudImLease?: PersonalAccountLease;
  /** What the account signed in to this surface goes by now. Absent when nobody is signed in. */
  accountName?: () => string | undefined;
  /** Current entitlement for a team replica, bound by the installation surface. */
  teamReadOnly?: () => boolean;
  /** Realtime rooms for this exact live tenant surface. */
  teamRealtime?: PluginRealtimeRooms;
  /** Installation-owned transport sessions, shared with the selected business core. */
  webSessions?: WebSessions;
  /** Trusted Host-only account configuration/credential ports. Never populated from an HTTP request. */
  account?: AccountHostOptions;
  /** Installation-owned presentation: keep business inert until its account page joins the refresh barrier. */
  accountRegistration?: boolean;
  /** The device's own space: opening it never forces the first run. */
  localWorkbench?: boolean;
  /** Trusted embedding/test port. Production uses the shared system directory chooser. */
  chooseDirectory?: DirectorySelection;
  /** Trusted embedding/test port: what records the person's dictation. Production starts the macOS voice helper. */
  voiceHelper?: VoiceHelperPort;
  /** In-process fixture input. The public Web command always starts from the Molis Work project catalog. */
  databasePath?: string;
  projectId?: string;
  /** Shared Web resource Home. Explicit value overrides MOLIS_WORK_HOME, then ~/.molis-work. */
  homeDirectory?: string;
  demo?: boolean;
  /** Read-only root for Evidence locators that name a project-relative file. */
  projectRoot?: string;
  /** Shared in-process Runtime integration service. Tests may inject a fixture. */
  runtimeIntegrationService?: RuntimeIntegrationService;
  /** Trusted installation owner of MCP registrations; account Home proofs still bind the actual target Home. */
  mcpCredentialHomeDirectory?: string;
  /** Shared service manager so Web previews and confirmations use one in-memory plan. */
  webServiceManager?: MolisWorkWebServiceManager;
  /** Bound by the installation composition; business Homes never infer the installation's location. */
  installationDiagnostics?: (projectCount: number) => WebInstallationDiagnostics;
  /** The installation fixes this core to its original account lease; standalone embeddings omit it. */
  assertAccountCurrent?: () => void;
  /** The installation recognizes a server-issued native WebView session, not a caller flag. */
  isNativeAccountRequest?: (request: IncomingMessage) => boolean;
  /** Test-only deterministic local Web control token. Production persists one per Molis Work home. */
  controlToken?: string;
  /** Shared Local Host fixture or embedding owner. Production Web owns one when omitted. */
  localHost?: MolisWorkLocalHost;
  /** How often (milliseconds, default one minute) the server finishes project deletions that other processes left pending. */
  deletionSweepMs?: number;
  /**
   * The listener that hands this Home's web core its requests. A core does not listen itself (`SpaceWebSurface`): what it says about its own
   * address (the discussion page's host check, the plugin terminal's page address, the studio preview) is this listener's. `close` is given
   * by a listener of the core's own (`singleHomeWebServer`): it runs once the core's streams have stopped and before anything else closes,
   * so the requests under way on it finish first, whoever closes first, the core or its Host.
   */
  listener?: { address(): ReturnType<import("node:http").Server["address"]>; close?(): Promise<void> };
}

/** What a Home's web core lends what it attaches: the upgrades it is handed, in the order attached, and the signal that it has closed. */
export interface WebCoreAttachments {
  onUpgrade(handler: UpgradeHandler): void;
  readonly closed: AbortSignal;
}

export interface ResolvedWebBoardOptions {
  databasePath: string;
  projectId: string;
  demo?: boolean;
  projectRoot?: string;
  project: WebProjectNavigation | null;
  projects: WebProjectNavigation[];
  routePrefix: string;
  homeDirectory?: string;
}

export type ResolvedWebRequest =
  | { kind: "catalog_index"; projects: WebProjectNavigation[]; projectCount: number }
  | { kind: "project_not_found"; gone?: true }
  | { kind: "page_not_found" }
  | { kind: "board"; pathname: string; options: ResolvedWebBoardOptions };

export interface WebRoute<Context> {
  readonly id: string;
  readonly handle: (context: Context) => boolean | Promise<boolean>;
}

/** Tries the entries in order; the first one that answers ends the request. */
export async function dispatchWebRoutes<Context>(routes: readonly WebRoute<Context>[], context: Context): Promise<boolean> {
  for (const route of routes) if (await route.handle(context)) return true;
  return false;
}

/** What every web request carries: the request itself and the one web server's long-lived parts. */
export interface WebRequestContext {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly url: URL;
  readonly serverOptions: WebServerOptions;
  readonly runtimeIntegrations: RuntimeIntegrationService;
  readonly webService: MolisWorkWebServiceManager;
  readonly controlToken: string;
  readonly webViewCache: MolisWorkWebViewCache;
  readonly ptyHost: MolisWorkPtyHost;
  readonly webUrl: string;
  readonly localHost: MolisWorkLocalHost;
  readonly composition: LocalWebComposition;
  readonly agentHost: AgentHost;
  readonly agentReady: () => Promise<void>;
}

export function projectNavigation(project: MolisWorkProjectRecord): WebProjectNavigation {
  return {
    project_id: project.project_id,
    display_name: isPersonalSpace(project) ? uiText.text("workbench.project-presentation.personal-space") : project.display_name,
    data_class: project.data_class,
    database_path: project.database_path,
    source: project.source,
  };
}

export function settingsProject(project: MolisWorkProjectRecord): WebSettingsProject {
  return {
    project_id: project.project_id,
    display_name: project.display_name,
    database_path: project.database_path,
    source: project.source,
    data_class: project.data_class,
    created_at: project.created_at,
  };
}

export function installationDiagnostics(homeDirectory: string | undefined, projectCount: number): WebInstallationDiagnostics {
  const home = resolveConfiguredHome(homeDirectory);
  const manifestPath = path.join(home, "config", "installation.json");
  let installationState: WebInstallationDiagnostics["installation_state"] = "missing";
  let version: string | null = null;
  let releaseDirectory: string | null = null;
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { installer?: unknown; version?: unknown; release_path?: unknown };
      if (isOwnedInstaller(manifest.installer) && typeof manifest.version === "string" && typeof manifest.release_path === "string") {
        version = manifest.version;
        releaseDirectory = path.resolve(home, manifest.release_path);
        installationState = "ready";
      } else {
        installationState = "invalid";
      }
    } catch {
      installationState = "invalid";
    }
  }
  return {
    home_directory: home,
    installation_state: installationState,
    version,
    release_directory: releaseDirectory,
    project_count: projectCount,
    launchers: ([["CLI", "molis-work"], ["MCP", "molis-work-mcp"], ["Web", "molis-work-web"]] as const).map(([name, file]) => {
      const launcherPath = path.join(home, "bin", file);
      return { name, path: launcherPath, state: fs.existsSync(launcherPath) ? "ready" : "missing" };
    }),
  };
}

export interface WebViewOptions {
  databasePath: string;
  projectId: string;
  demo?: boolean;
  projectRoot?: string;
  project?: WebProjectNavigation | null;
  projects?: WebProjectNavigation[];
  routePrefix?: string;
  homeDirectory?: string;
}

interface MolisWorkWebViewCacheEntry {
  optionsFingerprint: string;
  view: MolisWorkWebView;
}

export type MolisWorkWebViewCache = Map<string, MolisWorkWebViewCacheEntry>;
type PluginProjection = Pick<MolisWorkWebView, "stage_data">;

/** "Not enabled" or no registered action is expected when probing optional plugin areas, so keep the call log quiet. */
export const lookingForArea = <T>(run: () => Promise<T>): Promise<T> => expectingRefusal(["actions.plugin_disabled", "actions.missing"], run);

/** Optional areas disappear when their owner refuses access; unexpected failures must remain visible. */
export async function optionalPluginQuery<I, O>(actions: BoundActionClient, definition: ActionDefinition<I, O>, input: I): Promise<O | undefined> {
  try { return await lookingForArea(() => actions.invoke(definition, input)); }
  catch (error) {
    if (error instanceof ActionError && ["actions.forbidden", "actions.plugin_disabled", "actions.missing"].includes(error.code)) return undefined;
    throw error;
  }
}

export function buildMolisWorkWebView(options: WebViewOptions, projection: PluginProjection = {}): MolisWorkWebView {
  return {
    project: options.project ?? null,
    projects: options.projects ?? [],
    route_prefix: options.routePrefix ?? "",
    demo: Boolean(options.demo),
    ...(options.project ? {} : { shown_plugins: [...BUILTIN_PLUGIN_IDS] }),
    ...projection,
  };
}

/** Platform page shell view; plugin-owned data is read per request only for enabled plugins via `stage_data` (PEQ-01, PEQ-03). */
export function cachedMolisWorkWebView(cache: MolisWorkWebViewCache, options: WebViewOptions): MolisWorkWebView {
  const optionsFingerprint = JSON.stringify({
    project_id: options.projectId, locale: currentLocale(), demo: Boolean(options.demo),
    project_root: options.projectRoot ?? "", project: options.project ?? null, projects: options.projects ?? [],
    route_prefix: options.routePrefix ?? "", home_directory: options.homeDirectory ?? "",
  });
  const cached = cache.get(options.databasePath);
  const base = cached?.optionsFingerprint === optionsFingerprint ? cached.view : buildMolisWorkWebView(options);
  if (!inLanguagePreview()) cache.set(options.databasePath, { optionsFingerprint, view: base });
  return base;
}

/** One connection per Web owner and fixed Home; business reads remain live SQL. */
export function createWebCatalogAccess(requestedHome: string, open: (options: MolisWorkProjectCatalogOptions) => Promise<MolisWorkProjectCatalog>) {
  const homeDirectory = resolveConfiguredHome(requestedHome);
  let opening: Promise<MolisWorkProjectCatalog> | undefined;
  let current: MolisWorkProjectCatalog | undefined;
  let ready = false, closing = false, active = 0, projectCount = 0;
  let projectCountStamp: string | null = null;
  const idle = new Set<() => void>();
  let retry: ReturnType<typeof setTimeout> | undefined;
  const refreshProjectCount = (catalog: MolisWorkProjectCatalog): void => {
    const before = catalog.catalogDataStamp();
    projectCount = catalog.listProjects().length;
    projectCountStamp = before !== null && catalog.catalogDataStamp() === before ? before : null;
  };
  const prepare = () => opening ??= open({ homeDirectory }).then(catalog => {
    try { refreshProjectCount(catalog); current = catalog; ready = true; }
    catch (error) { catalog.close(); throw error; }
    return catalog;
  }).catch(error => {
    opening = undefined;
    if (!closing && !retry && sqliteErrorName(error) === "SQLITE_BUSY") {
      retry = setTimeout(() => {
        retry = undefined;
        if (!closing) void withCatalog({ homeDirectory }, () => undefined).catch(() => undefined);
      }, 100);
      retry.unref();
    }
    throw error;
  });
  const withCatalog: LocalWebCatalogRunner = async (options, operation) => {
    if (resolveConfiguredHome(options.homeDirectory ?? homeDirectory) !== homeDirectory) throw new Error("Web catalog belongs to another Home");
    if (closing) throw new Error("Web catalog is closing");
    active++;
    try {
      const catalog = await prepare();
      catalog.assertCurrentSchema();
      try { return await operation(catalog); }
      finally {
        const after = catalog.catalogDataStamp();
        if (!ready || after === null || after !== projectCountStamp) {
          try { refreshProjectCount(catalog); }
          catch { projectCountStamp = null; ready = false; }
        }
      }
    } finally {
      if (--active === 0) { for (const resolve of idle) resolve(); idle.clear(); }
    }
  };
  let shutdown: Promise<void> | undefined;
  return {
    withCatalog,
    read<T>(operation: (catalog: MolisWorkProjectCatalog) => T): T {
      if (closing || !ready || !current) throw new Error("Web catalog is not ready");
      current.assertCurrentSchema();
      const result = operation(current);
      if (result instanceof Promise) throw new TypeError("Synchronous catalog reads must not return a Promise");
      return result;
    },
    get ready() { return ready; },
    get projectCount() { return projectCount; },
    warm: () => withCatalog({ homeDirectory }, () => undefined),
    close() {
      closing = true;
      clearTimeout(retry); retry = undefined;
      return shutdown ??= (async () => {
        if (active) await new Promise<void>(resolve => idle.add(resolve));
        const catalog = await opening?.catch(() => undefined);
        catalog?.close();
        current = undefined;
        projectCountStamp = null;
        ready = false;
      })().catch(error => { shutdown = undefined; throw error; });
    },
  };
}

export function fixtureWebBoardOptions(options: WebServerOptions): ResolvedWebBoardOptions | null {
  if (!options.databasePath) return null;
  return {
    databasePath: options.databasePath, projectId: options.projectId ?? "default", demo: options.demo,
    projectRoot: options.projectRoot, project: null, projects: [], routePrefix: "", homeDirectory: options.homeDirectory,
  };
}

/** The Home's own pages and APIs, outside any project: they are served by the catalog index. */
export function isCatalogIndexPath(pathname: string): boolean {
  return (
    pathname === "/"
    || pathname === "/onboarding"
    || pathname === "/health"
    || pathname === "/api"
    || pathname.startsWith("/api/")
    || pathname === "/__ui/catalog"
    || pathname === "/__ui/catalog/bar"
    || pathname === "/__ui/catalog/conditions"
    || pathname === "/__ui/catalog/assistant"
    || pathname === "/__ui/catalog/work-line"
    || pathname === "/settings"
    || pathname.startsWith("/settings/")
    || pathname.startsWith("/desktop/")
  );
}

/** Resolving a Web request is deliberately read-only. Opening a project in the browser must not create or rebind a Runtime Session. */
export async function resolveWebRequest(
  serverOptions: WebServerOptions,
  pathname: string,
  withMolisWorkProjectCatalog: LocalWebCatalogRunner,
): Promise<ResolvedWebRequest> {
  const fixture = fixtureWebBoardOptions(serverOptions);
  if (fixture) return { kind: "board", pathname, options: fixture };

  return withMolisWorkProjectCatalog({ homeDirectory: serverOptions.homeDirectory }, catalog => {
    const records = catalog.listPartitions();
    const projects = records.map(projectNavigation);
    if (isCatalogIndexPath(pathname)) {
      return { kind: "catalog_index", projects, projectCount: catalog.listProjects().length };
    }
    const match = pathname.match(/^\/projects\/([^/]+)(\/.*)?$/);
    if (!match) return { kind: "page_not_found" };

    let projectId: string;
    try { projectId = decodeURIComponent(match[1]); }
    catch { return { kind: "project_not_found" }; }
    const project = projectOrNull(catalog, projectId);
    if (!project) return { kind: "project_not_found", gone: true };
    return {
      kind: "board",
      pathname: match[2] || "/",
      options: {
        databasePath: project.database_path, projectId: project.project_id, projectRoot: serverOptions.projectRoot,
        project: projectNavigation(project), projects, routePrefix: `/projects/${encodeURIComponent(project.project_id)}`,
        demo: false, homeDirectory: serverOptions.homeDirectory,
      },
    };
  });
}
