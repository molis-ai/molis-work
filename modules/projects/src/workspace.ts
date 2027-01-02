import { realpathSync, statSync } from "node:fs";
import path from "node:path";

import type {
  AddWorkspaceProjectInput, ChangeDirectoriesInput, DirectoryAccess, DirectoryTarget,
  ProjectDirectories, ProjectSelection, ProjectWorkspaceDirectoryRecord, ProjectWorkspaceMembership, ProjectWorkspaceRef,
} from "@molis-ai/molis-work-contracts/modules/projects";
import { directoryReadOnly, projectCatalogErrors as errors, projectDirectoryErrors } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

import { isProjectOutputWorkspaceId, PROJECT_OUTPUT_PATH_PREFIX, projectOutputDirectoryPath, projectOutputId, resolveOutputDirectoryPath } from "./project-output.js";
import type { ProjectsRepository } from "./repository.js";
import { appendCatalogEvent, booleanInt, requiredActorId, requiredProjectId, text, withTransaction, type ProjectsSqliteDatabase, type Row } from "./sqlite.js";

/** What a tool's unlink did: only `unlinked` changed anything. The default directory stays (SSC-17), and so does a relation the person made. */
type WorkspaceUnlinkOutcome = "unlinked" | "absent" | "default_kept" | "person_kept";

/** The person's stored switch for a folder in a project, read from the unified permission service (`dir:write:<workspace_id>`). */
export type StoredDirectoryAccess = (projectId: string, workspaceId: string) => DirectoryAccess | undefined;

interface ProjectDirectoryRow extends ProjectWorkspaceRef {
  is_default: boolean;
  membership_id: string;
  is_person: boolean;
  stored_path: string;
  updated_at: string;
}

type WorkspacePathPlace =
  | { kind: "folder"; canonical_path: string; row: ProjectWorkspaceRef | null }
  | { kind: "project-output"; project_id: string; row: ProjectWorkspaceRef | null }
  | { kind: "inside-outputs" };

const PERSON_BOUND_BY = LOCAL_PERSON_ACTOR_ID;
const isPersonBoundBy = (boundBy: string) => boundBy === PERSON_BOUND_BY;
const toolBoundBy = (actorId: string) => `binding:${actorId}`;
const inside = (relative: string) => relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
const WORKSPACE_SELECT = "SELECT workspace_id, canonical_path, realpath_verified, display_name FROM workspaces";

function resolveThroughExistingParent(absolute: string): string {
  const rest: string[] = [];
  for (let at = absolute; ; at = path.dirname(at)) {
    try { return path.join(realpathSync.native(at), ...rest.reverse()); } catch { /* not there: try its parent */ }
    if (path.dirname(at) === at) return absolute;
    rest.push(path.basename(at));
  }
}

function resolveAccessibleDirectory(canonicalPath: string): string | null {
  try {
    const resolved = realpathSync.native(canonicalPath);
    return statSync(resolved).isDirectory() ? resolved : null;
  } catch {
    return null;
  }
}

function assertAbsolutePath(candidate: string): void {
  if (typeof candidate !== "string" || !path.isAbsolute(candidate)) {
    throw errors.workspace_required("Workspace path must be absolute", { key: "workbench.projects.error.absolute-path-required" });
  }
}

function requireDirectoryIn(current: ProjectDirectories, workspaceId: string) {
  const directory = current.directories.find(item => item.workspace_id === workspaceId);
  if (!directory) throw errors.workspace_membership_not_found("Directory does not belong to this project", { key: "workbench.projects.error.folder-not-linked" });
  return directory;
}

function unlinkAndPrune(workspaces: ProjectsRepository["workspaces"], workspaceId: string, projectId: string): void {
  workspaces.removeWorkspaceMembership(workspaceId, projectId);
  workspaces.removeWorkspaceIfEmpty(workspaceId);
}

/** A folder named for another device's directory may neither be inside the root Home nor hold it (SSC-27). */
function assertOutsideHome(rootHomeDirectory: string, folder: string): void {
  let home = rootHomeDirectory, target = folder;
  try { home = realpathSync.native(home); } catch { /* compared as given */ }
  try { target = realpathSync.native(target); } catch { /* compared as given */ }
  if (inside(path.relative(home, target)) || inside(path.relative(target, home))) {
    throw new ActionError("actions.input_invalid", "Mapped directory overlaps the application data directory", { text_key: "workbench.projects.error.folder-overlaps-data" });
  }
}

/** Looked at now. A default location (stored by name, not path) is not missing before it is made: it is not created yet (SSC-24). */
function directoryState(row: ProjectDirectoryRow): "ok" | "missing" | "not_created" {
  const absent = row.stored_path !== row.canonical_path ? "not_created" : "missing";
  try { return statSync(row.canonical_path).isDirectory() ? "ok" : absent; } catch { return absent; }
}

/** A folder a runtime context names, resolved via `realpathSync.native`; never carries a directory id (§3). */
export function normalizeProjectWorkspace(
  input: { canonical_path: string; realpath_verified: boolean } | null | undefined,
): { canonical_path: string; realpath_verified: boolean; display_name: string } | undefined {
  if (!input || typeof input.canonical_path !== "string" || !input.canonical_path || !path.isAbsolute(input.canonical_path)) return undefined;
  let canonicalPath = path.resolve(input.canonical_path), realpathVerified = false;
  try {
    canonicalPath = realpathSync.native(canonicalPath);
    realpathVerified = true;
  } catch {
    realpathVerified = input.realpath_verified === true;
  }
  return { canonical_path: canonicalPath, realpath_verified: realpathVerified, display_name: path.basename(canonicalPath) || canonicalPath };
}

function workspaceRefOf(outputsDirectory: string, row: Row): ProjectWorkspaceRef {
  const stored = text(row.canonical_path);
  const output = resolveOutputDirectoryPath(outputsDirectory, stored);
  return {
    workspace_id: text(row.workspace_id),
    canonical_path: output ?? stored,
    realpath_verified: output !== null || booleanInt(row.realpath_verified),
    display_name: output !== null ? (tryUiText("workbench.projects.default-location") ?? "Default location") : text(row.display_name),
  };
}

function queryMemberships(db: ProjectsSqliteDatabase, outputsDirectory: string): ProjectWorkspaceMembership[] {
  return (db.prepare(`
    SELECT m.membership_id, m.workspace_id, w.canonical_path, w.display_name, w.realpath_verified,
      m.project_id, m.is_default, m.bound_by, m.created_at, m.updated_at
    FROM workspace_project_memberships AS m INNER JOIN workspaces AS w ON w.workspace_id = m.workspace_id
    WHERE m.project_id NOT IN (SELECT project_id FROM project_recycle WHERE recycled=1)
    ORDER BY w.display_name COLLATE NOCASE, m.is_default DESC, m.updated_at DESC, m.project_id
  `).all() as Row[]).map(row => {
    const ref = workspaceRefOf(outputsDirectory, row);
    return {
      membership_id: text(row.membership_id), workspace_id: ref.workspace_id, workspace_name: ref.display_name,
      realpath_verified: ref.realpath_verified, project_id: text(row.project_id), default: booleanInt(row.is_default),
      bound_by: text(row.bound_by), created_at: text(row.created_at), updated_at: text(row.updated_at),
    };
  });
}

function queryWorkspaceDirectory(db: ProjectsSqliteDatabase, outputsDirectory: string, projectId?: string): ProjectWorkspaceDirectoryRecord[] {
  const rows = db.prepare(`
    SELECT DISTINCT w.workspace_id, w.canonical_path, w.realpath_verified, w.display_name, w.created_at, w.updated_at
    FROM workspaces AS w INNER JOIN workspace_project_memberships AS m ON m.workspace_id = w.workspace_id
    WHERE m.project_id NOT IN (SELECT project_id FROM project_recycle WHERE recycled=1) ${projectId ? "AND m.project_id = ?" : ""}
    ORDER BY w.display_name COLLATE NOCASE, w.canonical_path
  `).all(...(projectId ? [projectId] : [])) as Row[];
  const memberships = queryMemberships(db, outputsDirectory);
  return rows.map(row => {
    const own = memberships.filter(m => m.workspace_id === text(row.workspace_id));
    return {
      ...workspaceRefOf(outputsDirectory, row),
      project_ids: own.map(m => m.project_id),
      person_project_ids: own.filter(m => isPersonBoundBy(m.bound_by)).map(m => m.project_id),
      created_at: text(row.created_at), updated_at: text(row.updated_at),
    };
  });
}

function findWorkspacePlace(db: ProjectsSqliteDatabase, outputsDirectory: string, candidate: string): WorkspacePathPlace {
  const resolved = resolveThroughExistingParent(path.resolve(candidate));
  const relative = path.relative(outputsDirectory, resolved);
  const byPath = (canonical: string) => db.prepare(`${WORKSPACE_SELECT} WHERE canonical_path = ?`).get(canonical) as Row | undefined;
  if (inside(relative)) {
    const parts = relative.split(path.sep);
    if (parts.length !== 1 || parts[0] === "") return { kind: "inside-outputs" };
    const row = byPath(`${PROJECT_OUTPUT_PATH_PREFIX}${parts[0]!}`);
    return { kind: "project-output", project_id: parts[0]!, row: row ? workspaceRefOf(outputsDirectory, row) : null };
  }
  const row = byPath(resolved);
  return { kind: "folder", canonical_path: resolved, row: row ? workspaceRefOf(outputsDirectory, row) : null };
}

function deleteWorkspaceIfEmpty(db: ProjectsSqliteDatabase, workspaceId: string): void {
  db.prepare(`DELETE FROM workspaces WHERE workspace_id = ? AND NOT EXISTS (
    SELECT 1 FROM workspace_project_memberships WHERE workspace_project_memberships.workspace_id = workspaces.workspace_id)`).run(workspaceId);
}

/** The rows that tie a directory to its projects (`workspaces`, `workspace_project_memberships`, `workspace_source_links`). */
export function createWorkspaceStore(db: ProjectsSqliteDatabase, outputsDirectory: string) {
  const placeOf = (candidate: string) => findWorkspacePlace(db, outputsDirectory, candidate);
  const removeWorkspaceIfEmpty = (workspaceId: string) => deleteWorkspaceIfEmpty(db, workspaceId);
  return {
    listWorkspaceMemberships: () => queryMemberships(db, outputsDirectory),
    listWorkspaceDirectory: (projectId?: string) => queryWorkspaceDirectory(db, outputsDirectory, projectId),
    projectDirectoryRows: (projectId: string): ProjectDirectoryRow[] =>
      (db.prepare(`SELECT w.workspace_id, w.canonical_path, w.realpath_verified, w.display_name,
          m.project_id, m.membership_id, m.is_default, m.bound_by, m.updated_at
        FROM workspace_project_memberships AS m INNER JOIN workspaces AS w ON w.workspace_id = m.workspace_id
        WHERE m.project_id = ? AND m.project_id NOT IN (SELECT project_id FROM project_recycle WHERE recycled=1)
        ORDER BY m.is_default DESC, w.display_name COLLATE NOCASE, w.workspace_id`).all(projectId) as Row[])
        .map(row => ({ ...workspaceRefOf(outputsDirectory, row), is_default: booleanInt(row.is_default),
          membership_id: text(row.membership_id), is_person: isPersonBoundBy(text(row.bound_by)),
          stored_path: text(row.canonical_path), updated_at: text(row.updated_at) })),
    /** A project's own default location, also where it is none of the project's folders just now. */
    outputOf: (projectId: string) => ({ workspace_id: projectOutputId(db, projectId), canonical_path: projectOutputDirectoryPath(outputsDirectory, projectId) }),
    workspaceProjectSelections: (workspaceId: string): ProjectSelection[] =>
      (db.prepare(`SELECT p.project_id, p.display_name
        FROM workspace_project_memberships AS m INNER JOIN projects AS p ON p.project_id = m.project_id
        WHERE m.workspace_id = ? AND p.project_id NOT IN (SELECT project_id FROM project_recycle WHERE recycled=1)
        ORDER BY m.updated_at DESC, p.display_name COLLATE NOCASE`).all(workspaceId) as Row[])
        .map(row => ({ project_id: text(row.project_id), display_name: text(row.display_name) })),
    storedPath: (workspaceId: string): string | null => {
      const row = db.prepare("SELECT canonical_path FROM workspaces WHERE workspace_id = ?").get(workspaceId) as Row | undefined;
      return row ? text(row.canonical_path) : null;
    },
    workspace: (workspaceId: string): ProjectWorkspaceRef | null => {
      const row = db.prepare(`${WORKSPACE_SELECT} WHERE workspace_id = ?`).get(workspaceId) as Row | undefined;
      return row ? workspaceRefOf(outputsDirectory, row) : null;
    },
    placeOf,
    upsertWorkspace(workspace: ProjectWorkspaceRef, now: string): void {
      const stored = workspace.canonical_path, isOutput = stored.startsWith(PROJECT_OUTPUT_PATH_PREFIX);
      if (!isOutput && placeOf(stored).kind !== "folder") return;
      db.prepare(`INSERT INTO workspaces (workspace_id, canonical_path, realpath_verified, display_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(workspace_id) DO UPDATE SET
          realpath_verified = excluded.realpath_verified, display_name = excluded.display_name, updated_at = excluded.updated_at`)
        .run(workspace.workspace_id, stored, isOutput ? 0 : workspace.realpath_verified ? 1 : 0, isOutput ? "project-output" : workspace.display_name, now, now);
    },
    repairWorkspacePath: (workspaceId: string, canonicalPath: string, displayName: string, now: string) =>
      void db.prepare("UPDATE workspaces SET canonical_path = ?, realpath_verified = 1, display_name = ?, updated_at = ? WHERE workspace_id = ?")
        .run(canonicalPath, displayName, now, workspaceId),
    upsertWorkspaceMembership: (input: { membership_id: string; workspace_id: string; project_id: string; bound_by: string; now: string }) =>
      void db.prepare(`INSERT INTO workspace_project_memberships (membership_id, workspace_id, project_id, is_default, bound_by, created_at, updated_at)
        VALUES (?, ?, ?, 0, ?, ?, ?) ON CONFLICT(workspace_id, project_id) DO UPDATE SET
          bound_by = CASE WHEN excluded.bound_by = ? THEN excluded.bound_by ELSE bound_by END`)
        .run(input.membership_id, input.workspace_id, input.project_id, input.bound_by, input.now, input.now, PERSON_BOUND_BY),
    setDefaultMembership(workspaceId: string, projectId: string, now: string): void {
      db.prepare("UPDATE workspace_project_memberships SET is_default = 0, updated_at = ? WHERE project_id = ? AND is_default = 1 AND workspace_id <> ?").run(now, projectId, workspaceId);
      db.prepare("UPDATE workspace_project_memberships SET is_default = 1, updated_at = ? WHERE workspace_id = ? AND project_id = ? AND is_default = 0").run(now, workspaceId, projectId);
    },
    removeWorkspaceMembership(workspaceId: string, projectId: string): number {
      db.prepare("DELETE FROM workspace_source_links WHERE project_id = ? AND workspace_id = ?").run(projectId, workspaceId);
      return Number(db.prepare("DELETE FROM workspace_project_memberships WHERE workspace_id = ? AND project_id = ?").run(workspaceId, projectId).changes);
    },
    removeWorkspaceMembershipsForProject: (projectId: string): number => withTransaction(db, () => {
      const workspaceIds = (db.prepare("SELECT workspace_id FROM workspace_project_memberships WHERE project_id = ?").all(projectId) as Array<{ workspace_id: string }>).map(r => r.workspace_id);
      db.prepare("DELETE FROM workspace_source_links WHERE project_id = ?").run(projectId);
      const removed = Number(db.prepare("DELETE FROM workspace_project_memberships WHERE project_id = ?").run(projectId).changes);
      for (const workspaceId of workspaceIds) removeWorkspaceIfEmpty(workspaceId);
      return removed;
    }),
    removeWorkspaceIfEmpty,
    outputShared: (projectId: string) => Boolean(db.prepare(`SELECT 1 FROM workspaces w
      JOIN workspace_project_memberships m ON m.workspace_id = w.workspace_id
      WHERE w.canonical_path = ? AND m.project_id <> ? LIMIT 1`).get(`${PROJECT_OUTPUT_PATH_PREFIX}${projectId}`, projectId)),
    projectsOf: (workspaceId: string) =>
      (db.prepare("SELECT project_id FROM workspace_project_memberships WHERE workspace_id = ? ORDER BY project_id").all(workspaceId) as Row[]).map(row => text(row.project_id)),
    instructionSetting(projectId: string) {
      const row = db.prepare("SELECT off, confirmed_workspace_id FROM project_instruction_settings WHERE project_id = ?").get(projectId) as Row | undefined;
      return row ? { off: Number(row.off) === 1, confirmed_workspace_id: row.confirmed_workspace_id === null ? null : text(row.confirmed_workspace_id) } : null;
    },
    setInstructionSetting: (projectId: string, setting: { off: boolean; confirmed_workspace_id: string | null }, now: string) =>
      void db.prepare(`INSERT INTO project_instruction_settings (project_id, off, confirmed_workspace_id, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET off = excluded.off, confirmed_workspace_id = excluded.confirmed_workspace_id, updated_at = excluded.updated_at`)
        .run(projectId, setting.off ? 1 : 0, setting.confirmed_workspace_id, now),
    hasSourceLinks: (workspaceId: string) => db.prepare("SELECT 1 FROM workspace_source_links WHERE workspace_id = ? LIMIT 1").get(workspaceId) !== undefined,
    sourceLinks: (projectId: string) =>
      (db.prepare("SELECT source_workspace_id, workspace_id FROM workspace_source_links WHERE project_id = ? ORDER BY source_workspace_id")
        .all(projectId) as Row[]).map(row => ({ source_workspace_id: text(row.source_workspace_id), workspace_id: text(row.workspace_id) })),
    upsertSourceLink: (input: { project_id: string; source_workspace_id: string; workspace_id: string; actor_id: string; now: string }) =>
      void db.prepare(`INSERT INTO workspace_source_links (project_id, source_workspace_id, workspace_id, bound_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, source_workspace_id) DO UPDATE SET
          workspace_id = excluded.workspace_id, bound_by = excluded.bound_by, updated_at = excluded.updated_at`)
        .run(input.project_id, input.source_workspace_id, input.workspace_id, input.actor_id, input.now, input.now),
    removeSourceLink: (projectId: string, sourceWorkspaceId: string) =>
      Number(db.prepare("DELETE FROM workspace_source_links WHERE project_id = ? AND source_workspace_id = ?").run(projectId, sourceWorkspaceId).changes),
  };
}

/** A project's directories (batch 113 D-10): linked folders, per-folder access, one default working directory, and source links. */
export class ProjectWorkspaceService {
  constructor(
    private readonly repository: ProjectsRepository,
    private readonly now: () => string,
    private readonly id: (prefix: string) => string,
    private readonly rootHomeDirectory: string,
    private readonly storedAccess: StoredDirectoryAccess = () => undefined,
  ) {}

  listMemberships(): ProjectWorkspaceMembership[] { return this.repository.workspaces.listWorkspaceMemberships(); }
  listDirectory(projectId?: string): ProjectWorkspaceDirectoryRecord[] { return this.repository.workspaces.listWorkspaceDirectory(projectId?.trim() || undefined); }

  directories(projectId: string): ProjectDirectories {
    const { id, rows, sourceLinks, instructions, revision, access } = this.observe(projectId);
    return {
      project_id: id,
      directories: rows.map(row => ({
        workspace_id: row.workspace_id, canonical_path: row.canonical_path, realpath_verified: row.realpath_verified,
        display_name: row.display_name, access: access(row), default: row.is_default, state: directoryState(row),
      })),
      source_links: sourceLinks, instructions, revision,
    };
  }

  personInputDirectories(projectId: string) {
    const { rows, revision } = this.observe(projectId);
    const folders = rows.filter(row => row.is_person && row.realpath_verified && !isProjectOutputWorkspaceId(row.workspace_id))
      .map(row => ({ id: row.workspace_id, title: row.display_name, path: row.canonical_path, membership: row.membership_id, changed: row.updated_at }));
    return { revision, folders };
  }

  defaultDirectory(projectId: string): ProjectWorkspaceRef {
    const chosen = this.repository.workspaces.projectDirectoryRows(this.requireProject(projectId)).find(row => row.is_default);
    if (!chosen) throw errors.project_storage_invalid("Project has no default working directory", { key: "workbench.projects.error.no-default-directory" });
    return { workspace_id: chosen.workspace_id, canonical_path: chosen.canonical_path, realpath_verified: chosen.realpath_verified, display_name: chosen.display_name };
  }

  add(input: AddWorkspaceProjectInput): ProjectWorkspaceDirectoryRecord {
    const projectId = this.requireProject(input.project_id), actorId = requiredActorId(input.actor_id);
    const linked = this.repository.transaction(() => this.link(projectId, actorId, input.canonical_path, "explicit"));
    return this.requireDirectory(linked!.workspace_id);
  }

  change(input: ChangeDirectoriesInput): ProjectDirectories {
    const projectId = this.requireProject(input.project_id), actorId = requiredActorId(input.actor_id);
    return this.repository.transaction(() => {
      const current = this.directories(projectId), change = input.change;
      switch (change.kind) {
        case "add": {
          const linked = this.link(projectId, actorId, change.workspace_path, "explicit");
          const after = this.directories(projectId);
          if (linked?.created) after.added_workspace_id = linked.workspace_id;
          return after;
        }
        case "remove": this.remove(current, change.workspace_id, projectId, actorId); break;
        case "set_access": this.checkAccess(current, change.workspace_id, change.access, projectId, actorId); break;
        case "set_default": this.setDefault(current, change.target, projectId, actorId); break;
        case "repair": this.repair(current, change.workspace_id, change.workspace_path, actorId); break;
        case "map_source": this.mapSource(current, change.source_workspace_id, change.target, projectId, actorId); break;
        case "unmap_source": this.repository.workspaces.removeSourceLink(projectId, change.source_workspace_id); break;
        case "set_instructions": setInstructions(this.repository, current, projectId, change.off, this.now()); break;
      }
      return this.directories(projectId);
    });
  }

  upsertMembership(workspace: { canonical_path: string; realpath_verified: boolean }, projectId: string, actorId: string): void {
    this.link(this.requireProject(projectId), requiredActorId(actorId), workspace.canonical_path, "session");
  }

  unlink(workspaceId: string, projectId: string, actorId: string): WorkspaceUnlinkOutcome {
    return this.repository.transaction(() => {
      const project = this.requireProject(projectId), workspace = workspaceId.trim();
      if (!workspace) throw errors.workspace_required("Missing project directory selection", { key: "workbench.projects.error.directory-required" });
      const own = this.repository.workspaces.projectDirectoryRows(project).find(row => row.workspace_id === workspace);
      if (!own) return "absent";
      if (own.is_default) return "default_kept";
      if (own.is_person) return "person_kept";
      const actor = requiredActorId(actorId);
      unlinkAndPrune(this.repository.workspaces, workspace, project);
      this.emit(project, "project.workspace_unlinked", actor, { workspace_id: workspace });
      return "unlinked";
    });
  }

  requireDirectory(workspaceId: string): ProjectWorkspaceDirectoryRecord {
    const record = this.listDirectory().find(workspace => workspace.workspace_id === workspaceId);
    if (!record) throw errors.workspace_membership_not_found("Workspace record not found", { key: "workbench.projects.error.directory-not-found" });
    return record;
  }

  private observe(projectId: string) {
    const id = this.requireProject(projectId);
    const rows = this.repository.workspaces.projectDirectoryRows(id);
    const sourceLinks = this.repository.workspaces.sourceLinks(id);
    const instructions = instructionsOf(this.repository, id, rows);
    const access = (row: ProjectDirectoryRow): DirectoryAccess => row.is_default ? "read_write"
      : this.storedAccess(id, row.workspace_id) ?? (row.is_person || isProjectOutputWorkspaceId(row.workspace_id) ? "read_write" : "read");
    return { id, rows, sourceLinks, access, instructions: instructions.view, revision: revisionOf(rows, sourceLinks, instructions.facts, access) };
  }

  private link(projectId: string, actorId: string, candidate: string, intent: "explicit" | "session"): { workspace_id: string; created: boolean } | null {
    assertAbsolutePath(candidate);
    const boundBy = intent === "session" ? toolBoundBy(actorId) : actorId;
    const place = this.repository.workspaces.placeOf(candidate);
    if (place.kind === "inside-outputs") {
      if (intent === "explicit") throw projectDirectoryErrors.directory_duplicate("Expected a project output root within the output directory", { key: "workbench.projects.error.default-location-only" });
      return null;
    }
    if (place.kind === "project-output") {
      const owner = place.project_id === projectId ? projectId : this.repository.projects.getProject(place.project_id)?.project_id;
      if (!owner) {
        if (intent === "explicit") throw projectDirectoryErrors.directory_missing("Project output directory not found", { key: "workbench.projects.error.default-location-missing" });
        return null;
      }
      return this.member(place.row?.workspace_id ?? this.outputRowOf(owner), projectId, actorId, boundBy);
    }
    if (!resolveAccessibleDirectory(place.canonical_path)) {
      if (intent === "explicit") throw projectDirectoryErrors.directory_missing("Directory is missing or unreadable", { key: "workbench.projects.error.folder-inaccessible" });
      return null;
    }
    const workspaceId = place.row?.workspace_id ?? this.id("workspace");
    if (!place.row) {
      this.repository.workspaces.upsertWorkspace({
        workspace_id: workspaceId, canonical_path: place.canonical_path, realpath_verified: true,
        display_name: path.basename(place.canonical_path) || place.canonical_path,
      }, this.now());
    }
    return this.member(workspaceId, projectId, actorId, boundBy);
  }

  private member(workspaceId: string, projectId: string, actorId: string, boundBy: string): { workspace_id: string; created: boolean } {
    const existing = this.repository.workspaces.projectDirectoryRows(projectId).some(row => row.workspace_id === workspaceId);
    this.repository.workspaces.upsertWorkspaceMembership({ membership_id: this.id("workspace-membership"), workspace_id: workspaceId, project_id: projectId, bound_by: boundBy, now: this.now() });
    if (!existing) {
      this.repository.workspaces.removeSourceLink(projectId, workspaceId);
      this.emit(projectId, "project.workspace_member_bound", actorId, { workspace_id: workspaceId });
    }
    return { workspace_id: workspaceId, created: !existing };
  }

  private remove(current: ProjectDirectories, workspaceId: string, projectId: string, actorId: string): void {
    const directory = requireDirectoryIn(current, workspaceId);
    if (directory.default) throw new ActionError("actions.input_invalid", "Cannot remove the default working directory", { text_key: "workbench.projects.error.remove-default" });
    unlinkAndPrune(this.repository.workspaces, workspaceId, projectId);
    this.emit(projectId, "project.workspace_unlinked", actorId, { workspace_id: workspaceId });
  }

  private checkAccess(current: ProjectDirectories, workspaceId: string, access: DirectoryAccess, projectId: string, actorId: string): void {
    const directory = requireDirectoryIn(current, workspaceId);
    if (directory.default && access === "read") {
      throw new ActionError("actions.input_invalid", "Cannot make the default working directory read-only", { text_key: "workbench.projects.error.read-only-default" });
    }
    if (directory.access !== access) this.emit(projectId, "project.workspace_access_set", actorId, { workspace_id: workspaceId, access });
  }

  private setDefault(current: ProjectDirectories, target: DirectoryTarget, projectId: string, actorId: string): void {
    const previous = current.directories.find(item => item.default);
    const chosen = this.target(current, target, projectId, actorId);
    if (previous?.workspace_id === chosen.workspace_id) return;
    if (this.storedAccess(projectId, chosen.workspace_id) === "read") throw directoryReadOnly(chosen.workspace_id);
    if (previous && previous.workspace_id === projectOutputId(this.repository.db, projectId)) unlinkAndPrune(this.repository.workspaces, previous.workspace_id, projectId);
    this.repository.workspaces.setDefaultMembership(chosen.workspace_id, projectId, this.now());
    this.emit(projectId, "project.workspace_default_set", actorId, { workspace_id: chosen.workspace_id, previous_workspace_id: previous?.workspace_id ?? null });
  }

  private target(current: ProjectDirectories, target: DirectoryTarget, projectId: string, actorId: string): { workspace_id: string; created: boolean } {
    if ("workspace_id" in target) {
      requireDirectoryIn(current, target.workspace_id);
      return this.member(target.workspace_id, projectId, actorId, actorId);
    }
    if ("workspace_path" in target) return this.link(projectId, actorId, target.workspace_path, "explicit")!;
    return this.member(this.outputRowOf(projectId), projectId, actorId, actorId);
  }

  private outputRowOf(projectId: string): string {
    const workspaceId = projectOutputId(this.repository.db, projectId);
    if (!this.repository.workspaces.workspace(workspaceId)) {
      this.repository.workspaces.upsertWorkspace({ workspace_id: workspaceId, canonical_path: `${PROJECT_OUTPUT_PATH_PREFIX}${projectId}`, realpath_verified: false, display_name: "project-output" }, this.now());
    }
    return workspaceId;
  }

  private repair(current: ProjectDirectories, workspaceId: string, workspacePath: string, actorId: string): void {
    const directory = requireDirectoryIn(current, workspaceId);
    if (directory.state !== "missing") throw new ActionError("actions.input_invalid", "Cannot repair a directory that is still present", { text_key: "workbench.projects.error.repair-existing" });
    assertAbsolutePath(workspacePath);
    const place = this.repository.workspaces.placeOf(workspacePath);
    if (place.kind !== "folder") throw projectDirectoryErrors.directory_duplicate("Cannot repair a directory inside the output directory", { key: "workbench.projects.error.repair-output" });
    if (!resolveAccessibleDirectory(place.canonical_path)) throw projectDirectoryErrors.directory_missing("Directory is missing or unreadable", { key: "workbench.projects.error.folder-inaccessible" });
    if (place.row) throw projectDirectoryErrors.directory_duplicate("Replacement path belongs to another workspace", { key: "workbench.projects.error.folder-already-used" });
    if (this.repository.workspaces.hasSourceLinks(workspaceId)) assertOutsideHome(this.rootHomeDirectory, place.canonical_path);
    this.repository.workspaces.repairWorkspacePath(workspaceId, place.canonical_path, path.basename(place.canonical_path) || place.canonical_path, this.now());
    for (const projectId of this.repository.workspaces.projectsOf(workspaceId)) this.emit(projectId, "project.workspace_path_repaired", actorId, { workspace_id: workspaceId });
  }

  private mapSource(current: ProjectDirectories, sourceWorkspaceId: string, target: DirectoryTarget, projectId: string, actorId: string): void {
    if (current.directories.some(item => item.workspace_id === sourceWorkspaceId)) {
      throw projectDirectoryErrors.directory_duplicate("Source directory already belongs to this project", { key: "workbench.projects.error.folder-already-linked" });
    }
    if ("workspace_path" in target) {
      const place = this.repository.workspaces.placeOf(target.workspace_path);
      if (place.kind === "folder") {
        const resolved = resolveAccessibleDirectory(place.canonical_path);
        if (!resolved) throw projectDirectoryErrors.directory_missing("Directory is missing or unreadable", { key: "workbench.projects.error.folder-inaccessible" });
        assertOutsideHome(this.rootHomeDirectory, resolved);
      }
    }
    const chosen = this.target(current, target, projectId, actorId);
    if (chosen.workspace_id === sourceWorkspaceId) return;
    if (!isProjectOutputWorkspaceId(chosen.workspace_id)) {
      const folder = this.repository.workspaces.workspace(chosen.workspace_id);
      if (folder) assertOutsideHome(this.rootHomeDirectory, folder.canonical_path);
    }
    this.repository.workspaces.upsertSourceLink({ project_id: projectId, source_workspace_id: sourceWorkspaceId, workspace_id: chosen.workspace_id, actor_id: actorId, now: this.now() });
  }

  private emit(projectId: string, type: string, actorId: string, payload: Record<string, unknown>): void {
    appendCatalogEvent(this.repository.db, { event_id: this.id("project-event"), project_id: projectId, type, actor_id: actorId, payload, created_at: this.now() });
  }

  private requireProject(value: string): string {
    const projectId = requiredProjectId(value);
    if (!this.repository.projects.getProject(projectId)) throw errors.project_not_found("Project not found", { key: "workbench.index.project-not-found" });
    return projectId;
  }
}

function instructionsOf(repository: ProjectsRepository, projectId: string, rows: readonly ProjectDirectoryRow[]) {
  const setting = repository.workspaces.instructionSetting(projectId);
  const output = rows.find(row => row.is_default);
  const own = Boolean(output) && !isProjectOutputWorkspaceId(output!.workspace_id);
  const chosen = own && (output!.is_person || setting?.confirmed_workspace_id === output!.workspace_id);
  const off = setting?.off ?? false;
  const whyNot = !own ? "default_output" as const : off ? "off" as const : !chosen ? "not_chosen" as const : undefined;
  return { view: { off, trusted: chosen && !off, ...(whyNot ? { why_not: whyNot } : {}) }, facts: [off, setting?.confirmed_workspace_id ?? null, chosen] };
}

function setInstructions(repository: ProjectsRepository, current: ProjectDirectories, projectId: string, off: boolean, now: string): void {
  const output = current.directories.find(item => item.default);
  const before = repository.workspaces.instructionSetting(projectId);
  const confirmed = off || !output || isProjectOutputWorkspaceId(output.workspace_id) ? before?.confirmed_workspace_id ?? null : output.workspace_id;
  repository.workspaces.setInstructionSetting(projectId, { off, confirmed_workspace_id: confirmed }, now);
}

function revisionOf(
  rows: readonly ProjectDirectoryRow[],
  links: readonly { source_workspace_id: string; workspace_id: string }[],
  instructions: readonly unknown[],
  access: (row: ProjectDirectoryRow) => DirectoryAccess,
): string {
  const facts = {
    rows: rows.map(row => [row.workspace_id, row.stored_path, row.display_name, row.is_default, row.is_person, access(row)]).sort(),
    links: links.map(link => [link.source_workspace_id, link.workspace_id]).sort(),
    instructions,
  };
  return sha256Json(facts).slice(0, 32);
}
