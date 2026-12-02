import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginManifest, PluginPrivateStorage, PluginUpgradeContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import {compareAndSetPrivateValue} from './private-value.js';
export { privateValueReplicaOwner, validatePrivateValueReplication } from './private-replication.js';
export { installPrivateValueReplicationJournal } from './private-replication-journal.js';
import { qualifyRuntimeTable } from "./repository.js";
import { assertPluginActionCurrent } from "./action-scope.js";

export interface PluginPrivateStorageDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...parameters: unknown[]): unknown;
    run(...parameters: unknown[]): { changes: number | bigint };
    all?(...parameters: unknown[]): unknown[];
  };
}

interface PluginPrivateStorageSnapshotRecord { item_key: string; item_value: string }



/** The plugin private values table, as one current schema; the host composes it into the project database baseline. */
export const PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS plugin_private_values (
      install_id TEXT NOT NULL,
      item_key TEXT NOT NULL,
      item_value TEXT NOT NULL,
      PRIMARY KEY (install_id, item_key)
    );
`;

/** Host-owned private data repository. Never expose this object or its database to Plugin code. */
export class SqlitePluginPrivateStorage {
  private readonly table: string;
  constructor(private readonly db: PluginPrivateStorageDatabase, schema = "") { this.table = qualifyRuntimeTable(schema, "plugin_private_values"); }

  forPlugin(context: PluginUpgradeContext, manifest: PluginManifest): PluginPrivateStorage {
    if (manifest.plugin_uuid !== context.plugin_id || manifest.version !== context.version
      || !manifest.permissions.some(item => item.permission === "storage:private")) {
      throw pluginErrors.storage_denied("Manifest 未声明当前 Plugin 的私有存储权限");
    }
    const installId = context.install_id;
    const authorize = (key: string) => {
      context.requireGrant("storage:private");
      if (typeof key !== "string" || key.length === 0) {
        throw pluginErrors.storage_input_invalid("私有存储 key 必须为非空字符串");
      }
    };
    // A write inside an action also asks that action's original caller, in the same turn as the statement.
    const authorizeWrite = (key: string) => { authorize(key); assertPluginActionCurrent(context); };
    return {
      get: key => {
        authorize(key);
        const row = this.db.prepare("SELECT item_value FROM plugin_private_values WHERE install_id = ? AND item_key = ?")
          .get(installId, key) as { item_value: string } | undefined;
        return row?.item_value ?? null;
      },
      set: (key, value) => {
        authorizeWrite(key);
        if (typeof value !== "string") {
          throw pluginErrors.storage_input_invalid("私有存储值必须由 Plugin 编码为字符串");
        }
        this.saveValue(installId, key, value);
      },
      delete: key => {
        authorizeWrite(key);
        return Number(this.db.prepare("DELETE FROM plugin_private_values WHERE install_id = ? AND item_key = ?")
          .run(installId, key).changes) > 0;
      },
      compareAndSet: (key, expected, value) => {
        authorizeWrite(key);
        if ((expected !== null && typeof expected !== "string") || typeof value !== "string") {
          throw pluginErrors.storage_input_invalid("比较值必须为字符串或 null，新值必须为字符串");
        }
        // One conditional statement, including across separate DB connections.
        // Never emulate compare-and-set with a read followed by an unconditional write.
        return compareAndSetPrivateValue(this.db,installId,key,expected,value);
      },
    };
  }

  /** Trusted owners writing an already scoped value inside their own transaction. */
  saveValue(installId: string, key: string, value: string): void {
    this.db.prepare(`INSERT INTO ${this.table} (install_id, item_key, item_value) VALUES (?, ?, ?)
      ON CONFLICT (install_id, item_key) DO UPDATE SET item_value = excluded.item_value`).run(installId, key, value);
  }

  /**
   * A platform producer's own values (the materials service's reading positions), under its system id as the install id. Host code only:
   * the id must be a platform one (`system.<name>`), which no installation can have, and the caller has already settled who may write.
   */
  forSystem(systemId: string): { get(key: string): string | null; set(key: string, value: string): void; delete(key: string): boolean } {
    if (!/^system\.[a-z][a-z0-9_.-]*$/u.test(systemId)) throw pluginErrors.storage_denied("只有平台自己的提供方可以这样存值");
    const key = (value: string) => { if (typeof value !== "string" || value.length === 0) throw pluginErrors.storage_input_invalid("私有存储 key 必须为非空字符串"); return value; };
    return {
      get: item => (this.db.prepare("SELECT item_value FROM plugin_private_values WHERE install_id = ? AND item_key = ?").get(systemId, key(item)) as { item_value: string } | undefined)?.item_value ?? null,
      set: (item, value) => {
        if (typeof value !== "string") throw pluginErrors.storage_input_invalid("私有存储值必须编码为字符串");
        this.db.prepare(`INSERT INTO plugin_private_values (install_id, item_key, item_value) VALUES (?, ?, ?)
          ON CONFLICT (install_id, item_key) DO UPDATE SET item_value = excluded.item_value`).run(systemId, key(item), value);
      },
      delete: item => Number(this.db.prepare("DELETE FROM plugin_private_values WHERE install_id = ? AND item_key = ?").run(systemId, key(item)).changes) > 0,
    };
  }

  /** Called only by the owning Host after a non-retaining uninstall succeeds. */
  deleteInstallationData(installId: string): void {
    this.db.prepare("DELETE FROM plugin_private_values WHERE install_id = ?").run(installId);
  }

  snapshotInstallationData(installId: string): PluginPrivateStorageSnapshotRecord[] {
    const statement = this.db.prepare("SELECT item_key, item_value FROM plugin_private_values WHERE install_id = ? ORDER BY item_key");
    if (!statement.all) throw new Error("Plugin private storage database does not support snapshots");
    return statement.all(installId).map(row => {
      if (!row || typeof row !== "object") throw new Error("Invalid Plugin private storage row");
      const value = row as Record<string, unknown>;
      if (typeof value.item_key !== "string" || typeof value.item_value !== "string") {
        throw new Error("Invalid Plugin private storage row");
      }
      return { item_key: value.item_key, item_value: value.item_value };
    });
  }

  restoreInstallationData(installId: string, snapshot: readonly PluginPrivateStorageSnapshotRecord[]): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM plugin_private_values WHERE install_id = ?").run(installId);
      const insert = this.db.prepare("INSERT INTO plugin_private_values (install_id, item_key, item_value) VALUES (?, ?, ?)");
      for (const row of snapshot) insert.run(installId, row.item_key, row.item_value);
      this.db.exec("COMMIT");
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* preserve the original restoration error */ }
      throw error;
    }
  }
}
