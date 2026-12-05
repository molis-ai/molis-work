import { assembledPerPartition } from "./partition-plugin-assembly.js";
import { perPartitionPlugins } from "./partition-plugin-host.js";
import { inLanguagePreview, languagePreviewUnavailable } from "./web-locale.js";
import { ActionError, type ActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { type PluginDefinition, type PluginInstanceRecord, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiSlotDescriptor } from "@molis-ai/molis-work-contracts/platform/ui";
import { PluginViewRevisions } from "./plugin-view-revisions.js";
import { installedArtifacts, supervisedArtifacts } from "./artifact-type-registry.js";
import { declarationOwnersFor } from "./declaration-owners.js";
import { PluginRouteRouter, PluginRuntime, PluginSupervisor, SqlitePluginConsentLedger, SqlitePluginRuntimeReleaseArtifactRepository, type PluginServicePermits } from "@molis-ai/molis-work-plugin-runtime";
import { HomePluginExecutor } from "./home-plugin-executor.js";
import { registeredNativePlugin } from "./native-plugin-release-artifact.js";
import { pluginEntryIdentity } from "./plugin-entry-identity.js";
import { assertDatabaseEntries } from "./plugin-database-entries.js";
import { assertProjectCleanupEntries, registerPluginProjectCleanup, type PluginProjectCleanup } from "./plugin-project-cleanup.js";
import { bundledDirectoryFor, fixtureAdmission, pluginHomeFor, projectFixtureEntries } from "./home-side.js";
import { assertOwnerFilesEntries } from "./plugin-owner-files-entries.js";
import { openHomePluginStore } from "./home-plugin-store.js";
import { openPluginInstallationDirectory } from "./plugin-installation-directory.js";
import { HOST_CODE_OWNERS } from "./host-code-owners.js";
import { releasePackagesFor } from "./host-plugin-ids.js";
import { localPublisherKeyId } from "./installed-plugin-publisher.js";
import type { PluginPlatform } from "./plugin-platform.js";
import { closeHomePlugins } from "./plugin-platform-close.js";
import { assertSurfacePresentation, createHomeInstallationScope, type SurfaceInstallCatalog, type SurfaceInstallRegistry } from "./surface-installation.js";
import { pluginStartNotices } from "./partition-observation.js";

export interface HomePluginEntry {
  readonly scope: "home";
  /** The key its page and a project's plugin list use: a shipped plugin's project key. Without one it is its plugin id. */
  readonly key?: string;
  readonly manifest: PluginManifest;
  readonly create: () => PluginDefinition;
  readonly project_data?: PluginProjectCleanup;
  readonly package_name: string;
  readonly factory_export: string;
}
export type HomePluginPlatform = Pick<PluginPlatform, "runtime" | "supervisor" | "router" | "upgrade" | "viewRevision" | "waitForView" | "invalidateView">;

/** Owned by the already unique local Host. Concurrent discovery and HTTP share this one startup promise. */
export class HomePluginHost {
  private readonly views = new PluginViewRevisions(id => !this.closed && this.platform?.supervisor.state(id)?.status === "running");
  private opening?: Promise<HomePluginPlatform>;
  private platform?: HomePluginPlatform;
  private executor?: HomePluginExecutor;
  private db?: ReturnType<typeof openHomePluginStore>["db"];
  private closed = false;
  private closing?: Promise<void>;
  private retryable = false;
  private startFailure?: unknown;
  private releaseProjectOwners?: () => void;
  private installationDirectory?: ReturnType<typeof openPluginInstallationDirectory>;
  private unwatchArtifacts?: () => void;
  readonly installationScope = createHomeInstallationScope({ ready: () => this.ready(),
    current: () => !!this.platform && !this.closed && !this.options.ownerClosing?.(), catalog: () => homeInstallCatalog(this.closed ? undefined : this.db, this.options) });
  /** Stage projection may observe the live platform without awaiting or starting the Home. */
  readonly surfacePlatform = (): HomePluginPlatform | undefined => this.closed ? undefined : this.platform;
  /** The Home this host runs in, for the stage that says why a plugin stopped (U3 §2.4). */
  readonly homeDirectory: string;
  constructor(private readonly options: { home: string; actorId: string; registry: SurfaceInstallRegistry; client: ActionClient;
    entries: readonly HomePluginEntry[];
    ownerClosing?(): boolean;
    /** The Host's permission service for the platform services a Home plugin uses (batch 113 P3, `servicePermission` in the Home's space); required, so a Home host never answers from the installation's grants. */
    servicePermits: PluginServicePermits;
    /**
     * The Home's enable step (口径（二十四）): called with each Home plugin this Home turns on for the first time (no installation record yet),
     * before it starts, so what its Manifest declares that runs a command or sends out is recorded once in the Host's permission service
     * (`recordHomeEnabledConsent`). Every Home plugin alike, by its own Manifest.
     */
    recordEnabledConsent?(manifests: readonly PluginManifest[]): Promise<void>;
    /** The open projects' 成果库, for what a Home instance consumes (`homePluginArtifactsFor`). */
    projectArtifacts?: import("./plugin-home-artifacts.js").HomeProjectArtifactStores }) {
    this.homeDirectory = options.home;
  }

  /** With start disabled, read the current platform without starting or waiting for the Home plugin owner. */
  ready({ start = true } = {}): Promise<HomePluginPlatform> {
    if (this.closed) return Promise.reject(new ActionError("actions.plugin_unavailable", "Home 插件宿主已关闭"));
    if (!start) return this.platform ? Promise.resolve(this.platform) : Promise.reject(languagePreviewUnavailable());
    if (inLanguagePreview() && !this.opening) return Promise.reject(languagePreviewUnavailable());
    return this.opening ??= this.start();
  }
  retry(): Promise<HomePluginPlatform> {
    if (this.closed || !this.retryable) return this.ready();
    return this.opening = this.start();
  }
  /**
   * The plugins registered in the Home, as its pages and routes find them (#679, S-31): the start list's entries, the platform's own
   * surfaces (plugin studio, shelf; `HostSurfaceRegistration.runtime`). Every other plugin runs in a partition (batch 109-3).
   */
  registered(): readonly { readonly key: string; readonly manifest: PluginManifest }[] {
    return this.options.entries.map(entry => ({ key: entry.key ?? entry.manifest.plugin_uuid, manifest: entry.manifest }));
  }
  /** `started` reads what a started owner runs and none before it started or after it failed: for a read that must neither start nor wait for it. */
  installations(includeSurfaceSlots = false, started = false): Array<PluginInstanceRecord & { surface_slots?: readonly UiSlotDescriptor[] }> {
    const platform = this.platform;
    if (!platform) {
      if (started) return [];
      if (this.startFailure !== undefined) throw this.startFailure;
      throw new ActionError("actions.plugin_unavailable", this.closed ? "Home 插件宿主已关闭" : "Home 插件正在启动，请稍候", { kind: "unavailable" });
    }
    // A plugin with a library in each partition is installed in this table too, but runs in each partition, not here (batch 107).
    const partitioned = perPartitionPlugins(this.options.home), records = platform.runtime.list().filter(record => !partitioned.has(record.plugin_id));
    return includeSurfaceSlots ? withSurfaceSlots(platform, records) : records;
  }
  manifest(pluginId: string): PluginManifest | undefined {
    return this.platform?.supervisor.manifest(pluginId)
      ?? this.options.entries.find(entry => entry.manifest.plugin_uuid === pluginId)?.manifest;
  }
  /** Direct lookup by `install_id` without enumerating or decoding the entire Home install table. */
  installationById(installId: string): PluginInstanceRecord | null {
    const platform = this.platform;
    if (!platform) return null;
    try {
      const record = platform.runtime.get(installId);
      if (record.state === "uninstalled" || perPartitionPlugins(this.options.home).has(record.plugin_id)) return null;
      return record;
    } catch {
      return null;
    }
  }
  /** An installation by its plugin id or its installation id. */
  installation(id: string): PluginInstanceRecord | null {
    return this.installations().find(record => (record.plugin_id === id || record.install_id === id) && record.state !== "uninstalled") ?? null;
  }

  invalidateView(id: string): void {
    const record = this.installation(id);
    if (record) this.platform?.invalidateView(record.plugin_id);
  }
  /** A project closed: the Home instances' jobs kept in it stop (PG-038). Their bounded executions keep their call's authority and go on. */
  async stopProjectJobs(projectId: string): Promise<void> {
    await this.executor?.stopProjectJobs(projectId);
  }
  /** Whether a Home instance has work running in the project (`HomePluginExecutor.hasProjectWork`). */
  hasProjectWork(projectId: string): boolean {
    return !!this.executor?.hasProjectWork(projectId);
  }
  /** Synchronous count of active background executions and command-kept jobs across Home plugin instances. */
  activeWorkCount(): number {
    return this.executor?.activeWorkCount() ?? 0;
  }
  close(): Promise<void> {
    this.closed = true; this.views.close();
    return this.closing ??= (async () => {
      try { await this.opening; } catch { /* Startup failure was reported to its callers and released by open(). */ }
      await this.installationScope.settled();
      await this.release();
    })().catch(error => { this.closing = undefined; throw error; });
  }
  private async release(): Promise<void> {
    const failures: unknown[] = [];
    try {
      const platform = this.platform;
      // closeHomePlugins says what is stopped, and what is only revoked; a record it cannot read is one of the failures thrown below.
      if (platform) await closeHomePlugins(platform, failures);
    } finally {
      this.releaseProjectOwners?.(); this.releaseProjectOwners = undefined;
      this.installationDirectory?.dispose(); this.installationDirectory = undefined;
      this.unwatchArtifacts?.(); this.unwatchArtifacts = undefined;
      this.db?.close();
      this.db = undefined; this.platform = undefined; this.executor = undefined;
    }
    if (failures.length) throw new AggregateError(failures, "Home 插件关闭失败");
  }
  private async start(): Promise<HomePluginPlatform> {
    this.retryable = false; this.startFailure = undefined;
    try {
      return await startHomePlatformRuntime({
        options: this.options, views: this.views, installationScope: this.installationScope,
        active: () => !this.closed, closed: () => this.closed || this.options.ownerClosing?.() === true,
        setLive: live => {
          this.db = live.db; this.executor = live.executor; this.platform = live.platform;
          this.releaseProjectOwners = live.releaseProjectOwners; this.installationDirectory = live.installationDirectory;
          this.unwatchArtifacts = live.unwatchArtifacts;
        },
      });
    } catch (error) {
      this.startFailure = error;
      // A failed cleanup must not allow a second instance beside unreleased resources.
      try { await this.release(); }
      catch (cleanup) { throw new AggregateError([error, cleanup], "Home 插件启动与清理失败"); }
      this.retryable = true;
      throw error;
    }
  }
}

async function startHomePlatformRuntime(input: {
  options: ConstructorParameters<typeof HomePluginHost>[0];
  views: PluginViewRevisions;
  installationScope: ReturnType<typeof createHomeInstallationScope>;
  active(): boolean;
  closed(): boolean;
  setLive(live: {
    db: ReturnType<typeof openHomePluginStore>["db"];
    executor: HomePluginExecutor;
    platform: HomePluginPlatform;
    releaseProjectOwners: () => void;
    installationDirectory: ReturnType<typeof openPluginInstallationDirectory>;
    unwatchArtifacts: () => void;
  }): void;
}): Promise<HomePluginPlatform> {
  const { options, views, installationScope } = input;
  const identity = pluginEntryIdentity();
  const shipped = options.entries.map(entry => {
    const binding = { project_data: entry.project_data };
    const loaded: ReturnType<typeof registeredNativePlugin> = registeredNativePlugin(entry, definition => identity.remember([{ ...binding, definition, localePacks: loaded.localePacks }]));
    return { ...loaded, ...binding };
  });
  // A plugin with a library in each partition is the per-partition assembly's, never this Home Runtime's (V1: the two never run the same plugin).
  const entries = shipped.filter(entry => !assembledPerPartition(entry.definition.manifest));
  const ids = new Set<string>();
  for (const entry of entries) {
    if (ids.has(entry.definition.manifest.plugin_uuid)) throw new Error("Home 插件标识重复");
    ids.add(entry.definition.manifest.plugin_uuid);
  }
  const home = pluginHomeFor(options.home);
  assertOwnerFilesEntries(entries, projectFixtureEntries(options.home), home);
  assertDatabaseEntries(entries, home);
  assertProjectCleanupEntries(entries);
  identity.remember(entries);
  const { db, storage } = openHomePluginStore(options.home);
  const repository = pluginInstallRecords(db);
  let livePlatform: HomePluginPlatform | undefined;
  let installationDirectory: ReturnType<typeof openPluginInstallationDirectory> | undefined;
  const executor = new HomePluginExecutor({ ...options, storedServiceAllows: home.storedServiceAllows, storage, active: input.active, record: id => repository.get(id),
    invalidateView: pluginId => livePlatform?.invalidateView(pluginId), wakeView: id => views.wake(id), installations: () => installationDirectory?.client, database: identity.databaseFor,
    ownerFiles: identity.ownerFilesFor,
    localePacks: identity.localePacks });
  const ledger = new SqlitePluginConsentLedger(db);
  const runtime: PluginRuntime = new PluginRuntime(repository, executor, { consents: ledger, scope: "home", owners: HOST_CODE_OWNERS, notice: pluginStartNotices(options.home, null), releaseIds: releasePackagesFor(bundledDirectoryFor(options.home), () => localPublisherKeyId(options.home)), inProcess: fixtureAdmission([], undefined), declarationOwners: declarationOwnersFor(options.home, { db, scope: { kind: "home" } }, (pluginId: string): PluginManifest | undefined => supervisor.manifest(pluginId)),
    assertPresentation: (manifest, rollback) => assertSurfacePresentation(manifest, installationScope.catalog(), runtime, rollback),
    actions: { registry: options.registry }, servicePermits: options.servicePermits });
  const releaseProjectOwners = registerPluginProjectCleanup(options.home, runtime, entries.map(entry => ({
    definition: entry.definition, project_data: identity.projectDataFor(entry.definition), localePacks: identity.localePacks(entry.definition),
  })), executor);
  const supervisor = new PluginSupervisor(runtime, { releaseArtifacts: new SqlitePluginRuntimeReleaseArtifactRepository(db) });
  installationDirectory = openPluginInstallationDirectory(db, repository, pluginId => supervisor.manifest(pluginId));
  const unwatchArtifacts = installedArtifacts.watch(supervisedArtifacts(supervisor, runtime, input.active, null));
  const platform: HomePluginPlatform = livePlatform = { runtime, supervisor, upgrade: (pluginId, definition, opt) => supervisor.upgrade(pluginId, definition, opt),
    invalidateView: views.invalidateView, viewRevision: views.viewRevision, waitForView: views.waitForView,
    router: () => new PluginRouteRouter(supervisor, supervisor.states().flatMap(state => {
      const manifest = supervisor.manifest(state.plugin_id);
      return manifest ? [manifest] : [];
    })) };
  input.setLive({ db, executor, platform, releaseProjectOwners, installationDirectory, unwatchArtifacts });
  const records = repository.list();
  // Turned on here for the first time: its agreement is recorded before it starts, so its first call is answered (口径（二十四）).
  const first = entries.filter(entry => !records.some(record => record.plugin_id === entry.definition.manifest.plugin_uuid));
  if (first.length && options.recordEnabledConsent) await options.recordEnabledConsent(first.map(entry => entry.definition.manifest));
  await supervisor.start(entries.map(entry => ({ ...entry,
    enabled: !records.some(record => record.plugin_id === entry.definition.manifest.plugin_uuid && ["disabled", "uninstalled"].includes(record.state)),
  })));
  return platform;
}

/** What a Home install is checked against: the Host's own surfaces as they start, over the Home's installed records. */
function homeInstallCatalog(db: ReturnType<typeof openHomePluginStore>["db"] | undefined,
  options: { home: string; registry: SurfaceInstallRegistry; entries: readonly HomePluginEntry[] }): SurfaceInstallCatalog {
  if (!db) throw new ActionError("actions.plugin_unavailable", "Home 插件宿主已关闭");
  return { projectId: null, home: options.home, db, registry: options.registry,
    pending: options.entries.map(entry => entry.manifest) };
}

/** Each installation with the object slots its running views declare (surface-composition §14), read off the live supervisor. */
function withSurfaceSlots(platform: HomePluginPlatform, records: readonly PluginInstanceRecord[]): Array<PluginInstanceRecord & { surface_slots: readonly UiSlotDescriptor[] }> {
  return records.map(record => {
    const contribution = platform.supervisor.contribution(record.plugin_id);
    return { ...record, surface_slots: contribution?.kind === "app" ? contribution.views?.flatMap(view => view.descriptor.slots) ?? [] : [] };
  });
}
