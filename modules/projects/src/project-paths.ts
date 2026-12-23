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
/** How a descriptor or a registered path pattern names "any partition's root": the personal space or any one project. */
export const PARTITION_PATTERN = "<partition>";

const personalSpaceWords = {
  create: "workbench.projects.error.personal-reserved",
  rename: "workbench.projects.error.personal-rename",
  delete: "workbench.projects.error.personal-delete",
  recycle: "workbench.projects.error.personal-recycle",
  copy: "workbench.projects.error.personal-copy",
} as const;

/**
 * S-personal-partition-reserved (specs/unified-partition-plugins §4.1, C2): `personal` is the personal space, which Home initialization makes and
 * nothing else may. The personal space's own provisioning is the single caller that passes `reserved_partition`.
 */
export function assertOrdinaryPartition(partitionId: string | undefined, operation: keyof typeof personalSpaceWords): void {
  if (partitionId?.trim() === PERSONAL_SPACE_PROJECT_ID) {
    throw errors.personal_space(`Reserved personal partition rejects project ${operation}`, { key: personalSpaceWords[operation] });
  }
}

/** A partition id used as a directory name must be one plain path segment. */
export function plainSegment(partitionId: string): string {
  if (!partitionId || partitionId === "." || partitionId === ".." || /[\\/\0]/.test(partitionId)) {
    throw errors.project_storage_invalid("Project ID is not a single path segment", { key: "common.error.invalid" });
  }
  return partitionId;
}

/**
 * The one place a partition's root is derived (specs/unified-partition-plugins §4.1, A5-2): `<Home>/projects/<partition_id>/`.
 * The catalog stores no path (W5-17), so no catalog row can name a file outside the Home.
 */
export function partitionRoot(homeDirectory: string, partitionId: string): string {
  return path.join(homeDirectory, PROJECTS_DIRECTORY, plainSegment(partitionId));
}

/** A partition's main database: `<partition root>/molis-work.db`. */
export function partitionDatabasePath(homeDirectory: string, partitionId: string): string {
  return path.join(partitionRoot(homeDirectory, partitionId), PROJECT_DATABASE_FILE);
}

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
 * The Home and partition a main database path names (`<Home>/projects/<id>/molis-work.db`); anything else names none.
 * The caller still checks that the Home is one and owns that partition.
 */
export function partitionOfDatabasePath(databasePath: string): { readonly homeDirectory: string; readonly partitionId: string } | undefined {
  if (path.basename(databasePath) !== PROJECT_DATABASE_FILE) return undefined;
  const root = path.dirname(databasePath), above = path.dirname(root), id = path.basename(root);
  if (path.basename(above) !== PROJECTS_DIRECTORY || !id || id.startsWith(".")) return undefined;
  return { homeDirectory: path.dirname(above), partitionId: id };
}

/** `partitionRoot` for a holder of the Home's projects directory (`<Home>/projects`), which is all the catalog keeps. */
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
 * The staged directory a deletion receipt stands for in this Home. Only the last segment is inspected; the directory above it is always
 * this Home's projects directory. Anything else is refused before clean-up runs.
 */
export function recordedStagedProjectDirectoryPath(projectsDirectory: string, projectId: string, recorded: string): string {
  const name = path.basename(recorded), prefix = `.deleting-${projectId}-`;
  if (!isPrefixedUuid(name, prefix)) {
    throw errors.project_storage_invalid("Staged directory does not match the project deletion record", { key: "workbench.projects.error.cleanup-directory-mismatch" });
  }
  return stagedProjectDirectoryPath(projectsDirectory, projectId, name.slice(prefix.length));
}

/**
 * Every partition root on disk, catalog or not (`projects/<entry>` directories or links, including `.staging-*` / `.deleting-*`).
 * Only for checks that must run before the catalog can be read.
 */
export function partitionRootsOnDisk(homeDirectory: string): string[] {
  const roots: string[] = [];
  const projects = path.join(homeDirectory, PROJECTS_DIRECTORY);
  if (existsSync(projects)) {
    for (const entry of readdirSync(projects, { withFileTypes: true })) {
      if (entry.isDirectory() || entry.isSymbolicLink()) roots.push(path.join(projects, entry.name));
    }
  }
  return roots;
}

// The project itself inside its own library (PG-021): one row in `project_root`, no title kept (Catalog display_name is the one truth).

/** Made first in the project library's baseline. A library holds exactly one row, checked when a project is made or validated. */
export const PROJECT_ROOT_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS project_root (
      project_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );
`;

/** Trusted project-wide triggers can address the current library's one root without owning its table. */
export const SINGLE_PROJECT_ROOT_SQL = {
  id: '(SELECT project_id FROM project_root)',
  exists: '(SELECT count(*) FROM project_root)=1',
} as const;

export interface ProjectRootRow {
  readonly project_id: string;
  readonly created_at: string;
}

interface ProjectRootReader {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
}

export interface ProjectRootDatabase extends ProjectRootReader {
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number | bigint };
    all(...params: unknown[]): unknown[];
  };
}

/** Write the project's root row; for a project that has one already, nothing changes. True when this call wrote it. */
export function writeProjectRoot(db: ProjectRootDatabase, projectId: string, createdAt: string): boolean {
  const result = db.prepare("INSERT INTO project_root (project_id, created_at) VALUES (?, ?) ON CONFLICT(project_id) DO NOTHING").run(projectId, createdAt);
  return Number(result.changes) === 1;
}

/** The root rows of a library, oldest first. */
export function listProjectRoots(db: ProjectRootReader): ProjectRootRow[] {
  return (db.prepare("SELECT project_id, created_at FROM project_root ORDER BY created_at, project_id").all() as Array<Record<string, unknown>>)
    .map(row => ({ project_id: String(row.project_id), created_at: String(row.created_at) }));
}
