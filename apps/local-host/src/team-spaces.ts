import fs, { lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync } from "node:fs";
import path, { basename, dirname, join, resolve } from "node:path";
import { ActionError, errorCode, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isolateDesk } from "./team-workbench-files.js";
import { TEAM_ID_HEADER, TEAM_POLICY_DENIED, type StorageSpace, type TeamCatalogAbilities, type TeamRevocationCode, type TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import type { TenantView } from "@molis-ai/molis-work-contracts/services/account";
import { partitionRootsOnDisk, pendingTeamGuidanceRevisions, pendingTeamProjectTitleRevisions, PERSONAL_SPACE_DIRECTORY, PROJECTS_DIRECTORY } from "@molis-ai/molis-work-module-projects";
import { openShelfService, SHELF_DOCUMENT_PATH } from "@molis-ai/molis-work-module-shelf";
import { SHELF_OWNER_FILES, SHELF_PLUGIN_ID, shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { createPluginOwnerFilesClient } from "@molis-ai/molis-work-plugin-runtime";
import {
  acquireStorageOwner, homeSqlitePath, personalStorageSpace, PROJECT_DATABASE_FILENAME,
  readDatabaseSpace, readSqliteStore, readStorageSpace, retainStorageOwner, syncPath, teamStorageSpace,
  type PartitionLibrary, type StorageOwner,
} from "@molis-ai/molis-work-storage";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { ASSISTANT_STORE_NAME, recoverAssistantDrafts } from "@molis-ai/molis-work-service-assistant";
import { cloudServiceEndpoint, revokeCachedTeamIm, withExistingImCache } from "./cloud-im-client.js";
import { insertedText } from "@molis-ai/molis-work-host-base";
import { catalogAuthorities } from "./team-project-scope.js";
import type { PersonalAccountLease, WebAccountSession } from "./personal-auth.js";
import { personalDocumentOptions } from "./personal-space.js";
import { openPluginOwnerFiles } from "./plugin-owner-files.js";
import { ACCOUNT_SPACES_DIRECTORY, TEAM_REPLICAS_DIRECTORY } from "./product-home.js";
import { heldDraftTexts, pendingPublications, recoverPageDrafts, type TeamDraft } from "./team-page-drafts.js";

export type { TeamDraft };

export async function requestTeamJson(
  lease: PersonalAccountLease,
  signal: AbortSignal,
  send: (token: string) => Promise<Response>,
  assertScope?: () => void,
) {
  const check = () => {
    lease.assertCurrent();
    assertScope?.();
    signal.throwIfAborted();
  };
  const initial = await request();
  let response = initial.response;
  if (response.status === 401) {
    await response.body?.cancel();
    response = (await request(initial.token)).response;
  }
  const value: unknown = await response.json().catch(() => undefined);
  check();
  const data = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
  return { status: response.status, ok: response.ok, data };

  async function request(rejected?: string) {
    check();
    const token = await lease.accessToken(rejected);
    check();
    return { token, response: await send(token) };
  }
}

export interface TeamApprovalBallot {
  readonly projectId: string;
  readonly reviewId: string;
  readonly version: string;
  readonly choice: string;
}

/** Called only by the protected Workbench review door after resolving the original owner and option. */
export async function castTeamApproval(lease: PersonalAccountLease, teamId: string, ballot: TeamApprovalBallot,
  assertCurrent: () => void, signal?: AbortSignal): Promise<number> {
  const origin = cloudServiceEndpoint()?.endpoint;
  if (!origin) throw new ActionError("actions.unavailable", "Team approval service unavailable", { text_key: "common.error.unavailable" });
  // Signal-driven only (D8): no wall-clock kill on explicit human approval votes.
  const lifetime = signal ? AbortSignal.any([lease.signal, signal]) : lease.signal;
  const body = JSON.stringify(ballot);
  const response = await requestTeamJson(lease, lifetime, token => fetch(new URL("/v1/team/approvals/vote", origin), {
    method: "POST", redirect: "error", signal: lifetime,
    headers: { Authorization: "Bearer " + token, [TEAM_ID_HEADER]: teamId, "Content-Type": "application/json" },
    body,
  }), assertCurrent);
  const receipt = response.data;
  if (response.status === 409) throw new ActionError("actions.conflict", "Team or vote options changed", { text_key: "workbench.team-approval.error.changed" });
  if (response.status === 403 || response.status === 401) throw new ActionError("actions.forbidden", "Member lacks vote permission", { text_key: "workbench.team-approval.error.forbidden" });
  if (!response.ok || receipt?.userId !== lease.userId || typeof receipt.votes !== "number" || !Number.isSafeInteger(receipt.votes) || receipt.votes < 1)
    throw new ActionError("actions.unavailable", "Missing personal team approval receipt", { text_key: "workbench.team-approval.error.receipt-missing" });
  return receipt.votes;
}

/** Only the resident Home's selected account can bind a team replica to live Auth policy. */
export const bindTeamCatalogAuthority = (home: string, authority: Parameters<typeof catalogAuthorities.bind>[1]): (() => void) => catalogAuthorities.bind(home, authority);

export function teamReadOnlyError(): ActionError {
  return new ActionError("host.team_sync_read_only", "Team space is read-only", { kind: "conflict", text_key: "common.error.sync-read-only" });
}

export function teamPolicyDenied(): ActionError {
  return new ActionError(TEAM_POLICY_DENIED, "Team policy denied this operation", {
    text_key: "common.error.team-policy-denied",
  });
}

type TeamCatalogAbility = keyof TeamCatalogAbilities;
type ProjectPluginAbilityOptions = { projectId: string } | { newProject: true };
type CatalogAbilityOptions = { plugins?: boolean; projectId?: string; newProject?: boolean };

/**
 * Default policy for toggling local plugins in a team member's reserved `"personal"` workbench
 * (User Decision 1). Long-term governed by an admin-configurable team policy; until then, any
 * active, non-readOnly team member may toggle local plugins on `"personal"` without a project
 * grant or `work.plugin.manage`.
 */
function allowsPersonalWorkbenchPlugins(status: TeamSpaceStatus, teamId: string): boolean {
  return status.teamId === teamId && status.active && !status.readOnly;
}

function allowsTeamAbility(status: TeamSpaceStatus | null | undefined, teamId: string | null, ability: TeamCatalogAbility, options?: CatalogAbilityOptions): boolean {
  if (!status || !teamId || status.teamId !== teamId) return false;
  if (ability === "manageProjectPlugins") {
    if (options?.projectId === PERSONAL_SPACE_PROJECT_ID) {
      return allowsPersonalWorkbenchPlugins(status, teamId);
    }
    if (!options?.projectId && !options?.newProject) return false;
    if (options?.newProject && !status.abilities.createProject) return false;
  }
  return status.abilities[ability]
    && (!options?.projectId || status.projectAccess.some(p => p.projectId === options.projectId && p.role === "manager" && (ability !== "manageProjectPlugins" || !p.deleted)))
    && (ability === "purgeProject" || !status.readOnly)
    && (!options?.plugins || status.abilities.manageProjectPlugins);
}

export interface CatalogAccess {
  readonly spaceKind: "local" | "personal" | "team";
  readonly status?: TeamSpaceStatus;
  allows(ability: "manageProjectPlugins", options: ProjectPluginAbilityOptions): boolean;
  allows(ability: Exclude<TeamCatalogAbility, "manageProjectPlugins">, options?: { plugins?: boolean; projectId?: string }): boolean;
  require(ability: "manageProjectPlugins", options: ProjectPluginAbilityOptions): void;
  require(ability: Exclude<TeamCatalogAbility, "manageProjectPlugins">, options?: { plugins?: boolean; projectId?: string }): void;
  requireWritable(projectId?: string): void;
}

/** Read policy through the exact signed-in Home lease. Bind each decision to that lease until commit. */
export async function readCatalogAccess(home: string): Promise<CatalogAccess> {
  const space = readStorageSpace(home);
  if (space?.kind !== "team") return { spaceKind: space?.kind ?? "local", allows: () => true, require: () => undefined, requireWritable: () => undefined };
  const { teamId } = space;
  const authority = catalogAuthorities.get(home);
  const current = () => {
    if (!authority || catalogAuthorities.get(home) !== authority) throw teamPolicyDenied();
    authority.assertCurrent();
    return authority;
  };
  let status: TeamSpaceStatus | undefined;
  let observedStatus: TeamSpaceStatus | null | undefined;
  try {
    const active = current();
    observedStatus = active.currentStatus?.();
    status = await active.readStatus();
    current();
  } catch {
    status = undefined;
  }

  const allows = (ability: TeamCatalogAbility, options?: CatalogAbilityOptions): boolean =>
    allowsTeamAbility(status, teamId, ability, options);

  function requireAbility(ability: TeamCatalogAbility, options?: CatalogAbilityOptions): void {
    if (!allows(ability, options)) throw teamPolicyDenied();
    try {
      const active = current();
      if (active.currentStatus) {
        const live = active.currentStatus();
        if (live !== observedStatus && !allowsTeamAbility(live, teamId, ability, options)) {
          throw teamPolicyDenied();
        }
      }
    } catch { throw teamPolicyDenied(); }
  }

  return {
    spaceKind: space.kind,
    ...(status && { status }),
    allows,
    require: requireAbility,
    requireWritable(projectId) {
      if (!status || status.teamId !== space.teamId) throw teamPolicyDenied();
      try { current(); } catch { throw teamPolicyDenied(); }
      if (status.readOnly) throw teamReadOnlyError();
      if (projectId && !status.projectAccess.some(p => p.projectId === projectId && !p.deleted && p.role === "manager")) throw teamPolicyDenied();
    },
  };
}

/** Keep the initiating lease and check fresh policy on every attempt to acquire the catalog transaction. */
export async function authorizeProjectCreation(home: string, beforeEffect: () => void = () => {}) {
  beforeEffect();
  if (readStorageSpace(home)?.kind !== "team") return { check: beforeEffect, plugins: () => [] as readonly string[] };
  const original = await readCatalogAccess(home);
  let current = original;
  const check = () => {
    beforeEffect();
    original.requireWritable();
    original.require("createProject");
    if (current !== original) {
      current.requireWritable();
      current.require("createProject");
    }
  };
  check();
  return {
    check,
    plugins: () => current.status!.projectTemplate.plugins,
    async beforeAcquire() {
      check();
      current = await readCatalogAccess(home);
      check();
    },
  };
}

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

/** Whose unsent words a page of this space keeps (`WebSessions.nameDraftOwner`): the member's, since a team's space has one id for all of them. */
export const accountDraftOwner = (lease: PersonalAccountLease, space: StorageSpace): string => JSON.stringify([accountSpace(lease).spaceId, space.spaceId]);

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
    return {
      id, space: space?.kind === "team" && space.spaceId === id && space.issuer === lease.authOrigin
        && space.applicationId === lease.applicationId ? space : undefined,
    };
  } catch { return { id }; } // A bad entry must not starve later replicas.
}

/** Check each parent before creating a child; only the installation owns the replica path. */
export function prepareAccountReplicaHome(home: string, directory: string): void {
  const [group, ...ids] = path.relative(home, directory).split(path.sep);
  if (((group !== ACCOUNT_SPACES_DIRECTORY || ids.length !== 1) && (group !== TEAM_REPLICAS_DIRECTORY || ids.length !== 2))
    || ids.some(id => !/^space_[a-f0-9]{64}$/u.test(id))) throw new Error("SPACE_DIRECTORY_UNSAFE");
  let current = fs.realpathSync(home);
  for (const name of [group, ...ids]) {
    current = path.join(current, name!);
    try { fs.mkdirSync(current, { mode: 0o700 }); }
    catch (error) { if (errorCode(error) !== "EEXIST") throw error; }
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
    || typeof data.projectEpoch !== "string" || !/^[a-f0-9]{64}$/.test(data.projectEpoch)
    || !data.projectTemplate || !Number.isSafeInteger(data.projectTemplate.revision) || !Array.isArray(data.projectTemplate.plugins)
    || !data.projectTemplate.plugins.every(id => typeof id === "string")
    || !Number.isSafeInteger(data.workbenchEpoch) || data.workbenchEpoch < 0
    || typeof data.membershipId !== "string" || !data.membershipId || !Array.isArray(data.projectAccess)
    || !data.projectAccess.every(p => p && typeof p.projectId === "string" && p.projectId && ["manager", "editor", "viewer"].includes(p.role)
      && Number.isSafeInteger(p.epoch) && p.epoch >= 0 && (p.deleted === 0 || p.deleted === 1) && Number.isSafeInteger(p.revision) && p.revision > 0)
    || !data.abilities || typeof data.abilities.invokeAI !== "boolean" || typeof data.abilities.manageAI !== "boolean" || typeof data.abilities.createProject !== "boolean" || typeof data.abilities.deleteProject !== "boolean" || typeof data.abilities.restoreProject !== "boolean"
    || typeof data.abilities.purgeProject !== "boolean" || typeof data.abilities.manageProjectPlugins !== "boolean"
    || !Number.isSafeInteger(data.usedBytes) || !Number.isSafeInteger(data.limitBytes) || data.usedBytes < 0 || data.limitBytes < 0) throw new Error("SYNC_TEAM_UNAVAILABLE");
  return data;
}

type Reader = PartitionLibrary["reader"];

export function* pendingImDrafts(home: string, tenant: string, catalog: boolean): Generator<TeamDraft & { confirm: () => void }> {
  const rows = withExistingImCache(home, [], cache => cache.recoveryDrafts(tenant));
  for (const row of rows) {
    if (catalog && row.project !== row.remote) throw new Error("SPACE_OWNERSHIP_MISMATCH");
    yield {
      owner: "cloud-im", projectId: row.project, key: JSON.stringify([row.remote, row.room, row.client]), revision: 1,
      text: row.text, confirm: () => withExistingImCache(home, undefined, cache => cache.confirmRecovery(tenant, row.room, row.client)),
    };
  }
}

function catalogDrafts(db: Reader): TeamDraft[] {
  return pendingTeamProjectTitleRevisions(db).flatMap(row => {
    if (typeof row.previous !== "string" || typeof row.title !== "string" || typeof row.revision !== "number") throw new Error("TEAM_DRAFT_UNREADABLE");
    const text = insertedText(row.title, row.previous);
    return text ? [{ owner: "project-catalog", projectId: String(row.project_id), key: "title", revision: row.revision, text }] : [];
  });
}

function guidanceDrafts(db: Reader): TeamDraft[] {
  const rows = pendingTeamGuidanceRevisions(db);
  const result: TeamDraft[] = [];
  for (const row of rows) {
    if (typeof row.content !== "string" || typeof row.revision !== "number" || (row.revision > 1 && typeof row.previous !== "string")) throw new Error("TEAM_DRAFT_UNREADABLE");
    const source = { owner: "project-guidance", projectId: String(row.project_id), key: String(row.guidance_id), revision: row.revision };
    const text = insertedText(row.content, row.revision === 1 ? "" : String(row.previous));
    if (text) result.push({ ...source, text });
    if (typeof row.reason === "string" && row.reason) result.push({ ...source, key: source.key + ":reason", text: row.reason });
  }
  return result;
}

export function* pendingTeamDrafts(teamHome: string, spaceId: string): Generator<TeamDraft> {
  if (realpathSync(teamHome) !== teamHome) throw new Error("SPACE_DIRECTORY_UNSAFE");
  const team = readStorageSpace(teamHome);
  if (team?.kind !== "team" || team.spaceId !== spaceId) throw new Error("SPACE_OWNERSHIP_MISMATCH");

  function read(file: string, extract: (db: Reader) => TeamDraft[]) {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return [];
    if (!stat.isFile() || realpathSync(file) !== file) throw new Error("SPACE_DIRECTORY_UNSAFE");
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const side = lstatSync(file + suffix, { throwIfNoEntry: false });
      if (side && !side.isFile()) throw new Error("SPACE_DIRECTORY_UNSAFE");
    }
    return readSqliteStore(file, db => {
      const owner = readDatabaseSpace(db);
      if (owner?.kind !== "team" || owner.spaceId !== spaceId) throw new Error("SPACE_OWNERSHIP_MISMATCH");
      return extract(db);
    });
  }
  yield* read(homeSqlitePath(teamHome, ASSISTANT_STORE_NAME), db => [...recoverPageDrafts(db), ...recoverAssistantDrafts(db, heldDraftTexts)]);
  const projects = join(teamHome, PROJECTS_DIRECTORY);
  const projectDirectory = lstatSync(projects, { throwIfNoEntry: false });
  if (projectDirectory && !projectDirectory.isDirectory()) throw new Error("SPACE_DIRECTORY_UNSAFE");
  yield* read(join(projects, "catalog.db"), catalogDrafts);
  for (const root of partitionRootsOnDisk(teamHome)) {
    if (lstatSync(root).isSymbolicLink()) throw new Error("SPACE_DIRECTORY_UNSAFE");
    if (root === join(teamHome, PERSONAL_SPACE_DIRECTORY)) continue;
    yield* read(join(root, PROJECT_DATABASE_FILENAME), guidanceDrafts);
  }
}

interface AccountRecovery { personalOwner?: StorageOwner; personalHome: string; userId: string; assertCurrent(): void }
interface TeamRecovery extends AccountRecovery { teamHome: string }
const markerPrefix = ".revoked-";
const spaceIdPattern = /^space_[a-f0-9]{64}$/;
const statEntry = (file: string) => lstatSync(file, { throwIfNoEntry: false });

function accountPaths(input: AccountRecovery) {
  input.assertCurrent();
  const personalHome = realpathSync(input.personalHome), personal = readStorageSpace(personalHome);
  if (personal?.kind !== "personal" || personal.ownerUserId !== input.userId || !personal.issuer || !personal.applicationId ||
    personal.spaceId !== personalStorageSpace(personal.issuer, personal.applicationId, input.userId).spaceId ||
    basename(personalHome) !== personal.spaceId || basename(dirname(personalHome)) !== "spaces") throw new Error("SPACE_OWNERSHIP_MISMATCH");
  const teams = join(dirname(dirname(personalHome)), "teams", personal.spaceId);
  for (const target of [dirname(teams), teams]) {
    if (statEntry(target) && (!statEntry(target)!.isDirectory() || realpathSync(target) !== target)) throw new Error("SPACE_DIRECTORY_UNSAFE");
  }
  return { personalHome, personal, teams };
}

function recoveryPaths(input: TeamRecovery) {
  const account = accountPaths(input);
  const id = basename(input.teamHome), team = join(account.teams, id);
  if (!spaceIdPattern.test(id) || realpathSync(dirname(input.teamHome)) !== account.teams) throw new Error("SPACE_OWNERSHIP_MISMATCH");
  return { ...account, id, team, pending: join(account.teams, markerPrefix + id), purging: join(account.teams, ".purging-" + id) };
}

function teamDescriptor(ctx: ReturnType<typeof recoveryPaths>) {
  if (realpathSync(ctx.team) !== ctx.team) throw new Error("SPACE_DIRECTORY_UNSAFE");
  const team = readStorageSpace(ctx.team);
  if (team?.kind !== "team" || !team.teamId || team.spaceId !== ctx.id || team.issuer !== ctx.personal.issuer ||
    team.applicationId !== ctx.personal.applicationId) throw new Error("SPACE_OWNERSHIP_MISMATCH");
  return { ...team, teamId: team.teamId };
}

/** The durable fence precedes async retirement. Startup finishes fenced Homes before reopening a team. */
export function markTeamRevoked(input: TeamRecovery): void {
  const ctx = recoveryPaths(input);
  if (!statEntry(ctx.team)) return;
  const team = teamDescriptor(ctx);
  mkdirSync(ctx.pending, { recursive: true, mode: 0o700 });
  if (realpathSync(ctx.pending) !== ctx.pending) throw new Error("SPACE_DIRECTORY_UNSAFE");
  syncPath(ctx.teams);
  revokeCachedTeamIm(ctx.team, team.teamId);
  revokeCachedTeamIm(ctx.personalHome, team.teamId);
}

function personalShelf(home: string, authorize: () => void) {
  const declaration = SHELF_OWNER_FILES;
  const options = personalDocumentOptions(home, SHELF_PLUGIN_ID, SHELF_DOCUMENT_PATH, authorize, { declaration, read: authorize, write: authorize });
  if (!options) throw new Error("SPACE_OWNERSHIP_MISMATCH");
  const { client } = createPluginOwnerFilesClient(shelfManifest, declaration, openPluginOwnerFiles(options.root, declaration),
    { install_id: SHELF_PLUGIN_ID, installation_generation: options.spaceId, assertActive: authorize, requireGrant: authorize }, options.root);
  return openShelfService(options.root, client, {}, undefined, options);
}

/** Called only after the Host fenced requests, stopped sync, disconnected pages and released the team and personal Homes. */
async function recoverSelectedDrafts(input: TeamRecovery, ctx: ReturnType<typeof recoveryPaths>, team: ReturnType<typeof teamDescriptor>, projectId?: string) {
  let shelf: ReturnType<typeof personalShelf> | undefined;
  const drafts: Iterable<TeamDraft & { confirm?: () => void }>[] = [
    pendingImDrafts(ctx.team, team.teamId, true), ...(projectId ? [] : [pendingImDrafts(ctx.personalHome, team.teamId, false)]),
    pendingTeamDrafts(ctx.team, team.spaceId), ...(projectId ? [] : [pendingPublications(ctx.team, team.teamId, input.userId)]),
  ];
  for (const group of drafts) for (const { text, confirm, ...source } of group) {
    if (source.projectId === PERSONAL_SPACE_PROJECT_ID || (projectId && source.projectId !== projectId)) continue;
    input.assertCurrent();
    shelf ??= personalShelf(ctx.personalHome, input.assertCurrent);
    const saved = await shelf.recoverDraft({ source: { ...source, teamId: team.teamId, spaceId: team.spaceId, userId: input.userId }, text });
    input.assertCurrent();
    const file = resolve(shelf.root, saved.relative_path);
    if (!file.startsWith(shelf.root + "/") || realpathSync(file) !== file) throw new Error("SPACE_DIRECTORY_UNSAFE");
    syncPath(file);
    for (let dir = dirname(file); dir !== ctx.personalHome; dir = dirname(dir)) syncPath(dir);
    if (confirm) {
      syncPath(join(shelf.root, SHELF_DOCUMENT_PATH));
      syncPath(shelf.root);
      input.assertCurrent();
      confirm();
    }
  }
  if (shelf) { syncPath(join(shelf.root, SHELF_DOCUMENT_PATH)); syncPath(shelf.root); syncPath(ctx.personalHome); }
}

export async function recoverRevokedProject(input: TeamRecovery, projectId: string, readable = false) {
  const ctx = recoveryPaths(input);
  const team = teamDescriptor(ctx);
  const lock = agentRuntimeDirectory(ctx.personalHome);
  const owner = input.personalOwner ? retainStorageOwner(lock, input.personalOwner) : acquireStorageOwner(lock);
  try {
    withExistingImCache(ctx.team, undefined, cache => {
      const link = cache.link(projectId);
      if (link?.tenant === team.teamId && link.remote === projectId) {
        if (readable) cache.holdProjectWrites(link.room);
        else cache.revoke(link.room);
      }
    });
    await recoverSelectedDrafts(input, ctx, team, projectId);
  } finally { owner.release(); }
}

export async function evictTeamReplica(input: TeamRecovery): Promise<void> {
  const ctx = recoveryPaths(input);
  if (!statEntry(ctx.pending)) {
    if (!statEntry(ctx.team) && !statEntry(ctx.purging)) return;
    markTeamRevoked(input);
  }
  if (!statEntry(ctx.pending)?.isDirectory() || realpathSync(ctx.pending) !== ctx.pending) throw new Error("SPACE_DIRECTORY_UNSAFE");
  const lockPath = agentRuntimeDirectory(ctx.personalHome);
  const personalOwner = input.personalOwner ? retainStorageOwner(lockPath, input.personalOwner) : acquireStorageOwner(lockPath);
  try {
    if (statEntry(ctx.team)) {
      const team = teamDescriptor(ctx), teamOwner = acquireStorageOwner(agentRuntimeDirectory(ctx.team));
      try {
        if (statEntry(ctx.purging)) throw new Error("TEAM_RECOVERY_PATH_CONFLICT");
        revokeCachedTeamIm(ctx.team, team.teamId);
        revokeCachedTeamIm(ctx.personalHome, team.teamId);
        await recoverSelectedDrafts(input,ctx,team);
        input.assertCurrent();
        isolateDesk(ctx.team, ctx.id);
        renameSync(ctx.team, ctx.purging);
        syncPath(ctx.teams);
      } finally { teamOwner.release(); }
    }
    // A failure part-way through removing even the descriptor resumes here from the published purge directory.
    input.assertCurrent();
    if (statEntry(ctx.purging)) {
      if (!statEntry(ctx.purging)!.isDirectory() || realpathSync(ctx.purging) !== ctx.purging) throw new Error("SPACE_DIRECTORY_UNSAFE");
      rmSync(ctx.purging, { recursive: true });
      syncPath(ctx.teams);
    }
    rmdirSync(ctx.pending);
    syncPath(ctx.teams);
  } finally { personalOwner.release(); }
}

export async function resumeTeamEvictions(input: AccountRecovery): Promise<void> {
  const { teams } = accountPaths(input);
  if (!statEntry(teams)) return;
  const failures: unknown[] = [];
  for (const name of readdirSync(teams)) {
    if (!name.startsWith(markerPrefix)) continue;
    input.assertCurrent();
    try { await evictTeamReplica({ ...input, teamHome: join(teams, name.slice(markerPrefix.length)) }); }
    catch (error) { failures.push(error); }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "TEAM_RECOVERY_PENDING");
}
