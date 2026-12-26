import { objectSchema } from "../platform/shared-helpers.js";
import { defineErrorCodes } from "../platform/action-errors-and-client.js";
import type { PluginUuid } from "../platform/plugin-identity.js";
import { UUID_PATTERN } from "../platform/uuid.js";
import { NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES, type Page, type PageRequest } from "../platform/refresh.js";
import type { TextRef } from "../platform/ui.js";
import { inputSchemaFor, type ActionDefinition, type ActionMetadata, type ActionSchema, type FlatUnion } from "../platform/actions.js";
import { MATERIAL_ORIGIN_ANSWER_SCHEMA, MATERIAL_ORIGIN_QUERY_SCHEMA, MATERIAL_ORIGIN_SCHEMA, MATERIAL_REF_SCHEMA, type MaterialOriginAnswer, type MaterialOriginQuery, type MaterialRef, type RecentMaterial } from "../platform/project-materials.js";

// ── projects-errors.ts ──

/** Why a project directory was refused (specs/shared-sources-and-surfaces §3, §4). */
export const projectDirectoryErrors = /* @__PURE__ */ defineErrorCodes("projects", {
  /** The folder could not be verified by realpath (it is gone or unreadable), or it has stopped being there. */
  directory_missing: "not_found",
  /** The folder is no longer granted to this project. */
  directory_revoked: "forbidden",
  /** The path is already another folder's row; two rows are never merged. */
  directory_duplicate: "conflict",
  /** The id is not a directory of this project, and no folder has been named for it here (specs/shared-sources-and-surfaces §3). details: source_workspace_id, path. */
  directory_unmapped: "not_found",
  /**
   * The person set the folder to read-only in this project: nothing writes in it and nothing runs in it — no terminal, no Character, no
   * Agent write, no Git stage or commit (batch 113 D-10: each folder of a project is 「只读」 or 「可读写」, the person's switch, kept in the
   * unified permission service). details: workspace_id.
   */
  directory_read_only: "forbidden",
});

/** `directory_read_only` with the same words and details wherever a write or a run in a read-only folder is refused. */
export const directoryReadOnly = (workspaceId: string) =>
  projectDirectoryErrors.directory_read_only("Workspace directory is read-only", { key: "workbench.projects.error.directory-read-only" }, { workspace_id: workspaceId });

// ── projects.ts ──

// A project, plugin or folder membership that is not there is a 404; other refusals are the caller's mistake (400).
const projectErrors = /* @__PURE__ */ defineErrorCodes("catalog", {
  invalid_name: "invalid",
  plugin_not_found: "not_found",
  project_not_found: "not_found",
  project_storage_invalid: "invalid",
  /** `personal` is the reserved personal-space partition (S-personal-partition-reserved): no entry may create, take, rename, recycle or delete it. */
  personal_space: "invalid",
});
const workspaceErrors = /* @__PURE__ */ defineErrorCodes("catalog.context", {
  user_confirmation_required: "invalid",
  workspace_membership_not_found: "not_found",
  workspace_required: "invalid",
});

export const projectCatalogErrors = { ...projectErrors, ...workspaceErrors };

/** The projects module's contract id; sync names the project catalog's owner by it. */
export const PROJECTS_CONTRACT_ID = "io.molis.work.module.projects.v1";

/** One project, one database: `project_id` names both the catalog entry and the Goals board inside it. */
export interface ProjectRecord {
  /** Inherited from the owning Catalog, never accepted from project creation input. */
  spaceId?: string;
  project_id: string;
  display_name: string;
  database_path: string;
  source: "created";
  data_class: "user";
  created_at: string;
  updated_at: string;
}

export interface ProjectSelection {
  project_id: string;
  display_name: string;
}

/** A partition member is named by its Manifest UUID in storage, sync and actions. */
export type ProjectPluginId = PluginUuid;

/**
 * What the Host knows is installable right now. Projects validates against this
 * instead of a compiled-in list, so a new Plugin needs no change here.
 */
export interface ProjectPluginRegistry {
  has(pluginId: ProjectPluginId): boolean;
  /** Initial memberships for a new partition (a project, or the personal space); never applied when reading or reopening an existing one. */
  initial?(projectId: string): readonly ProjectPluginId[];
  /** Plugins that must be enabled together with this one. */
  companions(pluginId: ProjectPluginId): readonly ProjectPluginId[];
  /**
   * The companions this one cannot work without: removing one of them removes this one too. A companion it only turns on with it and works
   * without (an `optional` dependency, V10: Coding's Git) may be removed alone. All of `companions` when absent.
   */
  requires?(pluginId: ProjectPluginId): readonly ProjectPluginId[];
}

export interface AddProjectPluginInput {
  project_id: string;
  plugin_id: ProjectPluginId;
  actor_id: string;
}

export interface RemoveProjectPluginInput {
  project_id: string;
  plugin_id: ProjectPluginId;
  actor_id: string;
}

/** What a partition enabled (`partition_plugins`): there is no other way for a plugin to be on in it, and nothing to hide. */
export interface ProjectPluginMembership {
  plugins: ProjectPluginId[];
}

export interface VersionedProjectPluginMembership extends ProjectPluginMembership {
  /** Members the person switched off here (「停用」): still among `plugins`, and not on. Absent when there are none. */
  switched_off?: ProjectPluginId[];
  /** The caller keeps this opaque observation and sends it back as `expected_revision`. */
  revision: string;
}

export interface SetProjectPluginInput {
  plugin_id: ProjectPluginId;
  enabled: boolean;
  expected_revision?: string;
}

/** One plugin to turn on or off in the call's partition (`partitions.plugins.set@1`); its companions follow it as with one change. */
export interface PartitionPluginChange {
  plugin_id: ProjectPluginId;
  enabled: boolean;
}

/**
 * Several plugins turned on or off in the call's partition at once, the personal space as well as a project
 * (specs/unified-partition-plugins §4.1, V6): what a scene adoption and the assistant's configuration preview send after the person confirms.
 * All of them land, or none does.
 */
export interface SetPartitionPluginsInput {
  changes: PartitionPluginChange[];
  expected_revision?: string;
}

/** A partition's plugin members, with the revision a later write names. The partition is the call's, never the input's. */
export interface VersionedPartitionPluginMembership extends VersionedProjectPluginMembership {
  partition_id: string;
}

export interface ProjectWorkspaceRef {
  workspace_id: string;
  canonical_path: string;
  realpath_verified: boolean;
  display_name: string;
}

export interface ProjectWorkspaceMembership {
  membership_id: string;
  workspace_id: string;
  workspace_name: string;
  realpath_verified: boolean;
  project_id: string;
  /** Whether this folder is the project's default working directory (one per project, batch 113 D-10). */
  default: boolean;
  /**
   * Who made the relation: the person's id (`LOCAL_PERSON_ACTOR_ID`), `binding:<actor>` when a tool binding brought it in,
   * `molis-work-upgrade` for catalog-upgraded default outputs with no person-linked sibling, or plain actor ids written before P-1.
   * Ask `person_project_ids`, not this.
   */
  bound_by: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectWorkspaceDirectoryRecord extends ProjectWorkspaceRef {
  project_ids: string[];
  /** The `project_ids` the person linked this directory to themselves, in any role; the ones a tool binding brought in are not here. */
  person_project_ids: string[];
  created_at: string;
  updated_at: string;
}

/**
 * Links a local folder to a project; the folder's row is found by its verified path, and a new one gets a new id. The person choosing
 * the folder is the consent (batch 113 D-10, D-16): no second confirmation is asked, and removing it again is one click.
 */
export interface AddWorkspaceProjectInput {
  canonical_path: string;
  project_id: string;
  actor_id: string;
}

/**
 * A folder's one switch in a project (batch 113 D-10, the two-layer model): the interface calls them 只读 and 可读写. It is the person's,
 * kept in the unified permission service (`dir:write:<workspace_id>` in the project's partition); a folder the person linked and the
 * project's default location are read-write until the person says otherwise, a folder a tool's binding brought in is read.
 */
export type DirectoryAccess = "read" | "read_write";

export interface ProjectDirectory extends ProjectWorkspaceRef {
  /** Read-write: written in and run in; read: read only. Every project folder is readable. */
  access: DirectoryAccess;
  /** The project's default working directory: where a round, a terminal or a write that names no folder goes. Exactly one, always read-write. */
  default: boolean;
  /**
   * `missing`: a linked folder that is no longer there (the person repairs it). `not_created`: the project's default location, which
   * is made the first time something starts there to write or run (SSC-24); a read makes nothing and answers that it is not there yet.
   */
  state: "ok" | "missing" | "not_created";
}

/** Which folder a directory is named by: an existing one, a path to link, or the project's default location (`outputs/<project_id>`). */
export type DirectoryTarget =
  | { workspace_id: string }
  | { workspace_path: string }
  | { default_output: true };

/** One change of `projects.directories.*`: the action's input without `expected_revision`, which `ChangeDirectoriesInput` carries. */
export type DirectoryChange =
  | { kind: "add"; workspace_path: string; access?: DirectoryAccess }
  | { kind: "remove"; workspace_id: string }
  /** The access itself is written to the unified permission service by the Host; the catalog checks the folder. */
  | { kind: "set_access"; workspace_id: string; access: DirectoryAccess }
  | { kind: "set_default"; target: DirectoryTarget }
  | { kind: "repair"; workspace_id: string; workspace_path: string }
  | { kind: "map_source"; source_workspace_id: string; target: DirectoryTarget }
  | { kind: "unmap_source"; source_workspace_id: string }
  /** Whether rounds read the repository's instruction files. Turning it on confirms the current default directory as the person's (batch12-design §3.2). */
  | { kind: "set_instructions"; off: boolean };

export interface ChangeDirectoriesInput {
  project_id: string;
  actor_id: string;
  change: DirectoryChange;
  /** Optional observation revision from the caller (informational; single-user local writes do not block on stale revision). */
  expected_revision?: string;
}

export interface ProjectDirectories {
  project_id: string;
  /**
   * Every folder of the project, each read or read-write; exactly one is `default` (at first the default location the owner creates with
   * the project). The same folder may be linked to several projects at once, each with its own access (batch 113 D-10).
   */
  directories: ProjectDirectory[];
  /** Ids only, no paths. Kept on this device alone and never synced. */
  source_links: { source_workspace_id: string; workspace_id: string }[];
  /**
   * Whether a round reads the repository's instruction files (AGENTS.md and the like) in the default directory (specs/coding-harness-optimization/
   * batch12-design.md §3). `trusted` is worked out now, never stored: the default directory is not the default location, the person chose it
   * (linked it, or confirmed it with `set_instructions`), and reading is not `off`. It adds no permission; it decides only what is read.
   * `why_not`, only when not trusted, is the first thing a person would change: the default directory is the default location (choose a
   * folder), reading is off, or the default directory is not the person's yet (confirm it); the last two are undone by `set_instructions` `off: false`.
   */
  instructions: { off: boolean; trusted: boolean; why_not?: "default_output" | "off" | "not_chosen" };
  /** Monotonic observation revision of the project's directories (optional/informational in `expected_revision`). */
  revision: string;
}

/**
 * What the settings page's route adds to `projects.directories.get@1` for drawing it (`apps/local-host/src/project-workspace-http.ts`):
 * which folder is the project's default location (shown by that name, and offered to set back as the default directory), and whether it
 * is made yet (it is made the first time it is used, SSC-24). Page-only: not part of the action contract.
 */
export interface ProjectDirectoryPage {
  default_output_id: string;
  /** False only when the default location is linked and is not made yet. */
  default_output_made: boolean;
}

/**
 * Where a run works, frozen when it starts: this says where, never whether. Every read, write and execution still checks the current
 * access and grants, so a folder set read-only, revoked or removed is refused at once. Not `placement`, which names the partition an object is in.
 */
export interface RunDirectories {
  /** A writable folder in this round still requires a fresh approval for each file change, and for each run of the check set to follow it. */
  review_each_change?: true;
  /** The `ProjectDirectories.revision` read when the run started. */
  directories_revision: string;
  /** The default directory's `workspace_id`. */
  default: string;
  /** The read-write folders' `workspace_id`s, the default among them. */
  read_write: string[];
  /** The read-only folders' `workspace_id`s. */
  read: string[];
  /** A read-write folder of the project, or one of the Host's own worktrees of the default directory. */
  execution: { kind: "folder"; workspace_id: string } | { kind: "worktree"; worktree_id: string };
}

/**
 * What a module of the Host's own keeps in the Home for a project outside the project's own directory (its stores are
 * partitioned by `project_id`), and how to clear it when the project is deleted. The module exports one and the Host names it
 * among the deletion's owners. A plugin keeps its data in its partition library instead (`databases.partition`), which the platform
 * removes with the partition without running the plugin's code.
 */
export interface ProjectDataDeclaration {
  /** What the confirmation dialog tells the person goes with the project. A reference uses the platform's words. */
  readonly label: string | TextRef;
  /** Where this owner's step runs among the others, ascending; omitted, it runs after every numbered one, in catalog order. */
  readonly order?: number;
  /**
   * Clears the owner's data of the project from the Home. It works on the owner's own files, so any process on the Home
   * can run it without the owner's service running; it is idempotent (a failed receipt is retried, and a library that
   * does not exist yet is not created). Throws when something is left, and the step then stays pending in the receipt.
   */
  purge(homeDirectory: string, projectId: string): void | Promise<void>;
}

/** One owner's part of a deletion: it clears the data it keeps in the Home for the deleted project. */
export interface ProjectDeletionStep {
  /** The owner that registered the step, e.g. a plugin's project key or `memory`. */
  owner_id: string;
  /**
   * `pending` until the owner ran: a step whose owner is not registered in the process that finishes the receipt stays
   * pending, with the error it last had, for a process that has the owner.
   */
  state: "pending" | "complete";
  error: string | null;
  updated_at: string;
}

/** The facts of a deletion receipt that the catalog itself keeps. */
export interface ProjectDeletionReceipt {
  deletion_id: string;
  project_id: string;
  display_name: string;
  actor_id: string;
  deleted_binding_count: number;
  cleanup_state: "complete" | "pending";
  cleanup_error: string | null;
  deleted_at: string;
  cleaned_at: string | null;
}

export interface ProjectDeletionRecord extends ProjectDeletionReceipt {
  /** What each owner of project data in the Home did after the catalog committed; `cleanup_state` is complete only when every one is. */
  owner_steps: ProjectDeletionStep[];
}

export interface DeleteProjectInput {
  project_id: string;
  actor_id: string;
  delete_confirmed: boolean;
  idempotency_key: string;
  /**
   * What happens to the files in the project's default output directory; `keep` when absent. Like the actor it is the entry's to
   * give: only the settings page asks the person, and MCP, the CLI, the demo removal and uninstall always keep the files.
   */
  output_files?: "keep" | "delete";
}

export interface ProjectDeletionResult {
  deletion: ProjectDeletionRecord;
  replayed: boolean;
  /** The default output directory left on this computer with files in it: an absolute path, never stored. */
  kept_output_directory?: string;
}

export interface ProjectsQueryApi {
  /** Plugins explicitly removed here at least once. Consult membership separately for later additions. */
  projectPluginRemovals(projectId: string): readonly ProjectPluginId[];
  /** Stored display facts only, without derived membership or any assertion of plugin availability. Never use for authorization. */
  storedProjectPluginMembership(projectId: string): ProjectPluginMembership;
  /** Current membership, from one synchronous read. Later execution must read current state again. */
  projectPluginMembership(projectId: string): ProjectPluginMembership;
  /** The membership observation used to prepare a `projects.plugins.set@1` write. */
  projectPluginMembershipWithRevision(projectId: string): VersionedProjectPluginMembership;
  /** The membership observation `partitions.plugins.set@1` writes from; the partition may be the personal space. */
  partitionPluginMembership(partitionId: string): VersionedPartitionPluginMembership;
  listProjectPlugins(projectId: string): ProjectPluginId[];
  /**
   * The members of this partition the person switched off here (「停用」, user decision 2026-11-28): still members, kept off across Host
   * restarts until the person enables them again, in this partition only. A stop the system made (an error, idle) is not among them.
   */
  disabledPartitionPlugins(partitionId: string): ProjectPluginId[];
  /** The members of this partition that are on: all but the ones the person switched off here. What a page, a list or a caller is shown. */
  enabledPartitionPlugins(partitionId: string): ProjectPluginId[];
  /** The person's projects, without the personal space (C2): what a project list, a count or a project picker shows. */
  listProjects(): ProjectRecord[];
  /** Every live partition, the personal space first: what a platform loop walks. A loop over partitions never uses `listProjects()` (G3). */
  listPartitions(): ProjectRecord[];
  /** Only the requested ids that are still live, including the personal space. */
  existingPartitionIds(ids: readonly string[]): ReadonlySet<string>;
  getProject(projectId: string): ProjectRecord;
  selections(): ProjectSelection[];
  listWorkspaceMemberships(): ProjectWorkspaceMembership[];
  listWorkspaceDirectory(projectId?: string): ProjectWorkspaceDirectoryRecord[];
  /** This project's folders and their access, as `projects.directories.get@1` answers. */
  projectDirectories(projectId: string): ProjectDirectories;
  /** Where a read, a write or a run that names no folder goes: the project's default working directory (batch 113 D-10). */
  defaultDirectory(projectId: string): ProjectWorkspaceRef;
  /**
   * The id this project's default location has, whether or not it is linked now: a reference to it after the person unlinked it reads as
   * this project's former default location (`MATERIAL_ORIGIN_NOTES.former_default_output`).
   */
  defaultOutputDirectoryId(projectId: string): string;
  /**
   * The id of the folder row at this path (§3 「路径到行」): found by the path as resolved now, `outputs/<project_id>` as that project's default
   * output directory. Null where there is no row: a path that has none has no folder id, and none is made up from the path.
   */
  workspaceIdAt(canonicalPath: string): string | null;
  workspaceProjectSelections(workspaceId: string): ProjectSelection[];
  listProjectDeletions(): ProjectDeletionRecord[];
}

export interface ProjectsCommandApi {
  addProjectPlugin(input: AddProjectPluginInput): ProjectPluginId[];
  removeProjectPlugin(input: RemoveProjectPluginInput): ProjectPluginMembership;
  /** Project and actor are supplied by the trusted entry. Single-user local writes do not block on stale `expected_revision`. */
  setProjectPlugin(projectId: string, actorId: string, input: SetProjectPluginInput): VersionedProjectPluginMembership;
  /** Every change in one transaction; the personal space is a partition like any project here. */
  setPartitionPlugins(partitionId: string, actorId: string, input: SetPartitionPluginsInput): VersionedPartitionPluginMembership;
  /**
   * Records (`disabled: true`) or clears the person's 「停用」 of one member of this partition; the actor is supplied by the trusted entry.
   * Membership and its revision are unchanged. Answers false when the plugin is not a member here or already was so.
   */
  setPartitionPluginDisabled(partitionId: string, pluginId: ProjectPluginId, actorId: string, disabled: boolean): boolean;
  /** expectedDisplayName is the name observed by the editor, not a fresh server read. */
  renameProject(projectId: string, displayName: string, actorId: string, expectedDisplayName?: string): ProjectRecord;
  addWorkspaceProject(input: AddWorkspaceProjectInput): ProjectWorkspaceDirectoryRecord;
  /** The person's change to this project's directories (`projects.directories.*`); single-user local writes do not block on stale `expected_revision`. */
  changeDirectories(input: ChangeDirectoriesInput): ProjectDirectories;
}

export interface ProjectsApplicationApi {
  query: ProjectsQueryApi;
  commands: ProjectsCommandApi;
}

const WORKSPACE_SCHEMA = { type: "object", properties: {
  workspace_id: { type: "string" }, canonical_path: { type: "string" },
  realpath_verified: { type: "boolean" }, display_name: { type: "string" },
}, required: ["workspace_id", "canonical_path", "realpath_verified", "display_name"] };

const RUNTIME_PICK_SCHEMA = { anyOf: [{ type: "string", minLength: 1 }, { type: "null" }] } as const;

/** Current-project settings: each item is its own action, asked of the permission service like any other.
 * No project selector, wildcard, private storage access, or arbitrary key bag.
 */
export const projectSettingsCapabilities = {
  /** The Runtime the person picked for this project's Agent sessions (`resolveProjectRuntime` reads it); null means the Home default. */
  runtime: {
    capability_id: "projects.settings.runtime.read",
    operation: "query",
    action: { title: "View the project runtime", description: "Read the selected agent runtime ID for this project. A null result means the default runtime applies.", kind: "query", effect: "read", scope: "project",
      audiences: ["user", "agent", "workflow", "mcp"], permissions: [], subject_kinds: ["project"],
      input_schema: inputSchemaFor<[]>()({ type: "array", maxItems: 0 }), output_schema: RUNTIME_PICK_SCHEMA, output_type: "project.runtime.optional" },
  } as ActionDefinition<[], string | null>,
} as const;

const folderPath = { type: "string", minLength: 1, maxLength: 4096 } as const, folderId = { type: "string", minLength: 1, maxLength: 200 } as const;

/** The provider for directories, project plugin membership, and recent materials, registered by the Host. */
export const PROJECT_WORKSPACE_PROVIDER_ID = "system.project-workspaces";

const PROJECT_DIRECTORIES_SCHEMA: ActionSchema = { type: "object", properties: {
  project_id: { type: "string" },
  directories: { type: "array", items: { type: "object", properties: { ...WORKSPACE_SCHEMA.properties,
    access: { enum: ["read", "read_write"] }, default: { type: "boolean" },
    state: { enum: ["ok", "missing", "not_created"] },
  }, required: [...WORKSPACE_SCHEMA.required, "access", "default", "state"] } },
  source_links: { type: "array", items: { type: "object", properties: { source_workspace_id: { type: "string" }, workspace_id: { type: "string" } },
    required: ["source_workspace_id", "workspace_id"] } },
  instructions: { type: "object", properties: { off: { type: "boolean" }, trusted: { type: "boolean" }, why_not: { enum: ["default_output", "off", "not_chosen"] } },
    required: ["off", "trusted"] },
  revision: { type: "string" },
}, required: ["project_id", "directories", "source_links", "instructions", "revision"] };

const expectedRevision = { type: "string", minLength: 1, maxLength: 200 } as const;
const closedInput = <const P extends Readonly<Record<string, unknown>>>(properties: P) =>
  objectSchema({ ...properties, expected_revision: expectedRevision }, Object.keys(properties) as (keyof P & string)[]);
/** A directory change as it arrives: what it names, and the revision it was read at. */
type Revised<Input> = Input & { expected_revision?: string };
/** A change to this project's directories: the local user's, who stands for the confirmation. */
const directoryCommand = <Input>(id: string, title: string, description: string, input_schema: ActionSchema, effect: ActionMetadata["effect"] = "local_write"): ActionDefinition<Revised<Input>, ProjectDirectories> => ({
  capability_id: id, operation: "command", action: { title, description, kind: "operation", effect, scope: "project", audiences: ["user"], permissions: ["projects:settings"],
    subject_kinds: ["project"], input_schema, output_schema: PROJECT_DIRECTORIES_SCHEMA, output_type: "project.directories" },
});

const directoryAccess = { enum: ["read", "read_write"] } as const;
// What each change names, written once: the definition's type and the schema's check both read it.
type DirectoryRef = { workspace_id: string };
type AddDirectory = { workspace_path: string; access?: DirectoryAccess };
type DirectoryAccessChange = DirectoryRef & { access: DirectoryAccess };
type DirectoryRepair = DirectoryRef & { workspace_path: string };
type SourceRef = { source_workspace_id: string };
type InstructionsSwitch = { off: boolean };

/**
 * A project's folders, each 只读 or 可读写, one of them the default working directory (batch 113 D-10, the two-layer model). Reads and writes
 * name no project: it comes from the call context.
 */
export const projectDirectoryActions = {
  get: {
    capability_id: "projects.directories.get",
    operation: "query",
    action: { title: "Project directory", description: "List directories linked to the current project with read-only or read-write access and identify the default workspace. Do not change these settings.", kind: "query", effect: "read", scope: "project", audiences: ["user", "plugin", "agent", "workflow", "mcp"],
      permissions: [], subject_kinds: ["project"], input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }),
      output_schema: PROJECT_DIRECTORIES_SCHEMA, output_type: "project.directories", result_items: { list: "directories", id: "workspace_id", title: "display_name" } },
  } as ActionDefinition<Record<string, never>, ProjectDirectories>,
  add: directoryCommand<AddDirectory>("projects.directories.add", "Link a folder",
    "Link a local folder to this project with read and write access by default or read-only access on request. A folder can be shared by several projects. Reject unverifiable paths.",
    inputSchemaFor<Revised<AddDirectory>>()({ type: "object", properties: { workspace_path: folderPath, access: directoryAccess, expected_revision: expectedRevision }, required: ["workspace_path"] })),
  // The folder stays on disk and can be added again, so the `remove` in the id does not make this irreversible.
  remove: directoryCommand<DirectoryRef>("projects.directories.remove", "Unlink a folder", "Unlink a project folder without touching its files. Choose a different default working folder before unlinking the current one.",
    inputSchemaFor<Revised<DirectoryRef>>()(closedInput({ workspace_id: folderId }))),
  setAccess: directoryCommand<DirectoryAccessChange>("projects.directories.set_access", "Change folder access",
    "Allow reading only or both reading and writing. A read-only folder forbids writes and process starts. The default working folder must remain writable.",
    inputSchemaFor<Revised<DirectoryAccessChange>>()(closedInput({ workspace_id: folderId, access: directoryAccess }))),
  setDefault: directoryCommand<DirectoryTarget>("projects.directories.set_default", "Set the default working folder",
    "Set the folder for turns, terminals and writes without an explicit path. Choose a writable folder, link a new one or restore the default. Existing files are never moved, removed or overwritten.",
    inputSchemaFor<Revised<FlatUnion<DirectoryTarget>>>()({ ...closedInput({ workspace_id: folderId, workspace_path: folderPath, default_output: { const: true } }),
      required: [],
      oneOf: [{ required: ["workspace_id"] }, { required: ["workspace_path"] }, { required: ["default_output"] }] })),
  repair: directoryCommand<DirectoryRepair>("projects.directories.repair", "Repair a folder path", "Locate a folder only when its original path has stopped working. Preserve its identity and update every linked project.",
    inputSchemaFor<Revised<DirectoryRepair>>()(closedInput({ workspace_id: folderId, workspace_path: folderPath }))),
  mapSource: directoryCommand<SourceRef & DirectoryTarget>("projects.directories.map_source", "Map a folder",
    "Map a moved or remote folder to one in this project, replacing any previous mapping. Resolve it at read time without changing references.",
    inputSchemaFor<Revised<SourceRef & FlatUnion<DirectoryTarget>>>()({ ...closedInput({ source_workspace_id: folderId, workspace_id: folderId, workspace_path: folderPath, default_output: { const: true } }),
      required: ["source_workspace_id"],
      oneOf: [{ required: ["workspace_id"] }, { required: ["workspace_path"] }, { required: ["default_output"] }] })),
  // The person's own switch: audiences ["user"] (directoryCommand), so no Agent, MCP client, workflow or plugin turns reading on.
  setInstructions: directoryCommand<InstructionsSwitch>("projects.directories.set_instructions", "Configure repository guidance",
    "Choose whether to read files such as AGENTS.md in the default working folder each turn. Enabling confirms this folder choice and grants no additional permissions.",
    inputSchemaFor<Revised<InstructionsSwitch>>()(closedInput({ off: { type: "boolean" } }))),
  unmapSource: directoryCommand<SourceRef>("projects.directories.unmap_source", "Remove a folder mapping",
    "Remove the mapping. Keep the folder linked to this project and leave files on disk untouched.",
    inputSchemaFor<Revised<SourceRef>>()(closedInput({ source_workspace_id: folderId }))),
};

const pluginUuid = { type: "string", pattern: UUID_PATTERN } as const;
const membershipPluginIds = { type: "array", items: pluginUuid, uniqueItems: true };
const projectPluginMembershipSchema: ActionSchema = {
  type: "object",
  properties: { plugins: membershipPluginIds, switched_off: membershipPluginIds, revision: expectedRevision },
  required: ["plugins", "revision"],
};

/** The call context supplies the project and actor. */
export const projectPluginActions = {
  get: {
    capability_id: "projects.plugins.get",
    operation: "query",
    action: {
      title: "View project plugins",
      description: "Read the current project's plugins with a version to check when saving. Those also under switched_off are not running: the person turned them off here.",
      kind: "query", effect: "read", scope: "project", audiences: ["user", "plugin", "agent", "workflow", "mcp"], permissions: [], subject_kinds: ["project"],
      input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }),
      output_schema: projectPluginMembershipSchema, output_type: "project.plugin_membership",
    },
  } as ActionDefinition<Record<string, never>, VersionedProjectPluginMembership>,
  set: {
    capability_id: "projects.plugins.set",
    operation: "command",
    action: {
      title: "Change project plugins",
      description: "Use the version read earlier to enable or remove a project plugin and adjust its companion plugins.",
      kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["user"], permissions: ["projects:settings"], subject_kinds: ["project"],
      input_schema: inputSchemaFor<SetProjectPluginInput>()({
        type: "object",
        properties: { plugin_id: pluginUuid, enabled: { type: "boolean" }, expected_revision: expectedRevision },
        required: ["plugin_id", "enabled"],
      }),
      output_schema: projectPluginMembershipSchema, output_type: "project.plugin_membership",
    },
  } as ActionDefinition<SetProjectPluginInput, VersionedProjectPluginMembership>,
} as const;

const partitionPluginMembershipSchema: ActionSchema = {
  type: "object",
  properties: { partition_id: { type: "string", minLength: 1 }, plugins: membershipPluginIds, switched_off: membershipPluginIds, revision: expectedRevision },
  required: ["partition_id", "plugins", "revision"],
};

/**
 * The partition's plugin members (specs/unified-partition-plugins §4.1, V6; scene-and-page-contract P-3a widened to every partition). The call
 * context gives the partition, `personal` included, and the actor; scene adoption and the assistant's configuration both write through `set`,
 * the assistant only after the person confirms its preview (audience `user`).
 */
export const partitionPluginActions = {
  get: {
    capability_id: "partitions.plugins.get",
    operation: "query",
    action: {
      title: "View enabled plugins",
      description: "List the plugins of this personal space or project and return the version to check when saving. Those also under switched_off are not running: the person turned them off here.",
      kind: "query", effect: "read", scope: "project", audiences: ["user", "plugin", "agent", "workflow", "mcp"], permissions: [], subject_kinds: ["project"],
      input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }),
      output_schema: partitionPluginMembershipSchema, output_type: "partition.plugin_membership",
    },
  } as ActionDefinition<Record<string, never>, VersionedPartitionPluginMembership>,
  set: {
    capability_id: "partitions.plugins.set",
    operation: "command",
    action: {
      title: "Change plugins in this space",
      description: "Enable or remove plugins and their companions in this personal space or project using the version read earlier. Apply all changes together or none.",
      kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["user"], permissions: ["projects:settings"], subject_kinds: ["project"],
      input_schema: inputSchemaFor<SetPartitionPluginsInput>()({
        type: "object",
        properties: {
          changes: { type: "array", minItems: 1, items: {
            type: "object", properties: { plugin_id: pluginUuid, enabled: { type: "boolean" } },
            required: ["plugin_id", "enabled"] } },
          expected_revision: expectedRevision,
        },
        required: ["changes"],
      }),
      output_schema: partitionPluginMembershipSchema, output_type: "partition.plugin_membership",
    },
  } as ActionDefinition<SetPartitionPluginsInput, VersionedPartitionPluginMembership>,
} as const;

/** A person's and a plugin's recent materials in this project; the caller and the project come from the call context (§2.1). */
export const materialRecentActions = {
  /** To a plugin, only what it can read this moment: a material it cannot read is not named, and not counted. */
  read: {
    capability_id: "materials.recent",
    operation: "query",
    // It asks each owner now, so it waits like a call to another service and does not hold the project's queue.
    action: { title: "List recently used materials", description: "Read this caller's recent materials in the current project, newest first. Resolve the sources at read time.", kind: "query", effect: "read", scope: "project", audiences: ["user", "plugin"], scheduling: "concurrent",
      permissions: [], subject_kinds: ["project"], input_schema: inputSchemaFor<PageRequest>()({ type: "object", properties: PAGE_REQUEST_PROPERTIES }),
      output_schema: { type: "object", properties: { next_cursor: NEXT_CURSOR_SCHEMA, items: { type: "array", items: { type: "object",
        properties: { ref: MATERIAL_REF_SCHEMA, origin: { anyOf: [MATERIAL_ORIGIN_SCHEMA, { type: "null" }] } }, required: ["ref", "origin"] } } }, required: ["items", "next_cursor"] },
      output_type: "materials.recent" },
  } as ActionDefinition<PageRequest, Page<RecentMaterial>>,
  /** Answers nothing about what it kept: a reference the caller cannot read is dropped silently, so a call here cannot probe for one. */
  record: {
    capability_id: "materials.recent.record",
    operation: "command",
    // Reading each reference's origin waits on its owner, so it is concurrent too and commits after `beforeEffect()`.
    action: { title: "Record material use", description: "Call after a reference, task attachment or open operation commits. Record only readable references, never their contents.", kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "plugin"], scheduling: "concurrent",
      permissions: [], subject_kinds: ["project"], input_schema: inputSchemaFor<{ refs: MaterialRef[] }>()({ type: "object", properties: { refs: { type: "array", items: MATERIAL_REF_SCHEMA, minItems: 1 } }, required: ["refs"] }),
      output_schema: { type: "object", properties: {} } },
  } as ActionDefinition<{ refs: MaterialRef[] }, Record<string, never>>,
};

/** Where each reference shown beside a page's content comes from, read now under the caller's authority (§2). */
export const materialOriginActions = {
  read: {
    capability_id: "materials.origins",
    operation: "query",
    action: { title: "Read material sources", description: "Resolve each source in input order with the caller's current access. Do not disclose why a source is unavailable.", kind: "query", effect: "read", scope: "project",
      audiences: ["user", "plugin"], scheduling: "concurrent", permissions: [], subject_kinds: ["project"],
      input_schema: inputSchemaFor<{ items: MaterialOriginQuery[] }>()({ type: "object", properties: { items: { type: "array", items: MATERIAL_ORIGIN_QUERY_SCHEMA, minItems: 1 } }, required: ["items"] }),
      output_schema: { type: "object", properties: { items: { type: "array", items: MATERIAL_ORIGIN_ANSWER_SCHEMA } }, required: ["items"] },
      output_type: "materials.origins" },
  } as ActionDefinition<{ items: MaterialOriginQuery[] }, { items: MaterialOriginAnswer[] }>,
};
