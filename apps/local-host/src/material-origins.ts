import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, realpath, stat, type FileHandle } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { ARTIFACT_SUBJECT_KIND, parseArtifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { PROJECT_WORKSPACE_PROVIDER_ID, projectDirectoryActions, type ProjectDirectories, type ProjectDirectory } from "@molis-ai/molis-work-contracts/modules/projects";
import { parseWorkspaceFileSubjectId, resolveWorkspaceFileSubject, workspaceReadActions, WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import {
  ActionError, defineErrorCodes, findSubjectReader, platformErrorKind, retainActionAuthority,
  type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionReference,
  type ActionSubject, type ActionSubjectContext, type ActionUserAction, type ActionView, type HostOfferedOriginalFile,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman, permissionSubjectOf, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { MATERIAL_ORIGIN_NOTES, MATERIAL_ORIGINS_COMPARE, type MaterialOrigin, type MaterialOriginAnswer, type MaterialOriginQuery, type MaterialPin, type MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { isProjectOutputWorkspaceId } from "@molis-ai/molis-work-module-projects";
import type { PluginOriginalFileKey } from "@molis-ai/molis-work-plugin-runtime";
import { createInFlightCoalescer, pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { openHomeBlockDatabase, type HomeTables, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { activationPartition } from "./directory-access.js";
import type { WorkspaceFileCheck } from "./workspace-files.js";

/** Only a live Host route registers its frozen user action. The queue preserves that object and plugin callbacks receive a copy. */
export const routedMaterialLinks = new WeakMap<ActionUserAction, { readonly installId: string; readonly url: string }>();

export function isRoutedMaterialLink(caller: ActionExecutionContext, installId: string, url: string): boolean {
  const link = caller.user_action && routedMaterialLinks.get(caller.user_action);
  return !!link && link.installId === installId && link.url === url && caller.audience === "user" && !caller.parent_action && isDirectHuman(caller);
}

/**
 * The request header the Host's own clients (the desktop shell, a local client holding the control token) put on the import request
 * for the file the person chose: the absolute path, percent-encoded. The `Sec-` prefix is why page script cannot send it: a browser
 * refuses to let `fetch` or `XMLHttpRequest` set a header whose name starts with `Sec-`. A page the Host serves to a plugin holds the
 * control token, so the token alone proves nothing about who chose the file; this header is what says the Host's entry did.
 */
const ORIGINAL_PATH_HEADER = "sec-molis-work-original-path";
const MAX_PATH_LENGTH = 4096;

/**
 * The file this request offers, or nothing. Nothing unless: a POST (an import is a person's act, not a read), exactly one such header,
 * no `Sec-Fetch-*` header (a browser sends those on its own requests and page script cannot remove them, so a request that has any
 * came from a page, whatever else it carries), and a plain absolute path. Not read from the body, the query or any plugin input.
 * The path is only noted here; whether the plugin may keep or read it is the `materials:original` service's.
 */
export function offeredOriginalFile(request: IncomingMessage, installId: string): HostOfferedOriginalFile | undefined {
  if (request.method !== "POST") return undefined;
  const raw = request.headers[ORIGINAL_PATH_HEADER];
  if (typeof raw !== "string" || !raw) return undefined;
  let copies = 0;
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    const name = request.rawHeaders[index]!.toLowerCase();
    if (name === ORIGINAL_PATH_HEADER) copies += 1;
    else if (name.startsWith("sec-fetch-")) return undefined;
  }
  if (copies !== 1) return undefined;
  let decoded: string;
  try { decoded = decodeURIComponent(raw); } catch { return undefined; }
  if (!decoded || decoded.length > MAX_PATH_LENGTH || decoded.includes("\0") || !path.isAbsolute(decoded)) return undefined;
  return { path: decoded, install_id: installId };
}

/**
 * The original files plugins may read again: for each plugin installation, the project its activation runs in and its own record key,
 * the real path of the file the person gave the Host's entry in an import. A plugin never names a path;
 * the Host records the one it was handed. An installation's id is the same in every partition, so `project_id` keeps one partition's
 * registrations from another's: a project's id, or `personal` for the personal space, which is also where a Home-level activation's rows are
 * (specs/unified-partition-plugins §4.1: every partition alike, no '' for "shared by every project"). Registrations are lasting
 * authorizations keyed by plugin UUID (`install_id === plugin_uuid`, Decision 70 / SLIM-03): uninstall and reinstall never clear them;
 * they go only on explicit release/revocation or when the project itself is deleted (`ORIGINAL_FILES_HOME_TABLES.forgetProject`).
 * Reading is read-only and re-resolves the path first: a path that now leads somewhere else (a symlink put in its place, a directory
 * swapped) is refused, a directory is never listed, and nothing here writes to the file or its folder.
 */
const ORIGINAL_FILES_SCHEMA = `
  CREATE TABLE IF NOT EXISTS plugin_original_files (
    plugin_id TEXT NOT NULL, install_id TEXT NOT NULL, project_id TEXT NOT NULL, record_key TEXT NOT NULL,
    real_path TEXT NOT NULL, registered_at TEXT NOT NULL,
    PRIMARY KEY (plugin_id, install_id, project_id, record_key));
`;
export const ORIGINAL_FILES_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: ORIGINAL_FILES_SCHEMA,
  forgetProject: {
    id: "plugin-originals",
    label: null,
    forget(db, projectId) {
      if (projectId) db.prepare("DELETE FROM plugin_original_files WHERE project_id = ?").run(projectId);
    },
  },
};

/** The most one read returns, the same bound the Shelf has kept for one file; a request may only lower it. */
export const ORIGINAL_FILE_MAX_BYTES = 32 * 1024 * 1024;
const ORIGINAL_CHUNK = 1024 * 1024;
/** The most one part of a ranged read returns (the sandbox's broker asks for far less: its channel carries a few hundred kilobytes). */
export const ORIGINAL_RANGE_MAX_BYTES = 1024 * 1024;

const materialOriginalErrors = defineErrorCodes("material.original", {
  invalid_limit: "invalid",
  invalid_range: "invalid",
  invalid_path: "invalid",
  missing: "not_found",
  not_file: "invalid",
  not_registered: "not_found",
  path_changed: "conflict",
  too_large: "too_large",
  unreadable: "unavailable",
});

function withOriginalStore<T>(home: string, use: (db: ReturnType<typeof openHomeBlockDatabase>) => T): T {
  const db = openHomeBlockDatabase(home, ORIGINAL_FILES_HOME_TABLES);
  try { return use(db); } finally { db.close(); }
}
const originalIdentity = (key: PluginOriginalFileKey) => [key.plugin_id, key.install_id, activationPartition(key.project_id), key.record_key];

/**
 * Keeps the real path of the file the Host's entry offered, under this plugin installation's own key (replacing an earlier one for the
 * same key). `beforeEffect` runs after the last await and immediately before the write: a cancelled, revoked or stopped call writes nothing.
 */
export async function registerOriginalFile(home: string, key: PluginOriginalFileKey, offered: string, beforeEffect: () => Promise<void>): Promise<void> {
  if (!path.isAbsolute(offered)) throw materialOriginalErrors.invalid_path("Expected an absolute original file path", { key: "common.error.invalid" });
  let real: string;
  try { real = await realpath(offered); } catch { throw materialOriginalErrors.missing("Original file not found", { key: "workbench.material.error.original-missing" }); }
  if (!(await stat(real).catch(() => undefined))?.isFile()) throw materialOriginalErrors.not_file("Expected a regular original file", { key: "workbench.material-native.error.invalid-file" });
  await beforeEffect();
  withOriginalStore(home, db => db.prepare(`INSERT INTO plugin_original_files (plugin_id, install_id, project_id, record_key, real_path, registered_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (plugin_id, install_id, project_id, record_key) DO UPDATE SET real_path = excluded.real_path, registered_at = excluded.registered_at`)
    .run(...originalIdentity(key), real, new Date().toISOString()));
}

export async function releaseOriginalFile(home: string, key: PluginOriginalFileKey, beforeEffect: () => Promise<void>): Promise<void> {
  await beforeEffect();
  withOriginalStore(home, db => db.prepare("DELETE FROM plugin_original_files WHERE plugin_id = ? AND install_id = ? AND project_id = ? AND record_key = ?").run(...originalIdentity(key)));
}

/** The path must still lead to exactly what was registered: the same real path, with no link anywhere along it. */
async function assertRegisteredPath(registered: string): Promise<void> {
  let current: string;
  try { current = await realpath(registered); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") throw materialOriginalErrors.missing("Original file moved or deleted", { key: "workbench.material.error.original-missing" });
    throw materialOriginalErrors.unreadable("Cannot read original file", { key: "workbench.material.error.original-unreadable" });
  }
  if (current !== registered) throw materialOriginalErrors.path_changed("Original file identity changed", { key: "workbench.material.error.original-moved" });
}

/** The registered file opened for reading: found, still where it was registered, a regular file, and the same file once it is open. */
async function openRegisteredOriginal(home: string, key: PluginOriginalFileKey, signal: AbortSignal | undefined): Promise<{ handle: FileHandle; registered: string; opened: Stats }> {
  const row = withOriginalStore(home, db => db.prepare("SELECT real_path FROM plugin_original_files WHERE plugin_id = ? AND install_id = ? AND project_id = ? AND record_key = ?")
    .get(...originalIdentity(key)) as { real_path: string } | undefined);
  if (!row) throw materialOriginalErrors.not_registered("Original file not registered", { key: "workbench.material.error.original-missing" });
  const registered = row.real_path;
  signal?.throwIfAborted();
  await assertRegisteredPath(registered);
  // Not a file (a folder, a pipe, a device) is refused before it is opened: a pipe would block the open.
  const before = await lstat(registered).catch(() => undefined);
  if (!before) throw materialOriginalErrors.missing("Original file moved or deleted", { key: "workbench.material.error.original-missing" });
  if (!before.isFile()) throw materialOriginalErrors.not_file("Expected a regular original file", { key: "workbench.material-native.error.invalid-file" });
  let handle: FileHandle;
  try { handle = await open(registered, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch { throw materialOriginalErrors.unreadable("Cannot read original file", { key: "workbench.material.error.original-unreadable" }); }
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) throw materialOriginalErrors.not_file("Expected a regular original file", { key: "workbench.material-native.error.invalid-file" });
    if (opened.dev !== before.dev || opened.ino !== before.ino) throw materialOriginalErrors.path_changed("Original file identity changed", { key: "workbench.material.error.original-moved" });
    return { handle, registered, opened };
  } catch (error) { await handle.close(); throw error; }
}

/**
 * The bytes of the registered file, or why not. Read-only: it opens the registered path without following a link, checks that it is
 * a regular file of at most `maxBytes` (never above 32 MiB), reads it, and checks again that the path and the file are what they were.
 */
export async function readOriginalFile(home: string, key: PluginOriginalFileKey, options: { maxBytes?: number; signal?: AbortSignal } = {}): Promise<Buffer> {
  const maxBytes = options.maxBytes ?? ORIGINAL_FILE_MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > ORIGINAL_FILE_MAX_BYTES) throw materialOriginalErrors.invalid_limit("Invalid original file byte limit", { key: "common.error.invalid" });
  const { handle, registered, opened } = await openRegisteredOriginal(home, key, options.signal);
  try {
    if (opened.size > maxBytes) throw materialOriginalErrors.too_large("Original file exceeds read limit", { key: "workbench.material.error.original-large", args: { limit: Math.floor(maxBytes / 1024 / 1024) || 1 } });
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      options.signal?.throwIfAborted();
      const chunk = Buffer.allocUnsafe(Math.min(ORIGINAL_CHUNK, maxBytes - total + 1));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > maxBytes) throw materialOriginalErrors.too_large("Original file exceeds read limit", { key: "workbench.material.error.original-large", args: { limit: Math.floor(maxBytes / 1024 / 1024) || 1 } });
      chunks.push(chunk.subarray(0, bytesRead));
    }
    await assertRegisteredPath(registered);
    const after = await stat(registered).catch(() => undefined);
    if (!after || after.dev !== opened.dev || after.ino !== opened.ino) throw materialOriginalErrors.path_changed("Original file identity changed", { key: "workbench.material.error.original-moved" });
    return Buffer.concat(chunks, total);
  } finally { await handle.close(); }
}

/** An opaque name for what the file is and when it last changed; it carries no path and tells a later part of the same read that the file is the same one. */
const revisionOf = (file: Stats) => createHash("sha256").update(`${file.dev}:${file.ino}:${file.size}:${file.mtimeMs}`).digest("hex").slice(0, 32);

/**
 * One part of the registered file, with every check `readOriginalFile` makes, for a caller that takes the file in parts (a sandboxed plugin,
 * over a channel that carries a few hundred kilobytes at a time). The file is opened, read for the part and checked again each time, so
 * a part is never read from a path that has since moved; `revision` is the one the first part answered, and a file that has changed since
 * is refused instead of being read as a mixture of two files. A request for a part past the end answers no bytes and the size.
 */
export async function readOriginalRange(home: string, key: PluginOriginalFileKey,
  options: { offset: number; length: number; revision?: string; signal?: AbortSignal }): Promise<{ bytes: Buffer; size: number; revision: string }> {
  const { offset, length } = options;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > ORIGINAL_FILE_MAX_BYTES) throw materialOriginalErrors.invalid_range("Invalid original file offset", { key: "common.error.invalid" });
  if (!Number.isSafeInteger(length) || length < 1 || length > ORIGINAL_RANGE_MAX_BYTES) throw materialOriginalErrors.invalid_range("Invalid original file range length", { key: "common.error.invalid" });
  if (options.revision !== undefined && (typeof options.revision !== "string" || !/^[0-9a-f]{32}$/u.test(options.revision))) throw materialOriginalErrors.invalid_range("Invalid original file revision", { key: "common.error.invalid" });
  const { handle, registered, opened } = await openRegisteredOriginal(home, key, options.signal);
  try {
    if (opened.size > ORIGINAL_FILE_MAX_BYTES) throw materialOriginalErrors.too_large("Original file exceeds 32 MiB", { key: "workbench.material.error.original-large", args: { limit: 32 } });
    const revision = revisionOf(opened);
    if (options.revision !== undefined && options.revision !== revision) throw materialOriginalErrors.path_changed("Original file revision changed between reads", { key: "workbench.material.error.original-changed" });
    const wanted = Math.max(0, Math.min(length, opened.size - offset)), bytes = Buffer.allocUnsafe(wanted);
    let filled = 0;
    while (filled < wanted) {
      options.signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, filled, wanted - filled, offset + filled);
      if (!bytesRead) break;
      filled += bytesRead;
    }
    if (filled !== wanted) throw materialOriginalErrors.path_changed("Original file shrank during read", { key: "workbench.material.error.original-changed" });
    await assertRegisteredPath(registered);
    const after = await stat(registered).catch(() => undefined);
    if (!after || after.dev !== opened.dev || after.ino !== opened.ino || revisionOf(after) !== revision) throw materialOriginalErrors.path_changed("Original file changed during read", { key: "workbench.material.error.original-changed" });
    return { bytes, size: opened.size, revision };
  } finally { await handle.close(); }
}

/**
 * 「最近用过」 (specs/shared-sources-and-surfaces §2.1): the references one caller used in this project, newest first. It lives in the project
 * database, so it goes with the project when it is deleted and is in the project's snapshot. Only the reference is kept, never the content,
 * and its origin is read again each time it is shown. A reference used again moves to the front.
 */
export const MATERIAL_RECENT_USES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS material_recent_uses (
  caller_kind TEXT NOT NULL CHECK (caller_kind IN ('user', 'plugin')),
  caller_id TEXT NOT NULL,
  subject_kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  ref_json TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  used_at TEXT NOT NULL,
  PRIMARY KEY (caller_kind, caller_id, subject_kind, subject_id)
);
CREATE INDEX IF NOT EXISTS material_recent_uses_caller_idx
  ON material_recent_uses(caller_kind, caller_id, sequence);
`;

/** Who used it: the person (their actor id) or a plugin (its id), both from the call context, never from input. */
export interface MaterialRecentCaller { kind: "user" | "plugin"; id: string }

export class MaterialRecentUses {
  constructor(private readonly db: SqliteDatabase, private readonly projectId: string) {}

  /** Read the caller's usage history in reverse sequence order. Later uses do not shift this cursor. */
  page(caller: MaterialRecentCaller, request: PageRequest = {}, reader = caller.id): Page<MaterialRef> {
    const size = pageSize(request.page_size, 50);
    const cursor = pageCursor(["integer"], reader, ["materials.recent", this.projectId, caller.kind, caller.id]);
    const before = cursor.decode(request.cursor)?.[0] ?? null;
    const rows = this.db.prepare(`SELECT ref_json, sequence FROM material_recent_uses
      WHERE caller_kind = ? AND caller_id = ? AND (? IS NULL OR sequence < ?) ORDER BY sequence DESC LIMIT ?`)
      .all(caller.kind, caller.id, before, before, BigInt(size) + 1n) as Record<string, unknown>[];
    const visible = rows.slice(0, size);
    return {
      items: visible.map(row => JSON.parse(String(row.ref_json)) as MaterialRef),
      next_cursor: rows.length > size ? cursor.encode(Number(visible[visible.length - 1]!.sequence)) : null,
    };
  }

  /** Record the references atomically, moving each reused reference to the front. */
  record(caller: MaterialRecentCaller, refs: readonly MaterialRef[], at: string): void {
    this.db.transaction(() => {
      let sequence = Number((this.db.prepare("SELECT COALESCE(MAX(sequence), 0) AS top FROM material_recent_uses WHERE caller_kind = ? AND caller_id = ?")
        .get(caller.kind, caller.id) as Record<string, unknown>).top);
      const write = this.db.prepare(`INSERT INTO material_recent_uses (caller_kind, caller_id, subject_kind, subject_id, ref_json, sequence, used_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(caller_kind, caller_id, subject_kind, subject_id) DO UPDATE SET ref_json = excluded.ref_json, sequence = excluded.sequence, used_at = excluded.used_at`);
      for (const ref of refs) write.run(caller.kind, caller.id, ref.subject.kind, ref.subject.id, JSON.stringify(ref), ++sequence, at);
    }).immediate();
  }
}

/** How long one read of origins waits, all its comparisons and object reads together (spec §2): past it, what is not done says `unchecked`. */
export const MATERIAL_ORIGINS_DEADLINE_MS = 1000;
/** How many items of one read are read at the same time (合同台第二十三轮). */
export const MATERIAL_ORIGINS_PARALLEL = 4;
const HEX_REVISION = /^[0-9a-f]{64}$/;
const SIZE_REVISION = /^size:(\d+)$/;
/** Who owns a project's own files on the person's disk, for display. */
const directoryOwner = (): MaterialOrigin["owner"] => ({ kind: "system", id: PROJECT_WORKSPACE_PROVIDER_ID, title: readWorkbenchText("workbench.materials.origin.directory") });

export interface ProjectFolders { directories: ProjectDirectories; default_output_id: string }

export interface MaterialOriginPorts {
  /** The action catalog, as the caller reaches it: the owner of each kind of object is found there, never in a list of its own. */
  client: ActionClient;
  /** The action whose call this read serves, which the nested calls are made under. */
  origin: ActionReference & { provider_id: string };
  projectId: string;
  /** The project's folders now, from their owner, and the id its own default location has whether or not it is the default now. */
  folders(): Promise<ProjectFolders>;
  /** A file's presence, size and (with `hash`) fingerprint, under the folder checks; only after the caller may read the folder. */
  check(query: { workspace_id: string; path: readonly string[] }, workspaces: readonly ProjectDirectory[], hash: boolean, signal?: AbortSignal): Promise<WorkspaceFileCheck>;
  /** Whether a pinned version is still kept: a fixed version in the 成果库, a snapshot among the process items. */
  versionKept(pin: Exclude<MaterialPin, { mode: "current" }>): boolean;
  /** Whether a 成果库 version came in as an imported file (`origin.kind === "imported"`), not one a plugin pinned. */
  imported(reference: ArtifactReference): boolean;
  now?(): number;
}

/**
 * Each item's origin, in the order given, read now under the caller's own authority (specs/shared-sources-and-surfaces §2, SSC-02, SSC-30).
 * Nothing is recorded and nothing waits on the project's queue. A local file is checked only after the caller may read the folder: no grant,
 * no file opened. The owner of an object is the one reader of its kind in the action catalog (`findSubjectReader`, 合同台第二十二轮).
 *
 * To a plugin, what it cannot read and what is gone are the same null, and so is an object with no one owner. To the person, only the
 * latter is null. With `compare`, the first `MATERIAL_ORIGINS_COMPARE` local files pinned to their current content, in the order given,
 * are compared by content. The items are read at the same time, `MATERIAL_ORIGINS_PARALLEL` at most, within one deadline; what has not
 * answered by then, a file or an object, is `unreadable` and says `unchecked` (合同台第二十三轮). Answers keep the order asked.
 */
export async function readMaterialOrigins(caller: ActionCallContext, queries: readonly MaterialOriginQuery[], options: { compare: boolean },
  ports: MaterialOriginPorts): Promise<MaterialOriginAnswer[]> {
  if (caller.project_id !== ports.projectId) throw new ActionError("actions.scope_mismatch", "Call belongs to another project", { text_key: "common.error.forbidden" });
  const nested = retainActionAuthority(caller, ports.origin);
  const views = await ports.client.discover(nested);
  const now = ports.now ?? Date.now, deadline = now() + MATERIAL_ORIGINS_DEADLINE_MS;
  const plugin = caller.audience === "plugin";
  // Which five are compared is settled from the request before anything is read, so it does not depend on which read answers first.
  const compared = new Set(queries.flatMap((query, index) => options.compare && "ref" in query && query.ref.subject.kind === WORKSPACE_FILE_SUBJECT_KIND
    && query.ref.pin.mode === "current" && HEX_REVISION.test(query.ref.pin.read_revision) ? [index] : []).slice(0, MATERIAL_ORIGINS_COMPARE));
  const reading: OriginReading = { caller: nested, views, plugin, deadline, now, ports, compare: options.compare, folders: undefined };
  const answers: MaterialOriginAnswer[] = queries.map(() => ({ origin: null }));
  let next = 0;
  const worker = async () => {
    for (let index = next++; index < queries.length; index = next++) answers[index] = { origin: await originOf(reading, queries[index]!, compared.has(index)) };
  };
  try {
    await Promise.all(Array.from({ length: Math.min(MATERIAL_ORIGINS_PARALLEL, queries.length) }, worker));
  } catch (error) {
    if (caller.signal?.aborted) throw new ActionError("actions.cancelled", "Origin read cancelled", { text_key: "common.error.cancelled" });
    throw error;
  }
  if (caller.signal?.aborted) throw new ActionError("actions.cancelled", "Origin read cancelled", { text_key: "common.error.cancelled" });
  return answers;
}

interface OriginReading {
  caller: ActionCallContext;
  views: readonly ActionView[];
  plugin: boolean;
  deadline: number;
  now(): number;
  ports: MaterialOriginPorts;
  compare: boolean;
  folders: Promise<ProjectFolders | null> | undefined;
}

async function originOf(reading: OriginReading, query: MaterialOriginQuery, hash: boolean): Promise<MaterialOrigin | null> {
  const subject = "ref" in query ? query.ref.subject : query.subject, pin = "ref" in query ? query.ref.pin : null;
  const origin = subject.kind === WORKSPACE_FILE_SUBJECT_KIND ? await fileOrigin(reading, subject, pin, hash) : await objectOrigin(reading, subject, pin);
  // A plugin is not told whether it may not read a thing or the thing is gone.
  return origin && reading.plugin && (origin.state === "forbidden" || origin.state === "missing") ? null : origin;
}

/** The folders, read once a caller has been found to be allowed to read them; null when it may not. */
function readableFolders(reading: OriginReading): Promise<ProjectFolders | null> {
  reading.folders ??= (async () => {
    const allowed = (definition: ActionReference) => reading.views.some(view => view.capability_id === definition.capability_id && view.availability.available);
    return allowed(workspaceReadActions.file) && allowed(projectDirectoryActions.get) ? reading.ports.folders() : null;
  })();
  return reading.folders;
}

async function fileOrigin(reading: OriginReading, subject: ActionSubject, pin: MaterialPin | null, hash: boolean): Promise<MaterialOrigin> {
  const base = { source: "directory" as const, owner: directoryOwner() };
  const folders = await readableFolders(reading);
  if (!folders) return { ...base, state: "forbidden" };
  const directories = folders.directories;
  const named = parseWorkspaceFileSubjectId(subject.id);
  if (!named) return { ...base, state: "missing" };
  const resolved = resolveWorkspaceFileSubject(subject, directories);
  if (!resolved) {
    const note = named.workspace_id === folders.default_output_id ? MATERIAL_ORIGIN_NOTES.former_default_output
      : isProjectOutputWorkspaceId(named.workspace_id) ? MATERIAL_ORIGIN_NOTES.other_default_output : undefined;
    return { ...base, state: "unmapped", ...(note ? { note } : {}) };
  }
  const folder = directories.directories.find(item => item.workspace_id === resolved.workspace_id)!;
  const directory = { workspace_id: folder.workspace_id, display_name: folder.display_name, access: folder.access };
  if (folder.state !== "ok") return { ...base, directory, state: "missing" };
  if (pin && pin.mode !== "current") return { ...base, directory, state: reading.ports.versionKept(pin) ? "ok" : "missing" };
  const usable = directories.directories.filter(item => item.state === "ok" && item.realpath_verified);
  const revision = pin?.read_revision ?? "";
  const checked = await withinDeadline(reading, async deadlineSignal => {
    const callerSignal = reading.caller.signal ? AbortSignal.any([reading.caller.signal, deadlineSignal]) : deadlineSignal;
    try {
      const result = await fileChecks.run(
        fileCheckKey(reading.ports.projectId, resolved, hash, reading.caller),
        sharedSignal => reading.ports.check(resolved, usable, hash, sharedSignal),
        {
          signal: callerSignal,
          assertCurrent: () => {
            reading.caller.signal?.throwIfAborted();
            reading.caller.assert_authority_current?.();
          },
        },
      );
      return { kind: "checked" as const, result };
    } catch (error: unknown) {
      if (reading.caller.signal?.aborted || deadlineSignal.aborted) throw error;
      // Propagate caller revocation/expiration instead of masking it as file denial.
      reading.caller.assert_authority_current?.();
      return error instanceof ActionError && error.details?.floor === "C-03"
        ? { kind: "forbidden" as const }
        : { kind: "checked" as const, result: { outcome: "denied" as const } };
    }
  });
  // Not looked at in time: neither there nor gone can be said.
  if (checked === "late") return { ...base, directory, state: "unreadable", note: MATERIAL_ORIGIN_NOTES.unchecked };
  if (checked.kind === "forbidden") return { ...base, state: "forbidden" };
  const result = checked.result;
  if (result.outcome === "missing") return { ...base, directory, state: "missing" };
  if (result.outcome === "denied" || result.outcome === "unsupported") return { ...base, directory, state: "unreadable" };
  if (result.outcome === "changed") return { ...base, directory, state: "changed" };
  const size = SIZE_REVISION.exec(revision);
  if (reading.compare && size) return { ...base, directory, state: Number(size[1]) === result.size ? "ok" : "changed" };
  if (hash && result.fingerprint) return { ...base, directory, state: result.fingerprint === revision ? "ok" : "changed" };
  return { ...base, directory, state: "ok", note: MATERIAL_ORIGIN_NOTES.unchecked };
}

async function objectOrigin(reading: OriginReading, subject: ActionSubject, pin: MaterialPin | null): Promise<MaterialOrigin | null> {
  const lookup = findSubjectReader(reading.views, subject.kind);
  if (lookup.found === "ambiguous" || lookup.found === "none") return null;
  const owner = ownerOf(lookup.view);
  // An owner reached only through MCP is not one an origin can name.
  if (!owner) return null;
  // Nothing of the object is read before the caller may read it, not even whether it was imported: a forbidden one says object.
  if (lookup.found === "unavailable") return reading.plugin ? null : { source: "object", owner, state: "forbidden" };
  // A 成果库 version is an import only when it came in as a file; one a plugin pinned is that plugin's object.
  const kept = subject.kind === ARTIFACT_SUBJECT_KIND ? parseArtifactSubjectId(subject.id) : null;
  const base = { source: kept && reading.ports.imported(kept) ? "import" as const : "object" as const, owner };
  const view = lookup.view, reader = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  const read = await withinDeadline(reading, () => reading.ports.client.invoke(reading.caller, reader, { subject_id: subject.id }).then(
    context => ({ context: context as ActionSubjectContext }), (error: unknown) => ({ error })));
  if (read === "late") return { ...base, state: "unreadable", note: MATERIAL_ORIGIN_NOTES.unchecked };
  if ("error" in read) {
    const kind = read.error instanceof ActionError ? read.error.kind ?? platformErrorKind(read.error.code) : undefined;
    return { ...base, state: kind === "not_found" ? "missing" : kind === "forbidden" ? "forbidden" : "unreadable" };
  }
  if (read.context.subject.kind !== subject.kind || read.context.subject.id !== subject.id) return { ...base, state: "unreadable" };
  if (!pin) return { ...base, state: "ok", note: MATERIAL_ORIGIN_NOTES.unchecked };
  if (pin.mode !== "current") return { ...base, state: reading.ports.versionKept(pin) ? "ok" : "missing" };
  return { ...base, state: read.context.revision === pin.read_revision ? "ok" : "changed" };
}

function ownerOf(view: ActionView): MaterialOrigin["owner"] | null {
  const provider = view.provider;
  if (provider.kind === "plugin") return { kind: "plugin", id: provider.plugin_id ?? provider.provider_id, title: provider.title };
  return provider.kind === "system" ? { kind: "system", id: provider.provider_id, title: provider.title } : null;
}

/**
 * The answer, or "late" once the read's deadline has passed. Past it nothing more is started; a caller that leaves on its deadline
 * releases its waiter slot in the coalescer without cancelling peer waiters that still have time left.
 */
async function withinDeadline<T>(reading: OriginReading, start: (deadlineSignal: AbortSignal) => Promise<T>): Promise<T | "late"> {
  const left = reading.deadline - reading.now();
  if (left <= 0) return "late";
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">(resolve => {
    timer = setTimeout(() => {
      deadline.abort();
      resolve("late");
    }, left);
  });
  try {
    return await Promise.race([
      start(deadline.signal).catch(error => (deadline.signal.aborted && !reading.caller.signal?.aborted ? "late" as const : Promise.reject(error))),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A file's check that is still running is not sent again for the same caller principal: a slow disk or a file not yet downloaded keeps
 * one read waiting, while distinct principals stay isolated and one caller's abort or revocation never kills or bypasses another (spec §2, C-09/C-11).
 */
const fileChecks = createInFlightCoalescer<WorkspaceFileCheck>();
function fileCheckKey(projectId: string, file: { workspace_id: string; path: readonly string[] }, hash: boolean, caller: ActionCallContext): string {
  return JSON.stringify([projectId, file.workspace_id, file.path, hash, isDirectHuman(caller), subjectKeyOf(permissionSubjectOf(caller.principal)), caller.delegated_by ?? null]);
}
