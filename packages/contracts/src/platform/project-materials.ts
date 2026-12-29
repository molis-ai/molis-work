import { objectSchema as closed } from "./shared-helpers.js";
import { type ArtifactReference, ARTIFACT_REFERENCE_SCHEMA } from "../modules/artifacts.js";
import { type ActionSubject, inputSchemaFor } from "./action-types-meta.js";
import type { DirectoryAccess } from "../modules/projects.js";
import type { ActionDefinition, ActionSchema } from "./actions.js";
import { defineFileContentAction, defineFileEntriesAction } from "./intake-file-types.js";
import { defineSubjectContextAction } from "./action-presentation.js";
import type { SystemOutputSource } from "./plugin-wiring.js";
import { FILE_SNAPSHOT_SCHEMA_VERSION, FILE_SNAPSHOT_TYPE, FILE_TEXT_SELECTION_SCHEMA_VERSION, FILE_TEXT_SELECTION_TYPE, FILES_COLLECTION_SCHEMA_VERSION, FILES_COLLECTION_TYPE, WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND, workspaceReadActions, type FileSnapshot, type FileTextSelection, type WorkspaceFileResult } from "../modules/workspace-artifacts.js";
import { fileResult, integer as offset, nullable, path as filePath, snapshot as snapshotShape, workspace as workspaceShape } from "../modules/workspace-action-schemas.js";

// ── material-ref.ts ──

/**
 * What the materials panel, the picker, "add to task", a citation and a provenance line all call one thing
 * (specs/shared-sources-and-surfaces §2). A reference names a material and says nothing about who may read it: no owner, no project,
 * no installation. Those come from the call context and the action catalog, and what shows beside a reference is read at the moment
 * it shows (`MaterialOrigin`), so a revoked or deleted material cannot answer from an old copy.
 */
export type MaterialPin =
  /** The file as it is now; `read_revision` is the revision read, for telling the person it has moved on since. For a local file that is the sha256 of its bytes or `size:<bytes>`, which `assertMaterialRef` checks. */
  | { mode: "current"; read_revision: string }
  /** A fixed version in the 成果库. */
  | { mode: "fixed"; version: ArtifactReference }
  /** A snapshot or selection: a process item, which never enters the 成果库. */
  | { mode: "snapshot"; version: ArtifactReference };

/** Where in the material a selection falls, in the terms `horizontal/knowledge` uses for its anchors and 1-based lines. */
export interface MaterialRange { anchor?: string; line?: number; length?: number; page?: number }

export interface MaterialRef {
  /** The identity its owner gives. A local file is `WORKSPACE_FILE_SUBJECT_KIND` with id `<workspace_id>:<relative path>`. */
  subject: ActionSubject;
  pin: MaterialPin;
  range?: MaterialRange;
}

// ── project-materials.ts ──

/** What shows beside a reference. Read by the platform from the `MaterialRef` under the caller's current authority; never stored with it. */
export interface MaterialOrigin {
  source: "directory" | "import" | "object";
  /** For display. The platform finds the owner through the action catalog and does not authorize by this. */
  owner: { kind: "plugin" | "system"; id: string; title: string };
  /**
   * With source "directory": always for ok, changed, truncated and unreadable; for missing and forbidden only when the platform could tell
   * which directory; never for unmapped.
   */
  directory?: { workspace_id: string; display_name: string; access: DirectoryAccess };
  /** `unmapped`: the id is not a directory of this project, and no folder has been named for it. Only with `source: "directory"`, and then without `directory`. */
  state: "ok" | "changed" | "missing" | "forbidden" | "truncated" | "unreadable" | "unmapped";
  note?: string;
}

/**
 * One line of "recently used": the stored reference and its origin as read just now (§2.1). `origin` is null only to the person, when
 * no one owner can be found for it now (its plugin was uninstalled, or more than one declares its kind); a plugin is not given the line.
 */
export interface RecentMaterial { ref: MaterialRef; origin: MaterialOrigin | null }

/**
 * One item `materials.origins@1` reads: a full reference, or only its subject when no revision was kept (an old Goal input with no
 * fingerprint). A subject alone is only looked for, never compared, and always says `unchecked`.
 */
export type MaterialOriginQuery = { ref: MaterialRef } | { subject: ActionSubject };
/**
 * The origin of one item, in the order asked. Null to a plugin for what it cannot read, what is gone, or what has no one owner now: it
 * is not told which. Null to the person only for what has no one owner now (its plugin was uninstalled, or more than one declares its kind).
 */
export interface MaterialOriginAnswer { origin: MaterialOrigin | null }
/** How many `current` references one read compares by content; the rest are only looked for. */
export const MATERIAL_ORIGINS_COMPARE = 5;
/** The notes the platform writes into an origin (Chinese source text, translated where shown). */
export const MATERIAL_ORIGIN_NOTES = {
  unchecked: "内容没有核对",
  former_default_output: "这个项目原来的默认位置",
  other_default_output: "另一台设备的默认位置",
} as const;

const text = { type: "string", minLength: 1 } as const;
const positive = { type: "integer", minimum: 1 } as const;
const version = ARTIFACT_REFERENCE_SCHEMA;
const accesses = ["read", "read_write"] satisfies DirectoryAccess[];

/** The JSON shape only. A workspace file id's path also has to stay inside its folder, and its `read_revision` has to be the sha256 of its bytes or `size:<bytes>`, so an owner runs `assertMaterialRef` on what it accepts. */
const subject = /* @__PURE__ */ closed({ kind: text, id: text });
export const MATERIAL_REF_SCHEMA = /* @__PURE__ */ (() => closed({
  subject,
  pin: { oneOf: [
    closed({ mode: { const: "current" }, read_revision: text }),
    closed({ mode: { const: "fixed" }, version }),
    closed({ mode: { const: "snapshot" }, version }),
  ] },
  range: { ...closed({ anchor: text, line: positive, length: positive, page: positive }, []), minProperties: 1 },
}, ["subject", "pin"]))();

const anyText = { type: "string" };
export const MATERIAL_ORIGIN_SCHEMA: ActionSchema = /* @__PURE__ */ (() => ({
  ...closed({
    source: { enum: ["directory", "import", "object"] },
    owner: closed({ kind: { enum: ["plugin", "system"] }, id: anyText, title: anyText }),
    directory: closed({ workspace_id: anyText, display_name: anyText, access: { enum: accesses } }),
    state: { enum: ["ok", "changed", "missing", "forbidden", "truncated", "unreadable", "unmapped"] },
    note: anyText,
  }, ["source", "owner", "state"]),
  if: { properties: { state: { const: "unmapped" } } },
  then: { properties: { source: { const: "directory" } }, not: { required: ["directory"] } },
  else: {
    if: { properties: { source: { const: "directory" } } },
    // A folder this project no longer has, or one the caller may not read, can leave its name and access out.
    then: { if: { properties: { state: { enum: ["missing", "forbidden"] } } }, then: true, else: { required: ["directory"] } },
    else: { not: { required: ["directory"] } },
  },
}))();

export const MATERIAL_ORIGIN_QUERY_SCHEMA = /* @__PURE__ */ (() => ({ oneOf: [closed({ ref: MATERIAL_REF_SCHEMA }), closed({ subject })] } as const))();
export const MATERIAL_ORIGIN_ANSWER_SCHEMA: ActionSchema = /* @__PURE__ */ (() => closed({ origin: { anyOf: [MATERIAL_ORIGIN_SCHEMA, { type: "null" }] } }))();

/** The platform's materials service (Files retirement, specs/batch-06-shared-tools §3): a system provider of actions and of process items. */
export const MATERIALS_PROVIDER_ID = "system.materials";

/** Its four output ports: the folder being read, a fixed text before and after, and a fixed selection. `before` and `after` share one type. */
export const MATERIALS_PORTS = /* @__PURE__ */ Object.freeze({ files: "files", before: "before", after: "after", selection: "selection" } as const);

/** The one registration of the platform as a producer: what it may write and which ports it offers. */
export const SYSTEM_MATERIALS_SOURCE: SystemOutputSource = /* @__PURE__ */ (() => Object.freeze({
  plugin_id: MATERIALS_PROVIDER_ID,
  name: "Materials",
  process_items: Object.freeze([
    Object.freeze({ artifact_type_id: FILES_COLLECTION_TYPE, schema_version: FILES_COLLECTION_SCHEMA_VERSION }),
    Object.freeze({ artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION }),
    Object.freeze({ artifact_type_id: FILE_TEXT_SELECTION_TYPE, schema_version: FILE_TEXT_SELECTION_SCHEMA_VERSION }),
  ]),
  outputs: Object.freeze([
    Object.freeze({ port: MATERIALS_PORTS.files, artifact_type_id: FILES_COLLECTION_TYPE, schema_version: FILES_COLLECTION_SCHEMA_VERSION }),
    Object.freeze({ port: MATERIALS_PORTS.before, artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION }),
    Object.freeze({ port: MATERIALS_PORTS.after, artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION }),
    Object.freeze({ port: MATERIALS_PORTS.selection, artifact_type_id: FILE_TEXT_SELECTION_TYPE, schema_version: FILE_TEXT_SELECTION_SCHEMA_VERSION }),
  ]),
}))();

/** The platform producers a Manifest may name as a port's `default_source` and a binding may read from: today only the materials service. */
export const SYSTEM_OUTPUT_SOURCES: readonly SystemOutputSource[] = /* @__PURE__ */ Object.freeze([SYSTEM_MATERIALS_SOURCE]);
export const systemOutputSource = (pluginId: string): SystemOutputSource | undefined => SYSTEM_OUTPUT_SOURCES.find(source => source.plugin_id === pluginId);

/** One of the project's folders as the materials service shows it; `handle` is the folder's id, never a path. */
export interface MaterialsWorkspace { workspace_id: string; name: string; handle: string }
export interface MaterialsOpenInput { workspace_id: string; path: readonly string[] }
export interface MaterialsOpenResult { workspace: MaterialsWorkspace; result: WorkspaceFileResult; path: readonly string[] }
/** The ports a capture may also hand its version to. */
export type MaterialsCapturePort = "before" | "after" | "selection";
/**
 * Fix the text the caller has seen (its `fingerprint`), or a UTF-16 half-open range of it. With `port`, the version is also handed on
 * at that output in the same commit; without, only the reference is returned.
 */
export interface MaterialsCaptureInput {
  workspace_id: string; path: readonly string[];
  /** What the caller saw of a file read whole (its fingerprint); a file read in windows names the window instead (`cursor`). */
  fingerprint?: string;
  /** The `window.cursor` of the window a selection of a long file falls in: the owner reads that window again and cuts from it. */
  cursor?: string;
  port?: MaterialsCapturePort; start?: number; end?: number;
}
export interface MaterialsCaptureResult { ref: MaterialRef; port: MaterialsCapturePort | null; snapshot: FileSnapshot | FileTextSelection }
/**
 * `head` checks the reference and says what it names now; `text` also returns its text. A file too long for one read is read in windows:
 * the first without `cursor`, each next with the `next_cursor` the last one gave.
 */
export interface MaterialsReadInput { ref: MaterialRef; mode: "head" | "text"; cursor?: string }
/**
 * One window of a long file: its text starts at UTF-16 offset `start` of the whole file. `cursor` names this window (to fix a selection in
 * it), `next_cursor` the next one, null at the end. Both are the owner's, bound to this project, this person and this file as it was read:
 * any change to the file, and a restarted Host, ends them; read from the start again.
 */
export interface MaterialsReadWindow { start: number; cursor: string; next_cursor: string | null }
export interface MaterialsReadResult {
  /** The reference as its owner states it: the same material, nothing the caller wrote that the owner does not keep. */
  ref: MaterialRef;
  title: string;
  /** The revision read now; for a file, the sha256 of its bytes, or `size:<bytes>` when it was too large to read whole. */
  read_revision: string;
  /** False when `read_revision` cannot be compared with another (a size only). */
  comparable: boolean;
  /** `changed`: a `current` reference whose revision is not the one read now. Fixed and snapshot versions never change. */
  state: "ok" | "changed";
  /** Only with `mode: "text"`. */
  text?: string;
  /**
   * A selection's UTF-16 half-open range in the file it was cut from, as its owner recorded it; for a current file read by whole lines
   * (`range.line`, `range.length`), where those lines fall in it.
   */
  selection?: { start: number; end: number };
  /** Only for a file read in windows. */
  window?: MaterialsReadWindow;
  /**
   * The text is not all of it. A folder (`WORKSPACE_FOLDER_SUBJECT_KIND`) reads as its one-level listing (one name a line, folders first, each
   * with a trailing "/"), and the workspace read stopped before the folder ended; a document says more than its reader took in.
   */
  truncated?: true;
  /** Only for a document (a PDF, an Office file): how its words were read, and which of them are missing. */
  issues?: readonly string[];
}

/**
 * What a fixed version of the materials service stands for, restored from the version alone (a Goal keeps only its UUID):
 * the full reference, its title and digest, or nulls when the caller cannot read it, with no path.
 */
export interface MaterialsPinnedInput { versions: readonly ArtifactReference[] }
export interface MaterialsPinnedResult { items: Array<{ version: ArtifactReference; ref: MaterialRef | null; title: string | null; read_revision: string | null }> }

/** Where a person was last reading in this project: a folder of it and a path in it, never an absolute path. */
export interface MaterialsPosition { workspace_id: string; path: readonly string[] }

/** A directory list for the picker. Only the name and reference cross the boundary. */
export interface MaterialsFolderPage {
  entries: { title: string; subject: ActionSubject }[];
  truncated: boolean;
}
const folderPage = /* @__PURE__ */ closed({ entries: { type: "array", items: closed({ title: text, subject }) }, truncated: { type: "boolean" } });
// Names come from the project catalog alone. Opening any folder additionally requires the workspace file reader.
const directoryReading = { permissions: ["workspace:read"], required_actions: [{ capability_id: "projects.directories.get" }] };
const materialsReading = { ...directoryReading, required_actions: [
  { capability_id: workspaceReadActions.file.capability_id },
  ...directoryReading.required_actions,
] };
const capturePort = { enum: ["before", "after", "selection"] } as const;
const cursorShape = { type: "string", minLength: 1 } as const;

/**
 * `open` and `capture` also write (the reading position, the fixed process item, the platform's ports), so they ask what Files' own
 * open and capture asked and are offered to the person only, directly or through a plugin's page: as with Files, no Agent, workflow
 * or MCP client moves Diff's versions or the project's reading folder.
 *
 * The platform's materials service (Files retirement, specs/batch-06-shared-tools §3 and materials-ui-contract §1, §5): open a file of the
 * project's folders, fix what was seen as a process item, and read a reference back. Project, person and calling plugin come from the call.
 */
export const materialsActions = /* @__PURE__ */ (() => ({
  roots: {
    capability_id: "materials.folder.roots", operation: "query",
    action: { title: "List project folders", description: "List the current project's folder names and references for the person without reading their contents.",
      kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user"], subject_kinds: ["project"], ...directoryReading,
      input_schema: inputSchemaFor<Record<string, never>>()(closed({})), output_schema: folderPage },
  } as ActionDefinition<Record<string, never>, MaterialsFolderPage>,
  browse: {
    capability_id: "materials.folder.browse", operation: "query",
    action: { title: "Browse a project folder", description: "List one level of a linked folder for the person. No file is opened.",
      kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user"], subject_kinds: [WORKSPACE_FOLDER_SUBJECT_KIND], ...materialsReading,
      input_schema: inputSchemaFor<{ folder_id: string }>()(closed({ folder_id: text })), output_schema: folderPage },
  } as ActionDefinition<{ folder_id: string }, MaterialsFolderPage>,
  open: {
    capability_id: "materials.open",
    operation: "command",
    action: { title: "Open project material", description: "Read a text file within the project folder's limits and save the reading position. When the folder can be listed, also offer its files as a collection to plugins connected to the materials output.",
      kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["user", "plugin"], subject_kinds: ["workspace", "file"], ...materialsReading,
      permissions: ["artifact:read", "artifact:write", "storage:private", "workspace:read"],
      input_schema: inputSchemaFor<MaterialsOpenInput>()(closed({ workspace_id: { type: "string", minLength: 1 }, path: filePath })),
      output_schema: closed({ workspace: workspaceShape, result: fileResult, path: filePath }) },
  } as ActionDefinition<MaterialsOpenInput, MaterialsOpenResult>,
  capture: {
    capability_id: "materials.capture",
    operation: "command",
    action: { title: "Pin project material", description: "Verify the file fingerprint or window cursor and save the full text or the selected passage as a snapshot. Return its reference and publish it to the requested port, if any, in the same transaction. Leave the source file unchanged.",
      kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["user", "plugin"], subject_kinds: ["workspace", "file"], ...materialsReading,
      permissions: ["artifact:read", "artifact:write", "storage:private", "workspace:read"],
      input_schema: inputSchemaFor<MaterialsCaptureInput>()({ ...closed({ workspace_id: { type: "string", minLength: 1 }, path: filePath, fingerprint: { type: "string", minLength: 1 },
        cursor: cursorShape, port: capturePort, start: offset, end: offset }, ["workspace_id", "path"]), oneOf: [{ required: ["fingerprint"] }, { required: ["cursor", "start", "end"] }] }),
      output_schema: closed({ ref: MATERIAL_REF_SCHEMA, port: nullable(capturePort), snapshot: snapshotShape }) },
  } as ActionDefinition<MaterialsCaptureInput, MaterialsCaptureResult>,
  read: {
    capability_id: "materials.read",
    operation: "query",
    action: { title: "Read a material reference", description: "Resolve a material reference under the caller's current authority. Use head to verify its target or text to include content. A folder reads as its one-level listing; a current file with range.line reads those whole lines. Use a cursor only to read a text window of a current file without a range. Saved versions and selections already specify their extent and do not accept an additional range. Deny without disclosing data if unreadable. Pinned artifact versions also require artifact:read or the plugin equivalent artifacts:read.",
      kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user", "agent", "workflow", "mcp", "plugin"], subject_kinds: ["workspace", "file"], ...materialsReading,
      input_schema: inputSchemaFor<MaterialsReadInput>()(closed({ ref: MATERIAL_REF_SCHEMA, mode: { enum: ["head", "text"] }, cursor: cursorShape }, ["ref", "mode"])),
      output_schema: closed({ ref: MATERIAL_REF_SCHEMA, title: { type: "string" }, read_revision: { type: "string", minLength: 1 }, comparable: { type: "boolean" },
        state: { enum: ["ok", "changed"] }, text: { type: "string" }, selection: closed({ start: offset, end: offset }),
        window: closed({ start: offset, cursor: cursorShape, next_cursor: nullable(cursorShape) }), truncated: { const: true }, issues: { type: "array", items: { type: "string" } } }, ["ref", "title", "read_revision", "comparable", "state"]),
      output_type: "materials.read" },
  } as ActionDefinition<MaterialsReadInput, MaterialsReadResult>,
  position: {
    capability_id: "materials.position",
    operation: "query",
    action: { title: "Read the last reading position", description: "Read the last file this person opened in this project. Return no file if the folder has left the project. Do not write anything.",
      kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user", "plugin"], subject_kinds: ["project"], ...materialsReading,
      input_schema: inputSchemaFor<Record<string, never>>()(closed({})),
      output_schema: closed({ position: nullable(closed({ workspace_id: { type: "string", minLength: 1 }, path: filePath })) }),
      output_type: "materials.position" },
  } as ActionDefinition<Record<string, never>, { position: MaterialsPosition | null }>,
  pinned: {
    capability_id: "materials.pinned",
    operation: "query",
    action: { title: "View a pinned source", description: "Look up each saved file or selection by version UUID. Return its reference, title and content digest, without the text. If unavailable or not readable, return only the supplied version and null fields, without a path.",
      kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user", "agent", "workflow", "mcp", "plugin"], subject_kinds: ["file"], ...materialsReading,
      result_items: { list: "items", id: "version.version_uuid", title: "title" },
      input_schema: inputSchemaFor<MaterialsPinnedInput>()(closed({ versions: { type: "array", minItems: 1, items: version } })),
      output_schema: closed({ items: { type: "array", items: closed({ version, ref: nullable(MATERIAL_REF_SCHEMA), title: nullable({ type: "string" }), read_revision: nullable({ type: "string" }) }) } }),
      output_type: "materials.pinned" },
  } as ActionDefinition<MaterialsPinnedInput, MaterialsPinnedResult>,
}))();

/**
 * The files of the project's folders as a side panel source (materials-ui-contract §6): every folder of the project, listed under its name
 * and previewed in place. They took over from the Files plugin's `files.side.*`; no plugin page opens them.
 */
/** The workbench's main-area reader of the project's folders: where a listed file opens when the person asks for room to read. */
export const MATERIALS_SURFACE = "materials";
const projectFileKinds = [{ kind: WORKSPACE_FILE_SUBJECT_KIND, title: "Project folder files", surface: MATERIALS_SURFACE }];
const readingFolders = <Definition extends ActionDefinition>(definition: Definition): Definition => ({ ...definition, action: { ...definition.action, ...materialsReading } });
export const materialsFileSource = {
  folder: /* @__PURE__ */ readingFolders(defineSubjectContextAction("materials.folder.subject", WORKSPACE_FOLDER_SUBJECT_KIND, "project folder", [])),
  entries: /* @__PURE__ */ readingFolders(defineFileEntriesAction("materials.files.entries", projectFileKinds, "List project folder files", [])),
  content: /* @__PURE__ */ readingFolders(defineFileContentAction("materials.files.content", projectFileKinds, "Read a project folder file", [])),
  /** The one reader of a project-folder file's context (`isSubjectReader`): what Placement and the other subject readers find for `workspace_file`. */
  subject: /* @__PURE__ */ readingFolders(defineSubjectContextAction("materials.subject.read", WORKSPACE_FILE_SUBJECT_KIND, "project file", [])),
};
