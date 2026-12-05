import { lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";

/**
 * One owner's files in a partition (or in the Home, for the Home Runtime): `<root>/plugin-files/<owner>/`, the one path rule for them, beside
 * `<root>/libraries/<plugin_uuid>.db`. The caller resolves the root (`partitionRoot` in `modules/projects`, or the Home) and passes it canonical;
 * nothing here knows what a partition is.
 *
 * The owner is one directory name, and nobody picks it freely:
 * - a plugin's is its UUID, taken from the install record the Host holds, never from what the plugin writes; one root has one install record
 *   per UUID, so the folder is that installation's;
 * - a platform package's is its own short name, a constant in its source (the Plugin Studio's drafts use `plugin-studio`).
 * The two never meet: a plugin's name always has the UUID form, and no platform package's name takes it. A plugin cannot steer its owner into
 * a platform package's folder, and a platform package's constant is reviewed with its code. A platform package opens its
 * folder through `ensurePlatformOwnerFilesBase`, which checks the name by its form, not by a list: one in the UUID form is refused.
 */
/** The folder under a root that holds every owner's folder. */
export const OWNER_FILES_DIRECTORY = "plugin-files";
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
export const isOwnerFilesSegment = (value: string) => SEGMENT.test(value) && !value.includes("..");

const forbidden = (message: string) => new ActionError("actions.forbidden", message, { kind: "forbidden" });

/** `<root>/plugin-files/<owner>`: the one place the path is made. */
export function ownerFilesBase(root: string, owner: string): string {
  if (typeof owner !== "string" || !isOwnerFilesSegment(owner)) {
    throw new ActionError("actions.input_invalid", "主人文件的目录名必须是单个普通目录名", { kind: "invalid" });
  }
  return join(root, OWNER_FILES_DIRECTORY, owner);
}

/** The real location of a path through its deepest existing ancestor: a link inside the root pointing elsewhere resolves outside it. */
function resolveExisting(candidate: string): string {
  const absolute = resolve(candidate);
  const rest: string[] = [];
  let at = absolute;
  for (;;) {
    try {
      return join(realpathSync(at), ...rest.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(at);
      if (parent === at) return absolute;
      rest.push(basename(at));
      at = parent;
    }
  }
}

/** Refuses any link escape before an owner's folder is made, opened, staged or removed (C-03, S-partition-isolation, S-64). */
function assertOwnPath(root: string, base: string): void {
  const resolvedParent = resolveExisting(dirname(base));
  const resolvedBase = resolveExisting(base);
  if (
    resolvedParent !== join(root, OWNER_FILES_DIRECTORY)
    || !(resolvedParent + sep).startsWith(root + sep)
    || resolvedBase !== base
    || !(resolvedBase + sep).startsWith(root + sep)
    || lstatSync(base, { throwIfNoEntry: false })?.isSymbolicLink()
  ) {
    throw forbidden("只能读写它所在分区的库和文件");
  }
}

/** The owner's folder, checked to be where the rule puts it; it may not exist yet. */
export function checkedOwnerFilesBase(root: string, owner: string): string {
  const base = ownerFilesBase(root, owner);
  assertOwnPath(root, base);
  return base;
}

/** The owner's folder, made if missing (owner-only), and checked again after it is made. */
export function ensureOwnerFilesBase(root: string, owner: string): string {
  const base = checkedOwnerFilesBase(root, owner);
  mkdirSync(base, { recursive: true, mode: 0o700 });
  assertOwnPath(root, base);
  return base;
}

/**
 * The owner's folder for a writer that makes it on its first write: the root's `plugin-files/` is made if missing (owner-only) and the
 * owner's path checked, but the owner's own folder is left alone, so reading or starting leaves nothing on disk.
 */
export function preparedOwnerFilesBase(root: string, owner: string): string {
  const base = checkedOwnerFilesBase(root, owner);
  mkdirSync(dirname(base), { recursive: true, mode: 0o700 });
  assertOwnPath(root, base);
  return base;
}

/** A platform package's folder, made if missing. Its name is its own constant; one in a plugin's UUID form is refused before anything is made. */
export function ensurePlatformOwnerFilesBase(root: string, owner: string): string {
  if (isPluginUuid(owner)) {
    throw new ActionError("actions.input_invalid", "平台包的主人目录名不能用插件 UUID 的形式", { kind: "invalid" });
  }
  return ensureOwnerFilesBase(root, owner);
}

/**
 * Removes the owner's folder and nothing else. A folder whose parent resolves outside the root is refused; a link is unlinked, never what
 * it points at.
 */
export function removeOwnerFiles(root: string, owner: string): void {
  const base = ownerFilesBase(root, owner);
  if (!lstatSync(base, { throwIfNoEntry: false })) return;
  const parent = realpathSync(dirname(base));
  if (parent !== join(root, OWNER_FILES_DIRECTORY) || !(parent + sep).startsWith(root + sep)) {
    throw forbidden("存它文件的文件夹指向这个空间之外，为稳妥没有动；处理好后可以重试");
  }
  rmSync(base, { recursive: true, force: true });
}

/** Holds the owner's current folder out of reach until a replacement finishes: `restore()` puts it back, `close()` lets it go. */
export function stageOwnerFiles(root: string, owner: string): { restore(): void; close(): void } {
  const base = checkedOwnerFilesBase(root, owner);
  let backup: string | undefined;
  if (lstatSync(base, { throwIfNoEntry: false })) {
    backup = mkdtempSync(join(dirname(base), ".discard-"));
    try { renameSync(base, join(backup, "files")); }
    catch (error) {
      rmSync(backup, { recursive: true, force: true });
      throw error;
    }
  }
  return {
    restore() {
      assertOwnPath(root, base);
      removeOwnerFiles(root, owner);
      if (backup) {
        assertOwnPath(root, backup);
        renameSync(join(backup, "files"), base);
        rmSync(backup, { recursive: true, force: true });
      }
    },
    close() {
      if (!backup) return;
      assertOwnPath(root, backup);
      rmSync(backup, { recursive: true, force: true });
    },
  };
}
