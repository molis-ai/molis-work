import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import path from "node:path";

import type {
  AddWorkspaceProjectInput,
  ChangeDirectoriesInput,
  DirectoryAccess,
  DirectoryTarget,
  ProjectDirectories,
  ProjectWorkspaceDirectoryRecord,
  ProjectWorkspaceMembership,
  ProjectWorkspaceRef,
} from "@molis-ai/molis-work-contracts/modules/projects";
import { directoryReadOnly, projectCatalogErrors as errors, projectDirectoryErrors } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

import { isProjectOutputWorkspaceId, PROJECT_OUTPUT_PATH_PREFIX, projectOutputId } from "./project-output.js";
import type { ProjectsRepository } from "./repository.js";
import { toolBoundBy, type ProjectDirectoryRow } from "./workspace-repository.js";

/** What a tool's unlink did: only `unlinked` changed anything. The default directory stays (SSC-17), and so does a relation the person made. */
type WorkspaceUnlinkOutcome = "unlinked" | "absent" | "default_kept" | "person_kept";

/**
 * The person's stored switch for a folder in a project, read from the unified permission service (`dir:write:<workspace_id>` in the
 * project's partition): read-write, read, or none stored. The Host gives it; without one, every folder has its default access.
 */
export type StoredDirectoryAccess = (projectId: string, workspaceId: string) => DirectoryAccess | undefined;

/**
 * A folder a runtime context names, before it is matched to a row: its resolved path and whether `realpathSync.native` could resolve it.
 * `workspace_id` is a key for this path alone (a hash of it), for keying a request; it is never a directory's id, which the catalog gives
 * when the folder is first linked and keeps whatever its path (specs/shared-sources-and-surfaces §3 「目录的 id 和路径脱钩」).
 */
export function normalizeProjectWorkspace(
  input: { canonical_path: string; realpath_verified: boolean } | null | undefined,
): { canonical_path: string; realpath_verified: boolean; display_name: string } | undefined {
  if (!input || typeof input.canonical_path !== "string") return undefined;
  const suppliedPath = input.canonical_path;
  if (!suppliedPath || !path.isAbsolute(suppliedPath)) return undefined;
  let canonicalPath = path.resolve(suppliedPath);
  let realpathVerified = false;
  try {
    canonicalPath = realpathSync.native(canonicalPath);
    realpathVerified = true;
  } catch {
    realpathVerified = input.realpath_verified === true;
  }
  // No folder id: a path names its row only through `workspaceIdAt` (§3 「路径到行」).
  return {
    canonical_path: canonicalPath,
    realpath_verified: realpathVerified,
    display_name: path.basename(canonicalPath) || canonicalPath,
  };
}

const inside = (relative: string) => relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));

/**
 * A project's directories (batch 113 D-10, the two-layer model): every folder linked to the project, each read-only or read-write, one of
 * them the default working directory. The same folder may be linked to several projects. Every write that names a folder by path goes
 * through `link`, which finds the folder's row by its verified path; a folder gets its id when it is first linked and keeps it, so `repair`
 * moves the row and every project and reference follows.
 */
export class ProjectWorkspaceService {
  constructor(
    private readonly repository: ProjectsRepository,
    private readonly now: () => string,
    private readonly id: (prefix: string) => string,
    /** The root Home: a folder named for another device's directory may neither be in it nor hold it (SSC-27). */
    private readonly rootHomeDirectory: string,
    /** The person's stored read-only / read-write switch, from the unified permission service. */
    private readonly storedAccess: StoredDirectoryAccess = () => undefined,
  ) {}

  listMemberships(): ProjectWorkspaceMembership[] {
    return this.repository.workspaces.listWorkspaceMemberships();
  }

  listDirectory(projectId?: string): ProjectWorkspaceDirectoryRecord[] {
    return this.repository.workspaces.listWorkspaceDirectory(projectId?.trim() || undefined);
  }

  /** The project's folders and their access as `projects.directories.get@1` answers them; a folder's state is looked at now. */
  directories(projectId: string): ProjectDirectories {
    const { id, rows, sourceLinks, instructions, revision, access } = this.directoryObservation(projectId);
    return {
      project_id: id,
      directories: rows.map(row => ({ workspace_id: row.workspace_id, canonical_path: row.canonical_path, realpath_verified: row.realpath_verified,
        display_name: row.display_name, access: access(row), default: row.is_default, state: this.state(row) })),
      source_links: sourceLinks, instructions,
      revision,
    };
  }

  /** The folders the person linked themself (not the default location) and their membership identities, with the same project directory revision. */
  personInputDirectories(projectId: string) {
    const { rows, revision } = this.directoryObservation(projectId);
    const folders = rows.filter(row => row.is_person && row.realpath_verified && !isProjectOutputWorkspaceId(row.workspace_id))
      .map(row => ({ id: row.workspace_id, title: row.display_name, path: row.canonical_path, membership: row.membership_id, changed: row.updated_at }));
    return { revision, folders };
  }

  /**
   * A folder's access in this project: the person's stored switch, or its default — read-write for a folder the person linked and for a
   * default location (this project's or another's), read for a folder a tool's binding brought in. The default directory is always read-write.
   */
  private accessOf(projectId: string): (row: ProjectDirectoryRow) => DirectoryAccess {
    return row => row.is_default ? "read_write"
      : this.storedAccess(projectId, row.workspace_id) ?? (row.is_person || isProjectOutputWorkspaceId(row.workspace_id) ? "read_write" : "read");
  }

  private directoryObservation(projectId: string) {
    const id = this.requiredProjectId(projectId);
    const rows = this.repository.workspaces.projectDirectoryRows(id);
    const sourceLinks = this.repository.workspaces.sourceLinks(id);
    const instructions = instructionsOf(this.repository, id, rows);
    const access = this.accessOf(id);
    return { id, rows, sourceLinks, access, instructions: instructions.view, revision: revisionOf(rows, sourceLinks, instructions.facts, access) };
  }

  /** Where a read, a write or a run that names no folder goes. Every registered project has one; a project in the recycle bin answers none. */
  defaultDirectory(projectId: string): ProjectWorkspaceRef {
    const chosen = this.repository.workspaces.projectDirectoryRows(this.requiredProjectId(projectId)).find(row => row.is_default);
    if (!chosen) throw errors.project_storage_invalid("Project has no default working directory", { key: "workbench.projects.error.no-default-directory" });
    return { workspace_id: chosen.workspace_id, canonical_path: chosen.canonical_path, realpath_verified: chosen.realpath_verified, display_name: chosen.display_name };
  }

  /** A folder the person linked from a trusted entry (the first-run page, a writer's directory): read-write in the project until they say otherwise. */
  add(input: AddWorkspaceProjectInput): ProjectWorkspaceDirectoryRecord {
    const projectId = this.requiredProjectId(input.project_id);
    const actorId = this.requiredActorId(input.actor_id);
    const linked = this.repository.transaction(() => this.link(projectId, actorId, input.canonical_path, "explicit"));
    return this.requireDirectory(linked!.workspace_id);
  }

  /** One change of `projects.directories.*`, applied atomically in a local transaction (no single-user CAS refusal). */
  change(input: ChangeDirectoriesInput): ProjectDirectories {
    const projectId = this.requiredProjectId(input.project_id);
    const actorId = this.requiredActorId(input.actor_id);
    return this.repository.transaction(() => {
      const current = this.directories(projectId);
      const change = input.change;
      switch (change.kind) {
        case "add": this.link(projectId, actorId, change.workspace_path, "explicit"); break;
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

  /**
   * A runtime context's folder, linked when a session or terminal is bound (`session`, `workspace_member`), read-only until the person says
   * otherwise. It cannot be refused, or the terminal could not open: a path that cannot be verified and anywhere inside `outputs` but a
   * project's default location are bound to the session alone and write no row.
   */
  upsertMembership(workspace: { canonical_path: string; realpath_verified: boolean }, projectId: string, actorId: string): void {
    this.link(this.requiredProjectId(projectId), this.requiredActorId(actorId), workspace.canonical_path, "session");
  }

  /**
   * A runtime context's folder stops offering this project: a link a tool brought in goes. The project's default directory is left as it is:
   * every project keeps one (SSC-17), and which folder that is changes only in the project's settings (`set_default`). A relation the
   * person made is left too: a tool cannot narrow what the person linked, they unlink it in the project's settings.
   */
  unlink(workspaceId: string, projectId: string, actorId: string): WorkspaceUnlinkOutcome {
    // The relation is read once; one this project does not list is absent (a project in the recycle bin lists none).
    return this.repository.transaction(() => {
      const project = this.requiredProjectId(projectId);
      const workspace = this.requiredWorkspaceId(workspaceId);
      const own = this.repository.workspaces.projectDirectoryRows(project).find(row => row.workspace_id === workspace);
      if (!own) return "absent";
      if (own.is_default) return "default_kept";
      if (own.is_person) return "person_kept";
      // Who acted is asked for only when something is recorded, as the event needs it.
      const actor = this.requiredActorId(actorId);
      this.repository.workspaces.removeWorkspaceMembership(workspace, project);
      this.repository.workspaces.removeWorkspaceIfEmpty(workspace);
      this.appendEvent(project, "project.workspace_unlinked", actor, { workspace_id: workspace });
      return "unlinked";
    });
  }

  requireDirectory(workspaceId: string): ProjectWorkspaceDirectoryRecord {
    const record = this.listDirectory().find((workspace) => workspace.workspace_id === workspaceId);
    if (!record) throw errors.workspace_membership_not_found("Workspace record not found", { key: "workbench.projects.error.directory-not-found" });
    return record;
  }

  /**
   * Links the folder at `candidate` to the project (§3 「路径到行」) and answers its row, or null when a runtime context binds the session
   * alone. A `session` link is a tool's, the person's own terminal included, and is marked so (`toolBoundBy`); an `explicit` one records
   * its actor, the person on every entry that reaches it. Any project's default location may be linked, this project's or another's: the
   * same folder may be in several projects (batch 113 D-10). An `explicit` link insists the path resolves; inside `outputs`, only a
   * project's default location itself has a row, so anywhere else there is refused (`projects.directory_duplicate`).
   */
  private link(projectId: string, actorId: string, candidate: string, intent: "explicit" | "session"): { workspace_id: string; created: boolean } | null {
    if (typeof candidate !== "string" || !path.isAbsolute(candidate)) throw errors.workspace_required("Workspace path must be absolute", { key: "workbench.projects.error.absolute-path-required" });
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
    let verified = false;
    try { verified = statSync(realpathSync.native(place.canonical_path)).isDirectory(); } catch { verified = false; }
    if (!verified) {
      if (intent === "explicit") throw projectDirectoryErrors.directory_missing("Directory is missing or unreadable", { key: "workbench.projects.error.folder-inaccessible" });
      return null;
    }
    let workspaceId = place.row?.workspace_id;
    if (!workspaceId) {
      workspaceId = this.id("workspace");
      this.repository.workspaces.upsertWorkspace({ workspace_id: workspaceId, canonical_path: place.canonical_path, realpath_verified: true,
        display_name: path.basename(place.canonical_path) || place.canonical_path }, this.now());
    }
    return this.member(workspaceId, projectId, actorId, boundBy);
  }

  /** `actorId` acted, as events record it; `boundBy` made the relation. An existing one is written again too, so the person can claim it; only a new one is announced. */
  private member(workspaceId: string, projectId: string, actorId: string, boundBy: string): { workspace_id: string; created: boolean } {
    const existing = this.repository.workspaces.projectDirectoryRows(projectId).some(row => row.workspace_id === workspaceId);
    this.repository.workspaces.upsertWorkspaceMembership({ membership_id: this.id("workspace-membership"), workspace_id: workspaceId, project_id: projectId, bound_by: boundBy, now: this.now() });
    if (!existing) {
      // A folder that is this project's own is read as itself: a link that named it for another device's id goes.
      this.repository.workspaces.removeSourceLink(projectId, workspaceId);
      this.appendEvent(projectId, "project.workspace_member_bound", actorId, { workspace_id: workspaceId });
    }
    return { workspace_id: workspaceId, created: !existing };
  }

  /** The person unlinks a folder: the files stay where they are. The default directory is changed first, so the project always has one. */
  private remove(current: ProjectDirectories, workspaceId: string, projectId: string, actorId: string): void {
    const directory = current.directories.find(item => item.workspace_id === workspaceId);
    if (!directory) throw errors.workspace_membership_not_found("Directory does not belong to this project", { key: "workbench.projects.error.folder-not-linked" });
    if (directory.default) throw new ActionError("actions.input_invalid", "Cannot remove the default working directory", { text_key: "workbench.projects.error.remove-default" });
    this.repository.workspaces.removeWorkspaceMembership(workspaceId, projectId);
    this.repository.workspaces.removeWorkspaceIfEmpty(workspaceId);
    this.appendEvent(projectId, "project.workspace_unlinked", actorId, { workspace_id: workspaceId });
  }

  /**
   * The catalog's half of `set_access`: the folder is this project's, and the default directory stays read-write. The switch itself is the
   * Host's to store in the unified permission service once this commits; the event says who changed which folder to what.
   */
  private checkAccess(current: ProjectDirectories, workspaceId: string, access: DirectoryAccess, projectId: string, actorId: string): void {
    const directory = current.directories.find(item => item.workspace_id === workspaceId);
    if (!directory) throw errors.workspace_membership_not_found("Directory does not belong to this project", { key: "workbench.projects.error.folder-not-linked" });
    if (directory.default && access === "read") throw new ActionError("actions.input_invalid", "Cannot make the default working directory read-only", { text_key: "workbench.projects.error.read-only-default" });
    if (directory.access !== access) this.appendEvent(projectId, "project.workspace_access_set", actorId, { workspace_id: workspaceId, access });
  }

  /**
   * Makes the target the project's one default working directory. A folder the person switched to read-only is refused: they switch it
   * back first. Any other folder of the project becomes read-write by being chosen (choosing is the person's say, D-16), a tool's folder
   * included. The previous default stays linked until the person removes it (the files stay where they are, WMD-09), except the project's
   * own default location, which no one chose: it leaves the project, files kept, and 「设回默认位置」 brings it back under the same id.
   */
  private setDefault(current: ProjectDirectories, target: DirectoryTarget, projectId: string, actorId: string): void {
    const previous = current.directories.find(item => item.default);
    // Inside the change's transaction: a refusal here undoes the claim `target` wrote.
    const chosen = this.target(current, target, projectId, actorId);
    if (previous?.workspace_id === chosen.workspace_id) return;
    if (this.storedAccess(projectId, chosen.workspace_id) === "read") throw directoryReadOnly(chosen.workspace_id);
    if (previous && previous.workspace_id === projectOutputId(this.repository.db, projectId)) {
      this.repository.workspaces.removeWorkspaceMembership(previous.workspace_id, projectId);
      this.repository.workspaces.removeWorkspaceIfEmpty(previous.workspace_id);
    }
    this.repository.workspaces.setDefaultMembership(chosen.workspace_id, projectId, this.now());
    this.appendEvent(projectId, "project.workspace_default_set", actorId, { workspace_id: chosen.workspace_id, previous_workspace_id: previous?.workspace_id ?? null });
  }

  /** A `DirectoryTarget` as one of this project's folders: an existing one (claimed when the person chose it), a path linked now, or this project's default location. */
  private target(current: ProjectDirectories, target: DirectoryTarget, projectId: string, actorId: string): { workspace_id: string; created: boolean } {
    if ("workspace_id" in target) {
      if (!current.directories.some(item => item.workspace_id === target.workspace_id)) throw errors.workspace_membership_not_found("Directory does not belong to this project", { key: "workbench.projects.error.folder-not-linked" });
      return this.member(target.workspace_id, projectId, actorId, actorId);
    }
    if ("workspace_path" in target) return this.link(projectId, actorId, target.workspace_path, "explicit")!;
    return this.member(this.outputRowOf(projectId), projectId, actorId, actorId);
  }

  /** The row of a project's default location, written again under the same id when it went with an earlier unlink. */
  private outputRowOf(projectId: string): string {
    const workspaceId = projectOutputId(this.repository.db, projectId);
    if (!this.repository.workspaces.workspace(workspaceId)) {
      this.repository.workspaces.upsertWorkspace({ workspace_id: workspaceId, canonical_path: `${PROJECT_OUTPUT_PATH_PREFIX}${projectId}`, realpath_verified: false, display_name: "project-output" }, this.now());
    }
    return workspaceId;
  }

  /** The folder moved: only a folder that is gone may be repaired, its id stays, and every project linked to it follows (§3). */
  private repair(current: ProjectDirectories, workspaceId: string, workspacePath: string, actorId: string): void {
    const directory = current.directories.find(item => item.workspace_id === workspaceId);
    if (!directory) throw errors.workspace_membership_not_found("Directory does not belong to this project", { key: "workbench.projects.error.folder-not-linked" });
    if (directory.state !== "missing") throw new ActionError("actions.input_invalid", "Cannot repair a directory that is still present", { text_key: "workbench.projects.error.repair-existing" });
    if (typeof workspacePath !== "string" || !path.isAbsolute(workspacePath)) throw errors.workspace_required("Workspace path must be absolute", { key: "workbench.projects.error.absolute-path-required" });
    const place = this.repository.workspaces.placeOf(workspacePath);
    if (place.kind !== "folder") throw projectDirectoryErrors.directory_duplicate("Cannot repair a directory inside the output directory", { key: "workbench.projects.error.repair-output" });
    let isDir = false;
    try { isDir = statSync(realpathSync.native(place.canonical_path)).isDirectory(); } catch { isDir = false; }
    if (!isDir) throw projectDirectoryErrors.directory_missing("Directory is missing or unreadable", { key: "workbench.projects.error.folder-inaccessible" });
    if (place.row) throw projectDirectoryErrors.directory_duplicate("Replacement path belongs to another workspace", { key: "workbench.projects.error.folder-already-used" });
    if (this.repository.workspaces.hasSourceLinks(workspaceId)) this.assertOutsideHome(place.canonical_path);
    this.repository.workspaces.repairWorkspacePath(workspaceId, place.canonical_path, path.basename(place.canonical_path) || place.canonical_path, this.now());
    for (const projectId of this.repository.workspaces.projectsOf(workspaceId)) {
      this.appendEvent(projectId, "project.workspace_path_repaired", actorId, { workspace_id: workspaceId });
    }
  }

  /** Names this project's folder for another device's directory (§3 「另一台设备上的引用」); the user only, by the action's declaration. */
  private mapSource(current: ProjectDirectories, sourceWorkspaceId: string, target: DirectoryTarget, projectId: string, actorId: string): void {
    if (current.directories.some(item => item.workspace_id === sourceWorkspaceId)) throw projectDirectoryErrors.directory_duplicate("Source directory already belongs to this project", { key: "workbench.projects.error.folder-already-linked" });
    if ("workspace_path" in target) {
      const place = this.repository.workspaces.placeOf(target.workspace_path);
      if (place.kind === "folder") {
        try {
          const resolved = realpathSync.native(place.canonical_path);
          if (!statSync(resolved).isDirectory()) throw projectDirectoryErrors.directory_missing("Directory is missing or unreadable", { key: "workbench.projects.error.folder-inaccessible" });
          this.assertOutsideHome(resolved);
        } catch (error) {
          if (error instanceof ActionError) throw error;
          throw projectDirectoryErrors.directory_missing("Directory is missing or unreadable", { key: "workbench.projects.error.folder-inaccessible" });
        }
      }
    }
    const chosen = this.target(current, target, projectId, actorId);
    if (chosen.workspace_id === sourceWorkspaceId) return;
    if (!isProjectOutputWorkspaceId(chosen.workspace_id)) {
      const folder = this.repository.workspaces.workspace(chosen.workspace_id);
      if (folder) this.assertOutsideHome(folder.canonical_path);
    }
    this.repository.workspaces.upsertSourceLink({ project_id: projectId, source_workspace_id: sourceWorkspaceId, workspace_id: chosen.workspace_id, actor_id: actorId, now: this.now() });
  }

  /**
   * A folder named for another device's directory reads that device's relative paths: it may not be inside the root Home (an account Home
   * is inside it) nor hold it. Both sides by `realpathSync.native`, which folds case.
   */
  private assertOutsideHome(folder: string): void {
    let home = this.rootHomeDirectory, target = folder;
    try { home = realpathSync.native(home); } catch { /* compared as given */ }
    try { target = realpathSync.native(target); } catch { /* compared as given */ }
    if (inside(path.relative(home, target)) || inside(path.relative(target, home))) {
      throw new ActionError("actions.input_invalid", "Mapped directory overlaps the application data directory", { text_key: "workbench.projects.error.folder-overlaps-data" });
    }
  }

  /** Looked at now. A default location (stored by name, not path) is not missing before it is made: it is not created yet (SSC-24). */
  private state(row: ProjectDirectoryRow): "ok" | "missing" | "not_created" {
    const absent = row.stored_path !== row.canonical_path ? "not_created" : "missing";
    try { return statSync(row.canonical_path).isDirectory() ? "ok" : absent; } catch { return absent; }
  }

  private appendEvent(projectId: string, type: string, actorId: string, payload: Record<string, unknown>): void {
    this.repository.projects.appendEvent({
      event_id: this.id("project-event"),
      project_id: projectId,
      type,
      actor_id: actorId,
      payload,
      created_at: this.now(),
    });
  }

  private requiredProjectId(value: string): string {
    const projectId = value.trim();
    if (!projectId) throw errors.project_not_found("Missing project ID", { key: "common.error.not-found" });
    if (!this.repository.projects.getProject(projectId)) throw errors.project_not_found("Project not found", { key: "workbench.index.project-not-found" });
    return projectId;
  }

  private requiredWorkspaceId(value: string): string {
    const workspaceId = value.trim();
    if (!workspaceId) throw errors.workspace_required("Missing project directory selection", { key: "workbench.projects.error.directory-required" });
    return workspaceId;
  }

  private requiredActorId(value: string): string {
    const actorId = value.trim();
    if (!actorId) throw errors.user_confirmation_required("Missing actor for project operation", { key: "common.error.invalid" });
    return actorId;
  }
}

/**
 * Whether this project's rounds read the repository's instruction files (batch12-design §3.2), worked out from now's facts: the default
 * directory is not a default location, the person chose it (linked it themself, or confirmed this very folder), and reading is not off. A
 * tool's link is not the person's until confirmed; a confirmation names one folder and does not follow a new default directory.
 */
function instructionsOf(repository: ProjectsRepository, projectId: string, rows: readonly ProjectDirectoryRow[]) {
  const setting = repository.workspaces.instructionSetting(projectId);
  const output = rows.find(row => row.is_default);
  const own = Boolean(output) && !isProjectOutputWorkspaceId(output!.workspace_id);
  const chosen = own && (output!.is_person || setting?.confirmed_workspace_id === output!.workspace_id);
  const off = setting?.off ?? false;
  const whyNot = !own ? "default_output" as const : off ? "off" as const : !chosen ? "not_chosen" as const : undefined;
  return { view: { off, trusted: chosen && !off, ...(whyNot ? { why_not: whyNot } : {}) }, facts: [off, setting?.confirmed_workspace_id ?? null, chosen] };
}

/** Off only turns reading off; on also confirms the current default directory as the person's, when it is not a default location. */
function setInstructions(repository: ProjectsRepository, current: ProjectDirectories, projectId: string, off: boolean, now: string): void {
  const output = current.directories.find(item => item.default);
  const before = repository.workspaces.instructionSetting(projectId);
  const confirmed = off || !output || isProjectOutputWorkspaceId(output.workspace_id) ? before?.confirmed_workspace_id ?? null : output.workspace_id;
  repository.workspaces.setInstructionSetting(projectId, { off, confirmed_workspace_id: confirmed }, now);
}

/**
 * A project's directories as a revision: the rows and links that make them up, each folder's access, and what decides reading the
 * instruction files (the switch, the confirmed folder, whether the default directory is the person's), so a change of `trusted` or of a
 * folder's access is a new revision. Never a folder's live state.
 */
function revisionOf(rows: readonly ProjectDirectoryRow[], links: readonly { source_workspace_id: string; workspace_id: string }[],
  instructions: readonly unknown[], access: (row: ProjectDirectoryRow) => DirectoryAccess): string {
  const facts = { rows: rows.map(row => [row.workspace_id, row.stored_path, row.display_name, row.is_default, row.is_person, access(row)]).sort(), links: links.map(link => [link.source_workspace_id, link.workspace_id]).sort(),
    instructions };
  return createHash("sha256").update(JSON.stringify(facts)).digest("hex").slice(0, 32);
}
