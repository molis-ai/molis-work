import fs from "node:fs";
import path from "node:path";
import { personalStorageSpace, readStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { TEAM_ID_HEADER, type StorageSpace, type TeamRevocationCode, type TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import type { TenantView } from "@molis-ai/molis-work-contracts/services/account";
import { cloudServiceEndpoint } from "./cloud-service-endpoint.js";
import type { PersonalAccountLease } from "./personal-auth.js";
import type { WebAccountSession } from "./personal-web-sessions.js";
import { ACCOUNT_SPACES_DIRECTORY, TEAM_REPLICAS_DIRECTORY } from "./product-home.js";
import { requestTeamJson } from "./team-cloud-request.js";

export function accountSpace(lease: PersonalAccountLease, teamId?: string): StorageSpace {
  return teamId === undefined
    ? personalStorageSpace(lease.authOrigin, lease.applicationId, lease.userId)
    : teamStorageSpace(lease.authOrigin, lease.applicationId, teamId);
}

export function accountReplicaHome(home: string, lease: PersonalAccountLease, space: StorageSpace): string {
  const memberId = accountSpace(lease).spaceId;
  return space.kind === "team"
    ? path.join(home, TEAM_REPLICAS_DIRECTORY, memberId, space.spaceId)
    : path.join(home, ACCOUNT_SPACES_DIRECTORY, memberId);
}

/** Inspect one retained replica without allowing an untrusted entry to select a different Home. */
export function nextCachedTeam(home: string, lease: PersonalAccountLease, after: string, exclude?: string) {
  const replicas = path.join(fs.realpathSync(home), TEAM_REPLICAS_DIRECTORY, accountSpace(lease).spaceId);
  if (!fs.lstatSync(replicas, { throwIfNoEntry: false })) return;
  if (fs.realpathSync(replicas) !== replicas) throw new Error("SPACE_DIRECTORY_UNSAFE");
  const ids = fs.readdirSync(replicas, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^space_[a-f0-9]{64}$/u.test(entry.name) && entry.name !== exclude)
    .map(entry => entry.name).sort();
  const id = ids.find(candidate => candidate > after) ?? ids[0];
  if (!id) return;
  const directory = path.join(replicas, id);
  try {
    if (fs.realpathSync(directory) !== directory) return { id };
    const space = readStorageSpace(directory);
    return { id, space: space?.kind === "team" && space.spaceId === id && space.issuer === lease.authOrigin
      && space.applicationId === lease.applicationId ? space : undefined };
  } catch { return { id }; } // A bad entry must not starve later replicas.
}

/** Check each parent before creating a child; only the installation owns the replica path. */
export function prepareAccountReplicaHome(home: string, directory: string): void {
  const [group, ...ids] = path.relative(home, directory).split(path.sep);
  if ((group !== ACCOUNT_SPACES_DIRECTORY || ids.length !== 1) && (group !== TEAM_REPLICAS_DIRECTORY || ids.length !== 2)
    || ids.some(id => !/^space_[a-f0-9]{64}$/u.test(id))) throw new Error("SPACE_DIRECTORY_UNSAFE");
  let current = fs.realpathSync(home);
  for (const name of [group, ...ids]) {
    current = path.join(current, name!);
    try { fs.mkdirSync(current, { mode: 0o700 }); }
    catch (error) { if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error; }
    if (!fs.lstatSync(current).isDirectory() || fs.realpathSync(current) !== current) throw new Error("SPACE_DIRECTORY_UNSAFE");
  }
}

export async function listTeamSpaces(session: WebAccountSession): Promise<Array<{
  space: StorageSpace; name: string; role: TenantView["myRole"];
}>> {
  const lease = session.auth.accountLease(), teams = [];
  let cursor: string | null = null;
  const seen = new Set<string>();
  do {
    const { data } = await session.auth.sessions.invoke("listMyTenants", { query: { limit: 100, ...(cursor ? { cursor } : {}) } }, lease);
    lease.assertCurrent();
    // AccountSessionManager already validated the page against the Auth contract.
    const page = data as { items: TenantView[]; nextCursor: string | null };
    for (const tenant of page.items) {
      if (tenant.status === "ACTIVE") teams.push({ space: accountSpace(lease, tenant.tenantId), name: tenant.name, role: tenant.myRole });
    }
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error("INVALID_TENANT_CURSOR");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return teams;
}

export class TeamAccessRevoked extends Error {
  constructor(readonly code: TeamRevocationCode) { super(code); }
}

export class TeamSeatUnconfirmed extends Error {
  constructor() { super("TEAM_SEAT_UNCONFIRMED"); }
}

export async function readTeamStatus(lease: PersonalAccountLease, teamId: string, callerSignal?: AbortSignal): Promise<TeamSpaceStatus> {
  const origin = cloudServiceEndpoint()?.endpoint;
  if (!origin) throw new Error("SYNC_UNAVAILABLE");
  // R8: read-only status probe bound so space switching fails cleanly when the cloud service hangs offline.
  const signal = AbortSignal.any([lease.signal, ...(callerSignal ? [callerSignal] : []), AbortSignal.timeout(15_000)]);
  const response = await requestTeamJson(lease, signal, token => fetch(new URL("/v1/team/status", origin), {
    signal, redirect: "error", headers: { Authorization: "Bearer " + token, [TEAM_ID_HEADER]: teamId },
  }));
  const data = response.data as (Record<string, unknown> & TeamSpaceStatus & { error?: string }) | undefined;
  if (response.status === 403 && (data?.error === "TEAM_MEMBERSHIP_REVOKED" || data?.error === "TEAM_SEAT_REVOKED"))
    throw new TeamAccessRevoked(data.error);
  if (response.status === 503 && data?.error === "TEAM_SEAT_UNCONFIRMED") throw new TeamSeatUnconfirmed();
  if (!response.ok || !data || data.teamId !== teamId || data.seatAssigned !== true || !["OWNER", "ADMIN", "MEMBER"].includes(data.role)
    || typeof data.readOnly !== "boolean" || typeof data.active !== "boolean" || typeof data.syncEnabled !== "boolean"
    || !data.abilities || typeof data.abilities.createProject !== "boolean" || typeof data.abilities.deleteProject !== "boolean" || typeof data.abilities.restoreProject !== "boolean"
    || typeof data.abilities.purgeProject !== "boolean" || typeof data.abilities.manageProjectPlugins !== "boolean"
    || !Number.isSafeInteger(data.usedBytes) || !Number.isSafeInteger(data.limitBytes) || data.usedBytes < 0 || data.limitBytes < 0) throw new Error("SYNC_TEAM_UNAVAILABLE");
  return data;
}
