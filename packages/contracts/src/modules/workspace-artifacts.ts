import { defineErrorCodes } from "../platform/action-errors-and-client.js";
import { isRecord } from "../platform/json.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import type { ActionDefinition, ActionMetadata, ActionSchema } from "../platform/actions.js";

// ── workspace-artifacts.ts ──

/** Host reads are always scoped to a currently linked workspace, never an absolute path. */
export interface WorkspaceFileQuery {
  workspace_id: string;
  path: readonly string[];
  /**
   * `bytes` reads a file as it is (an image, a PDF) for a preview. The Host refuses it unless
   * the call carries the identity of a plugin the Host runs (`ActionCallContext.host_plugin`, set only for its calls through
   * `services.actions`): the person, the Agent, workflows, MCP clients and a generated
   * (sandbox) plugin, which calls as the plugin audience without that identity, are all refused.
   */
  /**
   * `text` is the file's own UTF-8 text, exact enough to write back. `words` is what the file says, for reading alone: a text in whatever encoding
   * it was saved, or the words the platform's document reader finds in a PDF or an Office file (scanned pages recognized).
   */
  kind: "directory" | "text" | "words" | "bytes";
  /** Optional byte budget for this caller's single file read; a document read for its words has the document reader's own. */
  max_bytes?: number;
  /** The same path in a separate worktree made of that folder, where a round worked. Host-run plugins only; one that is gone is `denied`. */
  worktree_id?: string;
  /** The model named this path, not the person: the read is held to what the AI may read, whoever asked for it to be shown. */
  named_by?: "model";
}
export type WorkspaceFileResult =
  | { outcome: "directory"; entries: readonly { name: string; path: readonly string[]; kind: "file" | "directory" | "other" }[]; truncated: boolean }
  /** Only for `words`: `truncated`, the document says more than was read out of it; `issues`, how it was read and what is missing, in the reader's language. */
  | { outcome: "text"; text: string; fingerprint: string; mode?: GitFileMode; truncated?: true; issues?: readonly string[] }
  /** The file's bytes, base64. */
  | { outcome: "bytes"; data: string; bytes: number; fingerprint: string }
  | { outcome: "too-large"; bytes: number; limit: number }
  /**
   * A text read that found bytes it could not show as text. The content was read, so it carries the same fingerprint as a `bytes`
   * read and a reference can be written from it (specs/shared-sources-and-surfaces §2); `unsupported` here is a file that would not decode.
   */
  | { outcome: "binary" | "unsupported"; fingerprint: string }
  /** `unsupported` with no fingerprint is not a regular file: there was no content to read. */
  | { outcome: "unsupported" | "missing" | "denied" | "changed" };

/** A file's mode as a folder read reports it, and as a change set carries it (`file_meta`): plain or executable. */
export type GitFileMode = "100644" | "100755";

export const workspaceArtifactErrors = /* @__PURE__ */ defineErrorCodes("work.workspace", {
  invalid_path: "invalid",
  invalid_payload: "invalid",
});

function requiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string") throw workspaceArtifactErrors.invalid_payload(`${field} must be a string`, { key: "common.error.invalid" });
  const text = value.trim();
  if (text === "") throw workspaceArtifactErrors.invalid_payload(`${field} is empty`, { key: "common.error.invalid" });
  if (text.length > maxLength) throw workspaceArtifactErrors.invalid_payload(`${field} exceeds its length limit`, { key: "common.error.invalid" });
  return text;
}

/* ------------------------------------------------------------------ *
 * Workspace identity in snapshots and change sets
 * ------------------------------------------------------------------ */

export const WORKSPACE_NAME_MAX_LENGTH = 256;
export const WORKSPACE_HANDLE_MAX_LENGTH = 128;

/* ------------------------------------------------------------------ *
 * Workspace-relative paths
 * ------------------------------------------------------------------ */

/**
 * Paths travel as segments, never as one joined string.
 *
 * A joined string invites a consumer to split it again on the wrong separator,
 * and it hides `..` behind whatever escaping the writer happened to use.
 * Segments make the check exact and make an unsafe path impossible to express
 * rather than merely discouraged.
 */

export const FILE_PATH_MAX_SEGMENTS = 64;
export const FILE_SEGMENT_MAX_LENGTH = 255;

/** Any control character is refused, not just the null byte. */
function hasControlCharacter(segment: string): boolean {
  for (let index = 0; index < segment.length; index += 1) {
    if (segment.charCodeAt(index) < 32) return true;
  }
  return false;
}

export function parseFilePath(value: unknown, allowRoot = false): string[] {
  if (!Array.isArray(value)) throw workspaceArtifactErrors.invalid_path("File path must be an array", { key: "common.error.invalid" });
  if (!allowRoot && value.length === 0) throw workspaceArtifactErrors.invalid_path("File path is empty", { key: "common.error.invalid" });
  if (value.length > FILE_PATH_MAX_SEGMENTS) throw workspaceArtifactErrors.invalid_path("File path has too many segments", { key: "common.error.invalid" });
  return value.map((segment, index) => {
    if (typeof segment !== "string") {
      throw workspaceArtifactErrors.invalid_path(`Path segment ${index} must be a string`, { key: "common.error.invalid" });
    }
    // Refused rather than normalised: a payload trying to climb out of the
    // workspace is a bad payload, and quietly rewriting it would hide that from
    // whoever sent it.
    if (
      segment === ""
      || segment === "."
      || segment === ".."
      || segment.includes("/")
      || segment.includes("\\")
      || hasControlCharacter(segment)
      || segment.length > FILE_SEGMENT_MAX_LENGTH
    ) {
      throw workspaceArtifactErrors.invalid_path(`Invalid path segment at index ${index}`, { key: "common.error.invalid" });
    }
    return segment;
  });
}

/**
 * A file in a project's linked folder as one object: Files lists it under this kind in the side panel, and project knowledge
 * finds and reads it by the same subject, so it is one piece wherever it shows up. The id is `<workspace_id>:<a/b/c>`.
 */
export const WORKSPACE_FILE_SUBJECT_KIND = "workspace_file";
export function workspaceFileSubjectId(workspaceId: string, path: readonly string[]): string {
  return `${workspaceId}:${path.join("/")}`;
}
/**
 * A folder in a project's linked folder as one object, as a person names it for a round (`@src/lib/`): the same id as a file,
 * `<workspace_id>:<a/b>`, read by the materials service as its one-level listing. Its revision is `workspaceFolderRevision`.
 */
export const WORKSPACE_FOLDER_SUBJECT_KIND = "workspace_folder";
/**
 * A folder's revision: the sha256 of its one-level listing, each entry's name and kind in code-unit order of name, so whoever lists it
 * gets the same revision from the same folder and a live pick of it can say it moved on. 64 lowercase hex digits.
 */
export async function workspaceFolderRevision(entries: readonly { name: string; kind: string }[]): Promise<string> {
  const listing = entries.map(entry => [entry.name, entry.kind]).sort(([a], [b]) => a! < b! ? -1 : a! > b! ? 1 : 0);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(listing)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
/** The folder and path a workspace file subject names; the path is checked as every workspace path is. Null when it names none. */
export function parseWorkspaceFileSubjectId(id: string): { workspace_id: string; path: string[] } | null {
  const at = id.indexOf(":");
  if (at <= 0) return null;
  try { return { workspace_id: id.slice(0, at), path: parseFilePath(id.slice(at + 1).split("/")) }; } catch { return null; }
}
/** A project's folders and the folders the person named for another device's ids, as `projects.directories.get@1` answers them. */
export interface WorkspaceIdMapping {
  directories: readonly { workspace_id: string }[];
  source_links: readonly { source_workspace_id: string; workspace_id: string }[];
}
/**
 * The folder of this project a folder id names on this device: the id itself when it is one of the project's directories, otherwise
 * the folder the person named for it (`source_links`, SSC-26). Null when neither. The one place this rule is written: a reference is
 * read through it (`resolveWorkspaceFileSubject`) and a page naming a folder is too. A write is never given another device's id.
 */
export function resolveWorkspaceId(workspaceId: string, directories: WorkspaceIdMapping): string | null {
  if (directories.directories.some(item => item.workspace_id === workspaceId)) return workspaceId;
  const link = directories.source_links.find(item => item.source_workspace_id === workspaceId);
  return link && directories.directories.some(item => item.workspace_id === link.workspace_id) ? link.workspace_id : null;
}
/**
 * The folder of this project a workspace file subject reads from on this device (`resolveWorkspaceId`) and the path in it. Null when
 * the id names none: the reference is `unmapped`. Only the places that read a reference call this.
 */
export function resolveWorkspaceFileSubject(subject: { id: string }, directories: WorkspaceIdMapping): { workspace_id: string; path: string[] } | null {
  const named = parseWorkspaceFileSubjectId(subject.id);
  const workspaceId = named ? resolveWorkspaceId(named.workspace_id, directories) : null;
  return named && workspaceId ? { workspace_id: workspaceId, path: named.path } : null;
}

/** Display only. Never feed this back into anything that resolves a path. */
export function pathLabel(path: readonly string[]): string {
  return path.join("/");
}

/* ------------------------------------------------------------------ *
 * File snapshots and selections
 * ------------------------------------------------------------------ */

export const FILE_SNAPSHOT_TYPE = "files.snapshot.v1";
export const FILE_SNAPSHOT_SCHEMA_VERSION = 1;

/** Above this, a snapshot is a reference rather than an inline payload. */
export const FILE_SNAPSHOT_MAX_INLINE_BYTES = 1_048_576;

export interface FileSnapshotWorkspaceRef {
  workspace_id: string;
  name: string;
}

/**
 * A bounded text snapshot of one file at one moment.
 *
 * It carries text, not a way to read text again: a consumer holding a snapshot
 * compares exactly what was captured, and can never be handed different bytes
 * later because the file moved underneath it. That is what makes a comparison
 * between two snapshots mean anything.
 */
export interface FileSnapshot {
  workspace: FileSnapshotWorkspaceRef;
  /** Workspace-relative segments. Never absolute, never joined. */
  path: readonly string[];
  text: string;
}

export function parseFileSnapshot(content: unknown): FileSnapshot {
  if (!isRecord(content)) throw workspaceArtifactErrors.invalid_payload("File snapshot must be an object", { key: "common.error.invalid" });
  if (!isRecord(content.workspace)) throw workspaceArtifactErrors.invalid_payload("Snapshot workspace must be an object", { key: "common.error.invalid" });
  if (typeof content.text !== "string") throw workspaceArtifactErrors.invalid_payload("Snapshot text must be a string", { key: "common.error.invalid" });
  return {
    workspace: {
      workspace_id: requiredText(content.workspace.workspace_id, "workspace.workspace_id", WORKSPACE_HANDLE_MAX_LENGTH),
      name: requiredText(content.workspace.name, "workspace.name", WORKSPACE_NAME_MAX_LENGTH),
    },
    path: parseFilePath(content.path),
    text: content.text,
  };
}

export function fileSnapshotInlineBytes(content: FileSnapshot): number {
  return new TextEncoder().encode(JSON.stringify(content)).byteLength;
}

export function fileSnapshotFitsInline(content: FileSnapshot): boolean {
  return fileSnapshotInlineBytes(content) <= FILE_SNAPSHOT_MAX_INLINE_BYTES;
}

export const FILE_TEXT_SELECTION_TYPE = "files.text-selection.v1";
export const FILE_TEXT_SELECTION_SCHEMA_VERSION = 1;

export interface FileTextSelection extends FileSnapshot {
  /** UTF-16 code unit offsets into the file, half-open. */
  start: number;
  end: number;
}

export function parseTextSelectionRange(start: unknown, end: unknown): { start: number; end: number } {
  if (
    typeof start !== "number"
    || typeof end !== "number"
    || !Number.isSafeInteger(start)
    || !Number.isSafeInteger(end)
    || start < 0
    || end <= start
  ) {
    throw workspaceArtifactErrors.invalid_payload("Expected a nonempty text range", { key: "workbench.workspace.error.empty-selection" });
  }
  return { start, end };
}

export function parseFileTextSelection(content: unknown): FileTextSelection {
  const snapshot = parseFileSnapshot(content);
  const raw = content as { start: unknown; end: unknown };
  const { start, end } = parseTextSelectionRange(raw.start, raw.end);
  if (end - start !== snapshot.text.length) {
    // A range that does not match the captured text would let a consumer cite a
    // quotation that never existed at those offsets.
    throw workspaceArtifactErrors.invalid_payload("Selection range does not match the captured text length", { key: "workbench.materials-stage.error.selection-stale" });
  }
  return { ...snapshot, start, end };
}

/* ------------------------------------------------------------------ *
 * File collection
 * ------------------------------------------------------------------ */

export const FILES_COLLECTION_TYPE = "files.collection.v1";
export const FILES_COLLECTION_SCHEMA_VERSION = 1;

export interface FilesCollectionAccess {
  /** Opaque Host handle for the workspace root. Never a path. */
  handle: string;
  display_name: string;
  /** How many entries the root listing produced. */
  entry_count: number;
  /** True when the Host stopped listing before the directory ended. */
  truncated: boolean;
}

/**
 * What is browsable and which file is in focus — not the files themselves.
 * A consumer that wants bytes binds to a snapshot port instead, which is a
 * fixed capture it can reason about.
 */
export interface FilesCollection {
  workspace: FileSnapshotWorkspaceRef;
  collection: FilesCollectionAccess;
  selection: { path: readonly string[] } | null;
}

/* ------------------------------------------------------------------ *
 * Change sets
 * ------------------------------------------------------------------ */

export const DIFF_CHANGESET_TYPE = "workspace.changeset.v1";
export const DIFF_CHANGESET_SCHEMA_VERSION = 1;

export type ChangeSetSource =
  | { kind: "run"; run_id: string }
  | { kind: "comparison"; comparison_id: string }
  | { kind: "operation"; operation_id: string };

/**
 * A prepared change to one file: both ends of the text, frozen.
 *
 * It carries no root path, no approval and nothing executable. Applying a
 * change is the Host's business, and a change set that could authorise its own
 * application would make every surface that merely *displays* one a place where
 * work can be committed.
 */
export interface ChangeSet {
  workspace: FileSnapshotWorkspaceRef;
  path: readonly string[];
  /** False when the file is being created. */
  before_exists: boolean;
  /** False when the file is being deleted. */
  after_exists: boolean;
  before: string;
  after: string;
  source: ChangeSetSource;
  /** Absent when the producer only supplies text: the file modes and an earlier name are unknown then. */
  file_meta?: { before_mode: GitFileMode | null; after_mode: GitFileMode | null; previous_path?: readonly string[] };
}

export function parseChangeSet(content: unknown): ChangeSet {
  if (!isRecord(content)) throw workspaceArtifactErrors.invalid_payload("Change set must be an object", { key: "common.error.invalid" });
  if (!isRecord(content.workspace)) throw workspaceArtifactErrors.invalid_payload("Change set workspace must be an object", { key: "common.error.invalid" });
  if (typeof content.before_exists !== "boolean") {
    throw workspaceArtifactErrors.invalid_payload("before_exists must be a boolean", { key: "common.error.invalid" });
  }
  if (typeof content.after_exists !== "boolean") {
    throw workspaceArtifactErrors.invalid_payload("after_exists must be a boolean", { key: "common.error.invalid" });
  }
  if (typeof content.before !== "string") throw workspaceArtifactErrors.invalid_payload("before must be a string", { key: "common.error.invalid" });
  if (typeof content.after !== "string") throw workspaceArtifactErrors.invalid_payload("after must be a string", { key: "common.error.invalid" });
  if (!content.before_exists && !content.after_exists) {
    // A change from nothing to nothing is not a change; rendering one would
    // show an empty comparison that reads as "no difference".
    throw workspaceArtifactErrors.invalid_payload("Both sides of the change set are absent", { key: "common.error.invalid" });
  }
  return {
    workspace: {
      workspace_id: requiredText(content.workspace.workspace_id, "workspace.workspace_id", WORKSPACE_HANDLE_MAX_LENGTH),
      name: requiredText(content.workspace.name, "workspace.name", WORKSPACE_NAME_MAX_LENGTH),
    },
    path: parseFilePath(content.path),
    before_exists: content.before_exists,
    after_exists: content.after_exists,
    // A side that does not exist has no text, whatever the producer sent.
    before: content.before_exists ? content.before : "",
    after: content.after_exists ? content.after : "",
    source: parseChangeSetSource(content.source),
    ...(content.file_meta === undefined ? {} : { file_meta: parseFileMeta(content.file_meta, content.before_exists, content.after_exists) }),
  };
}

function parseFileMeta(value: unknown, beforeExists: boolean, afterExists: boolean): NonNullable<ChangeSet["file_meta"]> {
  if (!isRecord(value)) throw workspaceArtifactErrors.invalid_payload("Invalid file metadata", { key: "common.error.invalid" });
  const mode = (input: unknown, exists: boolean): GitFileMode | null => {
    if (exists ? input === "100644" || input === "100755" : input === null) return input as GitFileMode | null;
    throw workspaceArtifactErrors.invalid_payload("File mode does not match file existence", { key: "common.error.invalid" });
  };
  if (value.previous_path !== undefined && (!beforeExists || !afterExists)) {
    throw workspaceArtifactErrors.invalid_payload("Rename requires both files", { key: "common.error.invalid" });
  }
  return { before_mode: mode(value.before_mode, beforeExists), after_mode: mode(value.after_mode, afterExists),
    ...(value.previous_path === undefined ? {} : { previous_path: parseFilePath(value.previous_path) }) };
}

function parseChangeSetSource(value: unknown): ChangeSetSource {
  if (!isRecord(value) || typeof value.kind !== "string") {
    throw workspaceArtifactErrors.invalid_payload("Invalid change source", { key: "common.error.invalid" });
  }
  if (value.kind === "run") return { kind: "run", run_id: requiredText(value.run_id, "source.run_id", 256) };
  if (value.kind === "comparison") {
    return { kind: "comparison", comparison_id: requiredText(value.comparison_id, "source.comparison_id", 256) };
  }
  if (value.kind === "operation") {
    return { kind: "operation", operation_id: requiredText(value.operation_id, "source.operation_id", 256) };
  }
  throw workspaceArtifactErrors.invalid_payload("Invalid change source kind", { key: "common.error.invalid" });
}

/* ------------------------------------------------------------------ *
 * A Run's change set
 * ------------------------------------------------------------------ */

export const CODING_CHANGESET_TYPE = "workspace.run-changeset.v1";

/**
 * Which facts a Run's change set describes: what this run proposed, frozen.
 * What the working tree looks like now moves under your feet and is not one of these.
 */
export type CodingChangeScope = "run-frozen";

export type CodingFileChangeKind = "added" | "modified" | "deleted";

export interface CodingFileChange {
  /** Workspace-relative. Never absolute: the path outside the root is a Host fact. */
  path: string;
  kind: CodingFileChangeKind;
  added_lines: number;
  removed_lines: number;
  /**
   * Original immutable review text. Multiple edits to one path stay separate. A `deleted` file's `after_text` is empty.
   */
  review: {
    review_id: string;
    before_text: string | null;
    after_text: string;
    decision: "pending" | "approved" | "rejected" | "cancelled";
    execution: "applied" | "failed" | "unknown" | "not-applied";
  };
}

export interface CodingChangeSet {
  scope: CodingChangeScope;
  run_id: string;
  files: CodingFileChange[];
  /**
   * Whether these changes are on disk.
   *
   * False until a Host-approved write actually happened. A run that finished,
   * or an approval that was granted, does not make this true on its own —
   * approval is not the same event as the write.
   */
  applied: boolean;
  origin: { session_id: string; runtime_session_id: string; workspace_id: string; workspace_name: string };
  /**
   * This set covers original text reviews; commands and external effects are separate receipts, and what they may have changed
   * stays unlisted.
   */
  coverage: "text-reviews";
}

export function parseCodingChangeSet(value: unknown): CodingChangeSet {
  if (!isRecord(value) || value.scope !== "run-frozen"
    || typeof value.run_id !== "string" || !value.run_id || typeof value.applied !== "boolean"
    || !Array.isArray(value.files)) throw workspaceArtifactErrors.invalid_payload("Invalid frozen change set", { key: "common.error.invalid" });
  const files = value.files.map((file): CodingFileChange => {
    if (!isRecord(file) || typeof file.path !== "string" || typeof file.kind !== "string" || !["added", "modified", "deleted"].includes(file.kind)
      || !Number.isSafeInteger(file.added_lines) || Number(file.added_lines) < 0
      || !Number.isSafeInteger(file.removed_lines) || Number(file.removed_lines) < 0) throw workspaceArtifactErrors.invalid_payload("Invalid frozen file change", { key: "common.error.invalid" });
    parseFilePath(file.path.split("/"));
    const review = file.review;
    if (!isRecord(review) || typeof review.review_id !== "string" || !review.review_id
      || !(review.before_text === null || typeof review.before_text === "string") || typeof review.after_text !== "string"
      || typeof review.decision !== "string" || !["pending", "approved", "rejected", "cancelled"].includes(review.decision)
      || typeof review.execution !== "string" || !["applied", "failed", "unknown", "not-applied"].includes(review.execution)) throw workspaceArtifactErrors.invalid_payload("Invalid original file review", { key: "common.error.invalid" });
    return structuredClone(file) as unknown as CodingFileChange;
  });
  const origin = value.origin;
  if (!isRecord(origin) || !["session_id", "runtime_session_id", "workspace_id", "workspace_name"].every(key => typeof origin[key] === "string" && origin[key])) throw workspaceArtifactErrors.invalid_payload("Invalid change set origin", { key: "common.error.invalid" });
  if (value.coverage !== "text-reviews") throw workspaceArtifactErrors.invalid_payload("Invalid change set coverage", { key: "common.error.invalid" });
  return { ...structuredClone(value), files } as unknown as CodingChangeSet;
}

/**
 * The project-folder reads: one id each, for every caller. The person, the built-in Agent, workflows and granted MCP
 * clients reach them as actions that need `workspace:read` (an MCP client only by an exact grant); the Files, Git and
 * Coding plugins reach the same id through `services.actions` with the `workspace:read` grant,
 * and declare it as `required_actions` where an action cannot work without the read. A repository read is the Git plugin's
 * own inspect action (batch 109-2).
 */
const workspaceRead = (title: string, description: string, input_schema: ActionSchema, audiences: ActionMetadata["audiences"] = ["user", "agent", "workflow", "mcp"]): ActionMetadata => ({
  title, description, kind: "query", effect: "read", scope: "project", audiences, permissions: ["workspace:read"], subject_kinds: ["workspace"],
  input_schema, output_schema: { type: "object" },
});
export interface WorkspaceDocumentSymbol {
  name: string;
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
}

export type WorkspaceSymbols =
  | { outcome: "symbols"; symbols: WorkspaceDocumentSymbol[]; fingerprint: string }
  | { outcome: "no-service" | "service-unavailable" | "unreadable" };

export const workspaceReadActions = {
  readiness: { capability_id: "projects.workspace.languages.read", operation: "query",
    action: /* @__PURE__ */ workspaceRead("Check language services", "List the languages used in a working folder and the language services installed for them.",
      /* @__PURE__ */ inputSchemaFor<{ workspace_id: string }>()({ type: "object", properties: { workspace_id: { type: "string" } }, required: ["workspace_id"] }), ["plugin"]),
  } as ActionDefinition<{ workspace_id: string }, import("../services/agent-host-start.js").AgentRunCodeIntelligence>,
  symbols: { capability_id: "projects.workspace.symbols.read", operation: "query",
    action: /* @__PURE__ */ workspaceRead("Read file symbols", "List definitions in an authorized file using an installed read-only language service.",
      /* @__PURE__ */ inputSchemaFor<{ workspace_id: string; path: readonly string[] }>()({ type: "object", properties: {
        workspace_id: { type: "string" }, path: { type: "array", items: { type: "string" } },
      }, required: ["workspace_id", "path"] }), ["plugin"]),
  } as ActionDefinition<{ workspace_id: string; path: readonly string[] }, WorkspaceSymbols>,
  file: { capability_id: "projects.workspace.files.read", operation: "query",
    action: /* @__PURE__ */ workspaceRead("Read a project workspace file", "List a directory or read a file in a linked project workspace using a relative path. Use kind=directory, kind=text for a UTF-8 text file, or kind=words for what a PDF, an Office file or a text in another encoding says. Whole-file bytes for image or PDF previews require a host-run plugin with workspace:read. People, built-in agents, workflows, MCP clients and generated sandbox plugins receive actions.forbidden for bytes. Read only.",
      /* @__PURE__ */ inputSchemaFor<WorkspaceFileQuery>()({ type: "object", properties: { workspace_id: { type: "string", minLength: 1, title: "Working folder" }, path: { type: "array", items: { type: "string", minLength: 1 }, maxItems: 256, title: "Path" },
        max_bytes: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER }, worktree_id: { type: "string", minLength: 1 }, named_by: { const: "model" },
        kind: { enum: ["directory", "text", "words", "bytes"], title: "Read a directory, a UTF-8 text, the words of any document, or a whole file. Only host-run plugins may request bytes." } }, required: ["workspace_id", "path", "kind"] })),
  } as ActionDefinition<WorkspaceFileQuery, WorkspaceFileResult>,
} as const;

// ── workspace-text-diff.ts ──

/**
 * Types of the bounded line comparison: what it returns and the rows a view draws.
 * The code that produces them (compareTexts, splitLines, textDiffRow, alignSplitRows and their budget) is in the plugin SDK.
 */

export interface DiffLine {
  readonly text: string;
  readonly ending: string;
}

export type DiffOp =
  | { readonly kind: "equal"; readonly line: DiffLine; readonly before: number; readonly after: number }
  | { readonly kind: "delete"; readonly line: DiffLine; readonly before: number }
  | { readonly kind: "insert"; readonly line: DiffLine; readonly after: number };

export interface TextDiff {
  readonly identical: boolean;
  readonly empty: boolean;
  /** True when the middle was too large to line up within the budget, or large with no line in common: it is listed as deleted and inserted in full. */
  readonly coarse: boolean;
  readonly ops: readonly DiffOp[];
}

/** One rendered row. Carries no project, Artifact or source fields. */
export interface TextDiffRow {
  readonly kind: DiffOp["kind"];
  readonly before_number: number | undefined;
  readonly after_number: number | undefined;
  readonly text: string;
  readonly ending: string;
}

export interface SplitPair {
  readonly left: TextDiffRow | undefined;
  readonly right: TextDiffRow | undefined;
}
