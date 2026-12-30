import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import type { PermissionCheckRequest } from "@molis-ai/molis-work-contracts/platform/permissions";
import { homeBinding } from "@molis-ai/molis-work-host-base";
import { readStorageSpace } from "@molis-ai/molis-work-storage";

interface TeamCatalogAuthority {
  assertCurrent(): void;
  readStatus(): Promise<TeamSpaceStatus>;
  currentStatus?(): TeamSpaceStatus | null;
  created?(projectId: string): void;
  uploadEpoch?(): string;
}
export const catalogAuthorities = homeBinding<TeamCatalogAuthority>("team-catalog-access");

/** The synchronous permission service uses the selected surface's current snapshot.
 * Server-side effects still check the live membership and project revision. */
export function projectAccessFor(home?: string) {
  if (!home) return undefined;
  const space = readStorageSpace(home);
  if (space?.kind !== "team") return undefined;
  return (request: PermissionCheckRequest) => {
    const binding = catalogAuthorities.get(home);
    try {
      binding?.assertCurrent();
      const status = binding?.currentStatus?.();
      if (!status || status.teamId !== space.teamId) return false;
      if (request.effect !== "read" && status.readOnly) return false;
      const target = request.scope.kind === "partition" ? request.scope.partitionId : undefined;
      const ids = [target, request.assetPartition].filter((id): id is string => !!id && id !== PERSONAL_SPACE_PROJECT_ID);
      if (!ids.length) return true;
      return ids.every(id => {
        const project = status.projectAccess.find(p => p.projectId === id && !p.deleted);
        return !!project && (request.effect === "read" || project.role !== "viewer");
      });
    } catch { return false; }
  };
}

/** Filter before building navigation, counts or settings. During deferred cleanup,
 * an old partition on disk no longer establishes visibility. */
export function visibleProjects<T extends {project_id: string}>(home: string, rows: T[]): T[] {
  const space = readStorageSpace(home);
  if (space?.kind !== "team") return rows;
  const binding = catalogAuthorities.get(home);
  binding?.assertCurrent();
  const status = binding?.currentStatus?.();
  const ids = new Set(status?.teamId === space.teamId ? status.projectAccess.filter(g => !g.deleted).map(g => g.projectId) : []);
  return rows.filter(row => row.project_id === PERSONAL_SPACE_PROJECT_ID || ids.has(row.project_id));
}
