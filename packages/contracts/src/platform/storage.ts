import type { TenantRole } from "./shared-helpers.js";

/** A team has a separate local replica for each signed-in user. */
export interface StorageSpace {
  spaceId: string;
  kind: "local" | "personal" | "team";
  ownerUserId: string | null;
  teamId: string | null;
  issuer: string | null;
  applicationId: string | null;
}

/** Trusted cloud transport selector. Personal requests omit the header. */
export const TEAM_ID_HEADER = "x-molis-team-id";
export const TEAM_POLICY_DENIED = "TEAM_POLICY_DENIED";
export type TeamRevocationCode = "TEAM_MEMBERSHIP_REVOKED" | "TEAM_SEAT_REVOKED";

/** Effective tenant grants for project catalog writes. Entitlement is reported separately. */
export interface TeamCatalogAbilities {
  readonly createProject: boolean;
  readonly deleteProject: boolean;
  readonly restoreProject: boolean;
  readonly purgeProject: boolean;
  readonly manageProjectPlugins: boolean;
  readonly invokeAI: boolean;
  readonly manageAI: boolean;
}

export type ProjectRole = "viewer" | "editor" | "manager";
export interface TeamProjectAccess {
  readonly epoch: number;
  readonly projectId: string;
  readonly role: ProjectRole;
  readonly explicitRole: ProjectRole | null;
  readonly responsible: 0 | 1;
  readonly deleted: 0 | 1;
  readonly revision: number;
}

export interface TeamSpaceStatus {
  readonly projectEpoch: string;
  readonly workbenchEpoch: number;
  readonly membershipId: string;
  readonly projectTemplate: { revision: number; plugins: readonly string[] };
  readonly projectAccess: readonly TeamProjectAccess[];
  readonly teamId: string;
  readonly role: TenantRole;
  readonly active: boolean;
  readonly seatAssigned: boolean;
  readonly syncEnabled: boolean;
  readonly readOnly: boolean;
  readonly abilities: TeamCatalogAbilities;
  readonly limitBytes: number;
  readonly usedBytes: number;
  readonly planCode: string | null;
  readonly creditBalance: number | null;
  readonly authConsoleUrl?: string;
  readonly billingConsoleUrl?: string;
}

/** An asset keeps its owner's identity even while offline or not yet uploaded. */
export interface SpaceAssetRef {
  spaceId: string;
  owner: string;
  assetId: string;
  projectId?: string;
}
