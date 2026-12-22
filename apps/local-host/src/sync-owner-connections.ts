import { AsyncLocalStorage } from "node:async_hooks";
import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginOwnerFilesDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SyncDocumentStorage } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { partitionedReplica, type SyncRegistration } from "@molis-ai/molis-work-module-sync-replication";
import { createSyncConflictIndex } from "@molis-ai/molis-work-plugin-sdk";
import { onHeldHomeSqliteReleased } from "@molis-ai/molis-work-storage";
import { forwardConflictPages, registerPartitionConflictPages } from "@molis-ai/molis-work-sync-journal";
import { openPluginOwnerFiles, ownerFileHasCode, ownerFileNode, ownerFilePaths } from "./plugin-owner-files.js";

// ── Owner database connection pool per sync cycle ────────────────────────────────────────────────────────────────────

type Connection = { close(): void };
interface Scope { connections: Set<Connection>; closed: boolean }
const current = new AsyncLocalStorage<Scope>();

/** A queued cycle (including its concurrent collection pulls) owns only raw storage handles.
 * Replicas, grants and policy revisions are acquired again by each operation. */
export async function withSyncOwnerConnections<T>(home: string, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const scope: Scope = { connections: new Set(), closed: false };
  const closeErrors: unknown[] = [];
  const close = () => {
    if (scope.closed) return;
    scope.closed = true;
    for (const db of scope.connections) {
      try { db.close(); } catch (error) { closeErrors.push(error); }
    }
    scope.connections.clear();
  };
  const release = onHeldHomeSqliteReleased(covers => { if (covers(home)) close(); });
  const abort = () => queueMicrotask(close);
  signal.addEventListener("abort", abort, { once: true });
  try { return await current.run(scope, run); }
  finally {
    signal.removeEventListener("abort", abort); release(); close();
    if (closeErrors.length) throw new AggregateError(closeErrors, "Closing sync owner databases failed");
  }
}

/** Each factory belongs to a specific trusted owner. Outside a cycle the caller releases its own borrow. */
export function syncOwnerConnection<T extends Connection>() {
  const entries = new WeakMap<Scope, Map<string, { db: T; identity?: string }>>();
  return (key: string, open: () => T, file?: string) => {
    const scope = current.getStore();
    if (!scope) {
      const db = open();
      return { db, release: () => db.close() };
    }
    if (scope.closed) throw new Error("SYNC_CYCLE_CLOSED");
    let byKey = entries.get(scope);
    if (!byKey) entries.set(scope, byKey = new Map());
    const identity = () => {
      const stat = file && statSync(file, { throwIfNoEntry: false });
      return stat ? stat.dev + "/" + stat.ino : undefined;
    };
    let entry = byKey.get(key);
    if (entry && file && (!entry.identity || entry.identity !== identity())) throw new Error("SYNC_OWNER_DATABASE_CHANGED");
    if (!entry) {
      const db = open();
      scope.connections.add(db);
      entry = { db, identity: identity() };
      byKey.set(key, entry);
    }
    return { db: entry.db, release() {} };
  };
}

// ── Document files, conflict partition paging, and status revision stamps ────────────────────────────────────────────

/** Reuse the owner-file boundary; a document binding never accepts an absolute destination. */
export function syncDocumentFiles(base: string, declaration: PluginOwnerFilesDeclaration, read: () => void, write: () => void): NonNullable<SyncDocumentStorage["files"]> {
  const paths = ownerFilePaths(base, declaration), files = openPluginOwnerFiles(base, declaration);
  return Object.freeze({
    stat(relative: string) { read(); const { stat } = paths.inspect(relative); return stat ? { kind: stat.isFile() ? "file" as const : "directory" as const, size: stat.size, modifiedAt: stat.mtimeMs } : null; },
    read(relative: string) { read(); return files.read(relative); },
    list(relative: string) {
      read(); const target = paths.inspect(relative, "directory"); if (!target.stat) return [];
      return readdirSync(target.path).sort().map(name => {
        read();
        try { const stat = ownerFileNode(join(target.path, name)); return { name, kind: stat?.isDirectory() ? "directory" as const : stat?.isFile() ? "file" as const : "unsafe" as const }; }
        catch (error) { if (ownerFileHasCode(error, "host.owner_file_unsafe")) return { name, kind: "unsafe" as const }; throw error; }
      });
    },
    create(relative: string, bytes: Uint8Array) { write(); files.writeFile(relative, bytes, "create"); },
    removeFile(relative: string) { write(); const target = paths.inspect(relative, "file"); if (target.stat) { write(); unlinkSync(paths.inspect(relative, "file").path); } },
  });
}

const conflictPartitionFilter = new AsyncLocalStorage<string>();
export function withConflictPartition<T>(id: string | null, run: () => T): T {
  return id === null ? run() : conflictPartitionFilter.run(id, run);
}
export function pagedPartitionedReplica(options: Parameters<typeof partitionedReplica>[0] & { singlePartitionBinaryOrder?: boolean; partitionTitle?(id: string): string }) {
  return registerPartitionConflictPages(partitionedReplica(options), {
    ...options,
    partitions() {
      const allowed = options.partitions(), id = conflictPartitionFilter.getStore();
      if (id === undefined) return allowed;
      if (!allowed.includes(id)) throw new ActionError("actions.forbidden", "Project sync collection unavailable", { text_key: "common.error.forbidden" });
      return [id];
    },
  });
}

export function fileStamp(path: string, database = false) {
  const file = statSync(path, { bigint: true, throwIfNoEntry: false });
  return file ? [file.dev, file.ino, file.mode, file.uid, file.gid, file.size, database ? "" : file.ctimeNs, file.mtimeNs].join("/") : "-";
}
// SQLite opens reapply the same file mode. ctime changes even when content and access do not.
export const databaseStamp = (path: string) => [path, ...["", "-wal", "-journal"].map(suffix => fileStamp(path + suffix, true))];

/** Only verified library bindings supply detached observers. They contain file/permission
 * identities and an optional owner token, never a callable business adapter or a database lease. */
export const passiveSyncRevisions = new WeakMap<SyncReplicaAdapter, (check: (permission: string) => void) => string | null>();

/** One metadata index per registration. Its reader uses the current borrow, never a retained handle. */
export function versionedSyncRegistration(registration: SyncRegistration, settingsRevision: () => string | null, check: () => void): SyncRegistration & { settingsRevision(): string | null } {
  const read = createSyncConflictIndex(settingsRevision);
  return { ...registration, settingsRevision,
    withReplica<T>(run: (replica: SyncReplicaAdapter) => T) {
      return registration.withReplica(replica => {
        let active = true;
        try {
          return run(forwardConflictPages(replica, { ...replica, conflictWindow(query) {
            if (!active) throw new Error("SYNC_OWNER_BORROW_CLOSED");
            check();
            const result = read(query, () => replica.conflicts());
            check();
            return result;
          } }));
        } finally { active = false; }
      });
    },
  };
}
