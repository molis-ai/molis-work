import type { ActionDefinition, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { grantPartitionFixture } from "./home-runtime.js";
import { testPluginUuid } from "./plugin-uuids.js";

/** A Home plugin declaring one connection slot (`services.connections`, S-57; GitHub unless `service` names another), with the actions its checks call. */
export function connectionsProbe(name = "connectionsprobe", options: { permissions?: string[]; execution?: "sandbox"; slots?: boolean; binding?: "per_record"; service?: string } = {}) {
  const id = testPluginUuid(`com.example.${name}`), permissions = ["storage:private", ...(options.permissions ?? ["connections:use"])];
  const contexts: PluginStartContext[] = [];
  const action = (suffix: string, needed: string[], shape: { concurrent?: boolean; query?: boolean } = {}): ActionDefinition<Record<string, never>, unknown> => ({
    capability_id: `${name}.${suffix}`, version: 1, operation: shape.query ? "query" : "command", action: {
      title: suffix, description: "连接服务的探针动作", scope: "home", kind: shape.query ? "query" : "operation", effect: shape.query ? "read" : "local_write", subject_kinds: [],
      audiences: ["user", "agent", "workflow", "mcp", "plugin"],
      permissions: needed.filter(permission => permissions.includes(permission)),
      ...(shape.concurrent === false ? {} : { scheduling: "concurrent" as const }), input_schema: { type: "object" },
    },
  });
  const send = action("send", ["connections:use"]), query = action("query", ["connections:use"], { query: true });
  const serial = action("serial", ["connections:use"], { concurrent: false }), plain = action("plain", []);
  const behavior = {
    send: async (context: PluginStartContext, _caller: ActionExecutionContext): Promise<unknown> =>
      context.services!.connections!.request("github", { url: "https://api.github.com/user" }),
  };
  const declared = permissions.includes("connections:use") && options.slots !== false;
  const definition: PluginDefinition = { execution: options.execution, manifest: {
    plugin_uuid: id, version: "1.0.0", name, kind: "app",
    publisher: { publisher_id: "example", signature: `connections-${name}` }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: permissions.map(permission => ({ permission, reason: "连接服务测试声明" })),
    capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [send, query, serial, plain],
    ...(declared ? { connections: { slots: [{ slot_id: "github", service_id: options.service ?? "github", reason: "读取本人的 GitHub 通知", ...(options.binding ? { binding: options.binding } : {}) }] } } : {}),
  }, async start(context) {
    contexts.push(context);
    return { kind: "app", actions: [send, query, serial, plain].map(item => ({ ...item, handle: (caller: ActionExecutionContext) => behavior.send(context, caller) })) };
  } };
  return { id, definition, permissions, contexts, send, query, serial, plain, behavior };
}

/** The probe granted everything it declares in one project's partition, where a fixture plugin runs since batch 109-3. */
export async function grantConnections(host: MolisWorkLocalHost, space: { project_id: string; reference: LocalHostProjectReference }, probe: ReturnType<typeof connectionsProbe>) {
  const granted = await grantPartitionFixture(host, space, probe.id, probe.permissions);
  return { ...granted, install: granted.install! };
}
