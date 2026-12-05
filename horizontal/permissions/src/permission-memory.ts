import { DatabaseSync } from "node:sqlite";
import type { PermissionDatabase } from "./permission-service.js";
import { PERMISSIONS_HOME_TABLES } from "./permission-schema.js";

/**
 * A permission library of its own in memory, for a Host that holds nothing of the person's (no Home): the same table and rules as the
 * Home's, gone when the Host closes it. The service owns its library here, so the App that composes the Host never opens a database itself.
 */
export function memoryPermissionDatabase(): { readonly database: PermissionDatabase; close(): void } {
  const library = new DatabaseSync(":memory:");
  library.exec(PERMISSIONS_HOME_TABLES.schema);
  return { database: work => work(library), close: () => library.close() };
}
