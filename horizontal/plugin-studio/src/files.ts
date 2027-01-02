import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { inside } from "@molis-ai/molis-work-plugin-cli/bundle";

// The draft's source as the person reads it. Only regular files inside the draft's real folder are listed or opened; a link is neither (C-03).

/** Where the package a plugin runs from is laid in a draft that is written anew, for the team to read: no part of its source. */
export const STUDIO_REFERENCE = "reference";

export interface StudioDraftFile { readonly path: string; readonly bytes: number }

export async function listDraftFiles(root: string): Promise<StudioDraftFile[]> {
  const found: StudioDraftFile[] = [];
  const walk = async (folder: string): Promise<void> => {
    // A folder the team takes away while it is listed is simply not there any more.
    for (const item of await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])) {
      if (item.name === ".git" || !folder && item.name === STUDIO_REFERENCE) continue;
      const path = folder ? `${folder}/${item.name}` : item.name;
      if (item.isDirectory()) await walk(path);
      else if (item.isFile()) { const stat = await lstat(join(root, path)).catch(() => null); if (stat) found.push({ path, bytes: stat.size }); }
    }
  };
  await walk("");
  return found.sort((left, right) => left.path < right.path ? -1 : 1);
}

/** The text of one of the files the list names; null for anything else, whatever the caller wrote. */
export async function readDraftFile(root: string, path: string): Promise<string | null> {
  if (!(await listDraftFiles(root)).some(file => file.path === path)) return null;
  const base = await realpath(root), real = await realpath(join(root, path)).catch(() => null);
  return real === null || !inside(base, real) ? null : readFile(real, "utf8").catch(() => null);
}
