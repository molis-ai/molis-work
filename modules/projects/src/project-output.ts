import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, opendirSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";

import { projectCatalogErrors as errors, type ProjectRecord } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

import { plainSegment, projectDatabasePath } from "./project-paths.js";
import type { ProjectsSqliteDatabase, Row } from "./sqlite.js";
import { sqliteTableExists, errorCode } from "@molis-ai/molis-work-plugin-sdk";

/** What default-location helpers need of a connection: the catalog's, or the upgrade step's. */
interface ProjectOutputDatabase {
  prepare(sql: string): { get(...params: unknown[]): unknown; run(...params: unknown[]): unknown };
}

/**
 * A project's default location (specs/shared-sources-and-surfaces §3): `canonical_path` stores `project-output:<project_id>`, and the
 * folder `<Home>/outputs/<project_id>/` is derived from the trusted Home each time it is read (S-102, W5-17).
 */
export const PROJECT_OUTPUT_PATH_PREFIX = "project-output:";
const OUTPUT_ID_PREFIX = "workspace-output-";

/** Deterministic id hash from the project and its earliest event on this device. */
export function projectOutputHash(projectId: string, firstEventId: string): string {
  return createHash("sha256").update(`${projectId}\0${firstEventId}`).digest("hex").slice(0, 24);
}

export const projectOutputWorkspaceId = (hash: string) => `${OUTPUT_ID_PREFIX}${hash}`;
export const isProjectOutputWorkspaceId = (workspaceId: string) => workspaceId.startsWith(OUTPUT_ID_PREFIX);

/** Returns `<outputsDirectory>/<projectId>` when `storedPath` carries `project-output:`, else null. */
export function resolveOutputDirectoryPath(outputsDirectory: string, storedPath: string): string | null {
  if (!storedPath.startsWith(PROJECT_OUTPUT_PATH_PREFIX)) return null;
  return projectOutputDirectoryPath(outputsDirectory, storedPath.slice(PROJECT_OUTPUT_PATH_PREFIX.length));
}

function projectOutputHashOf(db: ProjectOutputDatabase, projectId: string): string {
  const row = db.prepare("SELECT workspace_id FROM workspaces WHERE canonical_path = ?").get(`${PROJECT_OUTPUT_PATH_PREFIX}${projectId}`) as Row | undefined;
  const written = row ? String(row.workspace_id) : undefined;
  if (written && isProjectOutputWorkspaceId(written)) return written.slice(OUTPUT_ID_PREFIX.length);
  const firstEvent = db.prepare("SELECT event_id FROM project_events WHERE project_id = ? ORDER BY created_at, rowid LIMIT 1").get(projectId) as Row | undefined;
  if (!firstEvent) throw errors.project_storage_invalid("Cannot derive the default directory without a project event", { key: "common.error.invalid" });
  return projectOutputHash(projectId, String(firstEvent.event_id));
}

/** The project's default location id on this device: the written row's id, or else derived from its earliest event. */
export function projectOutputId(db: ProjectOutputDatabase, projectId: string): string {
  return projectOutputWorkspaceId(projectOutputHashOf(db, projectId));
}

/** Writes the default location's row and membership as the project's default directory unless it already has one. */
export function insertProjectOutput(db: ProjectOutputDatabase, projectId: string, at: string, boundBy: string): void {
  if (db.prepare("SELECT 1 FROM workspace_project_memberships WHERE project_id = ? AND is_default = 1").get(projectId)) return;
  const hash = projectOutputHashOf(db, projectId);
  db.prepare(`INSERT INTO workspaces (workspace_id, canonical_path, realpath_verified, display_name, created_at, updated_at)
    VALUES (?, ?, 0, 'project-output', ?, ?) ON CONFLICT(workspace_id) DO NOTHING`).run(projectOutputWorkspaceId(hash), `${PROJECT_OUTPUT_PATH_PREFIX}${projectId}`, at, at);
  db.prepare(`INSERT INTO workspace_project_memberships (membership_id, workspace_id, project_id, is_default, bound_by, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?, ?)`).run(`workspace-output-membership-${hash}`, projectOutputWorkspaceId(hash), projectId, boundBy, at, at);
}

/** `<outputs>/<project_id>`: the project id has to be one plain path segment, by the same rule as its database directory. */
export function projectOutputDirectoryPath(outputsDirectory: string, projectId: string): string {
  return path.join(outputsDirectory, plainSegment(projectId));
}

/**
 * Checks a default location with `lstat` and realpath: `outputs` and `outputs/<id>` must be real directories (no symlink), and
 * `read` makes nothing while `write` creates missing levels with mode `0o700` then re-checks.
 */
export function prepareProjectOutputDirectory(outputsDirectory: string, projectId: string, mode: "read" | "write"): { path: string; exists: boolean } {
  const target = projectOutputDirectoryPath(outputsDirectory, projectId);
  const level = (at: string, make: boolean): boolean => {
    let found;
    try {
      found = lstatSync(at);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
      if (!make) return false;
      mkdirSync(at, { mode: 0o700 });
      found = lstatSync(at);
    }
    if (found.isSymbolicLink() || !found.isDirectory()) {
      throw errors.project_storage_invalid("Project output or its parent is a symlink or not a directory", { key: "workbench.projects.error.output-not-directory" });
    }
    return true;
  };
  if (!level(outputsDirectory, mode === "write") || !level(target, mode === "write")) return { path: target, exists: false };
  if (realpathSync.native(target) !== path.join(realpathSync.native(outputsDirectory), path.basename(target))) {
    throw errors.project_storage_invalid("Project output resolves outside the output directory", { key: "workbench.projects.error.output-outside" });
  }
  return { path: target, exists: true };
}

/** Reports `empty`, `has_files` (reads only first entry), or `unknown` when the path check fails with `catalog.project_storage_invalid`. */
export function projectOutputContents(outputsDirectory: string, projectId: string): "empty" | "has_files" | "unknown" {
  let checked: { path: string; exists: boolean };
  try {
    checked = prepareProjectOutputDirectory(outputsDirectory, projectId, "read");
  } catch (error) {
    if (error instanceof ActionError && error.code === "catalog.project_storage_invalid") return "unknown";
    throw error;
  }
  if (!checked.exists) return "empty";
  const entries = opendirSync(checked.path);
  try { return entries.readSync() ? "has_files" : "empty"; } finally { entries.closeSync(); }
}

/**
 * Removes a deleted project's default location derived from the trusted Home and id (S-102). Checks `lstat`/realpath as a read first;
 * refuses symlinks or non-directories so clean-up can retry.
 */
export async function removeProjectOutputDirectory(outputsDirectory: string, projectId: string): Promise<void> {
  const checked = prepareProjectOutputDirectory(outputsDirectory, projectId, "read");
  if (checked.exists) await rm(checked.path, { recursive: true, force: true });
}

// Read-only catalog inspection without opening or migrating the full catalog.

/** Inspect where the catalog's projects keep their databases without initializing the full catalog. */
export function listProjectDatabasePaths(db: Pick<ProjectsSqliteDatabase, "prepare">, projectsDirectory: string): string[] {
  if (!sqliteTableExists(db, "projects")) return [];
  const rows = db.prepare("SELECT project_id FROM projects").all() as Array<{ project_id: string }>;
  return rows.map(row => projectDatabasePath(projectsDirectory, row.project_id));
}

/** Every partition the catalog lists, its name and whether it is in the recycle bin, read without initializing anything. */
export function listCatalogPartitions(db: Pick<ProjectsSqliteDatabase, "prepare">): Array<{ project_id: string; display_name: string; recycled: boolean }> {
  const rows = db.prepare(`
    SELECT project_id, display_name, project_id IN (SELECT project_id FROM project_recycle WHERE recycled = 1) AS recycled FROM projects
  `).all() as Array<{ project_id: unknown; display_name: unknown; recycled: unknown }>;
  return rows.map(row => ({ project_id: String(row.project_id), display_name: String(row.display_name), recycled: Number(row.recycled) === 1 }));
}

/**
 * Read linked workspace root paths for one partition or the whole Home (resolving `project-output:<id>` under `outputsDirectory`
 * and excluding recycled projects when present) without initializing or mutating the catalog (`C-03`).
 */
export function listCatalogWorkspaceRoots(
  db: Pick<ProjectsSqliteDatabase, "prepare">,
  outputsDirectory: string,
  partitionId?: string,
  workspaceId?: string,
): string[] {
  if (!sqliteTableExists(db, "workspaces")) return [];
  const filters: string[] = [], ids: string[] = [];
  if (partitionId !== undefined) { filters.push("m.project_id = ?"); ids.push(partitionId); }
  if (workspaceId !== undefined) { filters.push("w.workspace_id = ?"); ids.push(workspaceId); }
  if (sqliteTableExists(db, "project_recycle")) filters.push("m.project_id NOT IN (SELECT project_id FROM project_recycle WHERE recycled = 1)");
  const rows = db.prepare(`SELECT DISTINCT w.canonical_path FROM workspaces w
    JOIN workspace_project_memberships m ON m.workspace_id = w.workspace_id
    ${filters.length > 0 ? `WHERE ${filters.join(" AND ")}` : ""}`).all(...ids) as Array<{ canonical_path?: unknown }>;
  const roots: string[] = [];
  for (const row of rows) {
    if (typeof row.canonical_path !== "string" || row.canonical_path.length === 0) continue;
    roots.push(resolveOutputDirectoryPath(outputsDirectory, row.canonical_path) ?? row.canonical_path);
  }
  return roots;
}

/** Reads project entries of an installation's catalog before uninstall, without initializing anything. */
export function listCatalogProjectsForUninstall(db: ProjectsSqliteDatabase, projectsDirectory: string): ProjectRecord[] {
  const rows = db.prepare(`
    SELECT project_id, display_name, created_at, updated_at
    FROM projects ORDER BY created_at, project_id
  `).all() as Row[];
  return rows.map((row) => ({
    project_id: String(row.project_id),
    display_name: String(row.display_name),
    database_path: projectDatabasePath(projectsDirectory, String(row.project_id)),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  }));
}
