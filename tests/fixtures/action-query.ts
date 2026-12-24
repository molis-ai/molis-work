import type { ActionDefinition, ActionExecutionContext, ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindPluginActionRoute } from "@molis-ai/molis-work-plugin-sdk";
import { PAGES_PLUGIN_ID, pagesActions, pagesContentActions } from "@molis-ai/molis-work-plugin-pages";
import type { openTestHome } from "./test-home.js";
import { testPluginUuid } from "./plugin-uuids.js";

/**
 * Another owner's reading action that answers out of a second one, `pages.get`, on the caller's own authority: a caller let through at the first is still
 * asked at the one behind it (S-15).
 */
export const relay = { capability_id: "query.relay", operation: "query", provider_id: "query-relay", action: { ...pagesContentActions.read.action, title: "Read through another action" } } as const satisfies ActionDefinition & { provider_id: string };
export function registerRelay(host: Awaited<ReturnType<typeof openTestHome>>["host"], project: { readonly project_id: string; readonly reference: Parameters<typeof host.actionClient>[0] }): () => void {
  const client = host.actionClient(project.reference), behind = { capability_id: pagesActions.get.capability_id, provider_id: PAGES_PLUGIN_ID };
  const { provider_id, ...definition } = relay;
  return host.actionRegistry(project.reference).registerProvider({ provider: { provider_id, title: "Query relay", kind: "system", project_id: project.project_id }, definitions: [definition],
    handlers: [{ ...definition, handle: async (caller, input) => {
      const authority = caller.retainAuthority!([behind]);
      await authority();
      const { document } = await client.invoke(caller, behind, { id: (input as { item_id: string }).item_id }) as { document: { title: string; body: unknown } };
      return { title: document.title, body: JSON.stringify(document.body), source: "Relay" };
    } }] });
}

export const queryInput = { type: "object", properties: { item_id: { type: "string" }, text: { type: "string" } } };
export function queryProbe(name = "queryprobe", scope: "home" | "project" = "home", pages = true) {
  const id = testPluginUuid(`com.example.${name}`), contexts: PluginStartContext[] = [], seen: ActionExecutionContext[] = [];
  const action: ActionDefinition<{ item_id?: string; text?: string }, unknown> = { capability_id: `${name}.read`, operation: "command", action: {
    title: "Read selected material", description: "Query a declared owner under the original caller", kind: "operation", effect: "local_write", scope, scheduling: "concurrent",
    audiences: ["user", "agent", "mcp"], permissions: ["storage:private"], subject_kinds: [], input_schema: queryInput,
  } };
  const target: { current: ActionReference } = { current: pagesContentActions.read };
  const behavior: { before?(): Promise<void>; after?(): Promise<void>; handle?(context: PluginStartContext, caller: ActionExecutionContext): Promise<unknown> } = {};
  const definition: PluginDefinition = { manifest: { plugin_uuid: id, name,
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", ...(pages ? ["pages:read"] : [])].map(permission => ({ permission, reason: "Delegated fixture material" })),
    capabilities: { provides: []},
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [action],
    routes: ["read", "clone", "direct", "forged"].map(route_id => ({ route_id, method: "POST" as const, path: `/${route_id}`, permission: "storage:private" })),
  }, async start(context) {
    contexts.push(context);
    return { actions: [{ ...action, async handle(caller, raw) {
      seen.push(caller);
      if (behavior.handle) return behavior.handle(context, caller);
      const input = raw as { item_id?: string; text?: string };
      await behavior.before?.();
      const result = input.text ?? await context.services!.actions!.invokeQuery(target.current, input.item_id ? { item_id: input.item_id } : {});
      await behavior.after?.();
      await caller.beforeEffect(); context.services!.storage!.set("delivered", JSON.stringify(result));
      return result;
    } }], routes: [bindPluginActionRoute(context, action, request => request.body as { item_id?: string; text?: string }, "read"), ...["clone", "direct", "forged"].map(route_id => ({ route_id, async handle(request: PluginRouteRequest) {
      if (route_id === "direct") return { status: 200, body: await context.services!.actions!.invokeQuery(target.current, request.body) };
      const control = route_id === "clone" && request.execution ? { ...request.execution } : request.execution;
      const supplied = route_id === "forged" ? { ...action, action: { ...action.action, permissions: [] } } : action;
      return { status: 200, body: await context.services!.actions!.invoke(supplied, request.body as { item_id?: string; text?: string }, control) };
    } }))] };
  } };
  return { id, action, target, behavior, definition, contexts, seen };
}
