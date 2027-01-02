import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlobSource } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  PluginManifest,
  PluginOwnerFilesClient,
  PluginOwnerFilesDeclaration,
  PluginOwnerFilesWriter,
  PluginPrivateStorage,
  PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  assertPluginActionCurrent,
  assertPluginReadCurrent,
  awaitPluginEffect,
  currentPluginInvocation,
  inPluginInstance,
  pluginInvocationReadOnly,
  type PluginInstance,
} from "./action-scope.js";
import { qualifyRuntimeTable } from "./repository.js";
import { declaredPermissions } from "./install-rules.js";

export interface PluginPrivateStorageDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...parameters: unknown[]): unknown;
    run(...parameters: unknown[]): { changes: number | bigint };
    all?(...parameters: unknown[]): unknown[];
  };
}

/** One original-table CAS, shared by normal plugin edits and trusted passive replication. (Formerly private-value.ts.) */
export function compareAndSetPrivateValue(db: PluginPrivateStorageDatabase, installId: string, key: string, expected: string | null, value: string | null, table = "plugin_private_values"): boolean {
  if (value === null && expected === null) return !db.prepare(`SELECT 1 FROM ${table} WHERE install_id=? AND item_key=?`).get(installId, key);
  const result = value === null
    ? db.prepare(`DELETE FROM ${table} WHERE install_id=? AND item_key=? AND item_value=?`).run(installId, key, expected)
    : expected === null
      ? db.prepare(`INSERT INTO ${table}(install_id,item_key,item_value) VALUES(?,?,?) ON CONFLICT(install_id,item_key) DO NOTHING`).run(installId, key, value)
      : db.prepare(`UPDATE ${table} SET item_value=? WHERE install_id=? AND item_key=? AND item_value=?`).run(value, installId, key, expected);
  return Number(result.changes) === 1;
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

/**
 * What one installation keeps by key in a library, for the Host to read row by row (`sql` with `parameters`, as `[key, value]`): how much there is does not
 * matter, and a file without the table has none. Never for the plugin itself, whose every read asks for its grant.
 */
export function privateValuesIn(db: { prepare(sql: string): { get(...parameters: readonly string[]): unknown } }, installId: string): { readonly count: number; readonly sql: string; readonly parameters: readonly string[] } {
  const parameters = [installId], sql = "SELECT item_key, item_value FROM plugin_private_values WHERE install_id = ? ORDER BY item_key";
  const there = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'plugin_private_values'").get() !== undefined;
  return { count: there ? Number((db.prepare("SELECT count(*) AS count FROM plugin_private_values WHERE install_id = ?").get(installId) as { count: number | bigint }).count) : 0, sql, parameters };
}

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
        return this.readValue(installId, key);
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
        return this.deleteValue(installId, key);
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

  private readValue(installId: string, key: string): string | null {
    return (this.db.prepare(`SELECT item_value FROM ${this.table} WHERE install_id = ? AND item_key = ?`).get(installId, key) as { item_value: string } | undefined)?.item_value ?? null;
  }

  private deleteValue(installId: string, key: string): boolean {
    return Number(this.db.prepare(`DELETE FROM ${this.table} WHERE install_id = ? AND item_key = ?`).run(installId, key).changes) > 0;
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
      get: item => this.readValue(systemId, key(item)),
      set: (item, value) => {
        if (typeof value !== "string") throw pluginErrors.storage_input_invalid("Private storage value must be a string", { key: "common.error.invalid" });
        this.saveValue(systemId, key(item), value);
      },
      delete: item => this.deleteValue(systemId, key(item)),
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

// ── Owner-scoped file client (formerly owner-files-service.ts) ─────────────

/** The executor supplies its existing lifetime and live installation grants. */
export interface PluginOwnerFilesGate extends PluginInstance {
  assertActive(): void;
  requireGrant(permission: string): void;
}

/** An opened file outlives neither the authority nor the call it was opened with: each part it hands over is checked as a read of its own. */
export function authorizedBlob(blob: BlobSource | null, current: () => void): BlobSource | null {
  return blob && Object.freeze<BlobSource>({
    info: blob.info,
    async *stream() {
      current();
      for await (const part of blob.stream()) { current(); yield part; }
    },
  });
}

/**
 * Every primitive but an opened file's stream is synchronous; the Host port itself carries no authority. Inside the plugin's own action (or a job it started) the
 * action and its original caller decide. Outside every action and job (`start`, a route, a timer set up there) there is no caller to
 * ask, and the installation's current grants alone decide, as for every other service (`assertPluginActionCurrent`): a plugin whose
 * installation is stopped, disabled, uninstalled or without the grants can neither read nor write. Inside another instance's action,
 * it is refused.
 */
export function createPluginOwnerFilesClient(manifest: PluginManifest, declaration: PluginOwnerFilesDeclaration,
  port: PluginOwnerFilesWriter, gate: PluginOwnerFilesGate, rootPath?: string): { client: PluginOwnerFilesClient } {
  const permissions = new Set(declaredPermissions(manifest));
  const permit = (permission: string) => {
    gate.assertActive();
    for (const required of ["storage:private", permission]) {
      if (!permissions.has(required)) throw new ActionError("actions.forbidden", "Plugin does not declare file access", { text_key: "common.error.forbidden" });
      gate.requireGrant(required);
    }
  };
  const check = (scope: ReturnType<typeof currentPluginInvocation>, permission: string, write: boolean) => {
    if (!scope) { permit(permission); return; }
    if (scope !== currentPluginInvocation() || !inPluginInstance(scope, gate)) {
      throw new ActionError("actions.forbidden", "File service requires the owning plugin or its original action", { text_key: "common.error.forbidden" });
    }
    if (write && pluginInvocationReadOnly(scope)) throw new ActionError("actions.forbidden", "A query cannot write files", { text_key: "common.error.forbidden" });
    if (("definition" in scope && !scope.definition.action.permissions.includes(permission)) || !scope.caller.permissions.includes(permission)) {
      throw new ActionError("actions.forbidden", "Action or caller lacks file access", { text_key: "common.error.forbidden" });
    }
    // The caller's own end first, then the instance's: a stopped or revoked instance says so in its own words (SHF-IO-S05), and only then
    // does its activation's end (C-09) refuse a call that would otherwise pass.
    scope.caller.signal?.throwIfAborted();
    permit(permission);
    scope.signal?.throwIfAborted();
    requireSynchronous(scope.caller.assert_authority_current?.(), "Final file authority check must be synchronous");
  };
  const read = () => check(currentPluginInvocation(), declaration.read_permission, false);
  const runWriter = async <Result>(run: (writer: PluginOwnerFilesWriter) => Result | PromiseLike<Result>, authorize: () => void): Promise<Result> => {
    let active = true;
    const current = () => {
      if (!active) throw new ActionError("actions.expired", "File write scope has expired", { text_key: "common.error.conflict" });
      authorize();
    };
    const writer = Object.freeze<PluginOwnerFilesWriter>({
      stat(relative) { current(); return port.stat(relative); },
      read(relative) { current(); return port.read(relative); },
      open(relative) { current(); return authorizedBlob(port.open(relative), current); },
      list(relative) { current(); return port.list(relative); },
      mkdir(relative) { current(); port.mkdir(relative); },
      writeFile(relative, bytes, mode) { current(); port.writeFile(relative, bytes, mode); },
      replaceFileAtomic(relative, bytes) { current(); port.replaceFileAtomic(relative, bytes); },
      copyFile(source, target) { current(); port.copyFile(source, target); },
      removeTree(relative) { current(); port.removeTree(relative); },
      setAccess(relative, access) { current(); port.setAccess(relative, access); },
    });
    // A code package's callback answers across the ExtensionHost, so it may be async: the writer lives until it settles, and every
    // writer call checks the installation, grants, cancellation and that the original call is still running, so nothing is written after
    // any of them ends (C-09). Each call is its own effect: what the callback wrote before stays, as when a synchronous callback throws.
    try { authorize(); return await run(writer); }
    finally { active = false; }
  };
  return { client: Object.freeze<PluginOwnerFilesClient>({
    rootPath() { read(); if (!rootPath) throw new ActionError("actions.unavailable", "File service has no local root", { text_key: "common.error.unavailable" }); return rootPath; },
    stat(relative) { read(); return port.stat(relative); },
    read(relative) { read(); return port.read(relative); },
    open(relative) {
      const scope = currentPluginInvocation();
      const current = () => check(scope ?? currentPluginInvocation(), declaration.read_permission, false);
      current();
      return authorizedBlob(port.open(relative), current);
    },
    list(relative) { read(); return port.list(relative); },
    async write<Result>(run: (writer: PluginOwnerFilesWriter) => Result | PromiseLike<Result>): Promise<Result> {
      const scope = currentPluginInvocation();
      const authorize = () => check(scope, declaration.write_permission, true);
      authorize();
      await awaitPluginEffect();
      authorize();
      return runWriter(run, authorize);
    },
  }) };
}
