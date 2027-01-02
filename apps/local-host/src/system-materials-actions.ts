import { portTypeKey } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";
import { isSkippedFolder, materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";
import { pageCaller, pageCursor, fileEntriesPage, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { ActionError, bindActionHandler, fileContentOf, retainActionAuthority, type ActionClient, type ActionExecutionContext, type ActionProviderRegistration,
  type ActionSubject, type FileEntry, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { isDirectHuman, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ARTIFACT_SUBJECT_KIND, PERSON_ONLY_ITEM, type ArtifactJsonValue, type ArtifactMetadata, type ArtifactReference, type ArtifactsApplicationApi, type FixedVersionRecord, type ProcessItemsApplicationApi, isUsableVersion } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { knowledgeErrors } from "@molis-ai/molis-work-service-knowledge";
import { projectDirectoryActions, type ProjectDirectories, type ProjectDirectory } from "@molis-ai/molis-work-contracts/modules/projects";
import { FILE_SNAPSHOT_SCHEMA_VERSION, FILE_SNAPSHOT_TYPE, FILE_TEXT_SELECTION_SCHEMA_VERSION, FILE_TEXT_SELECTION_TYPE, FILES_COLLECTION_SCHEMA_VERSION, FILES_COLLECTION_TYPE,
  fileSnapshotFitsInline, parseFilePath, parseFileSnapshot, parseFileTextSelection, parseTextSelectionRange, resolveWorkspaceFileSubject, resolveWorkspaceId, workspaceFileSubjectId,
  workspaceFolderRevision, workspaceReadActions, WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND, type FileSnapshot, type FilesCollection, type FileTextSelection,
  type WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { MATERIALS_PORTS, MATERIALS_PROVIDER_ID, MATERIALS_SURFACE, materialsActions, materialsFileSource, SYSTEM_MATERIALS_SOURCE, type MaterialRef,
  type MaterialsCaptureInput, type MaterialsPinnedResult, type MaterialsPosition, type MaterialsReadResult, type MaterialsWorkspace } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { projectWorkspaceFiles, type ProjectCapabilityPorts } from "./project-capabilities.js";
import { credentialPathForbidden } from "./workspace-path-permission.js";
import { WORKSPACE_WINDOW_BYTES, type WorkspaceWindowPosition, type WorkspaceWindowResult } from "./workspace-files.js";
import { isDocumentFile } from "./workspace-words.js";
import { assertMaterialRef } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { SqlitePluginPrivateStorage, type PluginInputGraph } from "@molis-ai/molis-work-plugin-runtime";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import { runningProjectPluginPlatforms } from "./project-plugin-state.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

/**
 * The platform's materials service (Files retirement, specs/batch-06-shared-tools §3, materials-ui-contract §1, §5): the reading, fixing and
 * reading-back the Files plugin used to do, as a system provider every plugin and page calls the same way. It is the one producer of the
 * process items it writes: every version carries `SYSTEM_MATERIALS_SOURCE`'s id, stamped here and never taken from input,
 * and what a port hands on is committed with its version in one transaction (BSH-05). Project, person and calling plugin come from the call.
 */
export interface SystemMaterialsPorts {
  /** The project's action client: folders and files are read through their own actions, under the caller's authority. */
  client: ActionClient;
  /** The project database the process items, port values and reading positions are written to, in one transaction. */
  db: SqliteDatabase;
  processItems: ProcessItemsApplicationApi;
  artifacts: ArtifactsApplicationApi;
  /** The Runtime's private values, where this service keeps reading positions under its own system id. */
  privateValues: Pick<SqlitePluginPrivateStorage, "forSystem">;
  /** The running plugin platform's wiring graph, or null when the project's plugins are not running (then nothing is handed on). */
  wiring(): Promise<PluginInputGraph | null>;
  /** One window of a long text file in a folder this project grants; absent where the Host reads no folders. */
  windows?(caller: ActionExecutionContext, query: { workspace_id: string; path: readonly string[] }, from: WorkspaceWindowPosition | null): Promise<WorkspaceWindowResult>;
  /** A whole picture or PDF in a folder this project grants, for the side panel's preview; absent where the Host reads no folders. */
  bytes?(caller: ActionExecutionContext, query: { workspace_id: string; path: readonly string[] }): Promise<WorkspaceFileResult>;
}

/** Who a window cursor is for and where it reads next: the project, the person, the reference's id and the folder it resolved to. */
/** Reading and capturing a selection share one authenticated window for this provider and file. */
function windowCursors(projectId: string) {
  const key = randomBytes(32);
  return (caller: ActionExecutionContext, workspaceId: string, path: readonly string[]) => {
    const reader = pageCaller({ ...caller, current_action: undefined });
    const cursor = pageCursor(["integer", "integer", "text"], reader, ["materials.window", projectId, workspaceFileSubjectId(workspaceId, path)], key);
    return {
      open(token: string): WorkspaceWindowPosition {
        const [offset, utf16, observed] = cursor.decode(token)!;
        return { offset, utf16, observed };
      },
      seal(position: WorkspaceWindowPosition) {
        return cursor.encode(position.offset, position.utf16, position.observed);
      },
    };
  };
}

const POSITION_KEY = "reading-position";
/** The folder ports last carried, project-wide: reading another folder withdraws what they hand on (as Files did). */
const LAST_FOLDER_KEY = "last-workspace";
const POSITION_MAX = 16_384;
const producer = { plugin_id: MATERIALS_PROVIDER_ID };
const SNAPSHOT_TYPES = new Set([portTypeKey(FILE_SNAPSHOT_TYPE, FILE_SNAPSHOT_SCHEMA_VERSION), portTypeKey(FILE_TEXT_SELECTION_TYPE, FILE_TEXT_SELECTION_SCHEMA_VERSION)]);

const shown = (folder: ProjectDirectory): MaterialsWorkspace => ({ workspace_id: folder.workspace_id, name: folder.display_name, handle: folder.workspace_id });
const positionKey = (actorId: string) => `${POSITION_KEY}:${actorId}`;

export function parsePosition(raw: string | null): MaterialsPosition | null {
  if (!raw || raw.length > POSITION_MAX) return null;
  try {
    const value = JSON.parse(raw) as { workspace_id?: unknown; path?: unknown };
    return typeof value.workspace_id === "string" && value.workspace_id ? { workspace_id: value.workspace_id, path: parseFilePath(value.path) } : null;
  } catch { return null; }
}

/** Why a text read gave no text, in the words the person sees. */
function notText(result: WorkspaceFileResult | WorkspaceWindowResult): ActionError {
  switch (result.outcome) {
    case "missing": return new ActionError("actions.subject_unavailable", "File missing", { text_key: "workbench.native-files.file-no-longer-exists" });
    case "denied": return new ActionError("actions.forbidden", "Workspace file read denied", { text_key: "workbench.materials-stage.error.path-unreadable" });
    case "changed": return new ActionError("actions.subject_changed", "File changed during read", { text_key: "workbench.materials-stage.error.read-changed" });
    case "too-large": return new ActionError("actions.input_too_large", "File exceeds single read limit", { text_key: "workbench.materials-stage.error.read-limit", text_args: { size: result.bytes, limit: result.limit } });
    default: return new ActionError("actions.subject_incompatible", "Expected a text file", { text_key: "workbench.materials-stage.error.not-text" });
  }
}

/** Why a folder read gave no listing, in the words the person sees. */
function notFolder(result: WorkspaceFileResult): ActionError {
  if (result.outcome === "missing") return new ActionError("actions.subject_unavailable", "Folder missing", { text_key: "workbench.projects.error.folder-inaccessible" });
  if (result.outcome === "denied") return new ActionError("actions.forbidden", "Workspace folder read denied", { text_key: "workbench.projects.error.folder-inaccessible" });
  return new ActionError("actions.subject_incompatible", "Expected a folder", { text_key: "common.error.invalid" });
}

/**
 * Whole lines `line` to `line + length - 1` of a text (1-based, split at each line feed, as a pick's envelope splits them), without the
 * line feed after the last, and where they fall in it (UTF-16, half-open). Lines past the end are not there to give; null when the first
 * line is past it.
 */
function wholeLines(text: string, line: number, length: number): { text: string; selection: { start: number; end: number } } | null {
  let start = 0;
  for (let at = 1; at < line; at += 1) {
    const feed = text.indexOf("\n", start);
    if (feed < 0) return null;
    start = feed + 1;
  }
  let end = start;
  for (let at = 0; at < length; at += 1) {
    const feed = text.indexOf("\n", end);
    if (feed < 0) { end = text.length; break; }
    end = at === length - 1 ? feed : feed + 1;
  }
  return { text: text.slice(start, end), selection: { start, end } };
}

/** What every step of the service shares: its stored values, its cursors, the caller's reads and the one write window. */
function materialsCore(projectId: string, ports: SystemMaterialsPorts) {
  const values = ports.privateValues.forSystem(MATERIALS_PROVIDER_ID), cursors = windowCursors(projectId);
  const nested = (caller: ActionExecutionContext, definition: { capability_id: string }) =>
    retainActionAuthority(caller, { capability_id: definition.capability_id, provider_id: MATERIALS_PROVIDER_ID });
  const folders = (caller: ActionExecutionContext) => ports.client.invoke(caller, projectDirectoryActions.get, {}) as Promise<ProjectDirectories>;
  /** The folder the caller named, exactly: one of this project's now, under the caller's authority. */
  async function folderOf(caller: ActionExecutionContext, workspaceId: unknown): Promise<ProjectDirectory> {
    const all = typeof workspaceId === "string" && workspaceId ? await folders(caller) : null;
    const folder = all?.directories.find(item => item.workspace_id === workspaceId);
    if (!folder) throw new ActionError("actions.subject_unavailable", "Workspace folder no longer in project", { text_key: "workbench.materials-stage.error.folder-missing" });
    return folder;
  }
  const read = (caller: ActionExecutionContext, workspaceId: string, path: readonly string[], kind: "directory" | "text" | "words", maxBytes?: number) =>
    ports.client.invoke(caller, workspaceReadActions.file, { workspace_id: workspaceId, path, kind, ...(maxBytes === undefined ? {} : { max_bytes: maxBytes }) }) as Promise<WorkspaceFileResult>;
  /** A file as its own text, for a page that shows the file itself: what a document says stands in for no page of it. */
  const readWindow = (caller: ActionExecutionContext, workspaceId: string, path: readonly string[], maxBytes?: number) =>
    read(caller, workspaceId, path, isDocumentFile(path.at(-1) ?? "") ? "text" : "words", maxBytes);

  /** Records the next version of one port's line and hands it on; inside the caller's transaction. */
  function handOn(graph: PluginInputGraph, port: string, type: { artifact_type_id: string; schema_version: number }, payload: ArtifactJsonValue, actorId: string, metadata?: ArtifactMetadata) {
    const artifact_id = `${MATERIALS_PROVIDER_ID}:${port}`;
    const previous = ports.processItems.query.latestArtifactVersion(projectId, artifact_id)?.version ?? 0;
    const saved = ports.processItems.commands.registerVersion({ project_id: projectId, actor_id: actorId, artifact_id, version: previous + 1, ...type,
      content: { kind: "inline", payload }, ...(metadata ? { metadata } : {}), supersedes_version: previous === 0 ? null : previous, producer });
    graph.publish({ plugin_id: MATERIALS_PROVIDER_ID, port, reference: { version_uuid: saved.artifact.version_uuid }, scope_key: projectId });
    return saved.artifact;
  }
  /** Reading another folder than the ports last carried withdraws what they hand on, in the same transaction as the read's own writes. */
  function switchFolder(graph: PluginInputGraph | null, workspaceId: string, locale?: string | null) {
    if (values.get(LAST_FOLDER_KEY) === workspaceId) return;
    values.set(LAST_FOLDER_KEY, workspaceId);
    for (const port of Object.values(MATERIALS_PORTS)) graph?.invalidate(MATERIALS_PROVIDER_ID, port, readWorkbenchText("workbench.materials-stage.folder-switched", locale));
  }
  /** The one write window: after the caller's last wait, its authority asked again in the same turn as the transaction. */
  function commit<T>(caller: ActionExecutionContext, write: () => T): T {
    return ports.db.transaction(() => { caller.assert_authority_current?.(); return write(); }).immediate();
  }
  return { projectId, ports, values, cursors, nested, folders, folderOf, read, readWindow, handOn, switchFolder, commit };
}
type MaterialsCore = ReturnType<typeof materialsCore>;

/** Fixing what the caller saw (BSH-05): read again, checked, recorded as the platform's process item, and handed on when a port is named. */
function materialsCapture({ projectId, ports, cursors, folderOf, read, handOn, switchFolder, commit }: MaterialsCore) {
  /** The text the caller saw: the whole file, checked against its fingerprint, or the window its cursor names, read again. */
  async function seen(caller: ActionExecutionContext, folder: ProjectDirectory, path: readonly string[], input: MaterialsCaptureInput) {
    if (input.cursor !== undefined) {
      if (!ports.windows) throw new ActionError("actions.service_unavailable", "Ranged file read unavailable", { text_key: "workbench.materials-stage.error.no-range" });
      const from = cursors(caller, folder.workspace_id, path).open(input.cursor);
      const window = await ports.windows(caller, { workspace_id: folder.workspace_id, path }, from);
      if (window.outcome !== "window") throw notText(window);
      return { text: window.text, start: window.start, whole: false };
    }
    const result = await read(caller, folder.workspace_id, path, "words", WORKSPACE_WINDOW_BYTES);
    if (result.outcome !== "text") throw notText(result);
    if (input.fingerprint !== result.fingerprint) throw new ActionError("actions.subject_changed", "File changed before snapshot", { text_key: "workbench.materials-stage.error.snapshot-changed" });
    return { text: result.text, start: 0, whole: true };
  }

  async function capture(caller: ActionExecutionContext, input: MaterialsCaptureInput) {
    const path = parseFilePath(input.path);
    const port = input.port ?? null;
    const ranged = input.start !== undefined || input.end !== undefined;
    if (port === MATERIALS_PORTS.selection ? !ranged : port !== null && ranged) throw new ActionError("actions.input_invalid", "Snapshot range does not match the output port", { text_key: "common.error.invalid" });
    const folder = await folderOf(caller, input.workspace_id);
    const text = await seen(caller, folder, path, input);
    if (!ranged && !text.whole) throw new ActionError("actions.input_invalid", "Whole snapshot requires the complete file", { text_key: "workbench.materials-stage.error.select-range" });
    const base = { workspace: { workspace_id: folder.workspace_id, name: folder.display_name }, path, text: text.text };
    let content: FileSnapshot | FileTextSelection = parseFileSnapshot(base);
    if (ranged) {
      const { start, end } = parseTextSelectionRange(input.start, input.end);
      if (start < text.start || end > text.start + text.text.length) throw new ActionError("actions.input_invalid", "Selection outside the current window", { text_key: "workbench.materials-stage.error.selection-stale" });
      content = parseFileTextSelection({ ...base, start, end, text: text.text.slice(start - text.start, end - text.start) });
    }
    if (!fileSnapshotFitsInline(content)) throw new ActionError("actions.input_too_large", "Snapshot exceeds 1 MiB", { text_key: "workbench.materials-stage.error.selection-limit" });
    const type = ranged ? { artifact_type_id: FILE_TEXT_SELECTION_TYPE, schema_version: FILE_TEXT_SELECTION_SCHEMA_VERSION }
      : { artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION };
    const graph = port ? await ports.wiring() : null;
    if (port && !graph) throw new ActionError("actions.service_unavailable", "Project plugins not running for snapshot", { text_key: "workbench.materials-stage.error.project-not-ready" });
    const payload = JSON.parse(JSON.stringify(content)) as ArtifactJsonValue;
    // C-03, said on the snapshot itself: once the folder leaves the project, nothing here can tell where the file was.
    const metadata: ArtifactMetadata = { [PERSON_ONLY_ITEM]: isCredentialPath(join(folder.canonical_path, ...path)) };
    await caller.beforeEffect();
    const saved = commit(caller, () => {
      if (!graph || !port) {
        const artifact_id = `${MATERIALS_PROVIDER_ID}:capture:${randomUUID()}`;
        return ports.processItems.commands.registerVersion({ project_id: projectId, actor_id: caller.actor_id, artifact_id, version: 1, ...type,
          content: { kind: "inline", payload }, metadata, supersedes_version: null, producer }).artifact;
      }
      switchFolder(graph, folder.workspace_id, caller.locale);
      return handOn(graph, port, type, payload, caller.actor_id, metadata);
    });
    graph?.evaluateAll();
    const ref: MaterialRef = { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(folder.workspace_id, path) },
      pin: { mode: "snapshot", version: { version_uuid: saved.version_uuid } } };
    return { ref, port, snapshot: content };
  }
  return capture;
}

/**
 * A pinned version read back exactly. A snapshot must be one this service wrote; a fixed version is the
 * 成果库's, under its own rules. Either must be available, the caller's own, and name the same file as the reference. What a credential file
 * held is read back by the person acting directly and by no one else, as the file itself is (C-03, `workspacePathAuthorizer`).
 */
export function pinnedFile(caller: Pick<ActionExecutionContext, "actor_id"> & PermissionCaller, record: FixedVersionRecord | null, subjectId: string | null, system: boolean) {
  if (!record || !isUsableVersion(record)) throw new ActionError("actions.subject_unavailable", "Snapshot missing or inactive", { text_key: "workbench.materials-stage.error.snapshot-missing" });
  const file = SNAPSHOT_TYPES.has(portTypeKey(record.artifact_type_id, record.schema_version));
  if (system && (record.producer_plugin_id !== MATERIALS_PROVIDER_ID || !file)) {
    throw new ActionError("actions.subject_incompatible", "Not a platform material snapshot", { text_key: "common.error.invalid" });
  }
  if (record.owner_actor_id !== caller.actor_id) throw new ActionError("actions.forbidden", "Cannot read another person's snapshot", { text_key: "workbench.materials-stage.error.private" });
  if (!file) return { record, content: null, selection: undefined };
  const selection = record.artifact_type_id === FILE_TEXT_SELECTION_TYPE;
  const content = selection ? parseFileTextSelection(record.payload) : parseFileSnapshot(record.payload);
  if (subjectId !== null && workspaceFileSubjectId(content.workspace.workspace_id, content.path) !== subjectId) throw new ActionError("actions.subject_mismatch", "Snapshot does not match the referenced file", { text_key: "workbench.materials-stage.error.snapshot-mismatch" });
  if ((record.metadata[PERSON_ONLY_ITEM] === true || isCredentialPath(content.path.join("/"))) && !isDirectHuman(caller)) throw credentialPathForbidden();
  return { record, content, selection: selection ? { start: (content as FileTextSelection).start, end: (content as FileTextSelection).end } : undefined };
}

/** Direct AI-exclusion check on the referenced subject and pinned version; never cascades to origin documents (§2D #2). */
function assertMaterialNotKeptFromAi(caller: Pick<ActionExecutionContext, "kept_from_ai">, ref: MaterialRef): void {
  if (!caller.kept_from_ai) return;
  const subjects: ActionSubject[] = [ref.subject];
  if (ref.pin.mode === "fixed" || ref.pin.mode === "snapshot") {
    subjects.push({ kind: ARTIFACT_SUBJECT_KIND, id: ref.pin.version.version_uuid });
  }
  if (caller.kept_from_ai(subjects).length > 0) {
    throw knowledgeErrors.excluded("Knowledge source excluded from AI access", { key: "workbench.knowledge.error.excluded" });
  }
}

/**
 * Reading a reference back under the caller's current authority: a pinned version exactly, a current file whole or in windows, or only
 * the whole lines its range names; a current folder as its listing.
 */
function materialsReader({ projectId, ports, cursors, folders, read }: MaterialsCore) {
  const title = (path: readonly string[], locale?: string | null) => path.at(-1) ?? readWorkbenchText("workbench.materials-stage.default-material-title", locale);
  /** A folder as it is now: its one-level listing, folders first and each with a trailing "/", under its revision (`workspaceFolderRevision`). */
  async function readFolder(caller: ActionExecutionContext, ref: MaterialRef, withText: boolean): Promise<MaterialsReadResult> {
    if (ref.pin.mode !== "current" || ref.range) throw new ActionError("actions.subject_incompatible", "A folder is read as it is now, whole", { text_key: "common.error.invalid" });
    const named = resolveWorkspaceFileSubject(ref.subject, await folders(caller));
    if (!named) throw new ActionError("actions.subject_unavailable", "Folder no longer in project", { text_key: "workbench.materials-stage.error.folder-missing" });
    const result = await read(caller, named.workspace_id, named.path, "directory");
    if (result.outcome !== "directory") throw notFolder(result);
    const revision = await workspaceFolderRevision(result.entries);
    // Every name the workspace read listed: its own limit is the only one, and its `truncated` says when it stopped short.
    const names = [...result.entries].sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name))
      .map(entry => entry.kind === "directory" ? `${entry.name}/` : entry.name);
    return { ref: { subject: ref.subject, pin: { mode: "current", read_revision: ref.pin.read_revision } }, title: title(named.path, caller.locale), read_revision: revision, comparable: true,
      state: revision === ref.pin.read_revision ? "ok" : "changed", ...(withText ? { text: names.join("\n") } : {}), ...(result.truncated ? { truncated: true as const } : {}) };
  }
  async function readRef(caller: ActionExecutionContext, ref: MaterialRef, withText: boolean, cursor?: string): Promise<MaterialsReadResult> {
    // A saved selection already contains its exact text. It cannot acquire a different scope by
    // adding a range to the reference. This reader can resolve whole lines of a live file only.
    if (ref.range && (ref.pin.mode !== "current" || ref.range.line === undefined || ref.range.page !== undefined))
      throw new ActionError("actions.input_invalid", "Unsupported file range", { text_key: "workbench.materials-stage.error.range-unsupported" });
    if (cursor !== undefined && (!withText || ref.pin.mode !== "current" || ref.subject.kind !== WORKSPACE_FILE_SUBJECT_KIND || ref.range))
      throw new ActionError("actions.input_invalid", "Cursor outside a windowed file read", { text_key: "workbench.materials-stage.error.cursor-invalid" });
    if (ref.subject.kind === WORKSPACE_FOLDER_SUBJECT_KIND) return readFolder(caller, ref, withText);
    // A fixed version is the 成果库's: the source owner checks its own permission, as every other reader of it does. snapshots are this
    // service's own process items, so the action's workspace:read is the whole gate for them.
    const artifactRead = caller.permissions.includes("artifact:read") || caller.permissions.includes("artifacts:read");
    if (ref.pin.mode === "fixed" && !artifactRead) {
      throw new ActionError("actions.forbidden", "Missing artifact read permission", { text_key: "common.error.forbidden" });
    }
    if (ref.pin.mode === "snapshot" || ref.pin.mode === "fixed") {
      const system = ref.pin.mode === "snapshot", store = system ? ports.processItems : ports.artifacts;
      const { record, content, selection } = pinnedFile(caller, store.query.getArtifactVersion(projectId, ref.pin.version), ref.subject.id, system);
      if (content && ref.subject.kind !== WORKSPACE_FILE_SUBJECT_KIND)
        throw new ActionError("actions.subject_mismatch", "File version does not belong to this material kind", { text_key: "workbench.materials-stage.error.snapshot-mismatch" });
      if (!content && withText) throw new ActionError("actions.subject_incompatible", "Artifact is not a text material", { text_key: "workbench.materials-stage.error.open-artifact" });
      const owned: MaterialRef = { subject: ref.subject, pin: ref.pin };
      const named = content ? title(content.path, caller.locale) : typeof record.metadata.title === "string" && record.metadata.title ? record.metadata.title : readWorkbenchText("workbench.materials-stage.default-artifact-title", caller.locale);
      return { ref: owned, title: named, read_revision: record.content_digest, comparable: true, state: "ok",
        ...(withText && content ? { text: content.text } : {}), ...(selection ? { selection } : {}) };
    }
    if (ref.subject.kind !== WORKSPACE_FILE_SUBJECT_KIND) throw new ActionError("actions.subject_incompatible", "Unsupported material reader", { text_key: "common.error.invalid" });
    const named = resolveWorkspaceFileSubject(ref.subject, await folders(caller));
    if (!named) throw new ActionError("actions.subject_unavailable", "File folder no longer in project", { text_key: "workbench.materials-stage.error.folder-missing" });
    const answer = (revision: string, extra: Partial<MaterialsReadResult>): MaterialsReadResult => ({
      ref: { subject: ref.subject, pin: { mode: "current", read_revision: ref.pin.mode === "current" ? ref.pin.read_revision : revision }, ...(ref.range ? { range: ref.range } : {}) },
      title: title(named.path, caller.locale), read_revision: revision, comparable: !revision.startsWith("size:"),
      state: ref.pin.mode === "current" && revision === ref.pin.read_revision ? "ok" : "changed", ...extra });
    // Whole lines of a file are cut from it read whole: every later read of the same reference gives the same lines of the same revision.
    const line = ref.range?.line;
    // Only its revision asked for, a document is not read for its words: the same bytes have the same fingerprint.
    const document = isDocumentFile(named.path.at(-1) ?? "");
    const result = withText && cursor !== undefined ? null : await read(caller, named.workspace_id, named.path, !withText && line === undefined && document ? "text" : "words", document ? undefined : WORKSPACE_WINDOW_BYTES);
    if (result && result.outcome === "text") {
      const coverage = { ...(result.truncated ? { truncated: true as const } : {}), ...(result.issues ? { issues: result.issues } : {}) };
      if (line === undefined) return answer(result.fingerprint, withText ? { text: result.text, ...coverage } : {});
      const lines = wholeLines(result.text, line, ref.range?.length ?? 1);
      if (!lines) {
        // The lines are gone because the file changed since the reference was read: said as that change, so a caller that keeps what was
        // picked names it `changed`. In the file as read, they were never there.
        if (ref.pin.mode === "current" && ref.pin.read_revision !== result.fingerprint) {
          throw new ActionError("actions.subject_changed", "Line range outside the file as it is now", { text_key: "workbench.materials-stage.error.selection-stale" });
        }
        throw new ActionError("actions.input_invalid", "Line range outside the file", { text_key: "workbench.materials-stage.error.selection-stale" });
      }
      return answer(result.fingerprint, { ...(withText ? { text: lines.text } : {}), selection: lines.selection, ...coverage });
    }
    if (result && result.outcome !== "too-large") {
      if (!withText && line === undefined && "fingerprint" in result) return answer(result.fingerprint, {});
      throw notText(result);
    }
    // A file too long for one read has no whole lines to cut: it is read in windows, from the start.
    if (line !== undefined) throw notText(result!);
    if (!withText) return answer(`size:${result!.outcome === "too-large" ? result!.bytes : 0}`, {});
    // Too long for one read: in windows, each read again under the caller's authority and from the same file as the one before.
    if (!ports.windows) throw result ? notText(result) : new ActionError("actions.service_unavailable", "Ranged file read unavailable", { text_key: "workbench.materials-stage.error.no-range" });
    const position = cursors(caller, named.workspace_id, named.path);
    const from = cursor === undefined ? null : position.open(cursor);
    const window = await ports.windows(caller, { workspace_id: named.workspace_id, path: named.path }, from);
    if (window.outcome !== "window") throw notText(window);
    const at = from ?? { offset: 0, utf16: 0, observed: window.observed };
    return answer(`size:${window.size}`, { text: window.text, window: { start: window.start, cursor: position.seal(at),
      next_cursor: window.next ? position.seal(window.next) : null } });
  }
  /** Versions this service fixed, restored from the version alone; what the caller cannot read is nulls, with no path. */
  function pinned(caller: ActionExecutionContext, versions: readonly ArtifactReference[]): MaterialsPinnedResult {
    return { items: versions.map(version => {
      try {
        const { record, content } = pinnedFile(caller, ports.processItems.query.getArtifactVersion(projectId, version), null, true);
        if (!content) throw new ActionError("actions.subject_unavailable", "Snapshot missing or inactive", { text_key: "workbench.materials-stage.error.snapshot-missing" });
        const subject = { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(content.workspace.workspace_id, content.path) };
        if (caller.kept_from_ai?.([subject, { kind: ARTIFACT_SUBJECT_KIND, id: version.version_uuid }]).length) {
          throw knowledgeErrors.excluded("Knowledge source excluded from AI access", { key: "workbench.knowledge.error.excluded" });
        }
        return { version, ref: { subject, pin: { mode: "snapshot" as const, version } }, title: content.path.at(-1) ?? readWorkbenchText("workbench.materials-stage.default-material-title", caller.locale), read_revision: record.content_digest };
      } catch (error) {
        if (!(error instanceof ActionError)) throw error;
        return { version, ref: null, title: null, read_revision: null };
      }
    }) };
  }
  return { readRef, pinned };
}

/** [L5] Recursion safety cap against extreme nested directory trees; any skipped branch is surfaced via `omitted`. */
const LIST_L5_MAX_DEPTH = 64;

/**
 * The project's folders as a side panel file source (materials-ui-contract §6): every folder listed under its own name, and a file
 * previewed in place, read under the caller's authority. Pictures and PDFs come whole, read by the Host from the folder the caller may read.
 */
function materialsFiles({ ports, nested, folders, read, readWindow }: MaterialsCore) {
  // A root is identified by the project's own workspace id and an empty relative path.
  // Keep the file and pinned material parsers strict. Only an explicit folder can name a root.
  const directory = async (caller: ActionExecutionContext, id: string) => {
    const linked = await folders(caller);
    const root = linked.directories.find(one => workspaceFileSubjectId(one.workspace_id, []) === id);
    const named = root ? { workspace_id: root.workspace_id, path: [] } : resolveWorkspaceFileSubject({ id }, linked);
    if (!named || named.path.some(name => isSkippedFolder(name, "workspace"))) {
      throw new ActionError("actions.subject_unavailable", "Folder outside project", { text_key: "workbench.materials-stage.error.folder-missing" });
    }
    const listing = await read(caller, named.workspace_id, named.path, "directory");
    if (listing.outcome !== "directory") throw notFolder(listing);
    return { listing, title: root?.display_name ?? named.path.at(-1)!, workspace: named.workspace_id };
  };
  return [
    bindActionHandler(materialsActions.roots, async (_input, caller) => {
      const { directories } = await folders(nested(caller, materialsActions.roots));
      const entries = directories.map(folder => ({
        title: folder.display_name, subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: workspaceFileSubjectId(folder.workspace_id, []) },
      }));
      return { entries, truncated: false };
    }),
    bindActionHandler(materialsActions.browse, async (input, caller) => {
      const { listing, workspace } = await directory(nested(caller, materialsActions.browse), input.folder_id);
      const entries = listing.entries.filter(entry => entry.kind === "file" || entry.kind === "directory" && !isSkippedFolder(entry.name, "workspace"))
        .map(entry => ({ title: entry.name, subject: { kind: entry.kind === "directory" ? WORKSPACE_FOLDER_SUBJECT_KIND : WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(workspace, entry.path) } }));
      return { entries, truncated: listing.truncated };
    }),
    bindActionHandler(materialsFileSource.folder, async (input, caller) => {
      const { listing, title } = await directory(nested(caller, materialsFileSource.folder), input.subject_id);
      const subject = { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: input.subject_id };
      return subjectContextPage({ subject, revision: await workspaceFolderRevision(listing.entries), title, content: "" }, input, caller);
    }),
    bindActionHandler(materialsFileSource.entries, async (input, caller) => {
      const call = nested(caller, materialsFileSource.entries), files: FileEntry[] = [];
      let omitted = 0;
      const walk = async (folder: ProjectDirectory, dir: readonly string[], depth: number): Promise<void> => {
        const result = await read(call, folder.workspace_id, dir, "directory");
        if (result?.outcome !== "directory") return;
        for (const entry of result.entries) {
          if (entry.kind === "directory") {
            if (isSkippedFolder(entry.name, "workspace")) continue;
            if (depth < LIST_L5_MAX_DEPTH) await walk(folder, entry.path, depth + 1);
            else omitted++;
            continue;
          }
          if (entry.kind !== "file") continue;
          const id = workspaceFileSubjectId(folder.workspace_id, entry.path);
          files.push({ subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id }, revision: id, title: entry.name, folder: [folder.display_name, ...entry.path.slice(0, -1)],
            media_type: materialFormatOf(entry.name)?.mime ?? "text/plain", size: null, updated_at: null, open: { surface: MATERIALS_SURFACE, id } });
        }
      };
      for (const folder of (await folders(call)).directories) await walk(folder, [], 0);
      const page = fileEntriesPage(files, input, pageCaller(caller));
      return omitted > 0 ? { ...page, omitted } : page;
    }),
    bindActionHandler(materialsFileSource.content, async (input, caller) => {
      const call = nested(caller, materialsFileSource.content);
      // A file named by another device's folder reads from the folder the person named for it here (SSC-26).
      const named = resolveWorkspaceFileSubject({ id: String(input.subject?.id ?? "") }, await folders(call));
      if (!named) throw new ActionError("actions.subject_unavailable", "File outside project folders", { text_key: "workbench.materials-stage.outside" });
      const title = named.path.at(-1) ?? readWorkbenchText("workbench.materials-stage.default-file-title", caller.locale), format = materialFormatOf(title), media = format?.mime ?? "text/plain";
      // Only inline images and PDFs need the original bytes. SVG stays on the text path.
      const whole = (format?.linked_media && media.startsWith("image/") && media !== "image/svg+xml") || media === "application/pdf";
      let result: WorkspaceFileResult;
      if (whole) {
        if (!ports.bytes) throw new ActionError("actions.service_unavailable", "Whole-file preview unavailable", { text_key: "workbench.materials-stage.error.no-full-preview" });
        await read(call, named.workspace_id, named.path.slice(0, -1), "directory");
        result = await ports.bytes(call, { workspace_id: named.workspace_id, path: named.path });
      } else result = await readWindow(call, named.workspace_id, named.path, WORKSPACE_WINDOW_BYTES);
      if (result.outcome === "bytes") return fileContentOf({ subject: input.subject, revision: result.fingerprint, title, media_type: media, bytes: Buffer.from(result.data, "base64") });
      if (result.outcome === "text") return fileContentOf({ subject: input.subject, revision: result.fingerprint, title, media_type: media, text: result.text });
      if (result.outcome === "missing") throw new ActionError("actions.subject_unavailable", "File missing", { text_key: "workbench.native-files.file-no-longer-exists" });
      // Size is checked before binary detection. Office containers cannot be read in text windows. RTF is textual.
      if (result.outcome === "binary" || (result.outcome === "too-large" && format?.office && format.office !== "rtf")) {
        return fileContentOf({ subject: input.subject, revision: "unreadable", title, media_type: media,
          text: readWorkbenchText("workbench.assistant-conversation.material-has-no-text-preview") });
      }
      const why = result.outcome === "too-large"
        ? readWorkbenchText("workbench.assistant-attachments.file-too-large-bring-only-part-need")
        : result.outcome === "denied"
          ? readWorkbenchText("common.presentation.forbidden")
          : readWorkbenchText("workbench.side-panel-files.cannot-preview-here");
      // A text file too long for one read is named by its size, the revision a windowed read answers to; the reader reads it on.
      return fileContentOf({ subject: input.subject, revision: result.outcome === "too-large" ? `size:${result.bytes}` : "unreadable",
        title, media_type: "text/plain", text: why });
    }),
    // A project-folder file's context by the shared subject protocol (Placement follows it into a Goal): its text page by page under
    // the caller's folder authority, and the revision a live reference compares with (the content's SHA, or its size when too long).
    bindActionHandler(materialsFileSource.subject, async (input, caller) => {
      const call = nested(caller, materialsFileSource.subject), subject = { kind: WORKSPACE_FILE_SUBJECT_KIND, id: input.subject_id };
      const named = resolveWorkspaceFileSubject(subject, await folders(call));
      if (!named) throw new ActionError("actions.subject_unavailable", "File outside project folders", { text_key: "workbench.materials-stage.outside" });
      const title = named.path.at(-1) ?? readWorkbenchText("workbench.materials-stage.default-file-title", caller.locale), open = { surface: MATERIALS_SURFACE, id: subject.id };
      const result = await read(call, named.workspace_id, named.path, "words");
      if (result.outcome === "text") return subjectContextPage({ subject, revision: result.fingerprint, title, content: result.text, ...(result.truncated ? { truncated: true } : {}), open }, input, caller);
      if (result.outcome === "too-large") return subjectContextPage({ subject, revision: `size:${result.bytes}`, title, content: "", truncated: true, open }, input, caller);
      if (result.outcome === "missing") throw new ActionError("actions.subject_unavailable", "File missing", { text_key: "workbench.native-files.file-no-longer-exists" });
      throw notText(result);
    }),
  ];
}

/** What this project platform provider registers, reserved from the Host's start (`platformActions()`). */
export const SYSTEM_MATERIALS_DEFINITIONS: readonly ActionDefinition[] = [...Object.values(materialsActions), ...Object.values(materialsFileSource)];

export function systemMaterialsActionProvider(projectId: string, ports: SystemMaterialsPorts): ActionProviderRegistration {
  const core = materialsCore(projectId, ports), capture = materialsCapture(core), { readRef, pinned } = materialsReader(core);
  const { values, nested, folders, folderOf, read, readWindow, handOn, switchFolder, commit } = core;
  // The latest open each person asked for: an earlier open that finishes later does not move their reading position back.
  const opens = new Map<string, number>();
  let openSequence = 0;
  return { provider: { provider_id: MATERIALS_PROVIDER_ID, kind: "system", title: SYSTEM_MATERIALS_SOURCE.name, title_text: { owner: "workbench", key: "workbench.provider.materials" }, project_id: projectId },
    definitions: SYSTEM_MATERIALS_DEFINITIONS, handlers: [...materialsFiles(core),
      bindActionHandler(materialsActions.open, async (input, caller) => {
        const call = nested(caller, materialsActions.open), path = parseFilePath(input.path);
        const sequence = ++openSequence;
        opens.set(caller.actor_id, sequence);
        const folder = await folderOf(call, input.workspace_id);
        const result = await readWindow(call, folder.workspace_id, path);
        const answer = { workspace: shown(folder), result, path };
        if (result.outcome !== "text") return answer;
        const root = await read(call, folder.workspace_id, [], "directory");
        const graph = root.outcome === "directory" ? await ports.wiring() : null;
        await caller.beforeEffect();
        if (opens.get(caller.actor_id) !== sequence) return answer;
        const handed = commit(caller, () => {
          values.set(positionKey(caller.actor_id), JSON.stringify({ workspace_id: folder.workspace_id, path }));
          if (!graph || root.outcome !== "directory") return false;
          switchFolder(graph, folder.workspace_id, caller.locale);
          handOn(graph, MATERIALS_PORTS.files, { artifact_type_id: FILES_COLLECTION_TYPE, schema_version: FILES_COLLECTION_SCHEMA_VERSION }, {
            workspace: { workspace_id: folder.workspace_id, name: folder.display_name },
            collection: { handle: folder.workspace_id, display_name: folder.display_name, entry_count: root.entries.length, truncated: root.truncated },
            selection: { path: [...path] },
          } satisfies FilesCollection, caller.actor_id);
          return true;
        });
        if (handed) graph?.evaluateAll();
        return answer;
      }),
      bindActionHandler(materialsActions.capture, (input, caller) => capture(nested(caller, materialsActions.capture), input)),
      bindActionHandler(materialsActions.pinned, (input, caller) => pinned(nested(caller, materialsActions.pinned), input.versions)),
      bindActionHandler(materialsActions.read, async (input, caller) => {
        assertMaterialRef(input.ref);
        assertMaterialNotKeptFromAi(caller, input.ref);
        const result = await readRef(nested(caller, materialsActions.read), input.ref, input.mode === "text", input.cursor);
        assertMaterialNotKeptFromAi(caller, input.ref);
        return result;
      }),
      bindActionHandler(materialsActions.position, async (_input, caller) => {
        const position = parsePosition(values.get(positionKey(caller.actor_id)));
        if (!position) return { position: null };
        const all = await folders(nested(caller, materialsActions.position));
        const workspaceId = resolveWorkspaceId(position.workspace_id, all);
        return { position: workspaceId ? { workspace_id: workspaceId, path: position.path } : null };
      }),
    ] };
}

/** The provider for one opened project: its database, version stores, the plugin platform running on it when one is, and its folders. */
export function projectMaterialsProvider(runtime: MolisWorkProjectRuntime, client: ActionClient, folders: ProjectCapabilityPorts): ActionProviderRegistration {
  const files = projectWorkspaceFiles(folders), id = runtime.project_id;
  return systemMaterialsActionProvider(id, { client, db: runtime.store.db, processItems: runtime.processItems, artifacts: runtime.artifacts,
    privateValues: new SqlitePluginPrivateStorage(runtime.store.db), wiring: async () => (await runningProjectPluginPlatforms(runtime.store, id))[0]?.wiring ?? null,
    ...(files ? { windows: (caller, query, from) => files.window(id, query, from, caller), bytes: (caller, query) => files.read(id, { ...query, kind: "bytes" }, caller) } : {}) });
}
