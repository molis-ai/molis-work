import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { homeSqlitePath, openHomeBlockDatabase, rollbackPreservingError } from "@molis-ai/molis-work-storage";
import { FUNCTIONS_HOME_TABLES } from "./store-schema.js";

/**
 * A plugin installation's judgments in one project go when the installation's data goes (uninstalled without keeping its data, or kept
 * data discarded): the ones it recorded through `services.judgments`.
 */
export function forgetInstallJudgments(db: DatabaseSync, installId: string, projectId: string): number {
  const removed = db.prepare("DELETE FROM function_judgments WHERE install_id = ? AND project_id = ?").run(installId, projectId);
  return Number(removed.changes);
}

/** The same on the Home's unified block, without opening a service; nothing happens when there is no library yet. */
export function forgetInstallJudgmentsIn(homeDirectory: string, installId: string, projectId: string): number | undefined {
  if (!existsSync(homeSqlitePath(homeDirectory, FUNCTIONS_HOME_TABLES.block))) return undefined;
  const db = openHomeBlockDatabase(homeDirectory, FUNCTIONS_HOME_TABLES);
  try {
    db.exec("BEGIN IMMEDIATE");
    try { const result = forgetInstallJudgments(db, installId, projectId); db.exec("COMMIT"); return result; }
    catch (error) { rollbackPreservingError(error, () => db.exec("ROLLBACK")); throw error; }
  } finally { db.close(); }
}
