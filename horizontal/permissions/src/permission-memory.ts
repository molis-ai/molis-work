import { DatabaseSync } from "node:sqlite";
import type { PermissionDatabase } from "./permission-service.js";
import { PERMISSIONS_HOME_TABLES } from "./permission-schema.js";

/**
 * A permission library of its own in memory, for a Host that holds nothing of the person's (no Home): the same table and rules as the
 * Home's, gone when the Host closes it. The service owns its library here, so the App that composes the Host never opens a database itself.
 * The library opens at the first question, not when the Host is built: a forwarding process (a stdio MCP, the CLI) asks the resident Host's
 * service for every call and so never opens one, which keeps it off every SQLite library (C-12).
 */
export function memoryPermissionDatabase(): { readonly database: PermissionDatabase; close(): void } {
  let library: DatabaseSync | undefined, closed = false;
  const open = () => {
    if (closed) throw new Error("The Host's permission library is closed");
    if (library) return library;
    library = new DatabaseSync(":memory:");
    library.exec(PERMISSIONS_HOME_TABLES.schema);
    return library;
  };
  return { database: work => work(open()), close: () => { closed = true; library?.close(); } };
}
