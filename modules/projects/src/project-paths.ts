import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { projectCatalogErrors as errors } from "@molis-ai/molis-work-contracts/modules/projects";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPrefixedUuid } from "@molis-ai/molis-work-contracts/platform/uuid";

const PROJECT_DATABASE_FILE = "molis-work.db";
/** Where every partition's root sits under the Home (`<Home>/projects/<partition_id>/`). */
export const PROJECTS_DIRECTORY = "projects";
/** The personal space's partition root under the Home (`<Home>/projects/personal/`, Decision 70 / A5-2). */
export const PERSONAL_SPACE_DIRECTORY = `${PROJECTS_DIRECTORY}/${PERSONAL_SPACE_PROJECT_ID}`;

/**
 * The one place a partition's root is derived (specs/unified-partition-plugins §4.1, A5-2): every partition lives under
 * `<Home>/projects/<partition_id>/` (personal space at `<Home>/projects/personal/`). Its main database, its own libraries,
 * its plugin files and its terminal state all live under it. The catalog stores no path (W5-17), so a catalog restored into
 * another Home points at that Home's files, and no catalog row can name a file outside the Home. A partition id that is not
 * one plain path segment has no root.
 */
export function partitionRoot(homeDirectory: string, partitionId: string): string {
  plainSegment(partitionId);
  return path.join(homeDirectory, PROJECTS_DIRECTORY, partitionId);
}

/** A partition id used as a directory name must be one plain path segment. */
export function plainSegment(partitionId: string): string {
  if (!partitionId || partitionId === "." || partitionId === ".." || /[\\/\0]/.test(partitionId)) {
    throw errors.project_storage_invalid("Project ID is not a single path segment", { key: "common.error.invalid" });
  }
  return partitionId;
}

/** A partition's main database: `<partition root>/molis-work.db`. */
export function partitionDatabasePath(homeDirectory: string, partitionId: string): string {
  return path.join(partitionRoot(homeDirectory, partitionId), PROJECT_DATABASE_FILE);
}

/** How a descriptor or a registered path pattern names "any partition's root": the personal space or any one project. */
export const PARTITION_PATTERN = "<partition>";

/** Whether a Home-relative path matches a pattern whose `*` is one directory name and whose `<partition>` is any partition's root. */
export function matchesPartitionPattern(pattern: string, relativePath: string): boolean {
  const escape = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const anyPartition = `${escape(PROJECTS_DIRECTORY)}/(?!\\.)[^/]+`;
  const source = pattern.split(PARTITION_PATTERN).map(piece => piece.split("*").map(escape).join("[^/]+"))
    .join(anyPartition);
  return new RegExp(`^${source}$`, "u").test(relativePath);
}

/** The partition a Home-relative path is under, or none. */
export function partitionOfRelativePath(relativePath: string): string | null {
  if (relativePath === PERSONAL_SPACE_DIRECTORY) return PERSONAL_SPACE_PROJECT_ID;
  const id = new RegExp(`^${PROJECTS_DIRECTORY}/([^/]+)/`, "u").exec(relativePath)?.[1];
  return id && !id.startsWith(".") ? id : null;
}

/**
 * The Home and partition a main database path names, read from its shape alone (`<Home>/projects/<id>/molis-work.db`,
 * including `<Home>/projects/personal/molis-work.db`); anything else names none. The caller still checks that the Home is one and owns that partition.
 */
export function partitionOfDatabasePath(databasePath: string): { readonly homeDirectory: string; readonly partitionId: string } | undefined {
  if (path.basename(databasePath) !== PROJECT_DATABASE_FILE) return undefined;
  const root = path.dirname(databasePath), above = path.dirname(root), id = path.basename(root);
  if (path.basename(above) !== PROJECTS_DIRECTORY || !id || id.startsWith(".")) return undefined;
  return { homeDirectory: path.dirname(above), partitionId: id };
}

/**
 * `partitionRoot` for a holder of the Home's projects directory (`<Home>/projects`), which is all the catalog keeps: the Home is the directory
 * above it. Every caller passes that directory; none derives a partition's path by itself.
 */
export function projectDirectoryPath(projectsDirectory: string, projectId: string): string {
  return path.join(projectsDirectory, plainSegment(projectId));
}

export function projectDatabasePath(projectsDirectory: string, projectId: string): string {
  return path.join(projectDirectoryPath(projectsDirectory, projectId), PROJECT_DATABASE_FILE);
}

/** Where a deletion moves a project's directory until it is removed: `<projects directory>/.deleting-<project_id>-<uuid>`. */
export function stagedProjectDirectoryPath(projectsDirectory: string, projectId: string, uuid: string): string {
  projectDirectoryPath(projectsDirectory, projectId);
  return path.join(projectsDirectory, `.deleting-${projectId}-${uuid}`);
}

/**
 * The staged directory a deletion receipt stands for, in this Home. The receipt records a whole path, and a catalog can be edited, restored or copied
 * with its Home while a deletion is under way, so the directories in that value count for nothing: its last segment must be a name this project's
 * deletion gives, and the directory above it is always this Home's projects directory. Anything else is refused, and no part of the clean-up may run for
 * it: ask this before the first step.
 */
export function recordedStagedProjectDirectoryPath(projectsDirectory: string, projectId: string, recorded: string): string {
  const name = path.basename(recorded), prefix = `.deleting-${projectId}-`;
  if (!isPrefixedUuid(name, prefix)) {
    throw errors.project_storage_invalid("Staged directory does not match the project deletion record", { key: "workbench.projects.error.cleanup-directory-mismatch" });
  }
  return stagedProjectDirectoryPath(projectsDirectory, projectId, name.slice(prefix.length));
}

/**
 * Every partition root on disk, catalog or not: each entry under `projects/` (including `projects/personal/`) that is a directory or a link.
 * Only for the checks that must run before the catalog can be read (a restore target, rollback side files, uninstall of a broken Home); every
 * other loop walks `listPartitions()`. Staging and deletion directories (`.staging-*`, `.deleting-*`) are listed too: they hold partition files.
 */
export function partitionRootsOnDisk(homeDirectory: string): string[] {
  const roots: string[] = [];
  const projects = path.join(homeDirectory, PROJECTS_DIRECTORY);
  if (existsSync(projects)) for (const entry of readdirSync(projects, { withFileTypes: true })) {
    if (entry.isDirectory() || entry.isSymbolicLink()) roots.push(path.join(projects, entry.name));
  }
  return roots;
}
