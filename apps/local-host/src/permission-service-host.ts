import { resolve } from "node:path";
import { onHeldHomeSqliteReleased, withHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { createPermissionService, PERMISSIONS_BASELINE, PERMISSIONS_STORE, type PermissionFloors, type PermissionService } from "@molis-ai/molis-work-service-project-approvals";

/**
 * The C-02..C-07 floors the service checks first. Their one implementation is being placed (batch 113, T line's table); until it is wired
 * here no floor is added at this layer, and every existing refusal stays where it is today.
 */
const floors: PermissionFloors = { anyone: () => undefined, credentialPath: () => false };

const services = new Map<string, PermissionService>();

/**
 * The Home's one permission service: one per Home directory in this process, over the Home's held connection to `permissions/`.
 * Nothing calls it yet; the action chain and the modules move onto it in the next steps of batch 113-3.
 */
export function permissionServiceFor(home: string): PermissionService {
  const key = resolve(home);
  let service = services.get(key);
  if (!service) {
    service = createPermissionService({
      database: work => withHeldHomeSqlite(home, PERMISSIONS_STORE, PERMISSIONS_BASELINE, db => work(db), {}),
      // A Home restore releases the Home's connections before it replaces files: read the grants again on next use.
      invalidations: stale => onHeldHomeSqliteReleased(covers => { if (covers(home)) stale(); }),
      floors,
    });
    services.set(key, service);
  }
  return service;
}
