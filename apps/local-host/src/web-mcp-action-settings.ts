import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionCallContext, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { mcpErrors } from "./mcp-errors.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { readLocalWebBody as readBody, sendLocalWebJson as sendJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { renderMcpAccessRows } from "@molis-ai/molis-work-app-workbench";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readText } from "@molis-ai/molis-work-host-base";
import { readMcpActionAccess, settingsReader } from "./mcp-action-access.js";
import { actionClientAudience, actionClientPrincipal, clientActionScope, clientCheck, clientSubjectKey, isHostAgentClient, mcpActionGrantKey, openByDefault, settingsPerson } from "./mcp-client-calls.js";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { recordGrantChanges } from "./observation-grants.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";

type ActionChange = ExactActionReference & { readonly enabled: boolean };
type SettingsControl = { beforeEffect(): void | Promise<void>; assertCurrent(): void };

function readActionChange(input: Record<string, unknown>): ActionChange {
  const keys = ["client_id", "project_id", "capability_id", "provider_id", "enabled"];
  const { capability_id, provider_id, enabled } = input;
  if (Object.keys(input).some(key => !keys.includes(key)) || typeof capability_id !== "string" || !capability_id.trim() || typeof provider_id !== "string"
    || !provider_id.trim() || typeof enabled !== "boolean") {
    throw mcpErrors.grant_invalid("Expected an action and a grant decision", { key: "workbench.mcp-access.error.choose-action" });
  }
  return { capability_id, provider_id, enabled };
}

const serviceOf = (host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects): UnifiedPermissionService => {
  const service = host.permissions?.service;
  if (!service) throw new ActionError("actions.service_unavailable", "Grant service unavailable", { text_key: "workbench.mcp-access.error.grant-unavailable" });
  return service;
};

/**
 * Turns one action of a client on or off (batch 113 BLIND-14, user 12-06 「每个空间一个开关（推荐）」). On is the person's lasting allow for
 * that action, with the actions it declares it needs that are not let through yet; off is an explicit deny of that one action, every other
 * action of the space still passing on its default. Both are stored in the permission service, keyed by the action, never by its version.
 */
export async function changeMcpActionAccess(home: string, host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, caller: ActionCallContext, input: ActionChange,
  control: SettingsControl, project: () => Promise<LocalHostProjectReference | undefined>) {
  const service = serviceOf(host);
  const reference = await project();
  const projectCurrent = reference && host.holdAuthorizationProject(reference);
  const all = await host.inspectActions(caller, reference);
  const view = all.find(row => row.capability_id === input.capability_id && row.provider.provider_id === input.provider_id
    && row.action.scope === (caller.project_id ? "project" : "home"));
  if (!view) throw new ActionError("actions.missing", "Grant target or provider no longer available", { text_key: "workbench.mcp-access.error.action-gone" });
  // User 12-06 §5.6: permission-free reversible system actions stay open for every client and cannot be toggled off per external tool.
  if (openByDefault(view)) throw mcpErrors.grant_invalid("Permission-free reversible action has no client switch", { key: "workbench.mcp-access.error.always-available" });
  const targets: ActionView[] = [view];
  // An outside client's Home-wide action is allowed or turned off at the Home; it runs from any space whose switch is on.
  if (input.enabled) {
    for (const needed of view.action.required_actions ?? []) {
      const matches = all.filter(row => row.capability_id === needed.capability_id
        && (!needed.provider_id || row.provider.provider_id === needed.provider_id));
      const dependency = matches.length === 1 ? matches[0] : undefined;
      if (dependency && clientCheck(service, caller, dependency).verdict !== "allow" && !targets.includes(dependency)) targets.push(dependency);
    }
  }
  await control.beforeEffect();
  control.assertCurrent();
  projectCurrent?.();
  const person = settingsPerson(caller.project_id);
  for (const target of targets) {
    const scope = clientActionScope(target, caller);
    if (!scope) continue;
    await service.patchToggle(person, { scope, subjectKey: clientSubjectKey(caller.actor_id), capability: mcpActionGrantKey(target), enabled: input.enabled });
  }
  // The permission service keeps only the current answer, so who turned which action on or off, and when, is a work record.
  recordGrantChanges(home, settingsReader(caller.project_id), targets.map(target => ({ fact: "grants.mcp", change: input.enabled ? "granted" : "revoked",
    project_id: caller.project_id, subjects: [{ kind: "action_client", id: caller.actor_id }, { kind: "action", id: target.capability_id }],
    detail: { provider_id: target.provider.provider_id, enabled: input.enabled } })));
  return { client_id: caller.actor_id, project_id: caller.project_id, capability_id: view.capability_id, 
    provider_id: view.provider.provider_id, enabled: input.enabled };
}

/**
 * The person's switch for an outside client in one space (`client:use`). On, the client is an enabled part of the space: its reads and ordinary
 * writes pass, a send out or a deletion waits for the person's allow of that action (C-08). Off, every call of the client there is refused at
 * its next check, before anything is written (C-09).
 */
export async function changeMcpClientSwitch(home: string, host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, clientId: string, projectId: string, on: boolean, control: SettingsControl,
  project: () => Promise<LocalHostProjectReference | undefined>) {
  if (isHostAgentClient(clientId)) throw mcpErrors.grant_invalid("The built-in Agent has no switch to turn on", { key: "workbench.mcp-access.host-agent-no-switch" });
  const service = serviceOf(host);
  const reference = await project();
  if (!reference) throw new ActionError("actions.missing", "Selected project missing", { text_key: "workbench.mcp-access.project-gone" });
  const projectCurrent = host.holdAuthorizationProject(reference);
  await control.beforeEffect();
  control.assertCurrent();
  projectCurrent();
  await service.patchToggle(settingsPerson(projectId), { scope: { kind: "partition", partitionId: projectId }, subjectKey: clientSubjectKey(clientId),
    capability: capability.clientUse, enabled: on });
  recordGrantChanges(home, settingsReader(projectId), [{ fact: "grants.mcp", change: on ? "granted" : "revoked", project_id: projectId,
    subjects: [{ kind: "action_client", id: clientId }], detail: { switch: "client:use", enabled: on } }]);
  return { client_id: clientId, project_id: projectId, client_switch: on };
}

/** Called only behind the local Web origin/control-token gate. Clients cannot authorize themselves. */
export async function handleMcpActionSettingsHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  homeDirectory: string | undefined, host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, withCatalog: LocalWebCatalogRunner, accountCurrent?: () => void): Promise<boolean> {
  if (url.pathname !== "/api/settings/mcp/actions") return false;
  if (!homeDirectory) { sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "MCP settings require Home", { text_key: "common.error.invalid" })); return true; }
  if (request.method !== "GET" && request.method !== "POST") { writeLocalJson(response, 405, { error: "Method not allowed" }); return true; }
  const control = authorizationSettingsControl(request, response, host, accountCurrent);
  try {
    control.assertCurrent();
    const input = request.method === "POST" ? await readBody(request) : Object.fromEntries(url.searchParams);
    const clientId = input.client_id;
    const projectId = input.project_id === null || input.project_id === "" || input.project_id === undefined ? null : input.project_id;
    if (typeof clientId !== "string" || !clientId.trim() || (projectId !== null && (typeof projectId !== "string" || !projectId.trim()))) {
      throw mcpErrors.grant_invalid("Invalid client or grant scope", { key: "workbench.mcp-access.error.choose-scope" });
    }
    const caller: ActionCallContext = { actor_id: clientId, project_id: projectId, audience: actionClientAudience(clientId), principal: actionClientPrincipal(clientId), permissions: [] };
    let scopeMissing = false;
    const project = () => projectId ? withCatalog({ homeDirectory }, catalog => {
      try { const record = catalog.getProject(projectId); return molisWorkHostProjectReference({ projectId, databasePath: record.database_path }); }
      catch (error) { if (request.method === "GET" && (error as { code?: string }).code === "catalog.project_not_found") { scopeMissing = true; return undefined; } throw error; }
    }) : Promise.resolve(undefined);
    if (request.method === "GET") {
      const reference = await project();
      const access = await readMcpActionAccess(host, caller, reference, scopeMissing);
      sendJson(response, 200, url.searchParams.get("format") === "html" ? { html: renderMcpAccessRows({ entries: access.entries,
        query: url.searchParams.get("q") ?? "", filter: url.searchParams.get("filter") ?? "" }, { readText, escapeHtml: value => escapeHtml(String(value ?? "")) }) } : access);
      return true;
    }
    control.assertCurrent();
    if ("client_switch" in input) {
      const { client_switch: on, ...rest } = input;
      if (typeof on !== "boolean" || projectId === null || Object.keys(rest).some(key => key !== "client_id" && key !== "project_id")) {
        throw mcpErrors.grant_invalid("Expected a space and a grant decision", { key: "workbench.mcp-access.error.choose-space-switch" });
      }
      sendJson(response, 200, await changeMcpClientSwitch(homeDirectory, host, clientId, projectId, on, control, project));
      return true;
    }
    sendJson(response, 200, await changeMcpActionAccess(homeDirectory, host, caller, readActionChange(input), control, project));
  } catch (error) {
    sendLocalWebRefusal(response, error);
  }
  return true;
}
