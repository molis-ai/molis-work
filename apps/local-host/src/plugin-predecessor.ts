import { SQLITE_BUSY_TIMEOUT_MS } from "@molis-ai/molis-work-storage";
import { constants, lstatSync, readdirSync, readSync, realpathSync } from "node:fs";
import { constants as bufferConstants } from "node:buffer";
import { join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlobSource } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import {
  capability,
  permissionScopeKey,
  permissionSubjectOf,
  type PermissionDecision,
  type PermissionScope,
  type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import type {
  PluginDatabaseReader,
  PluginManifest,
  PluginOwnerFileEntry,
  PluginOwnerFileInfo,
  PluginOwnerFilesReader,
  PluginPredecessorClient,
  PluginSqlRow,
  PluginSqlValue,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginUuid, pluginLibraryPath, pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { openHomeSqliteFile, OWNER_FILES_DIRECTORY, readDatabaseSpace, readStorageSpace } from "@molis-ai/molis-work-storage";
import { assertReadStatement } from "./plugin-database-client.js";
import { authorizedBlob } from "@molis-ai/molis-work-plugin-runtime";
import { ownerFileBlob, ownerFileErrors, ownerFileNode, ownerFileSegments, unsafeOwnerFile, withOwnerFile } from "./plugin-owner-files.js";
import { ownerFilesRoot } from "./plugin-owner-files.js";

/** Inputs for opening `services.predecessor` on a plugin activation (S14, S-predecessor-read). */
export interface PluginPredecessorOptions {
  readonly home: string;
  readonly partitionId: string | null;
  readonly manifest: PluginManifest;
  readonly assertActive: () => void;
  readonly lifetime: AbortSignal;
  readonly permissions: UnifiedPermissionService | undefined;
}

/** Live predecessor handle owned by one plugin activation; disposed on revoke, disable, or stop (C-09). */
export interface PluginPredecessorHandle {
  readonly client: PluginPredecessorClient;
  dispose(): void;
}

const isExplicitGrant = (decision: PermissionDecision): boolean =>
  decision.verdict === "allow" && (decision.via === "action_as_grant" || decision.via === "persistent_grant");

function readPlainFile(file: string): Uint8Array {
  return withOwnerFile(file, constants.O_RDONLY, "file", fd => {
    const parts: Buffer[] = [];
    let total = 0;
    for (;;) {
      const part = Buffer.allocUnsafe(65_536);
      const size = readSync(fd, part);
      if (!size) break;
      total += size;
      if (total > bufferConstants.MAX_LENGTH) throw ownerFileErrors.owner_file_invalid("Predecessor file exceeds the buffer size limit", { key: "workbench.plugin-owner-files.error.too-large" });
      parts.push(part.subarray(0, size));
    }
    return Buffer.concat(parts, total);
  });
}

function assertRealDirectory(directory: string): void {
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory() || realpathSync(directory) !== directory) {
    throw unsafeOwnerFile();
  }
}

function assertOptionalPlainFile(file: string): void {
  const stat = ownerFileNode(file);
  if (!stat) return;
  if (!stat.isFile() || realpathSync(file) !== file) throw unsafeOwnerFile();
}

function buildPredecessorGrantChecker(
  permissions: UnifiedPermissionService,
  options: PluginPredecessorOptions,
  oldUuid: string,
) {
  const principal = { kind: "plugin", plugin_uuid: options.manifest.plugin_uuid } as const;
  const scope: PermissionScope = options.partitionId === null ? { kind: "home" } : { kind: "partition", partitionId: options.partitionId };
  const scopeKey = permissionScopeKey(scope);
  const subject = permissionSubjectOf(principal);
  const subjectKey = pluginSubjectKey(options.manifest.plugin_uuid);
  const requiredCapability = capability.readPredecessor(oldUuid);
  const isHomeScoped = options.manifest.runtime?.scope === "home";

  const homeGrantState = (): "allow" | "deny" | "none" => {
    if ("listGrantsSync" in permissions && typeof permissions.listGrantsSync === "function") {
      const rows = (permissions as Pick<LocalPermissionService, "listGrantsSync">).listGrantsSync({
        scopeKey: "home", subjectKey, capabilityPrefix: requiredCapability,
      }).filter(row => row.capability === requiredCapability);
      if (rows.some(row => row.effect === "deny")) return "deny";
      if (rows.some(row => row.effect === "allow" && (row.origin === "action_as_grant" || row.origin === "explicit_grant"))) return "allow";
      return "none";
    }
    const decision = permissions.check({ scope: { kind: "home" }, subject, caller: { principal, project_id: options.partitionId }, capability: requiredCapability, effect: "read" });
    if (isExplicitGrant(decision)) return "allow";
    if (decision.verdict === "deny" && decision.reasonKey === "permissions.deny.explicit") return "deny";
    return "none";
  };

  const checkGrant = (): boolean => {
    const decision = permissions.check({ scope, subject, caller: { principal, project_id: options.partitionId }, capability: requiredCapability, effect: "read" });
    if (isExplicitGrant(decision)) return !(options.partitionId !== null && isHomeScoped && homeGrantState() === "deny");
    if (options.partitionId === null || !isHomeScoped) return false;
    // Fail closed: only fall back to Home-scoped consent when the partition check passed every other floor (C-09, C-03, explicit deny, cross-space, etc.)
    // and refused solely because no partition-scoped predecessor grant was held (`permissions.deny.predecessor_not_held`).
    if (decision.verdict !== "deny" || decision.reasonKey !== "permissions.deny.predecessor_not_held") return false;
    return homeGrantState() === "allow";
  };

  return { scopeKey, subjectKey, requiredCapability, checkGrant };
}

function resolvePredecessorPartitionRoot(home: string, partitionId: string | null): string | null {
  const root = ownerFilesRoot(home, partitionId);
  const stat = lstatSync(root, { throwIfNoEntry: false });
  if (!stat) return null;
  if (stat.isSymbolicLink() || !stat.isDirectory() || realpathSync(root) !== root) throw unsafeOwnerFile();
  return root;
}

function walkPredecessorTarget(base: string, relative: string): { path: string; stat: ReturnType<typeof ownerFileNode> } {
  const parts = ownerFileSegments(relative);
  let current = base;
  for (let index = 0; index < parts.length - 1; index += 1) {
    current = join(current, parts[index]!);
    const stat = ownerFileNode(current);
    if (!stat) return { path: join(base, ...parts), stat: null };
    if (!stat.isDirectory()) throw unsafeOwnerFile();
  }
  const targetPath = join(current, parts[parts.length - 1]!);
  return { path: targetPath, stat: ownerFileNode(targetPath) };
}

function createPredecessorFilesReader(home: string, partitionId: string | null, oldUuid: string, assertPermitted: () => void): PluginOwnerFilesReader | null {
  let hasInitialFilesEntry = false;
  try {
    hasInitialFilesEntry = lstatSync(join(ownerFilesRoot(home, partitionId), OWNER_FILES_DIRECTORY, oldUuid), { throwIfNoEntry: false }) !== undefined;
  } catch { hasInitialFilesEntry = false; }
  if (!hasInitialFilesEntry) return null;

  const resolveFilesBase = (): string | null => {
    const root = resolvePredecessorPartitionRoot(home, partitionId);
    if (!root) return null;
    const ownerFilesDir = join(root, OWNER_FILES_DIRECTORY);
    const dirStat = lstatSync(ownerFilesDir, { throwIfNoEntry: false });
    if (!dirStat) return null;
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory() || realpathSync(ownerFilesDir) !== ownerFilesDir) throw unsafeOwnerFile();
    const base = join(ownerFilesDir, oldUuid);
    const baseStat = ownerFileNode(base);
    if (!baseStat) return null;
    if (!baseStat.isDirectory() || realpathSync(base) !== base) throw unsafeOwnerFile();
    return base;
  };

  return Object.freeze<PluginOwnerFilesReader>({
    stat(relative: string): PluginOwnerFileInfo | null {
      assertPermitted();
      const base = resolveFilesBase();
      if (!base) return null;
      if (relative === "") return { kind: "directory" };
      const { stat } = walkPredecessorTarget(base, relative);
      return !stat ? null : stat.isFile() ? { kind: "file", byte_length: stat.size } : { kind: "directory" };
    },
    read(relative: string): Uint8Array | null {
      assertPermitted();
      const base = resolveFilesBase();
      if (!base) return null;
      const { path, stat } = walkPredecessorTarget(base, relative);
      if (!stat) return null;
      if (!stat.isFile()) throw unsafeOwnerFile();
      return readPlainFile(path);
    },
    open(relative: string): BlobSource | null {
      assertPermitted();
      const inspect = () => {
        const base = resolveFilesBase();
        const target = base ? walkPredecessorTarget(base, relative) : { path: "", stat: null };
        if (target.stat && !target.stat.isFile()) throw unsafeOwnerFile();
        return target;
      };
      const { stat } = inspect();
      return stat && authorizedBlob(ownerFileBlob(stat, inspect), assertPermitted);
    },
    list(relative: string): readonly PluginOwnerFileEntry[] {
      assertPermitted();
      const base = resolveFilesBase();
      if (!base) return [];
      let directory = base;
      if (relative !== "") {
        const { path, stat } = walkPredecessorTarget(base, relative);
        if (!stat) return [];
        if (!stat.isDirectory()) throw unsafeOwnerFile();
        directory = path;
      }
      return withOwnerFile(directory, constants.O_RDONLY, "directory", () =>
        readdirSync(directory).sort().map(name => {
          const entryStat = ownerFileNode(join(directory, name));
          if (!entryStat) throw unsafeOwnerFile();
          return { name, kind: entryStat.isDirectory() ? "directory" as const : "file" as const };
        }),
      );
    },
  });
}

type OpenedPredecessorDb = { readonly file: string; readonly db: ReturnType<typeof openHomeSqliteFile>; readonly reader: PluginDatabaseReader };

function openPredecessorDatabase(
  home: string,
  partitionId: string | null,
  oldUuid: string,
  openedDatabases: Set<ReturnType<typeof openHomeSqliteFile>>,
  getCached: () => OpenedPredecessorDb | null,
  setCached: (next: OpenedPredecessorDb) => void,
  assertPermitted: () => void,
): PluginDatabaseReader | null {
  assertPermitted();
  const root = resolvePredecessorPartitionRoot(home, partitionId);
  if (!root) return null;
  const librariesDir = join(root, "libraries");
  if (!lstatSync(librariesDir, { throwIfNoEntry: false })) return null;
  assertRealDirectory(librariesDir);

  const dbFile = join(root, pluginLibraryPath(oldUuid));
  const dbStat = ownerFileNode(dbFile);
  if (!dbStat) return null;
  if (!dbStat.isFile() || realpathSync(dbFile) !== dbFile) throw unsafeOwnerFile();
  assertOptionalPlainFile(`${dbFile}-wal`);
  assertOptionalPlainFile(`${dbFile}-shm`);

  const cached = getCached();
  if (cached && cached.file === dbFile && openedDatabases.has(cached.db)) return cached.reader;

  const db = openHomeSqliteFile(dbFile, { readOnly: true });
  let kept = false;
  try {
    // C-11: verify the predecessor database belongs to this Home's exact StorageSpace before allowing any read.
    const expected = readStorageSpace(home);
    const actual = readDatabaseSpace(db);
    if (!expected || !actual || JSON.stringify(expected) !== JSON.stringify(actual)) {
      throw new ActionError("actions.forbidden", "Predecessor database is not bound to the current space", { text_key: "common.error.forbidden" });
    }
    db.exec(`PRAGMA query_only = ON; PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
    openedDatabases.add(db);
    kept = true;
  } finally {
    if (!kept) try { db.close(); } catch { /* ignore */ }
  }

  const runRead = <Result>(sql: string, run: () => Result): Result => {
    assertPermitted();
    if (!openedDatabases.has(db)) throw new ActionError("actions.forbidden", "Predecessor database reader is closed", { text_key: "common.error.forbidden" });
    assertReadStatement(sql);
    return run();
  };
  const reader = Object.freeze<PluginDatabaseReader>({
    get(sql: string, parameters: readonly PluginSqlValue[] = []): PluginSqlRow | null {
      return runRead(sql, () => { const row = db.prepare(sql).get(...parameters) as PluginSqlRow | undefined; return row ? { ...row } : null; });
    },
    all(sql: string, parameters: readonly PluginSqlValue[] = []): PluginSqlRow[] {
      return runRead(sql, () => (db.prepare(sql).all(...parameters) as PluginSqlRow[]).map(row => ({ ...row })));
    },
  });
  setCached({ file: dbFile, db, reader });
  return reader;
}

/**
 * Opens read-only access to the predecessor plugin's partition library and owner files (`services.predecessor`, S14).
 *
 * Security invariants enforced (`S-predecessor-read`):
 * - C-10: Requires an explicit lasting `plugin:read-predecessor:<oldUuid>` grant (`action_as_grant` or `persistent_grant`; never
 *   `scope_default`), and derives paths strictly from the current activation's own partition root + `manifest.supersedes`.
 * - C-09: Subscribes to `permissions.onRevoked` and `lifetime`; revocation, disablement, or stop immediately closes all opened SQLite
 *   handles and refuses every further read on already-held `database()` and `files` handles with zero reads.
 * - C-03: Rejects symlinks, hardlinks (`nlink > 1`), special nodes, and path traversal on every segment and opens files with `O_NOFOLLOW`.
 * - C-12: Opens SQLite with `readOnly: true` (`SQLITE_OPEN_READONLY`) + `PRAGMA query_only = ON` + WAL-compatible busy timeout, and
 *   validates every query via `assertReadStatement` (single SELECT/WITH, no ATTACH/PRAGMA/write).
 */
export function pluginPredecessorFor(options: PluginPredecessorOptions): PluginPredecessorHandle | undefined {
  const oldUuid = options.manifest.supersedes;
  if (!oldUuid || !isPluginUuid(oldUuid) || oldUuid === options.manifest.plugin_uuid) return undefined;
  const permissions = options.permissions;
  if (!permissions || options.lifetime.aborted) return undefined;

  const { scopeKey, subjectKey, requiredCapability, checkGrant } = buildPredecessorGrantChecker(permissions, options, oldUuid);
  if (!checkGrant()) return undefined;

  let disposed = false, revoked = false;
  const openedDatabases = new Set<ReturnType<typeof openHomeSqliteFile>>();
  let cachedDatabase: OpenedPredecessorDb | null = null;
  const closeAllDatabases = () => {
    cachedDatabase = null;
    for (const db of openedDatabases) { try { db.close(); } catch { /* best-effort close on revoke/dispose */ } }
    openedDatabases.clear();
  };
  const stopRevoked = permissions.onRevoked(event => {
    if (event.subjectKey !== subjectKey) return;
    if (event.scopeKey !== scopeKey && event.scopeKey !== "home") return;
    if (event.capability !== requiredCapability && event.capability !== "*") return;
    revoked = true;
    closeAllDatabases();
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopRevoked();
    options.lifetime.removeEventListener("abort", dispose);
    closeAllDatabases();
  };
  options.lifetime.addEventListener("abort", dispose, { once: true });

  const assertPermitted = () => {
    if (disposed || revoked || options.lifetime.aborted) {
      closeAllDatabases();
      throw new ActionError("actions.forbidden", "Predecessor read access ended", { text_key: "workbench.plugin-predecessor.error.no-access" });
    }
    options.assertActive();
    if (!checkGrant()) {
      revoked = true;
      closeAllDatabases();
      throw new ActionError("actions.forbidden", "Predecessor read grant is no longer held", { text_key: "workbench.plugin-predecessor.error.no-access" });
    }
  };

  return {
    client: Object.freeze<PluginPredecessorClient>({
      plugin_uuid: oldUuid,
      database: () => openPredecessorDatabase(options.home, options.partitionId, oldUuid, openedDatabases, () => cachedDatabase, next => { cachedDatabase = next; }, assertPermitted),
      files: createPredecessorFilesReader(options.home, options.partitionId, oldUuid, assertPermitted),
    }),
    dispose,
  };
}
