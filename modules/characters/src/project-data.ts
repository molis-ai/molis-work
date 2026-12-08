import { existsSync } from "node:fs";
import type { ProjectDataDeclaration } from "@molis-ai/molis-work-contracts/modules/projects";
import { homeSqlitePath, openHomeBlockDatabase, rollbackPreservingError } from "@molis-ai/molis-work-storage";
import { CHARACTERS_HOME_TABLES } from "./open.js";
import { purgeRoleProjectRows } from "./roles.js";

/**
 * The project is deleted: the native runs Characters recorded in it go, whoever launched them, and so do its role members,
 * its default role and its adoption receipts. The originals are the person's and name no project, so they stay.
 */
export function purgeCharactersProject(homeDirectory: string, projectId: string): void {
  if (!existsSync(homeSqlitePath(homeDirectory, CHARACTERS_HOME_TABLES.block))) return;
  const db = openHomeBlockDatabase(homeDirectory, CHARACTERS_HOME_TABLES);
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM character_runs WHERE project_id = ?").run(projectId);
      purgeRoleProjectRows(db, projectId);
      db.exec("COMMIT");
    } catch (error) { rollbackPreservingError(error, () => db.exec("ROLLBACK")); throw error; }
  } finally { db.close(); }
}

/** What this module keeps in the Home for a project and how the project's deletion clears it. */
export const charactersProjectData: ProjectDataDeclaration = { label: { key: "workbench.project-deletion.character-runs" }, order: 110, purge: purgeCharactersProject };
