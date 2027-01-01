import { join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AggregateReplicaContext } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { StorageSpace, TeamRevocationCode } from "@molis-ai/molis-work-contracts/platform/storage";
import { PersonalSync, syncNamespace, type SyncRegistration, type SyncSelection } from "@molis-ai/molis-work-module-sync-replication";
import { createSyncConflictState } from "@molis-ai/molis-work-plugin-sdk";
import { databaseStamp, fileStamp, homeSqlitePath, readStorageSpace } from "@molis-ai/molis-work-storage";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { projectSyncMap } from "./catalog-lookup.js";
import { cloudServiceEndpoint } from "./cloud-im-client.js";
import { catalogAuthorities } from "./team-project-scope.js";
import { readHomePluginInstallations } from "./effective-plugin-manifests.js";
import { personSettingsInstallations } from "./partition-platform-services.js";
import type { PersonalAccountLease } from "./personal-auth.js";
import { createPersonalCatalogRegistration, createPersonalEnablementRegistration } from "./personal-catalog-sync.js";
import {
  artifactSyncSelection, createAcceptanceSyncRegistration, createPersonalCharacterRegistration,
  createPersonalFixedVersionBindings, createProjectApprovalSyncRegistration,
  createProjectGuidanceSyncRegistration, createPublishingSyncRegistration,
  personalConfigRegistrations, personalDocumentRegistrations,
} from "./personal-config-sync.js";
import { platformChanged } from "./platform-sync-catalog.js";
import { homeLayoutsSyncSelection, homePiecesSyncSelection, isPlatformSyncSelection, PLATFORM_SYNC_COLLECTIONS, projectApprovalSyncSelection, publishingSyncSelection } from "./platform-sync-catalog.js";
import { fixedVersionsCollection, withPluginSyncAuthority } from "./plugin-sync-database.js";
import { assertPartitionPluginSyncSettled, assertProjectSyncChildren, type ProjectDeletionService } from "./project-deletion-service.js";
import { projectPluginJudge } from "./project-plugin-state.js";
import { publishingArrived } from "./publishing-record.js";
import type { LocalSyncRegistration } from "./runtime-sync-discovery.js";
import { withSyncOwnerConnections } from "./sync-owner-connections.js";
import { syncWorkbench, type DiscoverWorkbench } from "./team-workbench-sync.js";
import { watchTeamHints } from "./team-realtime-socket.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

export type SyncCatalogReader = ReturnType<typeof import("./web-routing.js").createWebCatalogAccess>["read"];

type SyncStatus = ReturnType<PersonalSync["status"]>;

/** The settings projection belongs to this service/lease; status() and every write still read live owners. */
export class LocalPersonalSync extends PersonalSync {
  private epoch = 0;
  private directory?: string;
  private refreshing?: Promise<void>;
  private cached?: { status: SyncStatus; stamp: string };
  private activeCycles = 0;
  private readonly owners = new AbortController();
  private told?: ReturnType<typeof setTimeout>;
  private tellAgain = false;

  constructor(options: ConstructorParameters<typeof PersonalSync>[0], private readonly settings: {
    check(): void; readCatalog?: SyncCatalogReader; home: string; projectJournals: ReadonlySet<string>;
    pluginWords?(namespace: string): PluginTextReader | null;
    collectionTitle?(namespace: string): string | null;
    ownerRevision?(namespace: string): string | null; protectionRevision?(namespace: string): string | null;
    available(): string; generation?(): number;
    /** A round ended, however it did: what it brought is all here, and nothing of it is being sent or received any more. */
    ended?(): void;
  }) {
    let self: LocalPersonalSync | undefined;
    super({ ...options, onTransfer: () => self?.statusChanged() });
    self = this;
  }

  /**
   * The status a page shows may have changed: said on the Home's page bus (`platform` frame, topic `sync`) at once, then at most once a
   * second while changes keep coming (a transfer reports every chunk), with the last one always said.
   */
  private statusChanged() {
    if (this.told) { this.tellAgain = true; return; }
    platformChanged(this.settings.home, "sync");
    const quiet = () => {
      if (!this.tellAgain) { this.told = undefined; return; }
      this.tellAgain = false;
      platformChanged(this.settings.home, "sync");
      this.told = setTimeout(quiet, 1000);
      this.told.unref?.();
    };
    this.told = setTimeout(quiet, 1000);
    this.told.unref?.();
  }
  private invalidate() { this.epoch++; this.cached = undefined; this.statusChanged(); }
  override notifyLocalChange() { this.invalidate(); super.notifyLocalChange(); }
  override close() { this.owners.abort(); this.invalidate(); clearTimeout(this.told); super.close(); }
  override async run() {
    this.activeCycles++; this.invalidate();
    try { await withSyncOwnerConnections(this.settings.home, this.owners.signal, () => super.run()); }
    finally { this.activeCycles--; this.invalidate(); if (!this.syncing) this.settings.ended?.(); }
  }
  get syncing(): boolean { return this.activeCycles > 0; }
  override async save(policy: unknown) {
    try { return await super.save(policy); } finally { this.invalidate(); }
  }
  override async setDevice(automatic: unknown) {
    try { return await super.setDevice(automatic); } finally { this.invalidate(); }
  }

  private catalogStamp() {
    this.settings.check();
    const catalog = this.settings.readCatalog?.(c => c.catalogDataStamp());
    return JSON.stringify([this.epoch, catalog, this.settings.generation?.(), databaseStamp(homeSqlitePath(this.settings.home, "home"))]);
  }

  private async refreshSettingsCatalog() {
    for (;;) {
      const stamp = this.catalogStamp();
      if (this.directory === stamp) return;
      if (!this.refreshing) {
        this.refreshing = super.refreshCatalog().then(() => {
          this.settings.check();
          this.directory = stamp;
          this.cached = undefined;
        }).finally(() => { this.refreshing = undefined; });
      }
      await this.refreshing;
    }
  }

  private statusStamp(selections: SyncStatus["policy"]["selections"], protectedNamespaces: string[]) {
    const { home, readCatalog } = this.settings;
    if (!readCatalog || this.activeCycles) return null;
    return readCatalog(c => {
      const catalog = c.catalogDataStamp();
      if (catalog === null) return null;
      const versions = [];
      for (const selection of selections) {
        const ns = syncNamespace(selection);
        const token = this.settings.projectJournals.has(ns) ? "" : this.settings.ownerRevision?.(ns);
        if (token == null) return null;
        versions.push([ns, token]);
      }
      for (const ns of protectedNamespaces) {
        const token = this.settings.protectionRevision?.(ns);
        if (token == null) return null;
        versions.push([ns, token]);
      }
      this.settings.check();
      return JSON.stringify([
        this.epoch, catalog, versions, this.settings.available(), fileStamp(join(home, "storage-space.json")),
        fileStamp(join(home, "sync", "device.json")), databaseStamp(homeSqlitePath(home, "sync")),
        ...Array.from(projectSyncMap(c).values(), row => databaseStamp(row.database_path)),
      ]);
    });
  }

  async settingsStatus(): Promise<SyncStatus> {
    await this.refreshSettingsCatalog();
    this.settings.check();
    let selections = this.cached?.status.policy.selections ?? this.policy().selections;
    const protectedReads = (status?: SyncStatus) => status?.collections
      .filter(row => row.selection.collection_id === "projects" && row.conflicts.length)
      .map(row => syncNamespace(row.selection)) ?? [];
    let before = this.statusStamp(selections, protectedReads(this.cached?.status));
    if (before !== null && this.cached?.stamp === before) return this.cached.status;
    this.cached = undefined;
    for (let attempt = 0; ; attempt++) {
      const status = await withSyncOwnerConnections(this.settings.home, this.owners.signal, async () => this.status());
      this.settings.check();
      selections = status.policy.selections;
      const protectedOwners = protectedReads(status);
      // Building a journal projection can change the catalog schema during the first read.
      // Reconcile discovery now, then read against its current bindings before publishing.
      const directoryChanged = this.directory !== this.catalogStamp();
      if (directoryChanged) await this.refreshSettingsCatalog();
      const after = this.statusStamp(selections, protectedOwners);
      if (!directoryChanged && before === after) {
        if (after !== null && !status.running && !status.error && !status.unavailable.length
          && !status.collections.some(row => row.failures.length)) this.cached = { status, stamp: after };
        return status;
      }
      if (attempt >= 3) throw new ActionError("actions.conflict", "Sync state or permissions changed during read", { text_key: "workbench.personal.error.sync-changed" });
      before = after;
    }
  }

  readonly pluginWords = (namespace: string) => this.settings.pluginWords?.(namespace) ?? null;
  readonly collectionTitle = (namespace: string) => this.settings.collectionTitle?.(namespace) ?? null;

  invalidateSettings() { this.cached = undefined; this.statusChanged(); }
}

/** Supplies operation-scoped account, policy and project facts to Runtime contributions. */
export function personalRuntimeSyncAuthority(options: {
  home: string; spaceId: string; authorize(): void;
  policy(): { revision: number; selections: readonly SyncSelection[] };
  withCatalog: LocalWebCatalogRunner;
  readCatalog?: SyncCatalogReader;
  hasArtifact: AggregateReplicaContext["hasArtifact"];
  hasReference: AggregateReplicaContext["hasReference"];
}) {
  const refresh = async () => {
    options.authorize(); await options.withCatalog({ homeDirectory: options.home }, () => undefined); options.authorize();
  };
  const bind = (registration: SyncRegistration): SyncRegistration => {
    const namespace = syncNamespace(registration.selection);
    const project = (projectId: string) => {
      if (!options.readCatalog) throw new ActionError("actions.forbidden", "Project sync authority directory not ready", { text_key: "common.error.forbidden" });
      return options.readCatalog(catalog => {
        const current = projectSyncMap(catalog).get(projectId);
        if (!current || projectPluginJudge(catalog, projectId)(registration.selection.plugin_uuid) === false)
          throw new ActionError("actions.forbidden", "Project has not authorized this sync plugin", { text_key: "workbench.personal.error.sync-permission" });
        return current;
      });
    };
    const run = <T>(operation: (authorize: () => void) => T): T => {
      options.authorize();
      const touched = new Set<string>();
      const authorize = () => {
        options.authorize();
        const policy = options.policy();
        if (!policy.selections.some(selection => syncNamespace(selection) === namespace)
          || registration.available?.() === false) throw new ActionError("actions.forbidden", "Sync grant or instance changed", { text_key: "workbench.sync-error.registration-changed" });
        for (const projectId of touched) project(projectId);
      };
      const context: AggregateReplicaContext = {
        spaceId: options.spaceId, authorize, conflictState: createSyncConflictState,
        permissionRevision() {
          authorize();
          const stamp = options.readCatalog?.(catalog => catalog.catalogDataStamp());
          return stamp == null ? null : JSON.stringify([options.spaceId, options.policy().revision, namespace, stamp]);
        },
        canUploadProject(projectId) { authorize(); try { return !project(projectId).recycled; } catch (error) { if (error instanceof ActionError && error.code === "actions.forbidden") return false; throw error; } },
        project(projectId) { authorize(); const current = project(projectId); touched.add(projectId); return { title: current.display_name }; },
        hasArtifact(projectId, id, version) { authorize(); project(projectId); touched.add(projectId); const value = options.hasArtifact(projectId, id, version); authorize(); return value; },
        hasReference(projectId, reference) { authorize(); project(projectId); touched.add(projectId); const value = options.hasReference?.(projectId, reference) ?? false; authorize(); return value; },
      };
      return withPluginSyncAuthority({
        home: options.home, context,
        assertCollection(identity) {
          authorize();
          const target = syncNamespace(identity);
          // A collection that declares approval outcomes depends on the platform's decision records and may reach them (44B).
          if (target === namespace || (target === syncNamespace(projectApprovalSyncSelection) && registration.dependencies?.some(row => syncNamespace(row) === target) === true
            && options.policy().selections.some(selection => syncNamespace(selection) === target))) return;
          throw new ActionError("actions.forbidden", "Cross-collection sync access denied", { text_key: "common.error.forbidden" });
        },
      }, () => {
        const result = operation(authorize);
        if (result instanceof Promise) return result.then(value => { authorize(); return value; }) as T;
        authorize(); return result;
      });
    };
    const content = registration.content;
    const checkKey = (key: string, value?: unknown) => registration.withReplica(replica => {
      if (!replica.authorizeKey) throw new ActionError("actions.forbidden", "Sync owner has no key authorization check", { text_key: "common.error.forbidden" });
      replica.authorizeKey(key, value);
    });
    return {
      ...registration,
      ...(registration.hasReference ? {
        hasReference(projectId: string, id: string, version?: number) {
          options.authorize(); if (registration.available?.() === false) return false;
          try { project(projectId); } catch (error) { if (error instanceof ActionError && error.code === "actions.forbidden") return false; throw error; }
          const found = registration.hasReference!(projectId, id, version); options.authorize();
          if (registration.available?.() === false) return false;
          try { project(projectId); } catch (error) { if (error instanceof ActionError && error.code === "actions.forbidden") return false; throw error; }
          return found;
        },
      } : {}),
      async refresh() { await refresh(); await registration.refresh(); options.authorize(); },
      withReplica(operation) { return run(() => registration.withReplica(operation)); },
      prepare(event, settings) { return run(async () => { checkKey(event.key); await registration.prepare(event, settings); checkKey(event.key); options.authorize(); }); },
      ...(registration.prepareUploads ? { prepareUploads: () => run(() => registration.prepareUploads!()) } : {}),
      ...(registration.locate ? { locate: (key: string) => run(() => registration.locate!(key)) } : {}),
      ...(registration.withMutation ? { withMutation: ((scope, commit) => run(() => registration.withMutation!(scope, commit))) as NonNullable<SyncRegistration["withMutation"]> } : {}),
      ...(content ? {
        content: {
          encode: (key, value) => run(() => { checkKey(key, value); const result = content.encode(key, value); checkKey(key, value); return result; }),
          ...(content.encodeAsync ? {
            encodeAsync: (key: string, value: unknown) => run(async authorize => {
              authorize(); checkKey(key, value);
              const encoded = await content.encodeAsync!(key, value);
              authorize(); checkKey(key, value);
              return encoded;
            }),
          } : {}),
          decode: (key, value, read) => run(async () => { checkKey(key); const result = await content.decode(key, value, async reference => { checkKey(key); const bytes = await read(reference); checkKey(key); return bytes; }); checkKey(key, result); return result; }),
          ...(content.prepare ? { prepare: (key: string, value: unknown) => run(async () => { checkKey(key, value); await content.prepare!(key, value); checkKey(key, value); }) } : {}),
        } as NonNullable<SyncRegistration["content"]>,
      } : {}),
    };
  };
  return { refresh, bind };
}

/** Only the catalog and project guidance participate in the inspectable tenant transport. */
export async function createTeamSync(input: {
  home: string; space: StorageSpace; teamId: string; endpoint: string; localOrigin?: string; lease: PersonalAccountLease;
  discoverWorkbench?: DiscoverWorkbench; check(): void; readOnly(): void; revoke(reason: TeamRevocationCode): void | Promise<void>;
  withCatalog: LocalWebCatalogRunner; readCatalog?: SyncCatalogReader; lifecycleService?: ProjectDeletionService;
}): Promise<LocalPersonalSync> {
  const { home, space, teamId, endpoint, lease, withCatalog, readCatalog } = input;
  let revoked: TeamRevocationCode | undefined;
  const check = () => {
    if (revoked) throw new Error(revoked);
    lease.assertCurrent();
    input.check();
  };
  check();
  const descriptor = readStorageSpace(home);
  if (descriptor?.kind !== "team" || descriptor.spaceId !== space.spaceId || descriptor.teamId !== teamId
    || descriptor.issuer !== lease.authOrigin || descriptor.applicationId !== lease.applicationId)
    throw new Error("SPACE_OWNERSHIP_MISMATCH");
  let service: LocalPersonalSync;
  const guidance = createProjectGuidanceSyncRegistration(home, space.spaceId, check, withCatalog, readCatalog, () => service.policy(), space.spaceId);
  const catalog = createPersonalCatalogRegistration(home, space.spaceId, lease.userId, check, withCatalog, input.lifecycleService ? {
    service: input.lifecycleService,
    refreshChildren: () => guidance.refresh(),
    assertChildrenSettled: projectId => assertProjectSyncChildren([guidance], projectId, check),
  } : undefined);
  const registrations = [{ ...catalog, restoreTier: "catalog" as const }, guidance];
  for (const registration of registrations) {
    await registration.refresh();
    check();
  }
  service = new LocalPersonalSync({
    home, spaceId: space.spaceId, endpoint, localOrigin: input.localOrigin, registrations,
    syncWorkbench: signal => syncWorkbench(home, space.spaceId, {teamId, lease, assertCurrent: check}, signal, input.discoverWorkbench),
    subscribeChanges: (signal, notify) => watchTeamHints({ endpoint, teamId, lease: { ...lease, assertCurrent: check } }, signal, notify),
    authority: {
      ...lease, assertCurrent: check,
      team: {
        projectEpoch: catalogAuthorities.get(home)?.uploadEpoch,
        id: teamId, readOnly: input.readOnly,
        revoke(reason) {
          if (revoked) return;
          revoked = reason;
          service.close();
          return input.revoke(reason);
        },
      },
    },
  }, {
    home, readCatalog, check, available: () => "",
    projectJournals: new Set(registrations.map(registration => syncNamespace(registration.selection))),
    protectionRevision: namespace => namespace === syncNamespace(catalog.selection) ? catalog.protection?.accessRevision?.() ?? null : null,
  });
  return service;
}

/** Built-in bindings only; the sync service and Rust transport never import plugin owners. */
export async function createPersonalSync(home: string, space: StorageSpace, lease: PersonalAccountLease, withCatalog: LocalWebCatalogRunner, assertActive: () => void, discover?: ((authorize: () => void) => Promise<readonly LocalSyncRegistration[]>) & { generation?(): number }, lifecycleService?: ProjectDeletionService, readCatalog?: SyncCatalogReader,
  team?: { discoverWorkbench?: DiscoverWorkbench; readOnly(): void; revoke(reason: TeamRevocationCode): void | Promise<void> }) {
  const destination = cloudServiceEndpoint();
  if (!destination) return null;
  const check = () => { lease.assertCurrent(); assertActive(); };
  if (space.kind === "team") {
    if (!space.teamId || !team) throw new Error("SYNC_TEAM_AUTHORITY_MISSING");
    return createTeamSync({ home, space, teamId: space.teamId, ...destination, lease, withCatalog, check, lifecycleService, readCatalog, ...team });
  }
  if (space.kind !== "personal") return null;
  let children: readonly SyncRegistration[] = [], discovered: readonly LocalSyncRegistration[] = [], rawDiscovered: readonly LocalSyncRegistration[] = [];
  const hasPluginReference = (projectId: string, reference: { owner: string; collectionId?: string; assetId: string; version?: number }) => {
    check();
    const owner = discovered.find(row => row.selection.plugin_uuid === reference.owner
      && (reference.collectionId === undefined || row.selection.collection_id === reference.collectionId)
      && typeof row.hasReference === "function");
    const result = owner?.hasReference?.(projectId, reference.assetId, reference.version) ?? false; check(); return result;
  };
  const { artifacts, registrations: versions } = createPersonalFixedVersionBindings(home, space.spaceId, lease.userId, check, withCatalog, readCatalog);
  for (const version of versions) await version.refresh();
  const hasArtifact = (projectId: string, id: string, version?: number) => artifacts.hasReference(projectId, { owner: "artifacts", assetId: id, version });
  const hasReference = (projectId: string, reference: Parameters<typeof hasPluginReference>[1]) => reference.owner === "artifacts"
    ? hasArtifact(projectId, reference.assetId, reference.version) : hasPluginReference(projectId, reference);
  const plugins = personalDocumentRegistrations(home, space.spaceId, lease.userId, check);
  plugins.push(createPersonalCharacterRegistration(home, space.spaceId, lease.userId, check));
  for (const plugin of plugins) await plugin.refresh();
  const catalog = createPersonalCatalogRegistration(home, space.spaceId, lease.userId, check, withCatalog, lifecycleService ? {
    service: lifecycleService,
    refreshChildren: async () => { for (const child of [...children, ...rawDiscovered]) { await child.refresh(); check(); } },
    assertChildrenSettled: projectId => {
      const scoped = rawDiscovered.filter(row => !row.coversProject || row.coversProject(projectId));
      assertProjectSyncChildren([...children, ...scoped], projectId, check);
      assertPartitionPluginSyncSettled(home, projectId, check);
    },
  } : undefined);
  await catalog.refresh();
  // V4: which plugins each partition (personal included) has on is its own kind, applied only from the person's own records.
  const enablement = createPersonalEnablementRegistration(home, space.spaceId, lease.userId, check, withCatalog);
  await enablement.refresh();
  let service: LocalPersonalSync;
  const approvals = createProjectApprovalSyncRegistration(home, space.spaceId, check, withCatalog, readCatalog, () => service.policy());
  await approvals.refresh();
  const guidance = createProjectGuidanceSyncRegistration(home, space.spaceId, check, withCatalog, readCatalog, () => service.policy());
  await guidance.refresh();
  const acceptance = createAcceptanceSyncRegistration(home, space.spaceId, check, withCatalog, readCatalog, () => service.policy());
  await acceptance.refresh();
  // Carried out once the round is over: the devices' own halves of one publishing arrive apart, and acting between them would send a second copy.
  const published = new Set<string>(), settlePublished = () => { const partitions = [...published]; published.clear(); publishingArrived(home, partitions); };
  const publishing = createPublishingSyncRegistration(home, space.spaceId, check, withCatalog, readCatalog, () => service.policy(),
    partition => { published.add(partition); if (!service.syncing) settlePublished(); });
  await publishing.refresh();
  // Resolve active Home plugin installations read-only (never waking any plugin or creating home.db) so portable person settings sync automatically once plugins live in Home's install table.
  const personSettings = personSettingsInstallations(() => readHomePluginInstallations(home));
  const configuration = personalConfigRegistrations({
    home, spaceId: space.spaceId, actor: lease.userId, authorize: check, catalog: withCatalog,
    ...(readCatalog ? { readCatalog } : {}), selected: () => service.policy(), personSettings,
    personSettingsRevision: () => JSON.stringify(databaseStamp(homeSqlitePath(home, "home"))),
  });
  for (const registration of configuration) await registration.refresh();
  const projectConfiguration = new Set(PLATFORM_SYNC_COLLECTIONS
    .filter(row => row.owner === "surfaces" || row.owner === "home-layouts" || row.owner === "home-pieces" || row.owner === "attention").map(row => syncNamespace(row.selection)));
  // Enablement is partition metadata beside the catalog record, not content inside the partition: a recycle keeps its rows and holds its
  // records until restore (canUpload), so a received recycle hides nothing unsynced and never waits on it.
  children = [approvals, guidance, acceptance, publishing, ...versions, ...plugins,
    ...configuration.filter(row => projectConfiguration.has(syncNamespace(row.selection)))];
  const runtimeAuthority = personalRuntimeSyncAuthority({ home, spaceId: space.spaceId, authorize: check, policy: () => service.policy(), withCatalog, readCatalog, hasArtifact, hasReference });
  const tagGroup = (registration: SyncRegistration): SyncRegistration => ({
    ...registration,
    group: isPlatformSyncSelection(registration.selection) ? "platform" : "plugin",
  });
  const staticRegistrations = [{ ...catalog, restoreTier: "catalog" as const }, enablement, approvals, guidance, acceptance, publishing, ...versions, ...plugins, ...configuration].map(tagGroup);
  const platformConfiguration = new Set(configuration.map(row => syncNamespace(row.selection)));
  service = new LocalPersonalSync({
    home, spaceId: space.spaceId, ...destination, authority: { ...lease, assertCurrent: check }, registrations: staticRegistrations,
    // A plugin's fixed versions, and where they were published, are parts of 成果及固定版本: the person makes that one choice, never one each.
    follows: selection => selection.collection_id === fixedVersionsCollection.id || syncNamespace(selection) === syncNamespace(publishingSyncSelection) ? artifactSyncSelection
      // An arrangement is no use without what stands in it, so what the person put on their home goes and stays with it.
      : syncNamespace(selection) === syncNamespace(homePiecesSyncSelection) ? homeLayoutsSyncSelection : null,
    ...(discover ? {
      discover: async () => {
        await runtimeAuthority.refresh();
        rawDiscovered = (await discover(check)).filter(row => !platformConfiguration.has(syncNamespace(row.selection)));
        discovered = rawDiscovered.map(registration => tagGroup(runtimeAuthority.bind(registration)));
        return discovered;
      },
    } : {}),
  }, {
    home, readCatalog, check, ended: settlePublished, generation: discover?.generation,
    projectJournals: new Set([catalog, enablement, approvals, guidance, acceptance, publishing, ...versions].map(row => syncNamespace(row.selection)).concat([...projectConfiguration])),
    pluginWords: ns => discovered.find(row => syncNamespace(row.selection) === ns)?.readLocalePacks?.() ?? null,
    collectionTitle: ns => discovered.find(row => syncNamespace(row.selection) === ns)?.localizeTitle?.() ?? null,
    ownerRevision: ns => {
      const row: LocalSyncRegistration | undefined = [...staticRegistrations, ...discovered].find(item => syncNamespace(item.selection) === ns);
      return row?.settingsRevision?.() ?? null;
    },
    protectionRevision: ns => ns === syncNamespace(catalog.selection) ? catalog.protection?.accessRevision?.() ?? null : null,
    available: () => JSON.stringify(discovered.map(row => [syncNamespace(row.selection), row.available?.() !== false])),
  });
  return service;
}
