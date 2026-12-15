import { realpathSync } from "node:fs";
import path from "node:path";
import type { DirectoryAccess } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PermissionCaller, UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { createPermissionService, PERMISSIONS_HOME_TABLES } from "@molis-ai/molis-work-service-permissions";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { invalidateExecutorOffers } from "./assistant/assistant-executor.js";

/**
 * Resolve symlinks and on-disk casing for `target` via its deepest existing ancestor without requiring `target` itself
 * to exist, so symlinked aliases (e.g. `/var` vs `/private/var` on macOS) and trailing slashes canonicalize identically.
 */
export function canonicalizePathWithExistingAncestor(target: string): string {
  const realPathOf = realpathSync.native ?? realpathSync;
  const resolved = path.resolve(target);
  let current = resolved;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realPathOf(current);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      const parent = path.dirname(current);
      if ((code !== "ENOENT" && code !== "ENOTDIR") || parent === current) return resolved;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

const canonicalHomeKey = canonicalizePathWithExistingAncestor;

/**
 * Where a Home's project folders keep their 「只读 / 可读写」 switch (batch 113 D-10): the Home's unified permission service, as
 * `dir:write:<workspace_id>` on the project's partition. The Host binds its service when it binds the Home's permissions; a catalog opened
 * on a Home whose Host has not bound one yet reads and writes the same rows through a service opened for that one call, so a stored switch
 * is always what a folder's access is read from, bound or not.
 */
const services = new Map<string, UnifiedPermissionService>();

/** Binds the Home's permission service for its catalogs; the returned function unbinds it (only if it is still the one bound). */
export function bindHomeDirectoryAccess(home: string, service: UnifiedPermissionService): () => void {
  const key = canonicalHomeKey(home);
  services.set(key, service);
  return () => { if (services.get(key) === service) services.delete(key); };
}

/**
 * The Home's bound service, or one opened on its permission rows for this call alone: it answers only stored switches (no subject is enabled
 * through it and no check is made by it), and is dropped after, so it never holds an index another writer changed since.
 */
function serviceOf(home: string): UnifiedPermissionService {
  const key = canonicalHomeKey(home);
  return services.get(key) ?? createPermissionService({
    database: work => withHomeDatabase(key, PERMISSIONS_HOME_TABLES, library => work(library.writer)),
    host: { enabled: () => false, pathFloor: () => undefined, holdsPermission: () => false },
  });
}

/** The person's stored switch for a folder in a project, or undefined when none is stored. */
export function storedDirectoryAccess(home: string): (projectId: string, workspaceId: string) => DirectoryAccess | undefined {
  return (projectId, workspaceId) => {
    const mode = serviceOf(home).directoryAccess(projectId, workspaceId);
    return mode === "read-write" ? "read_write" : mode === "read-only" ? "read" : undefined;
  };
}

/** Stores the person's switch for a folder after its change committed in the catalog; the permission service is the only place it is kept. */
export async function writeDirectoryAccess(home: string, caller: PermissionCaller, projectId: string, workspaceId: string, access: DirectoryAccess): Promise<void> {
  await serviceOf(home).setDirectoryAccess(caller, projectId, workspaceId, access === "read_write" ? "read-write" : "read-only");
  invalidateExecutorOffers(home, projectId);
}
