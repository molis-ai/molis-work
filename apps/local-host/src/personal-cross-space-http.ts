import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey, type PermissionCaller, type PermissionScope, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { readLocalWebBody, respondLocalWebRefusal, sendLocalWebJson } from "./web-http.js";
import { readErrorWord } from "./ui-error-words.js";
import type { WebRequestContext } from "./web-route-table.js";
import { webManagementAuthenticated } from "./web-sessions.js";

const PERSONAL_SCOPE: PermissionScope = { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID };
const PERSONAL_SCOPE_KEY = permissionScopeKey(PERSONAL_SCOPE);
const PERSONAL_SUBJECT_KEY = `space:${PERSONAL_SPACE_PROJECT_ID}`;
const SPACE_USE_PREFIX = capability.spaceUse("");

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

export interface PersonalCrossSpaceUpdate {
  readonly enabled?: boolean;
  readonly all_projects?: boolean;
  readonly project_ids?: readonly string[];
  readonly project_id?: string;
  readonly project_enabled?: boolean;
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
    scopeKey: PERSONAL_SCOPE_KEY,
    subjectKey: PERSONAL_SUBJECT_KEY,
    capabilityPrefix: "space:",
    effect: "allow",
  }, { page_size: Number.MAX_SAFE_INTEGER });
  const denied = await service.listGrants(personReadCaller(), {
    scopeKey: PERSONAL_SCOPE_KEY,
    subjectKey: PERSONAL_SUBJECT_KEY,
    capabilityPrefix: "space:",
    effect: "deny",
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
  let singleToggle: { readonly id: string; readonly enabled: boolean } | undefined;
  if (body.project_id !== undefined || body.project_enabled !== undefined) {
    if (typeof body.project_id !== "string" || !body.project_id.trim() || typeof body.project_enabled !== "boolean") {
      throw new ActionError("actions.input_invalid", "a single toggle needs project_id and a boolean project_enabled", { text_key: "common.error.invalid" });
    }
    const id = body.project_id.trim();
    if (id === PERSONAL_SPACE_PROJECT_ID || id === "all") throw new ActionError("actions.input_invalid", "project_id must not name a reserved space id", { text_key: "common.error.invalid" });
    if (body.project_enabled && !knownIds.has(id)) throw new ActionError("actions.missing", "project to allow across spaces was not found", { text_key: "common.error.not-found" });
    singleToggle = { id, enabled: body.project_enabled };
  }

  const toggle = async (cap: string, enabled: boolean) => {
    beforeEffect?.();
    return service.patchToggle(caller, {
      scope: PERSONAL_SCOPE, subjectKey: PERSONAL_SUBJECT_KEY, capability: cap, enabled,
    });
  };

  if (desiredEnabled !== undefined) await toggle(capability.spaceCross, desiredEnabled);
  if (desiredAllProjects !== undefined) await toggle(capability.spaceUse("all"), desiredAllProjects);
  if (desiredProjects !== undefined) {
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
  beforeEffect?.();
  return readPersonalCrossSpaceSettings(service, partitions);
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
    const partitions = await context.composition.withCatalog({ homeDirectory: home }, catalog => catalog.listPartitions());
    if (request.method === "GET") {
      const state = await readPersonalCrossSpaceSettings(service, partitions);
      control.assertCurrent();
      sendLocalWebJson(response, 200, state);
      return true;
    }
    if (request.method === "POST") {
      const body = await readLocalWebBody(request);
      control.assertCurrent();
      const state = await updatePersonalCrossSpaceSettings(service, partitions, body, () => control.assertCurrent());
      control.assertCurrent();
      sendLocalWebJson(response, 200, state);
      return true;
    }
    sendLocalWebJson(response, 405, { error: readErrorWord("common.error.method-not-allowed") });
  } catch (error) {
    if (!response.destroyed) respondLocalWebRefusal({ respond: (status, body) => sendLocalWebJson(response, status, body) }, error);
  }
  return true;
}
