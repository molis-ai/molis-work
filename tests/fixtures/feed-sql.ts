import type { FeedSql } from "@molis-ai/molis-work-plugin-feed/store";

/** Minimal SQLite handle shape accepted by the test-only `fromProjectConnection` adapter. */
export interface SqliteHandle {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes: number | bigint };
  };
  transaction<T>(operation: () => T): (() => T) & { immediate(): T };
}

/**
 * Test-only FeedSql adapter over a direct project SQLite connection.
 * Production Feed runs solely through `fromPluginReader` / `fromPluginTransaction`.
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
