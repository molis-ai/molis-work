import { lstatSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const hasSidecar = (path: string) => ["-wal", "-shm", "-journal"].some(suffix => lstatSync(path + suffix, { throwIfNoEntry: false }) !== undefined);

/** A connection that cannot write, and leaves no side files behind when the store is closed (a read-only open of a WAL store does otherwise). */
function readOnlyConnection(path: string): DatabaseSync {
  const location = pathToFileURL(path);
  if (!hasSidecar(path)) location.searchParams.set("immutable", "1");
  return new DatabaseSync(location.href, { readOnly: true });
}

/** Reads a store without writing it, and without leaving side files behind on a closed WAL store. */
export function readSqliteStore<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = readOnlyConnection(path);
  try { return read(db); }
  finally { db.close(); }
}
