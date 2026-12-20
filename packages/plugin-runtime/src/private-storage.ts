import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginManifest, PluginPrivateStorage, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import {compareAndSetPrivateValue} from './private-value.js';
import { qualifyRuntimeTable } from "./repository.js";
import { assertPluginActionCurrent, assertPluginReadCurrent } from "./action-scope.js";

export interface PluginPrivateStorageDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...parameters: unknown[]): unknown;
    run(...parameters: unknown[]): { changes: number | bigint };
    all?(...parameters: unknown[]): unknown[];
  };
}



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

  forPlugin(context: Omit<PluginStartContext, "services">, manifest: PluginManifest): PluginPrivateStorage {
    if (manifest.plugin_uuid !== context.plugin_id) {
      throw pluginErrors.storage_denied("Private storage is restricted to its owning plugin", { key: "common.error.invalid" });
    }
    const installId = context.install_id;
    const authorize = (key: string) => {
      context.requireGrant("storage:private");
      if (typeof key !== "string" || key.length === 0) {
        throw pluginErrors.storage_input_invalid("Private storage key must be a nonempty string", { key: "common.error.invalid" });
      }
    };
    // A write inside an action also asks that action's original caller, in the same turn as the statement.
    const authorizeWrite = (key: string) => { authorize(key); assertPluginActionCurrent(context, "private-storage"); };
    return {
      get: key => {
        authorize(key);
        assertPluginReadCurrent(context);
        const row = this.db.prepare(`SELECT item_value FROM ${this.table} WHERE install_id = ? AND item_key = ?`)
          .get(installId, key) as { item_value: string } | undefined;
        return row?.item_value ?? null;
      },
      set: (key, value) => {
        authorizeWrite(key);
        if (typeof value !== "string") {
          throw pluginErrors.storage_input_invalid("Private storage value must be a string", { key: "common.error.invalid" });
        }
        this.saveValue(installId, key, value);
      },
      delete: key => {
        authorizeWrite(key);
        return Number(this.db.prepare(`DELETE FROM ${this.table} WHERE install_id = ? AND item_key = ?`)
          .run(installId, key).changes) > 0;
      },
      compareAndSet: (key, expected, value) => {
        authorizeWrite(key);
        if ((expected !== null && typeof expected !== "string") || typeof value !== "string") {
          throw pluginErrors.storage_input_invalid("Private storage requires a string or null comparison and a string replacement", { key: "common.error.invalid" });
        }
        // One conditional statement, including across separate DB connections.
        // Never emulate compare-and-set with a read followed by an unconditional write.
        return compareAndSetPrivateValue(this.db, installId, key, expected, value, this.table);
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
    if (!/^system\.[a-z][a-z0-9_.-]*$/u.test(systemId)) throw pluginErrors.storage_denied("Only system providers can use this private store", { key: "common.error.invalid" });
    const key = (value: string) => { if (typeof value !== "string" || value.length === 0) throw pluginErrors.storage_input_invalid("Private storage key must be a nonempty string", { key: "common.error.invalid" }); return value; };
    return {
      get: item => (this.db.prepare(`SELECT item_value FROM ${this.table} WHERE install_id = ? AND item_key = ?`).get(systemId, key(item)) as { item_value: string } | undefined)?.item_value ?? null,
      set: (item, value) => {
        if (typeof value !== "string") throw pluginErrors.storage_input_invalid("Private storage value must be a string", { key: "common.error.invalid" });
        this.db.prepare(`INSERT INTO ${this.table} (install_id, item_key, item_value) VALUES (?, ?, ?)
          ON CONFLICT (install_id, item_key) DO UPDATE SET item_value = excluded.item_value`).run(systemId, key(item), value);
      },
      delete: item => Number(this.db.prepare(`DELETE FROM ${this.table} WHERE install_id = ? AND item_key = ?`).run(systemId, key(item)).changes) > 0,
    };
  }

  /** Read-only listing of one installation's private values for Host diagnostics and tests. */
  readInstallationData(installId: string): ReadonlyArray<{ item_key: string; item_value: string }> {
    const statement = this.db.prepare(`SELECT item_key, item_value FROM ${this.table} WHERE install_id = ? ORDER BY item_key`);
    return ((statement.all?.(installId) ?? []) as Array<{ item_key: string; item_value: string }>).map(row => ({
      item_key: String(row.item_key),
      item_value: String(row.item_value),
    }));
  }

  /** Called only by the owning Host after a non-retaining uninstall succeeds. */
  deleteInstallationData(installId: string): void {
    this.db.prepare(`DELETE FROM ${this.table} WHERE install_id = ?`).run(installId);
  }
}
