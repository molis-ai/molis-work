import type { ActionReference, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLocalHostHttpError, localHostHttpError, type LocalHostHttpClient } from "./client.js";
import { orderGrantViews } from "./order.js";

/*
 * The Host's management routes a test calls the way the settings pages do. Each route string names the file that owns it, so a
 * renamed route fails loudly (404) in every test that uses it, and the owner is one search away.
 */
/** apps/local-host/src/web-mcp-action-settings.ts */
const MCP_ACTION_SETTINGS = "/api/settings/mcp/actions";
/** apps/local-host/src/web-project-settings.ts */
const PROJECT_SETTINGS = "/api/settings/projects";
const PROJECT_PLUGIN_SETTINGS = "/api/settings/project-plugins";

/** An action as the access route names it: capability, version and provider. The allow itself is kept by the action's id. */
export type GrantedAction = ActionReference & { readonly provider_id: string };

export interface McpGrantScope {
  readonly clientId: string;
  /** `null` is the Home. */
  readonly projectId: string | null;
}

/** What the route answers for one action turned on or off. */
export interface McpActionGrantRow {
  readonly client_id: string;
  readonly project_id: string | null;
  readonly capability_id: string;
  readonly version: number;
  readonly provider_id: string;
  readonly enabled: boolean;
}

/** One row of the access page: the action as the client may see it, and what the permission service answers for it now. */
export interface McpActionAccessEntry {
  readonly capability_id: string;
  readonly version: number;
  readonly provider_id: string;
  readonly status: string;
  readonly reason?: string;
  readonly can_enable: boolean;
  readonly can_revoke: boolean;
}

export interface McpActionAccess {
  readonly client_id: string;
  readonly project_id: string | null;
  /** An outside client's switch in the space; null for the built-in Agent or the Home. */
  readonly client_switch: boolean | null;
  readonly actions: readonly ActionView[];
  readonly entries: readonly McpActionAccessEntry[];
}

const body = (scope: McpGrantScope, action: GrantedAction, enabled: boolean) => ({
  client_id: scope.clientId, project_id: scope.projectId, capability_id: action.capability_id, version: action.version,
  provider_id: action.provider_id, enabled,
});

const outside = (clientId: string) => !clientId.startsWith("agent:");

/** Turn an outside client's switch in one space on or off, as the person does on the access page (batch 113 BLIND-14). */
export function setMcpClientSwitch(client: LocalHostHttpClient, input: { readonly clientId: string; readonly projectId: string; readonly on: boolean }) {
  return client.post<{ client_id: string; project_id: string; client_switch: boolean }>(MCP_ACTION_SETTINGS,
    { client_id: input.clientId, project_id: input.projectId, client_switch: input.on });
}

/**
 * Allow one action (and each of `with`) the way the person does: an outside client's switch in the space is turned on first, as the page
 * offers it before any action of the space.
 */
export async function grantMcpAction(client: LocalHostHttpClient, input: McpGrantScope & { readonly action: GrantedAction; readonly with?: readonly GrantedAction[] }): Promise<McpActionGrantRow> {
  if (input.projectId && outside(input.clientId)) await setMcpClientSwitch(client, { clientId: input.clientId, projectId: input.projectId, on: true });
  const saved = await client.post<McpActionGrantRow>(MCP_ACTION_SETTINGS, body(input, input.action, true));
  for (const peer of input.with ?? []) await client.post<McpActionGrantRow>(MCP_ACTION_SETTINGS, body(input, peer, true));
  return saved;
}

/** Turn one action off through the same route: an explicit refusal of that action alone. */
export function revokeMcpAction(client: LocalHostHttpClient, input: McpGrantScope & { readonly action: GrantedAction }): Promise<McpActionGrantRow> {
  return client.post<McpActionGrantRow>(MCP_ACTION_SETTINGS, body(input, input.action, false));
}

/**
 * Allow a set of actions of a directory the way a person would on the access page: the client's switch in the space first, then one
 * request each, in dependency order (`orderGrantViews`), Home actions for the Home. A refusal is the Host's own and names the action it
 * refused; nothing after it is sent.
 */
export async function grantMcpActions(client: LocalHostHttpClient, input: McpGrantScope & { readonly actions: readonly ActionView[] }): Promise<McpActionGrantRow[]> {
  if (input.projectId && outside(input.clientId)) await setMcpClientSwitch(client, { clientId: input.clientId, projectId: input.projectId, on: true });
  const saved: McpActionGrantRow[] = [];
  for (const view of orderGrantViews(input.actions)) {
    try {
      const scope = { clientId: input.clientId, projectId: view.action.scope === "home" ? null : input.projectId };
      const action = { capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id };
      saved.push(await client.post<McpActionGrantRow>(MCP_ACTION_SETTINGS, body(scope, action, true)));
    } catch (error) {
      if (!isLocalHostHttpError(error)) throw error;
      throw localHostHttpError(error.status, error.code, `${view.capability_id}: ${error.message}`, error.method, error.path);
    }
  }
  return saved;
}

/** What a client may see and use in a scope, and the permission service's answer for each action. */
export function readMcpActionAccess(client: LocalHostHttpClient, scope: McpGrantScope): Promise<McpActionAccess> {
  return client.get<McpActionAccess>(`${MCP_ACTION_SETTINGS}?client_id=${encodeURIComponent(scope.clientId)}&project_id=${encodeURIComponent(scope.projectId ?? "")}`);
}

export interface CreatedProject {
  readonly project_id: string;
  readonly display_name: string;
  readonly database_path: string;
}

/** Create a project in the Home's catalog as the person confirming it. */
export async function createProject(client: LocalHostHttpClient, displayName: string): Promise<CreatedProject> {
  const created = await client.post<{ project: CreatedProject }>(PROJECT_SETTINGS, { display_name: displayName, user_confirmed: true });
  return { project_id: created.project.project_id, display_name: created.project.display_name, database_path: created.project.database_path };
}

/** Observe the revision the project settings page writes from, without opening the project. */
export async function projectPluginRevision(client: Pick<LocalHostHttpClient, "get">, projectId: string): Promise<string> {
  const { projects } = await client.get<{ projects: Array<{ project_id: string; revision?: string }> }>(PROJECT_PLUGIN_SETTINGS);
  const revision = projects.find(project => project.project_id === projectId)?.revision;
  if (!revision) throw new Error(`Project plugin membership is unavailable for ${projectId}`);
  return revision;
}

/** Install a bundled plugin in a project; answers the project's plugins after the change. */
export async function addProjectPlugin(client: LocalHostHttpClient, projectId: string, pluginId: string): Promise<string[]> {
  const expected_revision = await projectPluginRevision(client, projectId);
  return (await client.post<{ plugins: string[] }>(`${PROJECT_SETTINGS}/${encodeURIComponent(projectId)}/plugins`, { plugin_id: pluginId, expected_revision })).plugins;
}
