import { existsSync } from "node:fs";
import type { ProjectDataDeclaration } from "@molis-ai/molis-work-contracts/modules/projects";
import { homeSqlitePath, openHomeBlockDatabase, rollbackPreservingError } from "@molis-ai/molis-work-storage";
import { FUNCTIONS_HOME_TABLES } from "./store-schema.js";

/**
 * The project is deleted: the rules it bound to its scenes and every judgment made there go. The functions
 * themselves are the person's and stay.
 */
export function purgeFunctionsProject(homeDirectory: string, projectId: string): void {
  if (!existsSync(homeSqlitePath(homeDirectory, FUNCTIONS_HOME_TABLES.block))) return;
  const db = openHomeBlockDatabase(homeDirectory, FUNCTIONS_HOME_TABLES);
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM function_scene_bindings WHERE project_id = ?").run(projectId);
      db.prepare("DELETE FROM function_judgments WHERE project_id = ?").run(projectId);
      db.exec("COMMIT");
    } catch (error) { rollbackPreservingError(error, () => db.exec("ROLLBACK")); throw error; }
  } finally { db.close(); }
}

/** What this module keeps in the Home for a project and how the project's deletion clears it. */
export const functionsProjectData: ProjectDataDeclaration = { label: { key: "workbench.project-deletion.judgment-rules" }, order: 70, purge: purgeFunctionsProject };
