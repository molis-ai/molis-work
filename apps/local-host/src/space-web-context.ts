import fs from "node:fs";
import { bindDeskMember, deskMember, deskIdentity } from "./team-workbench-files.js";
import type http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import type { SyncRegistration } from "@molis-ai/molis-work-module-sync-replication";
import { ensureStorageSpace, resetSecretStoreCache, runWithMolisWorkHome, type StorageOwner, type StorageSpace } from "@molis-ai/molis-work-storage";
import { ACTION_GATEWAY_PATH } from "./action-gateway.js";
import { actionGatewayOperation } from "./action-gateway-http.js";
import { cloudServiceEndpoint } from "./cloud-im-client.js";
import { acquireHomeOwner, closeHostResourceSteps, ensureHomeStorageOwner, type HomeInitializationFailure } from "./home-storage-lifetime.js";
import { preflightMemoryHome, prepareMemoryHome } from "./memory/memory-plugin-scene.js";
import type { PersonalAccountLease } from "./personal-auth.js";
import { createPersonalAccountHttp, type SpaceTarget } from "./personal-http.js";
import { createPersonalNativeSession } from "./personal-auth.js";
import type { SyncCatalogReader } from "./personal-sync.js";
import { bindPersonalSpaceAuthority } from "./personal-space.js";
import { createPersonalSync } from "./personal-sync.js";
import { WEB_ACCOUNT_COOKIE, type WebAccountSession } from "./personal-auth.js";
import { PluginRealtimeRooms } from "./plugin-stage-data-http.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { ProjectDeletionService } from "./project-deletion-service.js";
import { bindHomeSyncReadSource, sendTeamReadOnly } from "./space-sync-http.js";
import { bindManagedAccount } from "@molis-ai/molis-work-service-models";
import { bindTeamAi } from "./team-ai.js";
import { spacesChanged } from "./team-project-scope.js";
import { bindTeamCatalogAuthority } from "./team-spaces.js";
import { markTeamRevoked, recoverRevokedProject, resumeTeamEvictions } from "./team-spaces.js";
import { accountDraftOwner, accountReplicaHome, accountSpace, listTeamSpaces, nextCachedTeam, prepareAccountReplicaHome, readTeamStatus, TeamAccessRevoked, TeamSeatUnconfirmed } from "./team-spaces.js";
import { localizeActionErrorResponse, readErrorWord, webPageScope, webSurfaceSession, type UpgradeHandler } from "@molis-ai/molis-work-host-base";
import { requestHost, sendLocalWebNotFound, shouldNotifySync, writeLocalJson, type LocalMutationState } from "./web-http.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { WebServerOptions } from "./web-routing.js";
import { resolveWebControlToken } from "./web-control-token.js";

/**
 * One Home's web core. It does not listen: the installation's one listener hands it the requests and upgrades for its Home and tells it
 * where it listens (`WebServerOptions.listener`).
 */
export interface SpaceWebSurface {
  /** Settles once the request has been answered, for a caller that waits for it. */
  handleRequest(request: IncomingMessage, response: ServerResponse): void | Promise<void>;
  /** `false` when none of the Home's sockets is at this address: `receiveUpgrades` answers it. */
  handleUpgrade: UpgradeHandler;
  /** Stops its streams, then the Home's transport and the Host it owns; settles once they have released the Home. */
  close(): Promise<void>;
  storageOwner?(): StorageOwner;
  projectSyncLifecycle?: ProjectDeletionService;
  withSyncCatalog?: LocalWebCatalogRunner;
  readSyncCatalog?: SyncCatalogReader;
  discoverWorkbench?(authorize: () => void): Promise<readonly import("./runtime-sync-discovery.js").LocalSyncRegistration[]>;
  discoverSync?(authorize: () => void): Promise<readonly SyncRegistration[]>;
  matchesNativeAccountCallback?(url: URL, origin?: string): boolean;
  activeWorkCount?(): number;
}

export interface Surface {
  home: string;
  space: StorageSpace;
  token: string;
  server: SpaceWebSurface;
  readOnly(): boolean;
  teamStatus?(): TeamSpaceStatus | null;
  uploadEpoch?: string;
  owner: AbortSignal;
  teamRealtime?: PluginRealtimeRooms;
  releaseAuthority?: () => void;
  finishBootstrap?: () => void;
  users: Map<string, () => boolean>;
  connections: Map<Duplex, () => boolean>;
  responses: Map<ServerResponse, () => boolean>;
}

export type SelectedSpace = { space: StorageSpace; directory: string; session: WebAccountSession | null; lease: PersonalAccountLease | undefined; current?(): boolean };

export function disconnectSurface(entry: Surface, graceful = false): void {
  for (const response of entry.responses.keys()) if (!graceful || response.headersSent && !response.writableEnded) response.destroy();
  for (const socket of entry.connections.keys()) socket.destroy();
}

export function disconnectTeamWriters(entry: Surface): void {
  for (const socket of entry.connections.keys()) socket.destroy();
  for (const response of entry.responses.keys()) {
    if (!["GET", "HEAD"].includes(response.req.method ?? "")) response.destroy();
  }
}

export function refuseTeamWrite(entry: Surface, request: IncomingMessage, response: ServerResponse, url: URL): boolean {
  const part = /^\/projects\/([^/]+)(?:\/|$)/u.exec(url.pathname)?.[1];
  let viewOnly = false;
  if (entry.teamStatus && part) {
    let id: string;
    try { id = decodeURIComponent(part); }
    catch { sendLocalWebNotFound(request, response); return true; }
    // The authenticated account's reserved partition has no project grant. The
    // surface's read-only rules and ordinary partition checks still apply.
    if (id !== PERSONAL_SPACE_PROJECT_ID) {
      const access = entry.teamStatus()?.projectAccess.find(p => p.projectId === id && !p.deleted);
      if (!access) { sendLocalWebNotFound(request, response); return true; }
      viewOnly = access.role === "viewer";
    }
  }
  if ((!entry.readOnly() && !viewOnly) || ["GET", "HEAD"].includes(request.method ?? "")) return false;
  const route = url.pathname.replace(/^\/projects\/[^/]+(?=\/api\/)/u, "");
  if (request.method === "POST") {
    if (viewOnly && !entry.readOnly() && route.endsWith("/read") && route.startsWith("/api/cloud-im/")) return false;
    if (route === "/api/settings/projects" || /^\/api\/settings\/projects\/[^/]+\/rename$/u.test(route)) return false;
    if (route === ACTION_GATEWAY_PATH && ["discover", "discoverOne", "invoke"].includes(actionGatewayOperation(request) ?? "")) return false;
    if (["/api/host/plugin-page-actions", "/api/host/plugin-pages", "/api/host/plugin-page-check", "/api/host/plugin-page-files",
      "/api/host/plugin-page-drafts", "/api/host/plugin-realtime", "/api/search/query", "/api/search/references", "/api/search/open",
      "/api/assistant/composer-draft"].includes(route)) return false;
    if (/^\/projects\/([^/]+)\/api\/cloud-im\/projects\/\1\/room$/u.test(url.pathname)) return false;
  }
  if (request.method === "DELETE" && /^\/api\/host\/plugin-pages\/[^/]+$/u.test(route)) return false;
  sendTeamReadOnly(response);
  return true;
}

export function dispatchPersonalSurface(entry: Surface, request: IncomingMessage, response: ServerResponse, url: URL, valid: () => boolean, notify: (space: string) => void): void {
  entry.responses.set(response, valid);
  response.once("close", () => entry.responses.delete(response));
  if (!valid()) { writeLocalJson(response, 401, localizeActionErrorResponse(new ActionError("actions.forbidden", "Account changed during dispatch", { text_key: "common.error.account-changed" })).body); return; }
  if (refuseTeamWrite(entry, request, response, url)) return;
  if (!url.pathname.startsWith("/api/sync") && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method ?? "")) {
    response.once("finish", () => {
      if (shouldNotifySync(response) && valid()) notify(entry.space.spaceId);
    });
  }
  entry.server.handleRequest(request, response);
}

/** A system browser has no WebView cookie. Only a pending native attempt on the live Home can complete here. */
export function dispatchNativeAccountCallback(request: IncomingMessage, response: ServerResponse, url: URL, entry: Surface, valid: () => boolean): boolean {
  const host = requestHost(request);
  if (request.method !== "GET" || !host || !valid() || request.headers["x-molis-work-control-token"] !== undefined
    || request.headers.cookie?.split(";").some(part => part.trim().startsWith(WEB_ACCOUNT_COOKIE + "="))) return false;
  let callbackUrl: URL;
  try { callbackUrl = new URL(url.pathname + url.search, `http://${host}`); } catch { return false; }
  if (!entry.server.matchesNativeAccountCallback?.(callbackUrl, request.headers.origin)) return false;
  entry.responses.set(response, valid);
  response.once("close", () => entry.responses.delete(response));
  entry.server.handleRequest(request, response);
  return true;
}

export const spaceChangedError = (message = "SPACE_CHANGED") =>
  new ActionError("space.changed", message, { kind: "conflict", text_key: "common.error.account-changed" });

/** A delayed surface open must not borrow a newer account's lease for an older selected directory. */
export function accountSurfaceLease(home: string, { space, directory, session, lease }: SelectedSpace) {
  if (!lease || !session || session.space !== "account" || session.auth.accountLease().signal !== lease.signal) throw spaceChangedError();
  lease.assertCurrent();
  if (space.kind === "local") {
    if (directory !== home) throw spaceChangedError();
    return lease;
  }
  if (accountSpace(lease, space.teamId ?? undefined).spaceId !== space.spaceId || accountReplicaHome(home, lease, space) !== directory) throw spaceChangedError();
  return lease;
}

/** The initial writes, including credentials, must pass the same Home ownership and restore gates as the resident Host. */
export function bootstrapSpace<T>(directory: string, expected: StorageSpace | undefined, host: WebServerOptions["localHost"], open: (space: StorageSpace) => T): T {
  let owner;
  try { owner = host ? ensureHomeStorageOwner(host, directory, preflightMemoryHome) : acquireHomeOwner(directory, preflightMemoryHome, expected); }
  catch (error) {
    if (host && error instanceof ActionError && error.code === "actions.home_mismatch") {
      throw new ActionError("actions.scope_mismatch", "cannot bind the personal space service to another Home", { cause: error, text_key: "common.error.forbidden" });
    }
    throw error;
  }
  try {
    preflightMemoryHome(directory);
    const space = ensureStorageSpace(directory, expected);
    prepareMemoryHome(directory, owner);
    return open(space);
  } finally { if (!host) owner.release(); }
}

interface TeamChoiceState { owner: AbortSignal; id: string; status: TeamSpaceStatus | null; check?: Promise<void> }
interface RetiringEntry { home: string; disposed: Promise<void>; token: string; retry?: () => void }

interface SpaceState {
  readonly home: string;
  readonly options: WebServerOptions;
  readonly createCore: (options: WebServerOptions) => SpaceWebSurface;
  readonly withCatalog: LocalWebCatalogRunner | undefined;
  readonly address: () => ReturnType<http.Server["address"]>;
  readonly local: StorageSpace;
  readonly native: ReturnType<typeof createPersonalNativeSession>;
  readonly rootToken: string;
  account: ReturnType<typeof createPersonalAccountHttp>;
  readonly mutations: Map<string, LocalMutationState>;
  readonly surfaces: Map<string, Surface>;
  readonly retiring: Map<string, RetiringEntry>;
  readonly credentials: Map<string, { signal: AbortSignal; token: string }>;
  readonly syncs: Map<string, { active: () => boolean; service: Awaited<ReturnType<typeof createPersonalSync>> }>;
  readonly syncStarts: Map<string, Promise<void>>;
  readonly unmarked: Map<string, string>;
  transition?: Promise<void>;
  transitionError: boolean;
  activeLease?: PersonalAccountLease;
  activeSpaceId?: string;
  spaceRevision: number;
  teamChoice?: TeamChoiceState;
  nextTeamCheck: number;
  lastCachedTeam: string;
  checkActiveNext: boolean;
  checkingTeams: boolean;
  inactiveRecovery?: Promise<void>;
  initializationFailure?: HomeInitializationFailure;
  stopping: boolean;
}

const selectedAccountSpace = (state: SpaceState, lease: PersonalAccountLease): StorageSpace =>
  state.account.localSelected(lease) ? state.local : accountSpace(lease, state.teamChoice?.owner === lease.signal ? state.teamChoice.id : undefined);

function isAccountReadyState(state: SpaceState, id: string): boolean {
  try { state.activeLease?.assertCurrent(); return !!state.activeLease && state.activeSpaceId === id && !state.transition && !state.transitionError; }
  catch { return false; }
}

function selectRequestSpace(state: SpaceState, request: IncomingMessage): SelectedSpace {
  const session = state.account.context(request);
  const lease = session?.auth.accountLease();
  const space = lease ? selectedAccountSpace(state, lease) : state.local;
  const directory = lease && space.kind !== "local" ? accountReplicaHome(state.home, lease, space) : state.home;
  if (space.kind !== "local" && (state.options.localHost || state.options.databasePath)) throw new Error("SPACE_FIXTURE_NOT_SUPPORTED");
  const revision = state.spaceRevision;
  const current = () => !state.stopping && revision === state.spaceRevision && state.account.context(request) === session &&
    !!lease && !lease.signal.aborted && selectedAccountSpace(state, lease).spaceId === space.spaceId;
  return { space, directory, session, lease, current };
}

function tokenForSpace(state: SpaceState, selected: SelectedSpace): string {
  const { directory, space } = selected;
  if (space.kind === "local") return state.rootToken;
  const lease = accountSurfaceLease(state.home, selected);
  const known = state.surfaces.get(space.spaceId) ?? state.retiring.get(space.spaceId);
  if (known) return known.token;
  const issued = state.credentials.get(space.spaceId);
  if (issued?.signal === lease.signal) return issued.token;
  prepareAccountReplicaHome(state.home, directory);
  const token = bootstrapSpace(directory, space, undefined, () => resolveWebControlToken({ homeDirectory: directory, renew: true }));
  state.credentials.set(space.spaceId, { signal: lease.signal, token });
  state.options.webSessions?.nameDraftOwner(token, accountDraftOwner(lease, space));
  return token;
}

function retireSurface(state: SpaceState, entry: Surface, graceful = false): void {
  state.credentials.delete(entry.space.spaceId);
  state.options.webSessions?.revokeScope(entry.token);
  entry.releaseAuthority?.();
  resetSecretStoreCache();
  state.surfaces.delete(entry.space.spaceId);
  disconnectSurface(entry, graceful);
  const disposed = entry.server.close();
  const retirement: RetiringEntry = { home: entry.home, disposed, token: entry.token };
  state.retiring.set(entry.space.spaceId, retirement);
  void disposed.then(
    () => { if (state.retiring.get(entry.space.spaceId) === retirement) state.retiring.delete(entry.space.spaceId); },
    () => { retirement.retry = () => retireSurface(state, entry); },
  );
}

async function releaseRetiredSurfaces(state: SpaceState, disposeCurrent = false): Promise<void> {
  if (disposeCurrent) {
    if (state.inactiveRecovery) await state.inactiveRecovery.catch(() => undefined);
    for (const entry of [...state.surfaces.values()]) retireSurface(state, entry, true);
    for (const entry of [...state.retiring.values()]) entry.retry?.();
  }
  await closeHostResourceSteps(new Set(), [...state.retiring.entries()].map(([id, entry]) => [id, () => entry.disposed] as const), disposeCurrent);
  if (state.initializationFailure) { await state.initializationFailure.close(); state.initializationFailure = undefined; }
}

async function recoverMarkedTeams(state: SpaceState, lease: PersonalAccountLease): Promise<void> {
  const personal = accountSpace(lease), personalHome = accountReplicaHome(state.home, lease, personal);
  if (!fs.existsSync(personalHome)) return;
  prepareAccountReplicaHome(state.home, personalHome);
  const recovery = { personalHome, userId: lease.userId, assertCurrent: lease.assertCurrent };
  for (const [teamHome, ownerHome] of state.unmarked) {
    if (ownerHome !== personalHome) continue;
    markTeamRevoked({ ...recovery, teamHome });
    state.unmarked.delete(teamHome);
  }
  const personalOwner = state.surfaces.get(personal.spaceId)?.server.storageOwner?.();
  await resumeTeamEvictions({ ...recovery, personalOwner });
}

async function recoverInactiveTeams(state: SpaceState, lease: PersonalAccountLease): Promise<void> {
  if (state.inactiveRecovery) return state.inactiveRecovery;
  const pending = recoverMarkedTeams(state, lease);
  state.inactiveRecovery = pending;
  try { await pending; } finally { if (state.inactiveRecovery === pending) state.inactiveRecovery = undefined; }
}

async function handleTeamRevocation(state: SpaceState, lease: PersonalAccountLease, space: StorageSpace): Promise<void> {
  lease.assertCurrent();
  const teamHome = accountReplicaHome(state.home, lease, space), personalHome = accountReplicaHome(state.home, lease, accountSpace(lease));
  const selected = selectedAccountSpace(state, lease).spaceId === space.spaceId;
  if (selected) state.teamChoice = undefined;
  try {
    if (fs.existsSync(teamHome)) {
      state.unmarked.set(teamHome, personalHome);
      markTeamRevoked({ teamHome, personalHome, userId: lease.userId, assertCurrent: lease.assertCurrent });
      state.unmarked.delete(teamHome);
    }
  } finally {
    if (selected) {
      state.account.revokeSpacePages(lease);
      await settleSpaceAccount(state, true);
    } else if (!state.transition) await recoverInactiveTeams(state, lease);
  }
}

async function reconcileTeamProjects(state: SpaceState, lease: PersonalAccountLease, entry: Surface, status: TeamSpaceStatus) {
  const check = () => {
    lease.assertCurrent();
    if (state.stopping || entry.teamStatus?.() !== status || state.surfaces.get(entry.space.spaceId) !== entry) throw spaceChangedError();
  };
  const personal = accountSpace(lease);
  const epochs = new Map(status.projectAccess.filter(p => p.revision > 0).map(p => [p.projectId, JSON.stringify([status.membershipId, p.epoch])]));
  const visible = new Set(epochs.keys());
  await entry.server.projectSyncLifecycle?.evictRevokedProjects(entry.home, visible, check, async (projectId, readable) => {
    // Never discard a newly admitted key just because an earlier status read preceded its create.
    const current = await readTeamStatus(lease, status.teamId);
    check();
    const access = current.projectAccess.find(p => p.projectId === projectId);
    if (current.membershipId !== status.membershipId || current.projectEpoch !== status.projectEpoch ||
      (access && epochs.get(projectId) !== JSON.stringify([current.membershipId, access.epoch]))) throw spaceChangedError();
    await recoverRevokedProject({ teamHome: entry.home, userId: lease.userId, assertCurrent: check,
      personalHome: accountReplicaHome(state.home, lease, personal), personalOwner: state.surfaces.get(personal.spaceId)?.server.storageOwner?.() }, projectId, readable);
  }, epochs);
  check();
  entry.uploadEpoch = status.projectEpoch;
}

async function refreshSpaceTeam(state: SpaceState, lease: PersonalAccountLease, afterPending = false): Promise<void> {
  const choice = state.teamChoice;
  if (!choice || choice.owner !== lease.signal) return;
  if (choice.check) {
    if (!afterPending) return choice.check;
    await choice.check.catch(() => undefined);
    if (state.teamChoice !== choice || lease.signal.aborted) return;
    return refreshSpaceTeam(state, lease);
  }
  const refresh = async () => {
    try {
      const status = await readTeamStatus(lease, choice.id);
      if (state.teamChoice !== choice) return;
      const entry = state.surfaces.get(selectedAccountSpace(state, lease).spaceId);
      const wasReadOnly = choice.status?.readOnly !== false;
      const previous = choice.status;
      if (previous && deskIdentity(previous) !== deskIdentity(status)) {
        await handleTeamRevocation(state, lease, accountSpace(lease, choice.id));
        return;
      }
      const local = previous?.membershipId === status.membershipId ? previous.projectAccess.filter(p =>
        p.revision === 0 && !status.projectAccess.some(g => g.projectId === p.projectId)) : [];
      const nextStatus = local.length ? { ...status, projectAccess: [...status.projectAccess, ...local] } : status;
      choice.status = nextStatus;
      if (entry && previous) {
        const changed = new Set(previous.projectAccess.filter(old => {
          const next = nextStatus.projectAccess.find(p => p.projectId === old.projectId);
          return !next || next.deleted !== old.deleted || old.role !== next.role || old.epoch !== next.epoch;
        }).map(p => p.projectId));
        if (changed.size) {
          for (const response of entry.responses.keys()) {
            const path = response.req.url?.split("?")[0] ?? "";
            if ([...changed].some(id => path.startsWith("/projects/" + encodeURIComponent(id) + "/"))) response.destroy();
          }
          entry.teamRealtime?.refreshMode(changed);
          spacesChanged(entry.home);
        }
      }
      if (entry && status.readOnly !== wasReadOnly) {
        entry.teamRealtime?.refreshMode();
        if (status.readOnly) disconnectTeamWriters(entry);
      }
      if (entry) await reconcileTeamProjects(state, lease, entry, nextStatus);
    } catch (error) {
      if (state.teamChoice !== choice || lease.signal.aborted) return;
      if (error instanceof TeamAccessRevoked) { await handleTeamRevocation(state, lease, accountSpace(lease, choice.id)); return; }
      if (error instanceof TeamSeatUnconfirmed) {
        const entry = state.surfaces.get(selectedAccountSpace(state, lease).spaceId);
        choice.status = choice.status ? { ...choice.status, readOnly: true } : null;
        if (entry) { entry.teamRealtime?.refreshMode(); disconnectTeamWriters(entry); }
      }
      throw error;
    }
  };
  choice.check = refresh().finally(() => { choice.check = undefined; });
  return choice.check;
}

function openSpaceSurface(state: SpaceState, selected: SelectedSpace): Surface {
  if (state.stopping) throw new Error("SPACE_CLOSED");
  const initialLease = accountSurfaceLease(state.home, selected);
  const existing = state.surfaces.get(selected.space.spaceId);
  if (existing) return existing;
  const { directory, space } = selected;
  const retired = new AbortController();
  const readOnly = () => space.kind === "team" && (state.teamChoice?.owner !== initialLease.signal || state.teamChoice?.id !== space.teamId || state.teamChoice.status?.readOnly !== false);
  const assertAccountCurrent = () => {
    if (state.stopping) throw new ActionError("actions.unavailable", "the service is stopping", { text_key: "common.error.service-stopping" });
    initialLease.assertCurrent();
    if (retired.signal.aborted) throw spaceChangedError();
    if (selectedAccountSpace(state, initialLease).spaceId !== space.spaceId) throw spaceChangedError();
  };
  const surfaceLease = { ...initialLease, assertCurrent: assertAccountCurrent, signal: AbortSignal.any([initialLease.signal, retired.signal]) };
  const { auth } = selected.session!, teamId = space.kind === "team" ? space.teamId : null;
  const onTeamRevoked = teamId ? () => {
    try { assertAccountCurrent(); } catch { return; }
    void handleTeamRevocation(state, initialLease, space).catch(() => { /* The durable fence is retried on account recovery. */ });
  } : undefined;
  const teamRealtime = teamId ? new PluginRealtimeRooms(() => {
    const endpoint = cloudServiceEndpoint()?.endpoint;
    assertAccountCurrent();
    if (!endpoint || auth.expired() || !isAccountReadyState(state, space.spaceId)) throw spaceChangedError();
    return { endpoint, teamId, lease: { ...surfaceLease, signal: AbortSignal.any([surfaceLease.signal, auth.cloudSignal()]) } };
  }, readOnly, undefined, () => {
    try { assertAccountCurrent(); } catch { return; }
    void refreshSpaceTeam(state, initialLease, true).catch(() => undefined);
  }) : undefined;
  const coreOptions = space.kind === "local" ? { ...state.options, homeDirectory: directory } : { homeDirectory: directory };
  const token = tokenForSpace(state, selected);
  if (teamId && state.teamChoice?.status) bindDeskMember(directory, deskIdentity(state.teamChoice.status));
  const releaseManaged = bindManagedAccount(directory, { lease: surfaceLease, assertCurrent: assertAccountCurrent });
  let core: SpaceWebSurface;
  try {
    core = runWithMolisWorkHome(directory, () => state.createCore({
    ...coreOptions, controlToken: token, webSessions: state.options.webSessions, accountRegistration: true, localWorkbench: space.kind === "local", teamReadOnly: readOnly, teamRealtime, onTeamRevoked,
    account: { environment: auth.config, session: auth.sessions },
    mcpCredentialHomeDirectory: state.home, runtimeIntegrationService: state.options.runtimeIntegrationService,
    listener: { address: state.address },
    webServiceManager: state.options.webServiceManager, installationDiagnostics: state.options.installationDiagnostics,
    ...(space.kind !== "local" ? { cloudImLease: surfaceLease } : {}),
    accountName: () => {
      const person = auth.identity();
      return person?.userId === initialLease.userId ? person.displayName : undefined;
    },
    isNativeAccountRequest: request => !!state.account.context(request, true), assertAccountCurrent,
    }));
  } catch (error) {
    retired.abort();
    releaseManaged();
    throw error;
  }
  const result: Surface = { home: directory, space, token, server: core, readOnly,
    ...(teamId && { teamStatus: () => state.teamChoice?.owner === initialLease.signal && state.teamChoice.id === teamId ? state.teamChoice.status : null }), owner: initialLease.signal, teamRealtime, users: new Map(), connections: new Map(), responses: new Map() };
  if (space.kind === "local") result.releaseAuthority = () => { retired.abort(); releaseManaged(); };
  else {
    let bootstrapping = true;
    result.finishBootstrap = () => { bootstrapping = false; };
    const release = bindPersonalSpaceAuthority(directory, space.spaceId, () => {
      assertAccountCurrent();
      if (state.stopping || state.surfaces.get(space.spaceId) !== result) throw spaceChangedError("REPLICA_ACCOUNT_MISMATCH");
      if ([...result.users.values()].some(valid => valid())) return;
      if (bootstrapping && selected.session!.space === "account") { initialLease.assertCurrent(); return; }
      throw spaceChangedError("REPLICA_ACCOUNT_MISMATCH");
    });
    const releaseAi = teamId ? bindTeamAi(directory, state.home, {
      lease: surfaceLease, teamId, assertCurrent: () => {
        assertAccountCurrent();
        const page = webSurfaceSession();
        if (!page) throw new ActionError("actions.forbidden", "Team AI requires a current page", { text_key: "common.error.forbidden" });
        if (page.aborted) throw spaceChangedError();
      },
    }) : undefined;
    const releaseCatalog = teamId ? bindTeamCatalogAuthority(directory, {
      currentStatus: result.teamStatus, readStatus: () => readTeamStatus(surfaceLease, teamId), assertCurrent: assertAccountCurrent,
      uploadEpoch() {
        assertAccountCurrent();
        const current = result.teamStatus?.();
        if (!current || result.uploadEpoch !== current.projectEpoch) throw spaceChangedError();
        return current.projectEpoch;
      },
      created(projectId) {
        const choice = state.teamChoice, status = result.teamStatus?.();
        if (!status || !choice || choice.status !== status || status.readOnly || !status.abilities.createProject ||
          status.projectAccess.some(p => p.projectId === projectId)) return;
        // The creator can open this local draft. Sharing, model calls and online
        // changes still need a real server-side grant created with the first sync.
        choice.status = { ...status, projectAccess: [...status.projectAccess,
          { projectId, role: "manager", explicitRole: "manager", responsible: 1, deleted: 0, epoch: 0, revision: 0 }] };
      },
    }) : undefined;
    const releaseSyncRead = bindHomeSyncReadSource(directory, {
      local: false,
      team: space.kind === "team",
      expired: () => auth.expired(),
      assertCurrent: () => {
        assertAccountCurrent();
        if (state.stopping || state.surfaces.get(space.spaceId) !== result) throw spaceChangedError("REPLICA_ACCOUNT_MISMATCH");
      },
      service: async () => {
        assertAccountCurrent();
        if (auth.expired()) return null;
        const currentSync = state.syncs.get(space.spaceId);
        return currentSync?.active() ? currentSync.service : null;
      },
    });
    result.releaseAuthority = () => { retired.abort(); releaseSyncRead(); releaseCatalog?.(); releaseAi?.(); releaseManaged(); release(); };
  }
  state.surfaces.set(space.spaceId, result);
  return result;
}

async function settleSpaceAccount(state: SpaceState, retry = false, prepared?: Surface): Promise<void> {
  if (state.transition) { await state.transition; return settleSpaceAccount(state, retry); }
  if (state.transitionError && !retry) throw new Error("ACCOUNT_NOT_READY");
  const session = state.account.current(), lease = session?.auth.accountLease();
  if (state.teamChoice?.owner !== lease?.signal) state.teamChoice = undefined;
  const space = lease ? selectedAccountSpace(state, lease) : null;
  try { state.activeLease?.assertCurrent(); if (state.activeLease && space?.spaceId === state.activeSpaceId && !state.transitionError) return; }
  catch { /* Close the revoked owner before selecting a successor. */ }
  if (!session && !state.activeLease && !state.retiring.size && !state.transitionError && !state.initializationFailure) return;
  state.transition = (async () => {
    state.spaceRevision++;
    state.transitionError = false; state.activeLease = undefined; state.activeSpaceId = undefined;
    for (const entry of state.syncs.values()) entry.service?.close();
    state.syncs.clear();
    if (state.inactiveRecovery) await state.inactiveRecovery.catch(() => undefined);
    for (const entry of [...state.surfaces.values()]) if (entry !== prepared) retireSurface(state, entry);
    for (const entry of [...state.retiring.values()]) entry.retry?.();
    await releaseRetiredSurfaces(state);
    if (state.stopping) throw new ActionError("actions.unavailable", "the service is stopping", { text_key: "common.error.service-stopping" });
    if (!space || !session || !lease) return;
    lease.assertCurrent();
    let entry: Surface;
    try {
      if (!prepared && space.kind !== "local") await recoverMarkedTeams(state, lease);
      lease.assertCurrent();
      if (selectedAccountSpace(state, lease).spaceId !== space.spaceId) throw spaceChangedError();
      entry = prepared ?? openSpaceSurface(state, { space, directory: space.kind === "local" ? state.home : accountReplicaHome(state.home, lease, space), session, lease });
    } catch (error) {
      if (error instanceof Error && "close" in error && typeof error.close === "function") state.initializationFailure = error as HomeInitializationFailure;
      throw error;
    }
    lease.assertCurrent();
    entry.users.set("current-account", () => { try { lease.assertCurrent(); return !state.stopping && selectedAccountSpace(state, lease).spaceId === space.spaceId; } catch { return false; } });
    entry.finishBootstrap?.(); state.activeLease = lease; state.activeSpaceId = space.spaceId;
  })().catch(error => { state.transitionError = true; throw error; }).finally(() => { state.transition = undefined; });
  return state.transition;
}

async function checkTeamReplicas(state: SpaceState, lease: PersonalAccountLease): Promise<void> {
  await recoverInactiveTeams(state, lease);
  lease.assertCurrent();
  if (state.stopping || state.transition || state.activeLease?.signal !== lease.signal) return;
  const selected = selectedAccountSpace(state, lease);
  if (selected.kind === "team" && state.checkActiveNext) {
    state.checkActiveNext = false;
    await refreshSpaceTeam(state, lease);
    return;
  }
  state.checkActiveNext = true;
  const candidate = nextCachedTeam(state.home, lease, state.lastCachedTeam, selected.kind === "team" ? selected.spaceId : undefined);
  if (candidate) {
    state.lastCachedTeam = candidate.id;
    if (candidate.space?.teamId) {
      try { await readTeamStatus(lease, candidate.space.teamId); }
      catch (error) { if (error instanceof TeamAccessRevoked) await handleTeamRevocation(state, lease, candidate.space); }
    }
  } else if (selected.kind === "team") await refreshSpaceTeam(state, lease);
}

function sweepSpaceSurfaces(state: SpaceState): void {
  if (state.stopping) return;
  for (const [id, entry] of state.syncs) if (!entry.active()) { entry.service?.close(); state.syncs.delete(id); }
  for (const entry of state.surfaces.values()) {
    for (const [response, active] of entry.responses) if (!active()) response.destroy();
    for (const [socket, active] of entry.connections) if (!active()) socket.destroy();
    for (const [id, active] of entry.users) if (!active()) entry.users.delete(id);
    if (!entry.users.size) retireSurface(state, entry);
  }
  if (!state.transition && !state.checkingTeams && state.activeLease && Date.now() >= state.nextTeamCheck) {
    state.nextTeamCheck = Date.now() + 30_000;
    state.checkingTeams = true;
    void checkTeamReplicas(state, state.activeLease).catch(() => undefined).finally(() => { state.checkingTeams = false; });
  }
}

function attachSurfaceRequest(state: SpaceState, entry: Surface, request: IncomingMessage): () => boolean {
  const selected = selectRequestSpace(state, request);
  const { session } = selected;
  if (!session || selected.space.spaceId !== entry.space.spaceId) throw spaceChangedError();
  const lease = session.auth.accountLease();
  const valid = () => {
    try { lease.assertCurrent(); const current = selectRequestSpace(state, request); return !state.stopping && current.session === session && state.surfaces.get(entry.space.spaceId) === entry && current.space.spaceId === entry.space.spaceId; }
    catch { return false; }
  };
  if (!entry.users.has(session.id)) {
    entry.users.set(session.id, valid);
    lease.signal.addEventListener("abort", () => sweepSpaceSurfaces(state), { once: true });
  }
  entry.finishBootstrap?.();
  return valid;
}

async function resolveSurfaceFor(state: SpaceState, selected: SelectedSpace): Promise<Surface> {
  if (!selected.session) throw spaceChangedError();
  await settleSpaceAccount(state);
  if (state.activeSpaceId !== selected.space.spaceId || state.activeLease?.signal !== selected.lease?.signal) throw spaceChangedError();
  accountSurfaceLease(state.home, selected);
  return openSpaceSurface(state, selected);
}

async function createSpaceSyncFor(state: SpaceState, selected: SelectedSpace, request: IncomingMessage) {
  if (selected.space.kind === "local" || !state.withCatalog) return null;
  const id = selected.space.spaceId;
  if (state.syncStarts.has(id)) await state.syncStarts.get(id);
  if (!selected.current?.()) throw spaceChangedError("SYNC_ACCOUNT_CHANGED");
  const old = state.syncs.get(id);
  if (old?.active()) return old.service;
  old?.service?.close(); state.syncs.delete(id);
  const auth = selected.session!.auth;
  if (auth.expired()) return null;
  const owner = accountSurfaceLease(state.home, selected), lease = { ...owner, signal: AbortSignal.any([owner.signal, auth.cloudSignal()]) };
  const active = () => { try { lease.assertCurrent(); return !lease.signal.aborted && !!selected.current?.(); } catch { return false; } };
  const start = (async () => {
    const entry = await resolveSurfaceFor(state, selected);
    attachSurfaceRequest(state, entry, request);
    const core = entry.server;
    const check = () => { if (!active()) throw new Error("SYNC_ACCOUNT_CHANGED"); };
    const service = await createPersonalSync(selected.directory, selected.space, lease, core.withSyncCatalog ?? state.withCatalog!, check, core.discoverSync, core.projectSyncLifecycle, core.readSyncCatalog,
      selected.space.kind === "team" ? {
        discoverWorkbench: core.discoverWorkbench,
        revoke: () => handleTeamRevocation(state, owner, selected.space),
        readOnly: () => {
          const choice = state.teamChoice;
          if (choice?.owner !== owner.signal || choice.id !== selected.space.teamId || !choice.status) return;
          choice.status = { ...choice.status, readOnly: true };
          entry.teamRealtime?.refreshMode();
          disconnectTeamWriters(entry);
        },
      } : undefined);
    if (!active()) { service?.close(); return; }
    state.syncs.set(id, { active, service });
    lease.signal.addEventListener("abort", () => service?.close(), { once: true });
  })();
  state.syncStarts.set(id, start);
  try { await start; } finally { state.syncStarts.delete(id); }
  return state.syncs.get(id)?.service ?? null;
}

async function createCopyContextFor(state: SpaceState, selected: SelectedSpace, request: IncomingMessage, response: ServerResponse) {
  if (selected.space.kind !== "personal" || !state.withCatalog || !selected.session) return null;
  if (state.account.preparing()) throw new ActionError("actions.conflict", "the old page is still saving its unsaved content", { text_key: "common.error.account-switching" });
  const entry = await resolveSurfaceFor(state, selected);
  const valid = attachSurfaceRequest(state, entry, request);
  if (!selected.current?.() || !valid()) throw new ActionError("actions.forbidden", "the account or space changed; preview again", { text_key: "common.error.account-changed" });
  if (response.destroyed || response.writableEnded) throw new ActionError("actions.forbidden", "the request was closed", { text_key: "common.error.cancelled" });
  entry.responses.set(response, valid);
  response.once("close", () => entry.responses.delete(response));
  const identity = selected.session.auth.identity();
  if (!identity) return null;
  const targetSpaceId = selected.space.spaceId;
  return {
    sourceHome: state.home, targetHome: entry.home, targetSpaceId, actorId: identity.userId,
    sourceWithCatalog: state.withCatalog, targetWithCatalog: entry.server.withSyncCatalog ?? state.withCatalog,
    authorize: () => {
      if (state.stopping) throw new ActionError("actions.unavailable", "the service is stopping", { text_key: "common.error.service-stopping" });
      if (state.account.preparing()) throw new ActionError("actions.conflict", "the old page is still saving its unsaved content", { text_key: "common.error.account-switching" });
      if (!valid() || state.surfaces.get(targetSpaceId) !== entry) throw new ActionError("actions.forbidden", "the account or space changed; preview again", { text_key: "common.error.account-changed" });
    },
  };
}

export function createSpaceContext(
  options: WebServerOptions,
  createCore: (options: WebServerOptions) => SpaceWebSurface,
  withCatalog: LocalWebCatalogRunner | undefined,
  address: () => ReturnType<http.Server["address"]>,
) {
  const home = resolveConfiguredHome(options.homeDirectory);
  const { local, native, rootToken } = bootstrapSpace(home, undefined, options.localHost, space => ({
    local: space, native: createPersonalNativeSession(home), rootToken: resolveWebControlToken({ ...options, homeDirectory: home }),
  }));
  const state = {
    home, options, createCore, withCatalog, address, local, native, rootToken,
    mutations: new Map(), surfaces: new Map(), retiring: new Map(), credentials: new Map(),
    syncs: new Map(), syncStarts: new Map(), unmarked: new Map(),
    transitionError: false, spaceRevision: 0, nextTeamCheck: 0, lastCachedTeam: "", checkActiveNext: true, checkingTeams: false, stopping: false,
  } as SpaceState;
  const selectSpace = async (lease: PersonalAccountLease, target: SpaceTarget, assertPrepared: () => void) => {
    const teamId = target.kind === "team" ? target.teamId : null;
    let status: TeamSpaceStatus | null = null;
    if (teamId !== null) {
      try { status = await readTeamStatus(lease, teamId); }
      catch (error) {
        if (error instanceof TeamAccessRevoked) await handleTeamRevocation(state, lease, accountSpace(lease, teamId));
        throw error;
      }
    }
    if (target.kind !== "local") {
      if (state.initializationFailure) { await state.initializationFailure.close(); state.initializationFailure = undefined; }
      await recoverInactiveTeams(state, lease);
    }
    assertPrepared();
    const session = state.account.current();
    if (!session || state.transition || state.activeLease?.signal !== lease.signal) throw spaceChangedError();
    const previous = state.teamChoice, wasLocal = state.account.localSelected(lease);
    const space = target.kind === "local" ? state.local : accountSpace(lease, teamId ?? undefined);
    const directory = space.kind === "local" ? home : accountReplicaHome(home, lease, space);
    if (status) {
      const previousMember = deskMember(directory);
      if (previousMember && previousMember !== deskIdentity(status)) {
        await handleTeamRevocation(state, lease, space);
        await recoverMarkedTeams(state, lease);
        assertPrepared();
      }
    }
    if (state.activeSpaceId === space.spaceId) return;
    let prepared: Surface;
    state.account.selectLocal(lease, target.kind === "local");
    state.teamChoice = status ? { owner: lease.signal, id: status.teamId, status } : undefined;
    try {
      prepared = openSpaceSurface(state, { space, directory, session, lease });
    } catch (error) {
      state.account.selectLocal(lease, wasLocal);
      state.teamChoice = previous;
      state.credentials.delete(space.spaceId);
      if (error instanceof Error && "close" in error && typeof error.close === "function") {
        state.initializationFailure = error as HomeInitializationFailure;
        await state.initializationFailure.close();
        state.initializationFailure = undefined;
      }
      throw error;
    }
    state.nextTeamCheck = Date.now() + 30_000;
    prepared.users.set("current-account", () => !lease.signal.aborted && selectedAccountSpace(state, lease).spaceId === space.spaceId);
    await settleSpaceAccount(state, true, prepared);
    lease.assertCurrent();
    if (status) await reconcileTeamProjects(state, lease, prepared, status);
  };
  state.account = runWithMolisWorkHome(home, () => createPersonalAccountHttp(native, {
    ready: retry => settleSpaceAccount(state, retry),
    selectSpace,
    refreshTeam: lease => refreshSpaceTeam(state, lease),
    loginDelivered: () => options.webSessions?.revokeScope(rootToken),
    status: () => {
      let ready = false;
      try { state.activeLease?.assertCurrent(); ready = !!state.activeLease && !state.transition && !state.transitionError; }
      catch { /* Revocation is immediate, before asynchronous cleanup. */ }
      const owner = state.account.current();
      return {
        ready, switching: !!state.transition, localSpace: !!owner && state.account.localSelected(owner.auth.accountLease()), teamSpace: !!state.activeLease && state.teamChoice?.owner === state.activeLease.signal,
        ...(state.activeSpaceId && state.surfaces.get(state.activeSpaceId) ? { viewScope: webPageScope(state.surfaces.get(state.activeSpaceId)!.token) } : {}),
        ...(state.transitionError ? { error: readErrorWord("common.error.account-not-ready") } : {}),
      };
    },
  }));
  return {
    home, local, native, account: state.account, rootToken, mutations: state.mutations, surfaces: state.surfaces, retiring: state.retiring,
    refreshTeam: (lease: PersonalAccountLease) => refreshSpaceTeam(state, lease, true),
    tokenFor: (selected: SelectedSpace) => tokenForSpace(state, selected),
    surface: (selected: SelectedSpace) => resolveSurfaceFor(state, selected),
    selection: (request: IncomingMessage) => selectRequestSpace(state, request),
    attach: (entry: Surface, request: IncomingMessage) => attachSurfaceRequest(state, entry, request),
    sweep: () => sweepSpaceSurfaces(state),
    syncFor: (selected: SelectedSpace, request: IncomingMessage) => createSpaceSyncFor(state, selected, request),
    copyContextFor: (selected: SelectedSpace, request: IncomingMessage, response: ServerResponse) => createCopyContextFor(state, selected, request, response),
    resume: async (request: IncomingMessage) => {
      try { (await createSpaceSyncFor(state, selectRequestSpace(state, request), request))?.start(); }
      catch { /* Sync settings report the failure; unavailable sync must not prevent local work. */ }
    },
    notifySyncChange: (spaceId: string): boolean => {
      const sync = state.syncs.get(spaceId);
      if (!sync?.active()) return false;
      sync.service?.notifyLocalChange();
      return true;
    },
    stop: () => {
      state.stopping = true; state.account.close();
      for (const entry of state.syncs.values()) entry.service?.close();
      for (const entry of [...state.surfaces.values()]) { entry.releaseAuthority?.(); disconnectSurface(entry, true); }
    },
    settleAccount: (retry = false) => settleSpaceAccount(state, retry),
    releaseRetired: (disposeCurrent = false) => releaseRetiredSurfaces(state, disposeCurrent),
    isAccountReady: (id: string) => isAccountReadyState(state, id),
    isSpaceTransitioning: () => Boolean(state.transition) || state.account.preparing() || state.retiring.size > 0,
    activeSurface: () => state.activeSpaceId ? state.surfaces.get(state.activeSpaceId) : undefined,
    isStopping: () => state.stopping,
    async teamSpaces(selected: SelectedSpace, directoryOnly = false) {
      const lease = accountSurfaceLease(home, selected);
      const [teams, status] = await Promise.allSettled([
        listTeamSpaces(selected.session!),
        // Reading a name for the title bar must not refresh permissions or change the project catalogue.
        !directoryOnly && selected.space.kind === "team" ? refreshSpaceTeam(state, lease) : Promise.resolve(),
      ]);
      lease.assertCurrent();
      if (selectedAccountSpace(state, lease).spaceId !== selected.space.spaceId) throw spaceChangedError();
      const directory = {
        current: selected.space,
        teams: teams.status === "fulfilled" ? teams.value : [],
        unavailable: teams.status === "rejected",
      };
      if (directoryOnly) return directory;
      return {
        ...directory,
        status: state.teamChoice?.owner === lease.signal ? state.teamChoice.status : null,
        unavailable: teams.status === "rejected" || status.status === "rejected",
        seatUnconfirmed: status.status === "rejected" && status.reason instanceof TeamSeatUnconfirmed,
      };
    },
  };
}

export type SpaceContext = ReturnType<typeof createSpaceContext>;
