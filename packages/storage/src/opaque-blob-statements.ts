import type { SqliteDatabase } from "./sqlite.js";

/**
 * The row statements on the Home's `opaque_blobs` table, which this package creates (schema.ts). Callers that keep sealed
 * records there (the search evidence layer) build their own semantics on these; the table's SQL stays with its owner.
 */
export function prepareOpaqueBlobStatements(db: SqliteDatabase) {
  return {
    /** The database clock in whole milliseconds, read as `now_ms`. */
    readNowMs: db.prepare("SELECT CAST(unixepoch('now', 'subsec') * 1000 AS INTEGER) AS now_ms"),
    /** (namespace, key) → { opaque, cas_token } */
    readRow: db.prepare("SELECT opaque, cas_token FROM opaque_blobs WHERE namespace = ? AND key = ?"),
    /** (namespace, key, opaque, cas_token); no change when the key is taken. */
    insertIgnore: db.prepare("INSERT OR IGNORE INTO opaque_blobs (namespace, key, opaque, cas_token) VALUES (?, ?, ?, ?)"),
    /** (opaque, new cas_token, namespace, key, expected cas_token) */
    updateCas: db.prepare("UPDATE opaque_blobs SET opaque = ?, cas_token = ? WHERE namespace = ? AND key = ? AND cas_token = ?"),
    /** (namespace, key, expected cas_token) */
    deleteCas: db.prepare("DELETE FROM opaque_blobs WHERE namespace = ? AND key = ? AND cas_token = ?"),
    /** (namespace) → { key, cas_token }[] */
    listKeys: db.prepare("SELECT key, cas_token FROM opaque_blobs WHERE namespace = ?"),
    /** (namespace, after key, limit) → { key, opaque, cas_token }[] in binary key order */
    scanPage: db.prepare("SELECT key, opaque, cas_token FROM opaque_blobs WHERE namespace = ? AND key > ? ORDER BY key COLLATE BINARY LIMIT ?"),
    /** (namespace, limit) → { key, opaque, cas_token }[] in binary key order */
    scanFirst: db.prepare("SELECT key, opaque, cas_token FROM opaque_blobs WHERE namespace = ? ORDER BY key COLLATE BINARY LIMIT ?"),
  };
}
