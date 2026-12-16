import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { databaseStamp, fileStamp } from './sync-status-revision.js';
import { join } from 'node:path';
import { homeSqlitePath } from '@molis-ai/molis-work-storage';
import { PersonalSync, syncNamespace } from '@molis-ai/molis-work-module-sync-replication';
import type { SyncCatalogReader } from './personal-runtime-sync-authority.js';
import { projectSyncMap } from './project-sync-catalog.js';
import { withSyncOwnerConnections } from './sync-owner-connections.js';
import { platformChanged } from './platform-changes.js';

type Status = ReturnType<PersonalSync['status']>;

/** The settings projection belongs to this service/lease; status() and every write still read live owners. */
export class LocalPersonalSync extends PersonalSync {
  private epoch = 0;
  private directory?: string;
  private refreshing?: Promise<void>;
  private cached?: { status: Status; stamp: string };
  private activeCycles = 0;
  private readonly owners = new AbortController();

  private told?: ReturnType<typeof setTimeout>;
  private tellAgain = false;

  constructor(options: ConstructorParameters<typeof PersonalSync>[0], private readonly settings: {
    check(): void; readCatalog?: SyncCatalogReader; home: string; projectJournals: ReadonlySet<string>;
    pluginWords?(namespace: string): import('@molis-ai/molis-work-ui-host').PluginTextReader | null;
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
    platformChanged(this.settings.home, 'sync');
    const quiet = () => {
      if (!this.tellAgain) { this.told = undefined; return; }
      this.tellAgain = false;
      platformChanged(this.settings.home, 'sync');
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
    return JSON.stringify([this.epoch, catalog, this.settings.generation?.(), databaseStamp(homeSqlitePath(this.settings.home, 'home'))]);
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

  private statusStamp(selections: Status['policy']['selections'], protectedNamespaces: string[]) {
    const { home, readCatalog } = this.settings;
    if (!readCatalog || this.activeCycles) return null;
    return readCatalog(c => {
      const catalog = c.catalogDataStamp();
      if (catalog === null) return null;
      const versions = [];
      for (const selection of selections) {
        const ns = syncNamespace(selection);
        const token = this.settings.projectJournals.has(ns) ? '' : this.settings.ownerRevision?.(ns);
        if (token == null) return null;
        versions.push([ns, token]);
      }
      for (const ns of protectedNamespaces) {
        const token = this.settings.protectionRevision?.(ns);
        if (token == null) return null;
        versions.push([ns, token]);
      }
      this.settings.check();
      return JSON.stringify([this.epoch, catalog, versions, this.settings.available(), fileStamp(join(home,'storage-space.json')),
        fileStamp(join(home,'sync','device.json')), databaseStamp(homeSqlitePath(home,'sync')),
        ...Array.from(projectSyncMap(c).values(), row => databaseStamp(row.database_path))]);
    });
  }

  async settingsStatus(): Promise<Status> {
    await this.refreshSettingsCatalog();
    this.settings.check();
    let selections = this.cached?.status.policy.selections ?? this.policy().selections;
    const protectedReads = (status?: Status) => status?.collections
      .filter(row => row.selection.collection_id === 'projects' && row.conflicts.length)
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
      if (attempt >= 3) throw new ActionError('actions.conflict', 'Sync state or permissions changed during read', { text_key: 'workbench.personal.error.sync-changed' });
      before = after;
    }
  }

  readonly pluginWords = (namespace: string) => this.settings.pluginWords?.(namespace) ?? null;

  invalidateSettings() { this.cached = undefined; this.statusChanged(); }
}
