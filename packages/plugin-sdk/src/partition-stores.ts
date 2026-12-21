import { randomBytes } from "node:crypto";
import {
  ActionError,
  type ActionAvailability,
  type ActionExecutionContext,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PluginDatabase,
  PluginDatabaseReader,
  PluginDatabaseTransaction,
  PluginModelClient,
  PluginSqlValue,
} from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * Shared read/write store bridge for a partition-backed plugin: reads run over a read-only handle that refuses writes,
 * and writes wait for `caller.beforeEffect()` inside a single database transaction.
 */
export interface PartitionStores<
  S,
  Caller extends Pick<ActionExecutionContext, "beforeEffect"> = Pick<ActionExecutionContext, "beforeEffect">,
> {
  read<T>(run: (store: S) => T): T;
  write<T>(caller: Caller, run: (store: S) => T): Promise<T>;
}

export interface PartitionStoresOptions<
  S,
  Caller extends Pick<ActionExecutionContext, "beforeEffect"> = Pick<ActionExecutionContext, "beforeEffect">,
> {
  /** Diagnostic label used in internal read-only write refusal messages (never shown to users). */
  readonly label?: string;
  /** Optional post-commit hook invoked after `database.transaction(...)` settles cleanly. */
  readonly afterWrite?: (caller: Caller, store: S) => void;
}

/** Wrap a `PluginDatabaseReader` as a `PluginDatabaseTransaction` whose write methods throw an internal refusal. */
export function readOnlyPluginDatabase(database: PluginDatabaseReader, label = "plugin"): PluginDatabaseTransaction {
  return {
    get: (sql, parameters) => database.get(sql, parameters),
    all: (sql, parameters) => database.all(sql, parameters),
    run: () => {
      throw new ActionError("actions.execution_failed", `Cannot write through a read-only ${label} store`, {
        text_key: "common.error.internal",
      });
    },
    savepoint: () => {
      throw new ActionError("actions.execution_failed", `Cannot open a savepoint through a read-only ${label} store`, {
        text_key: "common.error.internal",
      });
    },
  };
}

/** Build a read/write partition store facade backed by `context.services.database`. */
export function createPartitionStores<
  S,
  Caller extends Pick<ActionExecutionContext, "beforeEffect"> = Pick<ActionExecutionContext, "beforeEffect">,
>(
  database: PluginDatabase,
  open: (db: PluginDatabaseTransaction, readonly: boolean) => S,
  options?: PartitionStoresOptions<S, Caller>,
): PartitionStores<S, Caller> {
  const readOnly = readOnlyPluginDatabase(database, options?.label);
  return {
    read: <T>(run: (store: S) => T): T => run(open(readOnly, true)),
    async write<T>(caller: Caller, run: (store: S) => T): Promise<T> {
      let opened: S | undefined;
      const result = await database.transaction(
        () => caller.beforeEffect(),
        transaction => {
          opened = open(transaction, false);
          return run(opened);
        },
      );
      if (options?.afterWrite && opened !== undefined) options.afterWrite(caller, opened);
      return result;
    },
  };
}

/** Adapt an externally owned store helper (tests or maintenance) to the same `beforeEffect()` write boundary. */
export function ownPartitionStores<
  S,
  Caller extends Pick<ActionExecutionContext, "beforeEffect"> = Pick<ActionExecutionContext, "beforeEffect">,
>(withStore: <T>(run: (store: S) => T) => T): PartitionStores<S, Caller> {
  return {
    read: withStore,
    async write(caller, run) {
      await caller.beforeEffect();
      return withStore(run);
    },
  };
}

/** Report text-model availability with the canonical `actions.model_required` fallback when no model service is attached. */
export function modelAvailabilityOf(
  model: Pick<PluginModelClient, "availability"> | undefined,
  reason: string,
): ActionAvailability {
  return model?.availability() ?? {
    available: false,
    code: "actions.model_required",
    reason,
    text_key: "common.error.model-required",
  };
}

/** Build a comma-separated list of `count` positional SQL `?` placeholders (`0` -> `""`, `3` -> `"?, ?, ?"`). */
export function sqlPlaceholders(count: number): string {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError(`SQL placeholder count must be a non-negative safe integer, got ${count}`);
  }
  return count === 0 ? "" : `${"?, ".repeat(count - 1)}?`;
}

const SQL_IDENTIFIER = /^[a-z_][a-z0-9_]*$/u;

function assertSqlIdentifier(name: string, role: string): string {
  if (!SQL_IDENTIFIER.test(name)) throw new TypeError(`Invalid SQL identifier for ${role}: ${name}`);
  return name;
}

export interface CreationTokenErrors {
  /** Thrown when the supplied token is empty or blank (defaults to `invalidToken`). */
  readonly missingToken?: () => Error;
  /** Thrown when the token is absent, mismatched, or fails atomic single-row deletion. */
  readonly invalidToken: () => Error;
  /** Thrown when the record's current version differs from the recorded creation version. */
  readonly edited: (createdVersion: number) => Error;
}

export interface CreationTokenStoreOptions {
  readonly table: string;
  readonly idColumn: string;
  readonly versionColumn: string;
  readonly tokenColumn?: string;
  readonly createdAtColumn?: string;
  /** Optional owner/scope column enforced on insert, lookup, consumption, and cleanup. */
  readonly scopeColumn?: string;
  readonly errors: CreationTokenErrors;
}

export interface CreationTokenConsumeOptions {
  /** Scope value required whenever `scopeColumn` is configured. */
  readonly scope?: string;
  /** Read the current record version (and enforce domain preconditions) after token validation and before atomic token deletion. */
  readonly readCurrentVersion: (createdVersion: number) => number;
}

export interface CreationTokenStore {
  /** Mint a 256-bit base64url creation token and insert it into the creations ledger (`C-08`). */
  keep(
    db: Pick<PluginDatabaseTransaction, "run">,
    id: string,
    version: number,
    options?: { readonly scope?: string; readonly createdAt?: string },
  ): string;
  /**
   * Verify a one-time creation token, confirm the record is still at its creation version, and atomically delete
   * the token row asserting `changes === 1` (`C-08`). Returns the verified creation version.
   */
  consume(
    db: Pick<PluginDatabaseTransaction, "get" | "run">,
    id: string,
    token: string,
    options: CreationTokenConsumeOptions,
  ): number;
  /** Remove any remaining creation tokens for `id` (for example during normal record deletion). */
  clear(db: Pick<PluginDatabaseTransaction, "run">, id: string, scope?: string): void;
}

/**
 * Single source of truth for the `C-08` one-time `creation_token` undo-on-create protocol:
 * mints a 32-byte `base64url` token on create, checks identity + optional scope + unchanged version, and
 * atomically deletes the token row while verifying `changes === 1`.
 */
export function createCreationTokenStore(options: CreationTokenStoreOptions): CreationTokenStore {
  const table = assertSqlIdentifier(options.table, "table");
  const idColumn = assertSqlIdentifier(options.idColumn, "idColumn");
  const versionColumn = assertSqlIdentifier(options.versionColumn, "versionColumn");
  const tokenColumn = assertSqlIdentifier(options.tokenColumn ?? "token", "tokenColumn");
  const createdAtColumn = assertSqlIdentifier(options.createdAtColumn ?? "created_at", "createdAtColumn");
  const scopeColumn = options.scopeColumn === undefined ? undefined : assertSqlIdentifier(options.scopeColumn, "scopeColumn");
  const { errors } = options;

  const insertSql = scopeColumn
    ? `INSERT INTO ${table} (${tokenColumn}, ${idColumn}, ${scopeColumn}, ${versionColumn}, ${createdAtColumn}) VALUES (?, ?, ?, ?, ?)`
    : `INSERT INTO ${table} (${tokenColumn}, ${idColumn}, ${versionColumn}, ${createdAtColumn}) VALUES (?, ?, ?, ?)`;
  const selectSql = scopeColumn
    ? `SELECT ${idColumn}, ${scopeColumn}, ${versionColumn} FROM ${table} WHERE ${tokenColumn} = ?`
    : `SELECT ${idColumn}, ${versionColumn} FROM ${table} WHERE ${tokenColumn} = ?`;
  const consumeSql = scopeColumn
    ? `DELETE FROM ${table} WHERE ${tokenColumn} = ? AND ${idColumn} = ? AND ${scopeColumn} = ?`
    : `DELETE FROM ${table} WHERE ${tokenColumn} = ? AND ${idColumn} = ?`;
  const clearSql = scopeColumn
    ? `DELETE FROM ${table} WHERE ${idColumn} = ? AND ${scopeColumn} = ?`
    : `DELETE FROM ${table} WHERE ${idColumn} = ?`;

  const requireScope = (scope: string | undefined): string => {
    if (scope === undefined) throw new TypeError(`Creation token store for ${table} requires a scope value for ${scopeColumn}`);
    return scope;
  };

  return {
    keep(db, id, version, keepOptions) {
      const token = randomBytes(32).toString("base64url");
      const createdAt = keepOptions?.createdAt ?? new Date().toISOString();
      const params: PluginSqlValue[] = scopeColumn
        ? [token, id, requireScope(keepOptions?.scope), version, createdAt]
        : [token, id, version, createdAt];
      db.run(insertSql, params);
      return token;
    },
    consume(db, id, token, consumeOptions) {
      if (typeof token !== "string" || !token.trim()) {
        throw (errors.missingToken ?? errors.invalidToken)();
      }
      const scope = scopeColumn ? requireScope(consumeOptions.scope) : undefined;
      const row = db.get(selectSql, [token]);
      if (!row || String(row[idColumn]) !== id || (scopeColumn !== undefined && String(row[scopeColumn]) !== scope)) {
        throw errors.invalidToken();
      }
      const createdVersion = Number(row[versionColumn]);
      const currentVersion = consumeOptions.readCurrentVersion(createdVersion);
      if (currentVersion !== createdVersion) {
        throw errors.edited(createdVersion);
      }
      const consumeParams: PluginSqlValue[] = scopeColumn ? [token, id, scope!] : [token, id];
      const consumed = db.run(consumeSql, consumeParams);
      if (Number(consumed.changes) !== 1) {
        throw errors.invalidToken();
      }
      return createdVersion;
    },
    clear(db, id, scope) {
      const params: PluginSqlValue[] = scopeColumn ? [id, requireScope(scope)] : [id];
      db.run(clearSql, params);
    },
  };
}
