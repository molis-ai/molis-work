import { lstatSync, type Stats } from "node:fs";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { readSnapshotFile } from "./snapshot-files.js";
import { sqliteVersionRefusal } from "./sqlite-baseline.js";

const MAXIMUM_BYTES = 64 * 1024 * 1024;

/**
 * A JSON file with a version, as its owner declares it. `parse` is the owner's own reading of the current format: it throws what it will not
 * accept. There is no upgrade (zero migration, decision 70): a file at another version is refused, never converted.
 */
export interface VersionedFile<T = unknown> {
  readonly version: number;
  readonly field: "version" | "schema_version";
  /** An owner with a larger bounded format keeps its own read ceiling. */
  readonly maximumBytes?: number;
  readonly parse: (value: unknown) => T;
}

export type VersionedFileRead<T> =
  | { readonly status: "absent" }
  | { readonly status: "current"; readonly value: T }
  /** At a version this build does not write: neither read nor overwritten. */
  | { readonly status: "other_version"; readonly found: number }
  /** It does not parse, has no version, or its owner refuses it. Not a reason to overwrite it. */
  | { readonly status: "unreadable" };

function versionIn(file: Pick<VersionedFile, "field">, value: unknown): number {
  const found = isRecord(value) ? value[file.field] : undefined;
  return Number.isSafeInteger(found) && (found as number) >= 1 ? found as number : 0;
}

const readJson = (path: string, maximumBytes = MAXIMUM_BYTES): unknown => JSON.parse(readSnapshotFile(path, maximumBytes).toString("utf8"));

/**
 * What stands at a fixed path in a Home, without following a link. A file where one of its directories should be means nothing can stand
 * there, the same as nothing at all. Anything else in the way (no permission) is thrown for the caller to find out.
 */
export function entryAt(path: string): Stats | undefined {
  try { return lstatSync(path, { throwIfNoEntry: false }); }
  catch (error) { if ((error as { code?: unknown }).code === "ENOTDIR") return undefined; throw error; }
}

/** Anything else in the way counts as there, so the read finds out what it is. */
function fileThere(path: string): boolean {
  try { return entryAt(path) !== undefined; }
  catch { return true; }
}

/** What every reader of a versioned file goes through. It only reads: nothing here changes the file, and another version is not converted. */
export function readVersionedFile<T>(file: VersionedFile<T>, path: string): VersionedFileRead<T> {
  if (!fileThere(path)) return { status: "absent" };
  let value: unknown;
  try { value = readJson(path, file.maximumBytes); } catch { return { status: "unreadable" }; }
  const found = versionIn(file, value);
  if (found === 0) return { status: "unreadable" };
  if (found !== file.version) return { status: "other_version", found };
  try { return { status: "current", value: file.parse(value) }; } catch { return { status: "unreadable" }; }
}

/**
 * Before a write that would replace the file: what is at another version or cannot be read is not this program's to overwrite, whatever
 * the reader made of it in memory. Nothing is written by a refused call.
 */
export function assertVersionedFileWritable<T>(file: VersionedFile<T>, path: string, home?: string): void {
  const seen = readVersionedFile(file, path);
  if (seen.status === "absent" || seen.status === "current") return;
  throw sqliteVersionRefusal(path, seen.status === "unreadable" ? 0 : seen.found, file.version, home);
}
