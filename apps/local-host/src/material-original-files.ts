import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, realpath, stat, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginOriginalFileKey } from "@molis-ai/molis-work-plugin-runtime";
import { activationPartition } from "./activation-partition.js";
import { openHomeBlockDatabase, type HomeTables } from "@molis-ai/molis-work-storage";

/**
 * The original files plugins may read again: for each plugin installation, the project its activation runs in and its own record key,
 * the real path of the file the person gave the Host's entry in an import (material-original-entry.ts). A plugin never names a path;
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
const CHUNK = 1024 * 1024;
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

function withStore<T>(home: string, use: (db: ReturnType<typeof openHomeBlockDatabase>) => T): T {
  const db = openHomeBlockDatabase(home, ORIGINAL_FILES_HOME_TABLES);
  try { return use(db); } finally { db.close(); }
}
const identity = (key: PluginOriginalFileKey) => [key.plugin_id, key.install_id, activationPartition(key.project_id), key.record_key];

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
  withStore(home, db => db.prepare(`INSERT INTO plugin_original_files (plugin_id, install_id, project_id, record_key, real_path, registered_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (plugin_id, install_id, project_id, record_key) DO UPDATE SET real_path = excluded.real_path, registered_at = excluded.registered_at`)
    .run(...identity(key), real, new Date().toISOString()));
}

export async function releaseOriginalFile(home: string, key: PluginOriginalFileKey, beforeEffect: () => Promise<void>): Promise<void> {
  await beforeEffect();
  withStore(home, db => db.prepare("DELETE FROM plugin_original_files WHERE plugin_id = ? AND install_id = ? AND project_id = ? AND record_key = ?").run(...identity(key)));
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
  const row = withStore(home, db => db.prepare("SELECT real_path FROM plugin_original_files WHERE plugin_id = ? AND install_id = ? AND project_id = ? AND record_key = ?")
    .get(...identity(key)) as { real_path: string } | undefined);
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
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK, maxBytes - total + 1));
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
