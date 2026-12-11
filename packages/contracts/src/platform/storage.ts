/** Generated as the F2 contract-only workspace boundary. */
import type { TenantRole } from "../services/account-dto.js";
import type { ContractDescriptor } from "./package.js";

/** Ownership is independent of transport/sync state. A team has a separate local replica for each signed-in user. */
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

/** Effective tenant policy grants for project catalog writes; entitlement is reported separately. */
export interface TeamCatalogAbilities {
  readonly deleteProject: boolean;
  readonly restoreProject: boolean;
  readonly purgeProject: boolean;
  readonly manageProjectPlugins: boolean;
}

/** Current observation from the Auth tenant and Billing TENANT owner. */
export interface TeamSpaceStatus {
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

export const platformStorageContract = {
  contractId: "io.molis.work.platform.storage.v1",
  kind: "platform",
  schemaVersion: 1,
  maturity: "contract-only",
  ssot: "docs/platform/STORAGE-AND-EXCHANGE.md",
} as const satisfies ContractDescriptor;

/** Existing local journal wire fields; the producing Module retains fact ownership. */
export interface StoredModuleEvent {
  seq: number;
  type: string;
  object_type: string;
  object_id: string;
  payload: Record<string, unknown>;
  at: string;
}
