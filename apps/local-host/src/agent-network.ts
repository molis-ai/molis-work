import type { IncomingMessage, ServerResponse } from "node:http";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey, type PermissionGrantRecord } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AgentConversationCapability, AgentConversationNetwork, AgentNetworkRule, AgentNetworkState } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import type { AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { commandSandbox, commandSandboxConsent, commandTierCall, storedSandboxConsent } from "./board-permission.js";
import { webEffectControl } from "./authorization-settings-control.js";
import { localizeActionErrorResponse, webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { readLocalWebBody, sendLocalWebJson, writeLocalJson } from "./web-http.js";
import type { HostActionClients, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "./web-entry-actions.js";

/**
 * Whether AI work may reach the network, as the person sees and changes it beside a conversation (115-2, decision 106): the project's switch
 * (the permission service's), the conversation's (its session record's), and the lasting command rules of the project, which can be taken back
 * there. The platform's own menu asks for these; a plugin page only gives it a place, and no Agent, client or plugin can call them.
 */
interface NetworkEntry {
  readonly projectId: string;
  readonly permissions: LocalPermissionService;
  readonly conversation?: { readonly session: AgentSessionRef; readonly port: AgentConversationCapability };
  readonly page?: { assertCurrent(): void; beforeEffect(): Promise<void> };
}

const COMMAND_RULES = capability.exec("cmd:");
const door = webEntryDoor<NetworkEntry>("agent:network");
const text = (value: unknown) => typeof value === "string" ? value : undefined;

function ruleOf(grant: PermissionGrantRecord): AgentNetworkRule {
  const { coverage } = grant, file = coverage?.file as { directory?: unknown; suffix?: unknown; argument?: unknown } | undefined;
  const directory = text(file?.directory), suffix = text(file?.suffix);
  return { id: grant.grantId, command: text(coverage?.command) ?? grant.capability, args: Array.isArray(coverage?.args) ? coverage.args.map(String) : [], cwd: text(coverage?.cwd) ?? ".",
    set_at: grant.createdAt, ...(directory !== undefined && suffix !== undefined && typeof file?.argument === "number" ? { file: { argument: file.argument, directory, suffix } } : {}) };
}

const rulesOf = (entry: NetworkEntry) => entry.permissions.listGrantsSync({ scopeKey: permissionScopeKey({ kind: "partition", partitionId: entry.projectId }), capabilityPrefix: COMMAND_RULES })
  .filter(row => row.effect === "allow");

async function readState(entry: NetworkEntry): Promise<AgentNetworkState> {
  return { project_open: entry.permissions.agentNetworkOpen(entry.projectId),
    conversation_open: entry.conversation ? (await entry.conversation.port.read(entry.conversation.session)).network === "on" : null,
    rules: rulesOf(entry).map(ruleOf), unsandboxed: storedSandboxConsent(entry.permissions).allowed };
}

const write = { scope: "home", effect: "local_write" } as const;
const open = { type: "object", properties: { open: { type: "boolean" } }, required: ["open"] } as const;

export const agentNetworkActions = {
  read: door.define({ capability_id: "agent_network.read", scope: "home", effect: "read", title: "读取联网开关",
    description: "读取本人为这个空间和这条对话设的联网开关，以及长期允许的命令。", input_schema: { type: "object", properties: {} },
  }, async (entry, _input, caller) => { requireSynchronous(caller.assert_authority_current?.()); entry.page?.assertCurrent(); return readState(entry); }),
  project: door.define({ capability_id: "agent_network.project.set", ...write, title: "设定空间联网",
    description: "本人打开或断开这个空间里 AI 工作的网络；断开后正在联网的命令先停下。", input_schema: open,
  }, async (entry, input, caller) => {
    await caller.beforeEffect(); await entry.page?.beforeEffect();
    await entry.permissions.setAgentNetwork(caller, entry.projectId, input.open);
    return readState(entry);
  }),
  conversation: door.define({ capability_id: "agent_network.conversation.set", ...write, title: "设定对话联网",
    description: "本人打开或断开这条对话的网络，子任务和之后的轮次都跟着；断开后正在联网的命令先停下。", input_schema: open,
  }, async (entry, input, caller) => {
    if (!entry.conversation) throw new ActionError("actions.missing", "Conversation has not started", { text_key: "common.error.not-found" });
    await caller.beforeEffect(); await entry.page?.beforeEffect();
    await entry.conversation.port.setNetwork(entry.conversation.session, (input.open ? "on" : "off") satisfies AgentConversationNetwork);
    return readState(entry);
  }),
  revokeRule: door.define({ capability_id: "agent_network.rule.revoke", ...write, title: "撤销长期命令",
    description: "本人撤销这个空间里一条长期允许的命令；正在靠它运行的轮次停下。", input_schema: { type: "object", properties: { id: { type: "string", minLength: 1 } }, required: ["id"] },
  }, async (entry, input, caller) => {
    // Only a command rule of this very project: the menu is not a way to any other permission.
    if (!rulesOf(entry).some(row => row.grantId === input.id)) throw new ActionError("actions.missing", "Command rule not found in this space", { text_key: "common.error.not-found" });
    await caller.beforeEffect(); await entry.page?.beforeEffect();
    await entry.permissions.revoke(caller, input.id);
    return readState(entry);
  }),
};

export const agentNetworkProvider = () => webEntryProvider("system.agent-network", "联网开关", Object.values(agentNetworkActions), { owner: "workbench", key: "workbench.provider.agent-network" });

export interface AgentNetworkHttpPorts {
  readonly host: HostActionClients & HostAuthorizationAccess & HostHomeParts & HostProjects;
  readonly projectId: string;
  readonly agentHost: AgentHost;
  readonly assertAccountCurrent?: () => void;
}

export const AGENT_NETWORK_PATH = "/api/agent/network";

/**
 * `GET` reads what the menu shows; `POST` makes one change: `project_open`, `conversation_open`, `revoke_rule`, or `unsandboxed: false`. A page
 * request (`x-molis-context-page`, sent by the shell for the menu) names only conversations of that page's plugin in that page's project.
 */
export async function handleAgentNetworkHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: AgentNetworkHttpPorts): Promise<boolean> {
  if (url.pathname !== AGENT_NETWORK_PATH || request.method !== "GET" && request.method !== "POST") return false;
  const control = webEffectControl(request, response, ports.host, ports.assertAccountCurrent);
  try {
    control.assertCurrent();
    if (!webManagementAuthenticated(request) || request.headers["x-molis-plugin-page"] !== undefined) throw new ActionError("actions.forbidden", "Network switch access denied", { text_key: "common.error.forbidden" });
    const permissions = ports.host.permissions?.service;
    if (!permissions) throw new ActionError("actions.service_unavailable", "Permission service not configured", { text_key: "common.error.unavailable" });
    const page = pluginPageRequest(request);
    const session_id = url.searchParams.get("session"), runtime_id = url.searchParams.get("runtime") ?? "prologue";
    const conversation = session_id ? await conversationOf(ports, { runtime_id, session_id }, page?.plugin_id) : undefined;
    const entry: NetworkEntry = { projectId: ports.projectId, permissions, ...(conversation ? { conversation } : {}), ...(page ? { page } : {}) };
    const call = { host: ports.host, request, entry, signal: responseAbortSignal(response), assertCurrent: control.assertCurrent };
    const body = request.method === "POST" ? await readLocalWebBody(request) : undefined;
    const answer = body === undefined ? await door.invoke(call, agentNetworkActions.read.definition, {})
      : typeof body.project_open === "boolean" ? await door.invoke(call, agentNetworkActions.project.definition, { open: body.project_open })
      : typeof body.conversation_open === "boolean" ? await door.invoke(call, agentNetworkActions.conversation.definition, { open: body.conversation_open })
      : typeof body.revoke_rule === "string" ? await door.invoke(call, agentNetworkActions.revokeRule.definition, { id: body.revoke_rule })
      : body.unsandboxed === false ? await withdrawUnsandboxed(ports, call) : undefined;
    if (!answer) throw new ActionError("actions.input_invalid", "Unknown network change", { text_key: "common.error.invalid" });
    control.assertCurrent();
    sendLocalWebJson(response, 200, answer);
  } catch (error) { const refusal = localizeActionErrorResponse(error); writeLocalJson(response, refusal.status, refusal.body); }
  return true;
}

async function conversationOf({ agentHost, projectId }: AgentNetworkHttpPorts, session: AgentSessionRef, pluginId: string | undefined): Promise<NetworkEntry["conversation"]> {
  const missing = () => new ActionError("actions.missing", "Conversation not found here", { text_key: "common.error.not-found" });
  const adapter = agentHost.adapter(session.runtime_id), port = adapter.conversation;
  if (!port || !adapter.readSessionStatus) throw missing();
  const { owner } = await adapter.readSessionStatus(session).catch(() => { throw missing(); });
  if (owner.project_id !== projectId || pluginId !== undefined && owner.plugin_id !== pluginId) throw missing();
  return { session, port };
}

/** The consent is given only in 「命令执行」; taking it back goes through the same action, which stops what still runs without a sandbox. */
async function withdrawUnsandboxed(ports: AgentNetworkHttpPorts, call: { readonly request: IncomingMessage; readonly entry: NetworkEntry; readonly signal: AbortSignal; assertCurrent(): void }) {
  const { entry } = call;
  await commandTierCall({ host: ports.host, request: call.request, signal: call.signal, assertCurrent: call.assertCurrent, entry: { partitionId: entry.projectId, exists: true, permissions: entry.permissions,
    sandbox: () => commandSandbox(ports.agentHost, async () => {}), consent: () => commandSandboxConsent(ports.agentHost, entry.permissions), ...(entry.page ? { page: entry.page } : {}) } }, { unsandboxed: false });
  return readState(entry);
}
