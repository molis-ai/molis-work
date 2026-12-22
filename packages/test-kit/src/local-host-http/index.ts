import { randomUUID } from "node:crypto";
import type { ActionReference, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * A request the Host's local HTTP interface refused: its status, the stable `code` when the reply carries one, and its own words.
 * Made with `localHostHttpError`, recognised with `isLocalHostHttpError` (a plain `Error` with these fields; the gates allow no new
 * Error subclass, and an owner's failures are codes, which a refusal of the Host's own already carries).
 */
export interface LocalHostHttpError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly method: string;
  readonly path: string;
}

const REFUSAL = Symbol.for("molis-work.test-kit.local-host-http-refusal");

export function localHostHttpError(status: number, code: string | undefined, message: string, method: string, path: string): LocalHostHttpError {
  return Object.assign(new Error(message), { name: "LocalHostHttpError", status, code, method, path, [REFUSAL]: true as const });
}

export function isLocalHostHttpError(error: unknown): error is LocalHostHttpError {
  return error instanceof Error && (error as { [REFUSAL]?: unknown })[REFUSAL] === true;
}

export interface LocalHostHttpOptions {
  /** The Host's own origin, for example `http://127.0.0.1:4173`. */
  readonly origin: string;
  /** The control token of that Host's Home. */
  readonly controlToken: string;
  /** Defaults to the `fetch` of the moment the client is made; see `LocalHostHttpClient`. */
  readonly fetch?: typeof fetch;
}

/**
 * The person's side of the Host's local HTTP interface, as the settings pages call it. Every mutating request carries what the
 * Host's gate asks for: its own origin, JSON, the Home's control token and a fresh one-time key. Reads carry none of them.
 * The client keeps the `fetch` it was made with, so a test that later replaces `globalThis.fetch` to stand in for an upstream
 * service does not intercept its requests to the Host.
 */
export class LocalHostHttpClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: LocalHostHttpOptions) {
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  get origin(): string { return this.options.origin; }

  get<T = unknown>(path: string): Promise<T> { return this.send<T>("GET", path); }
  post<T = unknown>(path: string, body: unknown): Promise<T> { return this.send<T>("POST", path, body); }
  delete<T = unknown>(path: string, body?: unknown): Promise<T> { return this.send<T>("DELETE", path, body); }

  private async send<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (method !== "GET") {
      headers.origin = this.options.origin;
      headers["content-type"] = "application/json";
      headers["x-molis-work-control-token"] = this.options.controlToken;
      headers["x-molis-work-idempotency-key"] = randomUUID();
    }
    let response: Response, text: string;
    // A request that never got an answer (a reset connection, a refused port) names itself, so a failure says which call it was.
    try {
      response = await this.fetchImpl(this.options.origin + path, {
        method, headers, redirect: "error", ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      text = await response.text();
    } catch (cause) {
      throw new Error(`${method} ${path} got no answer: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    }
    let reply: unknown;
    try { reply = text === "" ? undefined : JSON.parse(text); } catch { reply = undefined; }
    if (!response.ok) {
      const refusal = reply && typeof reply === "object" ? reply as { error?: unknown; code?: unknown } : {};
      throw localHostHttpError(response.status, typeof refusal.code === "string" ? refusal.code : undefined,
        typeof refusal.error === "string" ? refusal.error : `HTTP ${response.status} ${method} ${path}`, method, path);
    }
    return reply as T;
  }
}

/** What the order of a grant set depends on: the action's identity, its provider, and what it needs before it works. */
export type GrantOrderView = Pick<ActionView, "capability_id"> & {
  readonly provider: Pick<ActionView["provider"], "provider_id">;
  readonly action: Pick<ActionView["action"], "required_actions" | "required_roles" | "required_scene" | "input_type" | "output_type">;
};

const label = (view: GrantOrderView) => `${view.capability_id}`;

/**
 * The order in which the Host accepts a set of grants: each view after every view in the set that it names in `required_actions`
 * (matched on capability and version, and on the provider when the reference pins one) or matches in `required_roles`, and a view
 * that needs a scene binding after the views that do not, since the function bound to the scene is an ordinary action. A dependency
 * wins over that preference, and the order otherwise stays as given. A view the set holds more than once (the same object) is taken
 * once, at its first place: a repeat is not a cycle. A cycle throws: the Host would refuse it too (`actions.dependency_cycle`).
 */
export function orderGrantViews<View extends GrantOrderView>(given: readonly View[]): View[] {
  const views = [...new Set(given)];
  const needs = new Map<View, readonly View[]>(views.map(view => [view, [
    ...(view.action.required_actions ?? []).flatMap(reference =>
      views.filter(other => other.capability_id === reference.capability_id
        && (!reference.provider_id || other.provider.provider_id === reference.provider_id))),
    ...(view.action.required_roles ?? []).flatMap(role =>
      views.filter(other => other !== view && other.action.input_type === role.input_type && other.action.output_type === role.output_type)),
  ]]));
  const placed = new Set<View>();
  const ordered: View[] = [];
  while (ordered.length < views.length) {
    const ready = views.filter(view => !placed.has(view) && needs.get(view)!.every(dependency => placed.has(dependency)));
    const next = ready.find(view => !view.action.required_scene) ?? ready[0];
    if (!next) throw new Error(`Grant set has a dependency cycle among: ${views.filter(view => !placed.has(view)).map(label).join(", ")}`);
    placed.add(next);
    ordered.push(next);
  }
  return ordered;
}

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
  readonly provider_id: string;
  readonly enabled: boolean;
}

/** One row of the access page: the action as the client may see it, and what the permission service answers for it now. */
export interface McpActionAccessEntry {
  readonly capability_id: string;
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
  client_id: scope.clientId, project_id: scope.projectId, capability_id: action.capability_id,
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
      const action = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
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
