import fs from "node:fs";
import path from "node:path";
import { writeProjectRoot } from "@molis-ai/molis-work-module-projects";
import { DEMO_PROJECT_ID } from "./demo-project-id.js";
import { LocalProjectDatabase } from "./project-database.js";

export { DEMO_PROJECT_ID };

/**
 * Initializes a bare project database with only the platform's root row and no plugin tables.
 */
export function seedDemoBoard(databasePath: string, projectId = DEMO_PROJECT_ID): void {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const store = new LocalProjectDatabase(databasePath);
  try {
    writeProjectRoot(store.db, projectId, new Date().toISOString());
    store.checkpoint();
  } finally {
    store.close();
  }
}
