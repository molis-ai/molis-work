import { listProjectRoots, writeProjectRoot } from "@molis-ai/molis-work-module-projects";
import { LocalProjectDatabase } from "./project-database.js";
import { catalogErrors } from "./project-catalog-contract.js";

/**
 * A new project's library: the platform's root row and nothing of any plugin's. Goals makes its own board when the project is
 * first opened (the Host's Goals assembly today, its `start()` after S9), so a library is a project before Goals has run in it (S8, PG-021).
 */
export async function initializeProjectDatabase(databasePath: string, projectId: string): Promise<void> {
  const store = new LocalProjectDatabase(databasePath);
  try {
    writeProjectRoot(store.db, projectId, new Date().toISOString());
    store.checkpoint();
  } finally {
    store.close();
  }
}

/** The library is the project's: exactly one root row, the project it is recorded for, and a library SQLite finds sound. */
export function validateManagedProject(databasePath: string, expectedProjectId: string): void {
  const store = new LocalProjectDatabase(databasePath);
  try {
    const roots = listProjectRoots(store.db);
    if (roots.length !== 1) {
      throw catalogErrors.database_invalid("Expected exactly one project root record", { key: "common.error.invalid" });
    }
    if (roots[0]?.project_id !== expectedProjectId) {
      throw catalogErrors.database_invalid("New project database has a different project ID", { key: "common.error.invalid" });
    }
    if (!store.integrityCheck()) {
      throw catalogErrors.database_invalid("Project database failed SQLite integrity check", { key: "common.error.invalid" });
    }
  } finally {
    store.close();
  }
}

