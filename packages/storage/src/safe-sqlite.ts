import { chmodSync, closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPathInsideRoot } from "./path-containment.js";

export const SQLITE_SIDECAR_SUFFIXES = ["", "-wal", "-shm", "-journal"] as const;

const linkedFileError = () =>
  new ActionError("actions.forbidden", "Storage file is a link", {
    kind: "forbidden",
    text_key: "workbench.storage.error.linked-file",
  });

const escapedPathError = () =>
  new ActionError("actions.forbidden", "Storage path escapes its directory", {
    kind: "forbidden",
    text_key: "common.error.forbidden",
  });

const nonRegularFileError = () =>
  new ActionError("actions.forbidden", "Storage target is not a regular file", {
    kind: "forbidden",
    text_key: "common.error.forbidden",
  });

/** Rejects any path that escapes `root` after canonicalizing symlinks (`C-03`). */
export function assertPathInsideRoot(root: string, target: string): void {
  if (!isPathInsideRoot(root, target)) throw escapedPathError();
}

/** Rejects symlinks (including dangling links) without following them (`C-03`). */
export function assertNotSymbolicLink(file: string): void {
  let isLink: boolean;
  try {
    isLink = lstatSync(file).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return;
    throw error;
  }
  if (isLink) throw linkedFileError();
}

/**
 * Ensures a SQLite file, its parent directory, and its `-wal`/`-shm`/`-journal` sidecars stay inside `root`
 * and are not symlinks (`C-03`).
 */
export function assertSafeSqlitePath(
  root: string,
  file: string,
  options?: { createDirectory?: boolean },
): void {
  const directory = dirname(file);
  assertPathInsideRoot(root, directory);
  if (options?.createDirectory) mkdirSync(directory, { recursive: true, mode: 0o700 });
  assertPathInsideRoot(root, file);
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) assertNotSymbolicLink(file + suffix);
}

/**
 * Pre-creates or validates a SQLite file at `0600` using `O_NOFOLLOW` and `fchmodSync` BEFORE SQLite opens it,
 * so symlinks are never followed and closing this descriptor never drops SQLite's advisory locks on POSIX.
 */
export function prepareOwnerOnlySqliteFile(file: string): void {
  let fd: number;
  try {
    fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ELOOP") throw linkedFileError();
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw nonRegularFileError();
    if ((stat.mode & 0o077) !== 0) {
      try {
        fchmodSync(fd, 0o600);
      } catch {
        // Mode is best-effort on this volume.
      }
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * Narrows a SQLite file and its sidecars to `0600` without opening/closing a descriptor (preserving POSIX
 * `fcntl` advisory locks held by SQLite) and without following symlinks.
 */
export function narrowSqliteSidecarsOwnerOnly(file: string): void {
  for (const suffix of ["", "-wal", "-shm"] as const) {
    const target = file + suffix;
    let stat;
    try {
      stat = lstatSync(target);
    } catch {
      continue;
    }
    if (!stat.isFile() || (stat.mode & 0o077) === 0) continue;
    try {
      chmodSync(target, 0o600);
    } catch {
      // Mode is best-effort on this volume.
    }
  }
}

/**
 * Validates an existing SQLite store path without creating it: rejects symlinks (including dangling links)
 * on the file and its sidecars, verifies root containment, and returns `undefined` if absent or zero bytes.
 */
export function statExistingSafeSqliteFile(root: string, file: string) {
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) assertNotSymbolicLink(file + suffix);
  assertPathInsideRoot(root, file);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile()) throw nonRegularFileError();
  if (stat.size === 0) return undefined;
  return stat;
}

/**
 * Reads a regular file without following symlinks (`O_NOFOLLOW | O_NONBLOCK`), optionally verifying containment
 * inside `rootDir`. Returns `null` only on `ENOENT`; refuses symlinks (`ELOOP`) and non-regular files.
 */
export function readRegularFileNoFollow(filePath: string, rootDir?: string): Buffer | null {
  if (rootDir !== undefined) assertPathInsideRoot(rootDir, filePath);
  let fd: number;
  try {
    fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return null;
    if (code === "ELOOP") throw linkedFileError();
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw nonRegularFileError();
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
