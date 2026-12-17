import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

const same = (a: Stats, b: Stats) =>
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mode === b.mode &&
  a.nlink === b.nlink &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs;
const invalid = (file: string) =>
  new ActionError("actions.input_invalid", `Snapshot source is linked or not a regular file: ${file}`, {
    kind: "invalid", text_key: "workbench.storage.error.snapshot-file", text_args: { file },
  });
const changed = (file: string) =>
  new ActionError("actions.conflict", `File changed during snapshot: ${file}`, {
    kind: "conflict", text_key: "workbench.storage.error.snapshot-changed", text_args: { file },
  });

/** Metadata only: callers must exclude ownership databases before opening any file descriptor. */
export function snapshotFileStat(file: string): Stats {
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || realpathSync(file) !== file) throw invalid(file);
  return info;
}

function openFile(file: string) {
  const before = snapshotFileStat(file);
  const descriptor = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!same(before, fstatSync(descriptor))) throw changed(file);
    return { descriptor, before };
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
}

function unchanged(file: string, descriptor: number, before: Stats) {
  if (
    !same(before, fstatSync(descriptor)) ||
    !same(before, lstatSync(file)) ||
    realpathSync(file) !== file
  )
    throw changed(file);
}

/** File-header classification, not a raw database copy. Never call this on an ownership lock. */
export function isSnapshotSqlite(file: string): boolean {
  const { descriptor, before } = openFile(file);
  try {
    const header = Buffer.alloc(16);
    const count = readSync(descriptor, header, 0, header.length, 0);
    unchanged(file, descriptor, before);
    return count === 16 && header.equals(Buffer.from("SQLite format 3\0"));
  } finally {
    closeSync(descriptor);
  }
}

/** Bounded owner metadata or key identity; the caller decides whether contents may enter a payload. */
export function readSnapshotFile(file: string, maximumBytes: number): Buffer {
  const { descriptor, before } = openFile(file);
  try {
    if (before.size > maximumBytes)
      throw new ActionError("actions.input_invalid", `Snapshot metadata exceeds size limit: ${file}`, {
        kind: "invalid", text_key: "workbench.storage.error.snapshot-too-large", text_args: { file },
      });
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = readSync(descriptor, bytes, offset, bytes.length - offset, offset);
      if (!read) throw changed(file);
      offset += read;
    }
    unchanged(file, descriptor, before);
    return bytes;
  } finally {
    closeSync(descriptor);
  }
}

/** Hash in bounded memory; private output and same-Home key references share this file safety check. */
export function snapshotFileDigest(file: string): { size: number; sha256: string } {
  const { descriptor, before } = openFile(file);
  try {
    const hash = createHash("sha256"),
      buffer = Buffer.alloc(1024 * 1024);
    let offset = 0;
    while (offset < before.size) {
      const read = readSync(
        descriptor,
        buffer,
        0,
        Math.min(buffer.length, before.size - offset),
        offset,
      );
      if (!read) throw changed(file);
      hash.update(buffer.subarray(0, read));
      offset += read;
    }
    unchanged(file, descriptor, before);
    return { size: offset, sha256: hash.digest("hex") };
  } finally {
    closeSync(descriptor);
  }
}
