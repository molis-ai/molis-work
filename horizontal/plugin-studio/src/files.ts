import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { inside } from "@molis-ai/molis-work-plugin-cli/bundle";
import { studioErrors } from "./build.js";

// The draft's source as the person reads it. Only regular files inside the draft's real folder are listed or opened; a link is neither (C-03).

export interface StudioDraftFile { readonly path: string; readonly bytes: number }

export async function listDraftFiles(root: string): Promise<StudioDraftFile[]> {
  const found: StudioDraftFile[] = [];
  const walk = async (folder: string): Promise<void> => {
    // A folder the team takes away while it is listed is simply not there any more.
    for (const item of await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])) {
      if (item.name === ".git") continue;
      const path = folder ? `${folder}/${item.name}` : item.name;
      if (item.isDirectory()) await walk(path);
      else if (item.isFile()) { const stat = await lstat(join(root, path)).catch(() => null); if (stat) found.push({ path, bytes: stat.size }); }
    }
  };
  await walk("");
  return found.sort((left, right) => left.path < right.path ? -1 : 1);
}

/** One of the files the list names, whatever the caller wrote: a path that is not on it opens nothing. */
export async function readDraftFile(root: string, path: string): Promise<string> {
  const missing = () => studioErrors.file_missing("No such file in the draft", { key: "workbench.plugin-studio.error.file-missing" }, { path });
  if (!(await listDraftFiles(root)).some(file => file.path === path)) throw missing();
  const base = await realpath(root), real = await realpath(join(root, path)).catch(() => null);
  if (real === null || !inside(base, real)) throw missing();
  return readFile(real, "utf8").catch(() => { throw missing(); });
}
