import {
  createPermissionService,
  memoryPermissionDatabase,
  PERMISSIONS_HOME_TABLES,
  type LocalPermissionService,
  type PermissionHost,
} from "@molis-ai/molis-work-service-permissions";
import type { SessionPermissionsPort } from "@molis-ai/molis-work-service-sessions";

const DEFAULT_TEST_PERMISSION_HOST: PermissionHost = {
  enabled: () => true,
  holdsPermission: () => true,
  pathFloor: () => undefined,
};

/**
 * Real in-memory `UnifiedPermissionService` backed by `memoryPermissionDatabase()` for tests
 * that instantiate `AgentReviewQueue`, `AgentHost`, or `createPrologueNodeAdapter` without a Home. `cautious` names the projects whose
 * person chose to be asked about every command.
 */
export function testPermissionService(options: { host?: PermissionHost; now?: () => Date; cautious?: readonly string[] } = {}): LocalPermissionService {
  const { database } = memoryPermissionDatabase();
  const service = createPermissionService({
    database,
    host: options.host ?? DEFAULT_TEST_PERMISSION_HOST,
    ...(options.now ? { now: options.now } : {}),
  });
  // The person's own choice, stored before this returns: a project is an efficient workspace until they make it.
  for (const project of options.cautious ?? []) {
    void service.setProjectTrustTier({ principal: { kind: "human", entry: "workbench" }, project_id: project }, project, "cautious");
  }
  return service;
}

/** Reopen the same real grants on both sides of a Host restart. */
export function persistedTestPermissions(db: import("node:sqlite").DatabaseSync): LocalPermissionService {
  db.exec(PERMISSIONS_HOME_TABLES.schema);
  return createPermissionService({ database: work => work(db), host: DEFAULT_TEST_PERMISSION_HOST });
}

/**
 * Attaches a real in-memory `UnifiedPermissionService` (`{ permissions: { service } }`) to a bare `LocalHost`
 * test double that invokes `assistantRoundActions` without a full `MolisWorkLocalHost`.
 */
export function withTestPermissions<T extends object>(
  host: T,
  options: { host?: PermissionHost; now?: () => Date } = {},
): T & { readonly permissions: { readonly service: LocalPermissionService } } {
  return Object.assign(host, { permissions: { service: testPermissionService(options) } });
}

/**
 * Real in-memory `UnifiedPermissionService` adapted to `SessionPermissionsPort` for external sessions tests.
 * Uses the real `createPermissionService` + `memoryPermissionDatabase()` with zero fallback implementation.
 */
export function testSessionsPermissions(options: { host?: PermissionHost; now?: () => Date } = {}): {
  readonly service: LocalPermissionService;
  readonly permissions: SessionPermissionsPort;
  close(): void;
} {
  const { database, close } = memoryPermissionDatabase();
  const service = createPermissionService({
    database,
    host: options.host ?? DEFAULT_TEST_PERMISSION_HOST,
    ...(options.now ? { now: options.now } : {}),
  });
  const permissions: SessionPermissionsPort = {
    listGrantsSync: query => service.listGrantsSync(query),
    applySync: (caller, ops) => service.applySync(caller, ops),
    onRevoked: listener => service.onRevoked(listener),
  };
  return { service, permissions, close };
}
