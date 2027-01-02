import type { HostAuthorizationAccess, HostProjects } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionProviderRegistration, assertCallerCurrent } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  capability, isExternalRuntimeClient, permissionScopeKey,
  type PermissionCaller, type PermissionScope, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import type { RuntimeIntegrationService } from "@molis-ai/molis-work-service-installer";
import { webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { clientSubjectKey, settingsPerson } from "./mcp-action-client.js";
import { mcpErrors } from "./mcp-authority.js";
import type { PersonalAccessRequest } from "./personal-space.js";
import { visibleProjects } from "./team-project-scope.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import type { WebRequestContext } from "./web-routing.js";

/** The person's three answers on the personal-space card (user 12-10): allow (lasting), this conversation only, don't allow (remembered). */
export const PERSONAL_ACCESS_ANSWERS = ["allow", "conversation", "deny"] as const;
export type PersonalAccessAnswer = typeof PERSONAL_ACCESS_ANSWERS[number];

export interface PersonalAccessAttention extends PersonalAccessRequest {
  /** The client's name as the person knows it (Claude Code, Codex); the client's id when it is none the Host installs. */
  readonly client_title: string;
}

const PERSONAL_SCOPE: PermissionScope = { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID };
const PERSONAL_SCOPE_KEY = permissionScopeKey(PERSONAL_SCOPE);
const PERSONAL_SUBJECT_KEY = `space:${PERSONAL_SPACE_PROJECT_ID}`;
const SPACE_USE_PREFIX = capability.spaceUse("");

/** What the card on the person's page lists: the outside clients waiting to use the personal space, named as the person knows them. */
export function personalAccessAttention(host: Pick<HostAuthorizationAccess, "permissions">, integrations: Pick<RuntimeIntegrationService, "clientDescriptors">): () => readonly PersonalAccessAttention[] {
  return () => {
    const clients = integrations.clientDescriptors();
    return (host.permissions?.personalRequests.pending() ?? []).map(request => ({
      ...request,
      client_title: clients.find(client => client.id === request.client_id)?.title ?? request.client_id,
    }));
  };
}

/**
 * Stores the person's answer to a waiting card in the permission service (S-mcp-personal-binding). "allow" turns the client's switch on in the
 * personal space, a lasting allow the person can take back on the permissions page; "conversation" lets the one Runtime session the card named
 * in, held in memory only; "deny" is a lasting deny, so the client is refused without asking again until the person turns its switch on.
 * The card is taken once, after the request checks and before the first write: an answer to a card that is no longer waiting (answered,
 * expired, raced by a second press) or naming another conversation than the card's is refused and changes nothing.
 */
export async function answerPersonalAccess(host: HostAuthorizationAccess, clientId: string, answer: PersonalAccessAnswer,
  conversationId: string | null, control: { beforeEffect(): void | Promise<void>; assertCurrent(): void }, requestId: string) {
  const service = host.permissions?.service, requests = host.permissions?.personalRequests;
  if (!service || !requests) throw new ActionError("actions.service_unavailable", "Personal access service unavailable", { text_key: "common.error.unavailable" });
  const person = settingsPerson(PERSONAL_SPACE_PROJECT_ID), subjectKey = clientSubjectKey(clientId);
  await control.beforeEffect();
  control.assertCurrent();
  const request = requests.take(clientId, requestId, conversationId ?? (answer === "conversation" ? "" : undefined));
  if (!request) throw mcpErrors.grant_invalid("Personal access request no longer pending", { key: "workbench.personal.error.request-expired" });
  try {
    if (answer === "allow") await service.patchToggle(person, { scope: PERSONAL_SCOPE, subjectKey, capability: capability.clientUse, enabled: true });
    else if (answer === "conversation") {
      await service.recordGrant(person, {
        scope: PERSONAL_SCOPE, subjectKey, capability: capability.clientUse, origin: "explicit_grant", effect: "allow",
        source: "approval_card", lifespan: "conversation", conversation_id: request.conversation_id!,
      });
    } else {
      await service.recordGrant(person, { scope: PERSONAL_SCOPE, subjectKey, capability: capability.clientUse, origin: "explicit_grant", effect: "deny", source: "approval_card" });
    }
  } catch (error) {
    requests.restore(request);
    throw error;
  }
  return { client_id: clientId, answer };
}

/** `POST /api/settings/mcp/personal-access`: the person answers the card. Only the local management entry reaches it, never a plugin page. */
export async function handlePersonalAccessHttp(request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined,
  host: HostAuthorizationAccess & HostProjects, accountCurrent?: () => void): Promise<boolean> {
  if (url.pathname !== "/api/settings/mcp/personal-access") return false;
  if (!homeDirectory) { sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Personal access requires Home", { text_key: "common.error.invalid" })); return true; }
  if (request.method !== "POST") { writeLocalJson(response, 405, { error: "Method not allowed" }); return true; }
  const control = authorizationSettingsControl(request, response, host, accountCurrent);
  try {
    control.assertCurrent();
    if (!webManagementAuthenticated(request)) {
      throw new ActionError("actions.forbidden", "Only the person may answer an access request", { text_key: "common.error.forbidden" });
    }
    const input = await readLocalWebBody(request);
    const { client_id: clientId, request_id: requestId, answer, conversation_id: conversationId } = input;
    if (Object.keys(input).some(key => !["client_id", "request_id", "answer", "conversation_id"].includes(key))
      || typeof requestId !== "string" || !requestId.trim() || typeof clientId !== "string"
      || !isExternalRuntimeClient(clientId) || !PERSONAL_ACCESS_ANSWERS.includes(answer as PersonalAccessAnswer)
      || (conversationId !== undefined && conversationId !== null && (typeof conversationId !== "string" || !conversationId.trim()))
      || (answer === "conversation" && typeof conversationId !== "string")) {
      throw mcpErrors.grant_invalid("Invalid personal access decision", { key: "common.error.invalid" });
    }
    const result = await answerPersonalAccess(host, clientId, answer as PersonalAccessAnswer,
      typeof conversationId === "string" ? conversationId : null, control, requestId);
    control.assertCurrent();
    sendLocalWebJson(response, 200, result);
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  } finally {
    control.dispose();
  }
  return true;
}

export interface PersonalCrossSpaceProject {
  readonly project_id: string;
  readonly display_name: string;
  readonly enabled: boolean;
}

export interface PersonalCrossSpaceSettings {
  readonly enabled: boolean;
  readonly all_projects: boolean;
  readonly project_ids: string[];
  readonly projects: PersonalCrossSpaceProject[];
}

const personCaller = (): PermissionCaller => ({ principal: { kind: "human", entry: "workbench" }, project_id: PERSONAL_SPACE_PROJECT_ID });
const personReadCaller = (): ActionCallContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: PERSONAL_SPACE_PROJECT_ID, permissions: [],
});

/**
 * Reads the Personal Space's cross-space switch and ticked projects solely from `UnifiedPermissionService` (D-13).
 * Stored under `scope: "partition:personal"`, `subjectKey: "space:personal"`:
 * - master switch: `space:cross`
 * - all personal projects: `space:use:all`
 * - per-project ticks: `space:use:<projectId>`
 */
export async function readPersonalCrossSpaceSettings(
  service: UnifiedPermissionService,
  partitions: readonly { readonly project_id: string; readonly display_name: string }[],
): Promise<PersonalCrossSpaceSettings> {
  const page = await service.listGrants(personReadCaller(), {
    scopeKey: PERSONAL_SCOPE_KEY, subjectKey: PERSONAL_SUBJECT_KEY, capabilityPrefix: "space:", effect: "allow",
  }, { page_size: Number.MAX_SAFE_INTEGER });
  const denied = await service.listGrants(personReadCaller(), {
    scopeKey: PERSONAL_SCOPE_KEY, subjectKey: PERSONAL_SUBJECT_KEY, capabilityPrefix: "space:", effect: "deny",
  }, { page_size: Number.MAX_SAFE_INTEGER });
  const deniedSet = new Set(denied.items.map(row => row.capability));
  const allowedSet = new Set(page.items.map(row => row.capability).filter(cap => !deniedSet.has(cap)));
  const enabled = allowedSet.has(capability.spaceCross);
  const allProjects = allowedSet.has(capability.spaceUse("all"));
  const userProjects = partitions.filter(row => row.project_id !== PERSONAL_SPACE_PROJECT_ID);
  const projects: PersonalCrossSpaceProject[] = userProjects.map(project => ({
    project_id: project.project_id,
    display_name: project.display_name,
    enabled: allowedSet.has(capability.spaceUse(project.project_id)),
  }));
  const projectIds = projects.filter(row => row.enabled).map(row => row.project_id);
  return { enabled, all_projects: allProjects, project_ids: projectIds, projects };
}

/**
 * Updates the Personal Space's cross-space switch and ticked projects in `UnifiedPermissionService` (D-13).
 * Turning off `enabled`, `all_projects`, or any project immediately triggers `onRevoked` (C-09).
 * All input fields are validated before the first write, and `beforeEffect()` is checked before every write
 * so mid-request session revocation or account switch halts all remaining toggles (`C-09`).
 * What is taken away is written first and the switch itself is turned on last, so nothing is open on the way that is not asked for.
 * `join` lets one project in, and that one only: with the switch off, what was ticked before does not come back with it.
 */
export async function updatePersonalCrossSpaceSettings(
  service: UnifiedPermissionService,
  partitions: readonly { readonly project_id: string; readonly display_name: string }[],
  body: Record<string, unknown>,
  beforeEffect?: () => void,
): Promise<PersonalCrossSpaceSettings> {
  const caller = personCaller();
  const knownIds = new Set(partitions.filter(row => row.project_id !== PERSONAL_SPACE_PROJECT_ID).map(row => row.project_id));

  let desiredEnabled: boolean | undefined;
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") throw new ActionError("actions.input_invalid", "enabled must be a boolean", { text_key: "common.error.invalid" });
    desiredEnabled = body.enabled;
  }
  let desiredAllProjects: boolean | undefined;
  if (body.all_projects !== undefined) {
    if (typeof body.all_projects !== "boolean") throw new ActionError("actions.input_invalid", "all_projects must be a boolean", { text_key: "common.error.invalid" });
    desiredAllProjects = body.all_projects;
  }
  let desiredProjects: Set<string> | undefined;
  if (body.project_ids !== undefined) {
    if (!Array.isArray(body.project_ids) || body.project_ids.some(id => typeof id !== "string" || !id.trim())) {
      throw new ActionError("actions.input_invalid", "project_ids must be an array of project ids", { text_key: "common.error.invalid" });
    }
    desiredProjects = new Set<string>();
    for (const raw of body.project_ids as string[]) {
      const id = raw.trim();
      if (id === PERSONAL_SPACE_PROJECT_ID || id === "all") throw new ActionError("actions.input_invalid", "project_ids must not name a reserved space id", { text_key: "common.error.invalid" });
      if (!knownIds.has(id)) throw new ActionError("actions.missing", "project to allow across spaces was not found", { text_key: "common.error.not-found" });
      desiredProjects.add(id);
    }
  }
  // A list alone replaces the full selection. With a boolean it changes only the named projects.
  const group = desiredProjects !== undefined && body.project_enabled !== undefined;
  if (desiredProjects && (body.project_id !== undefined || (group && typeof body.project_enabled !== "boolean"))) {
    throw new ActionError("actions.input_invalid", "Expected a project selection or a single project toggle", { text_key: "common.error.invalid" });
  }
  let singleToggle: { readonly id: string; readonly enabled: boolean } | undefined;
  if (!group && (body.project_id !== undefined || body.project_enabled !== undefined)) {
    if (typeof body.project_id !== "string" || !body.project_id.trim() || typeof body.project_enabled !== "boolean") {
      throw new ActionError("actions.input_invalid", "a single toggle needs project_id and a boolean project_enabled", { text_key: "common.error.invalid" });
    }
    const id = body.project_id.trim();
    if (id === PERSONAL_SPACE_PROJECT_ID || id === "all") throw new ActionError("actions.input_invalid", "project_id must not name a reserved space id", { text_key: "common.error.invalid" });
    if (body.project_enabled && !knownIds.has(id)) throw new ActionError("actions.missing", "project to allow across spaces was not found", { text_key: "common.error.not-found" });
    singleToggle = { id, enabled: body.project_enabled };
  }

  if (body.join !== undefined) {
    const id = typeof body.join === "string" ? body.join.trim() : "";
    if (!id || id === PERSONAL_SPACE_PROJECT_ID || id === "all" || Object.keys(body).length > 1) throw new ActionError("actions.input_invalid", "join names one project and comes alone", { text_key: "common.error.invalid" });
    if (!knownIds.has(id)) throw new ActionError("actions.missing", "project to allow across spaces was not found", { text_key: "common.error.not-found" });
    if ((await readPersonalCrossSpaceSettings(service, partitions)).enabled) singleToggle = { id, enabled: true };
    else { desiredEnabled = true; desiredAllProjects = false; desiredProjects = new Set([id]); }
  }

  const toggle = async (cap: string, enabled: boolean) => {
    beforeEffect?.();
    return service.patchToggle(caller, {
      scope: PERSONAL_SCOPE, subjectKey: PERSONAL_SUBJECT_KEY, capability: cap, enabled,
    });
  };

  // Close before changing the list. Reopen last so an interrupted request cannot restore a wider saved selection.
  if (desiredEnabled === false) await toggle(capability.spaceCross, false);
  if (desiredAllProjects === false) await toggle(capability.spaceUse("all"), false);
  if (desiredProjects && group) {
    for (const id of desiredProjects) await toggle(capability.spaceUse(id), body.project_enabled === true);
  } else if (desiredProjects) {
    beforeEffect?.();
    const existing = await service.listGrants(personReadCaller(), {
      scopeKey: PERSONAL_SCOPE_KEY, subjectKey: PERSONAL_SUBJECT_KEY, capabilityPrefix: SPACE_USE_PREFIX, effect: "allow",
    }, { page_size: Number.MAX_SAFE_INTEGER });
    for (const row of existing.items) {
      const id = row.capability.slice(SPACE_USE_PREFIX.length);
      if (id === "all") continue;
      if (!desiredProjects.has(id)) await toggle(row.capability, false);
    }
    for (const id of desiredProjects) await toggle(capability.spaceUse(id), true);
  }
  if (singleToggle !== undefined) await toggle(capability.spaceUse(singleToggle.id), singleToggle.enabled);
  if (desiredAllProjects === true) await toggle(capability.spaceUse("all"), true);
  if (desiredEnabled === true) await toggle(capability.spaceCross, true);
  beforeEffect?.();
  return readPersonalCrossSpaceSettings(service, partitions);
}

export const PERSONAL_ACCESS_SETTINGS_PROVIDER_ID = "system.personal-access";

interface PersonalAccessSettingsEntry {
  readonly service: UnifiedPermissionService;
  readonly partitions: readonly { readonly project_id: string; readonly display_name: string }[];
  readonly assertCurrent: () => void;
}

const personalAccessDoor = webEntryDoor<PersonalAccessSettingsEntry>("personal-access");

export const personalAccessSettingsActions = {
  setCrossSpace: personalAccessDoor.define({
    capability_id: "personal_access.cross_space.set",
    title: "Update personal cross-space access settings",
    description: "Choose which projects can share access with Personal Space. Pass project_ids to replace the selection, or pair project_enabled with project_id or project_ids to change only those projects. Pass join alone to include one project without restoring old selections when access is off.",
    scope: "home",
    effect: "local_write",
    input_schema: {
      type: "object",
      properties: {
        enabled: { type: "boolean" },
        all_projects: { type: "boolean" },
        project_ids: { type: "array", items: { type: "string" } },
        project_id: { type: "string" },
        project_enabled: { type: "boolean" },
        join: { type: "string" },
      },
    },
  }, async (entry, input, caller) => {
    const check = () => {
      assertCallerCurrent(caller);
      entry.assertCurrent();
    };
    check();
    await caller.beforeEffect();
    return updatePersonalCrossSpaceSettings(entry.service, entry.partitions, input as Record<string, unknown>, check);
  }),
};

export function personalAccessSettingsProvider(): ActionProviderRegistration {
  return webEntryProvider(
    PERSONAL_ACCESS_SETTINGS_PROVIDER_ID,
    "跨空间权限",
    Object.values(personalAccessSettingsActions),
    { owner: "workbench", key: "workbench.provider.personal-access" },
  );
}

/**
 * `GET /api/settings/personal/cross-space` and `POST /api/settings/personal/cross-space` (D-13):
 * Personal Space › Space Settings cross-space switch backed solely by `UnifiedPermissionService`.
 * Human-only via trusted workbench control token (C-05); plugin pages and unauthenticated callers are refused.
 */
export async function handlePersonalCrossSpaceHttp(context: WebRequestContext): Promise<boolean> {
  const { request, response, url, serverOptions, localHost: host } = context;
  if (url.pathname !== "/api/settings/personal/cross-space") return false;
  const control = authorizationSettingsControl(request, response, host, serverOptions.assertAccountCurrent);
  try {
    control.assertCurrent();
    if (pluginPageRequest(request) || !webManagementAuthenticated(request)) {
      throw new ActionError("actions.forbidden", "only the person, in the personal space settings, may read or change cross-space use", { text_key: "common.error.forbidden" });
    }
    const service = host.permissions?.service;
    const home = serverOptions.homeDirectory;
    if (!service || !home) throw new ActionError("actions.service_unavailable", "personal cross-space settings are unavailable", { text_key: "common.error.unavailable" });
    const partitions = await context.composition.withCatalog({ homeDirectory: home }, catalog => visibleProjects(catalog.homeDirectory, catalog.listPartitions()));
    if (request.method === "GET") {
      const state = await readPersonalCrossSpaceSettings(service, partitions);
      control.assertCurrent();
      sendLocalWebJson(response, 200, state);
      return true;
    }
    if (request.method === "POST") {
      const body = await readLocalWebBody(request);
      control.assertCurrent();
      const state = await personalAccessDoor.invoke({
        host,
        request,
        entry: { service, partitions, assertCurrent: control.assertCurrent },
        signal: responseAbortSignal(response),
        assertCurrent: control.assertCurrent,
      }, personalAccessSettingsActions.setCrossSpace.definition, body as { enabled?: boolean; all_projects?: boolean; project_ids?: string[]; project_id?: string; project_enabled?: boolean; join?: string });
      control.assertCurrent();
      sendLocalWebJson(response, 200, state);
      return true;
    }
    writeLocalJson(response, 405, { error: "Method not allowed" });
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  } finally {
    control.dispose();
  }
  return true;
}
