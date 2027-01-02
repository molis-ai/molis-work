import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { WORKFLOWS_ACTIONS, WORKFLOWS_PLUGIN_ID, type RunView, type Workflow } from "@molis-ai/molis-work-plugin-workflows";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { openTestHome } from "./test-home.js";

/** Convenience permission set for test callers invoking Workflows actions (relocated out of production exports). */
export const WORKFLOWS_ACTION_PERMISSIONS = [...new Set(WORKFLOWS_ACTIONS.flatMap(definition => definition.action.permissions))];

/**
 * The Host's own provider (`HOST_PROVIDER_ID`), where the person holds what each action asks (PG-007 stage 4): a made-up host provider would give
 * the person nothing, so the page could not reach a target for a reason these files do not test.
 */
export const DESK_PROVIDER = "platform";

/** An action a step can do: `permissions` are what a caller needs to see it. */
export const deskAction = (name: string, permissions: string[], more: Partial<ActionDefinition["action"]> = {}): ActionDefinition => ({ capability_id: `fixture.desk.${name}`, operation: "command",
  action: { title: `台面 ${name}`, description: "A workflow step target", kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "agent", "mcp", "workflow"], permissions, subject_kinds: [],
    input_schema: { type: "object", properties: { title: { type: "string", minLength: 1 } }, required: ["title"] },
    output_schema: { type: "object", properties: { note: { type: "string" } }, required: ["note"] }, ...more } });

export interface DeskCall { readonly capability_id: string; readonly actor_id: string; readonly audience: string; readonly delegated_by: string | undefined; readonly title: string | undefined }

/** A real Home with one project that runs Workflows, a provider whose actions a step can do, and the page's own routes: the production path of a request. */
export async function openWorkflowsHome(t: TestContext, options: { targets?: readonly ActionDefinition[]; plugins?: readonly string[]; handle?: (capabilityId: string, input: unknown, caller: ActionExecutionContext) => unknown; /** The text model the Home is set up with answers, instead of none. */ model?: true; /** Plugins of the test's own, in every project. */ fixtures?: PluginDefinition[] } = {}) {
  const served = await openTestHome(t, { catalogPolicy: false, ...(options.model || options.fixtures ? { host: { ...(options.model ? { completeText: undefined } : {}), ...(options.fixtures ? { pluginFixtures: { project: options.fixtures } } : {}) } } : {}) });
  const project = await served.createProject("工作流", ["workflows", ...options.plugins ?? []].map(builtinPluginUuid)), projectId = project.project_id;
  const reached: DeskCall[] = [];
  const offer = (definitions: readonly ActionDefinition[]) => served.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: DESK_PROVIDER, title: "台面", kind: "system" }, definitions: [...definitions],
    handlers: definitions.map(definition => ({ ...definition, handle: async (caller: ActionExecutionContext, input: unknown) => {
      reached.push({ capability_id: definition.capability_id, actor_id: caller.actor_id, audience: caller.audience, delegated_by: caller.delegated_by, title: (input as { title?: string }).title });
      return await options.handle?.(definition.capability_id, input, caller) ?? { note: "记好了" };
    } })) });
  let withdraw = offer(options.targets ?? []);
  t.after(() => withdraw());
  const call = async <T = Record<string, unknown>>(method: "GET" | "POST", pathname: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) => {
    const response = await fetch(`${served.origin}/projects/${projectId}/api/plugins/${WORKFLOWS_PLUGIN_ID}${pathname}`, { method, headers: { origin: served.origin, "content-type": "application/json",
      "x-molis-work-control-token": served.controlToken, "x-molis-work-idempotency-key": randomUUID(), ...headers }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() as T & { code?: string; text_key?: string; text_args?: Record<string, unknown>; error?: string } };
  };
  const ok = async <T>(method: "GET" | "POST", pathname: string, body: Record<string, unknown> = {}): Promise<T> => {
    const answer = await call<T>(method, pathname, body);
    if (answer.status !== 200) throw new Error(`${method} ${pathname}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  const view = (runId: string) => ok<RunView>("GET", `/workflows/runs/${runId}`);
  /** The run once nothing carries it on: it is over, or it stands and says why. */
  const settled = async (runId: string): Promise<RunView> => {
    for (const end = Date.now() + 30_000; ; await new Promise(resolve => setTimeout(resolve, 25))) {
      const now = await view(runId);
      if (now.run.state !== "running") return now;
      if (Date.now() > end) throw new Error(`run still going: ${JSON.stringify(now.run)}`);
    }
  };
  /** What the shell asks for the platform's card on the page of Workflows (`x-molis-context-page`), or what any other headers get. */
  let page: Promise<string> | undefined;
  const cardAt = (route: string) => async (body: unknown, headers?: Record<string, string>, project_id = projectId, signal?: AbortSignal) => {
    const post = (path: string, sent: unknown, more: Record<string, string> = {}) => fetch(served.origin + path, { method: "POST", body: JSON.stringify(sent), ...(signal ? { signal } : {}), headers: { origin: served.origin, "content-type": "application/json",
      "x-molis-work-control-token": served.controlToken, "x-molis-work-idempotency-key": randomUUID(), ...more } });
    page ??= post(`/projects/${projectId}/api/host/plugin-pages`, { plugin_id: WORKFLOWS_PLUGIN_ID }).then(async response => (await response.json() as { page_id: string }).page_id);
    const page_id = await page, answer = await post(`/projects/${project_id}/api/host/${route}`, body, Object.fromEntries(Object.entries(headers ?? { "x-molis-context-page": "" }).map(([name, value]) => [name, value || page_id])));
    return { status: answer.status, body: await answer.json() as Record<string, any> };
  };
  return { ...served, project, projectId, reached, call, ok, view, settled, card: cardAt("plugin-page-send"), grantCard: cardAt("plugin-page-grant"),
    client: served.host.actionClient(project.reference),
    /** The same provider offering other definitions: a step saved before is now what `definitions` say it is. */
    reoffer: (definitions: readonly ActionDefinition[]) => { withdraw(); withdraw = offer(definitions); },
    log: (capabilityId: string) => served.host.callLog!.list(projectId).filter(row => row.capability_id === capabilityId),
    save: async (title: string, steps: readonly object[], start?: object) => (await ok<{ workflow: Workflow }>("POST", "/workflows", { title, steps, ...(start ? { start } : {}) })).workflow,
    start: async (workflowId: string) => (await ok<RunView>("POST", `/workflows/${workflowId}/runs`)).run.run_id,
    person: (permissions: readonly string[] = WORKFLOWS_ACTION_PERMISSIONS): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: projectId, permissions: [...permissions] }) };
}

let ids = 0;
/** A step that does `target` with a title written into it, or taken from an earlier step. */
export const deskStep = (target: ActionDefinition, title: string | { step: string; path: string } = "一件事") => ({ step_id: `step-desk-${++ids}`, type: "ability", title: target.action.title, group: "台面",
  action: { capability_id: target.capability_id, provider_id: DESK_PROVIDER }, input: { title: typeof title === "string" ? { value: title } : title } });
export const deskRef = (definition: ActionDefinition): Required<Pick<ActionReference, "capability_id" | "provider_id">> => ({ capability_id: definition.capability_id, provider_id: DESK_PROVIDER });
