import type { ActionDefinition, ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { prepareConnectorAuthorization, requireConnectorInitiator } from "./connector-authorization-status.js";
import { cliSetupPlan, connectPreparedCli, type CliSetupInput } from "./connector-cli-setup.js";

const text = { type: "string", minLength: 1, maxLength: 4096 };
const metadata = { scope: "home", audiences: ["user", "agent", "mcp"], plugin: false, subject_kinds: ["connector"], kind: "operation", effect: "local_write", permissions: ["connectors:management:write"] } as const;
const request = { type: "object", properties: { authorization_id: { type: "string", format: "uuid" } }, required: ["authorization_id"] };
export const connectorCliActions = {
  prepare: { capability_id: "connectors.cli.prepare", version: 1, operation: "command", action: { ...metadata,
    title: "准备官方 CLI 接入", description: "为本机已装好的官方客户端准备一次接入请求，返回本人完成登录的页面。客户端须由本人按官方说明自己安装；不要尝试替本人安装或下载。此动作不登录，也不接收凭据。",
    input_schema: { type: "object", properties: { service_id: text, display_name: { ...text, maxLength: 100 } }, required: ["service_id", "display_name"] },
    output_schema: { type: "object" }, result_view: { summary: "接入请求已准备", title_pointer: "/setup/display_name", link: { label: "继续接入", href_template: "/capabilities/connections?setup={/authorization_id}" } },
  } } as ActionDefinition,
  connect: { capability_id: "connectors.cli.connect", version: 1, operation: "command", action: { ...metadata, effect: "exec",
    title: "验证 CLI 账号并完成接入", description: "本人在官方 CLI 登录后，按原请求检查真实账号并保存连接；不会在工具参数接收凭据。",
    scheduling: "concurrent", execution: { cost: "unknown" }, input_schema: request, output_schema: { type: "object" },
  } } as ActionDefinition,
};
export function connectorCliHandlers(home: string): ActionHandlerBinding[] {
  return [
    { capability_id: connectorCliActions.prepare.capability_id, version: connectorCliActions.prepare.version, handle: async (caller, input) => {
      const setup = cliSetupPlan(input as CliSetupInput); await caller.beforeEffect();
      const prepared = prepareConnectorAuthorization(home, setup, { actor_id: caller.actor_id, project_id: caller.project_id, ...(caller.runtime_session_id ? { runtime_session_id: caller.runtime_session_id } : {}) });
      return { authorization_id: prepared.id, setup, status: prepared.status, url: `/capabilities/connections?setup=${prepared.id}` };
    } },
    { capability_id: connectorCliActions.connect.capability_id, version: connectorCliActions.connect.version, handle: (caller, input) => {
      const id = (input as { authorization_id: string }).authorization_id;
      requireConnectorInitiator(home, id, caller);
      return connectPreparedCli(home, id, { signal: caller.signal, beforeEffect: caller.beforeEffect });
    } },
  ];
}
