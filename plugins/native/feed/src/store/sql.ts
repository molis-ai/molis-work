import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedChange } from "../application-support.js";
import type { PluginDatabaseReader, PluginDatabaseTransaction, PluginSqlValue } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * What Feed's store reads and writes through. Synchronous, like both sides of it: a project connection (`fromProjectConnection`) and the
 * project-database transaction a Runtime plugin is given. Every statement is passed with its parameters, so nothing here can keep a
 * prepared statement or a connection in a field; a Module built over a `FeedSql` holds the reference and does no I/O when it is made.
 */
export interface FeedSql {
  /** Mark a visible change inside the owning write. The runtime publishes only after commit. */
  changed?: FeedChange;
  get<Row = Record<string, unknown>>(sql: string, ...params: unknown[]): Row | undefined;
  all<Row = Record<string, unknown>>(sql: string, ...params: unknown[]): Row[];
  run(sql: string, ...params: unknown[]): { changes: number };
  /** Runs `operation` atomically and returns what it returns; a call inside another joins the outer one. */
  transaction<T>(operation: () => T): T;
}

/** The part of a project connection the adapter needs, written out so the store does not import the storage package. */
export interface SqliteHandle {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes: number | bigint };
  };
  transaction<T>(operation: () => T): (() => T) & { immediate(): T };
}

/**
 * Feed's database interface over a project connection. A handle with `transaction` gives the whole interface, with each transaction
 * taken immediately; one that can only prepare (a reader) gives the statements without it.
 */
export function fromProjectConnection(db: SqliteHandle): FeedSql;
export function fromProjectConnection(db: Pick<SqliteHandle, "prepare">): Omit<FeedSql, "transaction">;
export function fromProjectConnection(db: Pick<SqliteHandle, "prepare"> & Partial<SqliteHandle>): Omit<FeedSql, "transaction"> & Partial<Pick<FeedSql, "transaction">> {
  return {
    get: <Row>(sql: string, ...params: unknown[]) => db.prepare(sql).get(...params) as Row | undefined,
    all: <Row>(sql: string, ...params: unknown[]) => db.prepare(sql).all(...params) as Row[],
    run: (sql, ...params) => ({ changes: Number(db.prepare(sql).run(...params).changes) }),
    ...db.transaction ? { transaction: <T>(operation: () => T) => db.transaction!(operation).immediate() } : {},
  };
}

const values = (params: readonly unknown[]) => params as readonly PluginSqlValue[];

/**
 * Feed's reads outside a write: the plugin's read-only project database. The platform checks every statement against Feed's tables; a
 * write or a transaction through it is a mistake in Feed, not a request to the platform, so it is refused here with no statement sent.
 */
export function fromPluginReader(reader: PluginDatabaseReader): FeedSql {
  const refuse = (what: string): never => { throw new ActionError("actions.execution_failed", `Feed ${what} outside a write transaction`, { text_key: "common.error.internal" }); };
  return {
    get: <Row>(sql: string, ...params: unknown[]) => (reader.get(sql, values(params)) ?? undefined) as Row | undefined,
    all: <Row>(sql: string, ...params: unknown[]) => reader.all(sql, values(params)) as Row[],
    run: () => refuse("wrote"),
    transaction: () => refuse("opened a transaction"),
  };
}

/**
 * Feed's reads and writes inside the plugin's current project transaction. The transaction is already open, atomic and ended by the
 * platform, so `transaction` runs the operation in it as it is: the one `FeedSql` rule, that a call inside another joins the outer one.
 */
export function fromPluginTransaction(transaction: PluginDatabaseTransaction): FeedSql {
  return {
    get: <Row>(sql: string, ...params: unknown[]) => (transaction.get(sql, values(params)) ?? undefined) as Row | undefined,
    all: <Row>(sql: string, ...params: unknown[]) => transaction.all(sql, values(params)) as Row[],
    run: (sql, ...params) => ({ changes: Number(transaction.run(sql, values(params)).changes) }),
    transaction: <T>(operation: () => T) => operation(),
  };
}
