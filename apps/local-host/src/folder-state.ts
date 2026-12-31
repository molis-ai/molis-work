import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { VCS_GIT_PREFIX } from "./plugin-vcs-arguments.js";
import { GIT, NO_HOOKS, spawnVcsProcess, vcsEnvironment } from "./plugin-vcs-process.js";

/** Files looked at in one go: enough to keep a large folder quick, few enough to leave descriptors for everyone else. */
const TOGETHER = 64;
const LISTING_MS = 30_000;

async function inRepository(directory: string): Promise<boolean> {
  for (let at = directory; ; at = dirname(at)) {
    if (await stat(join(at, ".git")).then(() => true, () => false)) return true;
    if (dirname(at) === at) return false;
  }
}

/**
 * Every file of a folder Git would know of, tracked or new and not ignored, with a mark that changes when the file does (115-3): what a command
 * changed is the difference of two of these. Git only lists names here. It opens no file, so no filter, hook or monitor of the repository runs
 * (S-53). `no-git` when the folder is in no Git repository; none when it is in one that could not be listed (too large, too slow, or Git refused).
 */
export async function folderState(directory: string): Promise<ReadonlyMap<string, string> | "no-git" | undefined> {
  const env = vcsEnvironment(process.env, { ceiling: "", configuration: NO_HOOKS });
  const listed = await spawnVcsProcess({ program: GIT, argv: [...VCS_GIT_PREFIX, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd: directory, env, timeout_ms: LISTING_MS, purpose: "probe" }).catch(() => undefined);
  if (!listed || listed.exit_code !== 0) return await inRepository(directory) ? undefined : "no-git";
  const files = [...new Set(listed.stdout.split("\0").filter(Boolean))], state = new Map<string, string>();
  for (let at = 0; at < files.length; at += TOGETHER) {
    await Promise.all(files.slice(at, at + TOGETHER).map(async file => {
      const seen = await stat(join(directory, file), { bigint: true }).catch(() => undefined);
      if (seen?.isFile()) state.set(file, `${seen.size}:${seen.mtimeNs}:${seen.ino}`);
    }));
  }
  return state;
}
