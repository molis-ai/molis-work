import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, type Stats } from "node:fs";
import { basename, dirname, join } from "node:path";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginOwnerFilesDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

export const ownerFileErrors = defineErrorCodes("host", {
  owner_file_invalid: "invalid", owner_file_unsafe: "forbidden", owner_file_exists: "conflict",
});
export const ownerFileHasCode = (error: unknown, code: string) => error instanceof Error && "code" in error && error.code === code;
export const unsafeOwnerFile = () => ownerFileErrors.owner_file_unsafe("Unsafe owner file path or node type", { key: "workbench.plugin-owner-files.error.unsafe" });

export function ownerFileSegments(relative: string): string[] {
  if (typeof relative !== "string" || /[\\\u0000]/u.test(relative) || /^[a-z]:/iu.test(relative)) throw ownerFileErrors.owner_file_invalid("Owner file path must be relative", { key: "common.error.invalid" });
  const parts = relative.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) throw ownerFileErrors.owner_file_invalid("Owner file path contains an empty or dot segment", { key: "common.error.invalid" });
  return parts;
}

export function ownerFileNode(file: string): Stats | null {
  let stat: Stats;
  try { stat = lstatSync(file); }
  catch (error) { if (ownerFileHasCode(error, "ENOENT")) return null; throw error; }
  assertOwnerFileNode(stat);
  return stat;
}

function assertOwnerFileNode(stat: Stats): void {
  if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) || (stat.isFile() && stat.nlink > 1)) throw unsafeOwnerFile();
}

/** NOFOLLOW and fstat precede every read, truncation, write and chmod. */
export function withOwnerFile<Result>(file: string, flags: number, kind: "file" | "directory", run: (fd: number, stat: Stats) => Result): Result {
  const fd = openSync(file, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const stat = fstatSync(fd);
    assertOwnerFileNode(stat);
    if (kind === "file" ? !stat.isFile() : !stat.isDirectory()) throw unsafeOwnerFile();
    return run(fd, stat);
  } finally { closeSync(fd); }
}

/**
 * The declared entries under one owner's folder (`base`, `<root>/plugin-files/<owner>/` from `packages/storage`). Binding is read-only. Only
 * an authorized writer asks for directory creation, the owner's folder included: it is checked like every folder below it, so a link or a
 * file in its place is refused, and it does not exist until something is written.
 */
export function ownerFilePaths(base: string, declaration: PluginOwnerFilesDeclaration) {
  const parent = realpathSync(dirname(base)), owner = basename(base), root = join(parent, owner);
  const entries = new Map(declaration.entries.map(entry => [entry.name, entry.kind]));
  const parse = (relative: string, kind?: "file" | "directory") => {
    const parts = ownerFileSegments(relative), top = entries.get(parts[0]!);
    if (!top || (top === "file" && parts.length > 1) || (parts.length === 1 && kind && top !== kind)) {
      throw ownerFileErrors.owner_file_invalid("Owner file path or type is not declared", { key: "common.error.invalid" });
    }
    return { parts, path: join(root, ...parts), top };
  };
  const directories = (parts: readonly string[], create: boolean): boolean => {
    let current = parent;
    for (const part of [owner, ...parts]) {
      current = join(current, part);
      let stat = ownerFileNode(current);
      if (!stat && create) {
        try { mkdirSync(current, { mode: 0o700 }); }
        catch (error) { if (!ownerFileHasCode(error, "EEXIST")) throw error; }
        stat = ownerFileNode(current);
      }
      if (!stat) return false;
      if (!stat.isDirectory()) throw unsafeOwnerFile();
    }
    return true;
  };
  const inspect = (relative: string, kind?: "file" | "directory") => {
    const target = parse(relative, kind);
    const stat = directories(target.parts.slice(0, -1), false) ? ownerFileNode(target.path) : null;
    const expected = kind ?? (target.parts.length === 1 ? target.top : undefined);
    if (stat && expected && (expected === "file" ? !stat.isFile() : !stat.isDirectory())) throw unsafeOwnerFile();
    return { ...target, stat };
  };
  return { inspect, directories };
}
