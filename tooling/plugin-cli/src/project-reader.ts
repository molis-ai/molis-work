import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { assertPluginPackagePath } from "@molis-ai/molis-work-plugin-runtime";

// Development follows the Host's real-path rule. Packing always checks the authored path itself.
export async function developmentFileReader(directory: string) {
  const root = await realpath(directory);
  const read = await packageFileReader(root);
  return async (name: string) => {
    assertPluginPackagePath(name);
    const target = relative(root, await realpath(join(root, name)));
    if (isAbsolute(target) || target === ".." || target.startsWith(".." + sep)) {
      throw pluginErrors.package_invalid("Development file resolves outside the project", { key: "workbench.plugin-cli.error.outside-project", args: { file: name } });
    }
    return read(target.split(sep).join("/"));
  };
}

/** Reads only explicitly named regular files below one package root. */
export async function packageFileReader(directory: string) {
  const root = await realpath(directory);
  let bytesRead = 0;
  return async (name: string, limit: number = SKILL_LIMITS.packageBytes): Promise<Buffer> => {
    const bytes = await readWithinLimit(root, name, Math.min(limit, SKILL_LIMITS.packageBytes - bytesRead));
    if (!bytes) throw pluginErrors.package_invalid("Plugin file or package exceeds the size limit", { key: "workbench.plugin-cli.error.file-limit", args: { file: name } });
    bytesRead += bytes.length;
    return bytes;
  };
}

/** A size limit is fatal for package bytes, advisory for the separate source scan. */
export async function readWithinLimit(root: string, name: string, remaining: number): Promise<Buffer | null> {
  assertPluginPackagePath(name);
  const parts = name.split("/");
  let location = root;
  for (const [index, part] of parts.entries()) {
    location = join(location, part);
    const stat = await lstat(location);
    if (stat.isSymbolicLink() || (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())) {
      throw pluginErrors.package_invalid("Package path contains a symlink or unexpected file type", { key: "workbench.plugin-cli.error.regular-file", args: { file: name } });
    }
    if (stat.isFile() && stat.size > remaining) return null;
  }
  const handle = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw pluginErrors.package_invalid("Opened package file is not regular", { key: "workbench.plugin-cli.error.regular-file", args: { file: name } });
    if (stat.size > remaining) return null;
    const buffer = Buffer.alloc(stat.size + 1), { bytesRead: length } = await handle.read(buffer, 0, buffer.length, 0);
    if (length !== stat.size) throw pluginErrors.package_invalid("Plugin file changed while being read", { key: "workbench.plugin-cli.error.file-changed", args: { file: name } });
    return buffer.subarray(0, length);
  } finally { await handle.close(); }
}

/** An optional file, or `null` when it is not there; other read errors still propagate. */
export async function readFileOrNull(read: Awaited<ReturnType<typeof packageFileReader>>, name: string, limit?: number): Promise<Buffer | null> {
  try {
    return await read(name, limit);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
