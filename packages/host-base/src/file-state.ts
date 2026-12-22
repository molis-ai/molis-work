import { promises as fs, type Stats } from "node:fs";

function missingOrThrow(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT") return null;
  throw error;
}

export function readTextOrNull(filePath: string): Promise<string | null> {
  return fs.readFile(filePath, "utf8").catch(missingOrThrow);
}

/** Inspect the named entry, including a dangling symbolic link. */
export function lstatOrNull(filePath: string): Promise<Stats | null> {
  return fs.lstat(filePath).catch(missingOrThrow);
}

/** Follow symbolic links to their targets. */
export function statOrNull(filePath: string): Promise<Stats | null> {
  return fs.stat(filePath).catch(missingOrThrow);
}

export async function exists(filePath: string): Promise<boolean> {
  return (await statOrNull(filePath)) !== null;
}
