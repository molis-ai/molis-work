import type { IncomingMessage, ServerResponse } from "node:http";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { AgentSurfaceBlock, AgentSurfaceNeed } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { HostSurfaceKind } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { localizeActionErrorResponse, webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { webEffectControl } from "./authorization-settings-control.js";
import { browserSurfacesFor } from "./browser/browser-http.js";
import { computerSurfacesFor } from "./computer/computer-http.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import type { HostActionClients, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import { readLocalWebBody, sendLocalWebJson, writeLocalJson } from "./web-http.js";

/**
 * What the person can do beside a conversation about the page or the computer its AI waits for, or did without (115-4): give back what they
 * took, or see which of their switches still keep it from the browser. The platform's own card asks for these (`plugin-frame/surface-card.ts`, the
 * Assistant's conversation). A plugin page only gives it a place, and no Agent, client or plugin can call them. Each switch is turned on through its own
 * entry, never here.
 */
interface SurfaceEntry {
  need(): Promise<AgentSurfaceNeed>;
  handBack(surface: HostSurfaceKind): Promise<void>;
  readonly page?: { assertCurrent(): void; beforeEffect(): Promise<void> };
}

const door = webEntryDoor<SurfaceEntry>("agent:surface");
const round = { session_id: { type: "string", minLength: 1 }, run_id: { type: "string", minLength: 1 } } as const;

export const agentSurfaceActions = {
  read: door.define({ capability_id: "agent_surface.read", scope: "home", effect: "read", title: "读取对话在等的页面或电脑",
    description: "读取一轮对话在等本人交还什么，或者本人的哪个开关让它用不了浏览器。", input_schema: { type: "object", properties: round, required: ["session_id", "run_id"] },
  }, async (entry, _input, caller) => { requireSynchronous(caller.assert_authority_current?.()); entry.page?.assertCurrent(); return entry.need(); }),
  handBack: door.define({ capability_id: "agent_surface.hand_back", scope: "home", effect: "local_write", title: "交还页面或电脑",
    description: "本人把接手的浏览器页面或电脑交还给在等它的这一轮。", input_schema: { type: "object", properties: { ...round, surface: { enum: ["browser", "desktop"] } }, required: ["session_id", "run_id", "surface"] },
  }, async (entry, input, caller) => {
    await caller.beforeEffect(); await entry.page?.beforeEffect();
    await entry.handBack(input.surface);
    return entry.need();
  }),
};

export const agentSurfaceProvider = () => webEntryProvider("system.agent-surface", "对话用的页面和电脑", Object.values(agentSurfaceActions), { owner: "workbench", key: "workbench.provider.agent-surface" });

export interface AgentSurfaceHttpPorts {
  readonly host: HostActionClients & HostAuthorizationAccess & HostHomeParts & HostProjects;
  readonly projectId: string;
  readonly agentHost: AgentHost;
  readonly assertAccountCurrent?: () => void;
}

export const AGENT_SURFACE_PATH = "/api/agent/surface";
const RUNTIME = "prologue";

/**
 * `GET ?session=&run=` reads what the card says; `POST` with `{ hand_back: "browser" | "desktop" }` gives it back. A page request
 * (`x-molis-context-page`, sent by the shell for the card) names only conversations of that page's plugin in that page's project.
 */
export async function handleAgentSurfaceHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: AgentSurfaceHttpPorts): Promise<boolean> {
  if (url.pathname !== AGENT_SURFACE_PATH || request.method !== "GET" && request.method !== "POST") return false;
  const control = webEffectControl(request, response, ports.host, ports.assertAccountCurrent);
  try {
    control.assertCurrent();
    if (!webManagementAuthenticated(request) || request.headers["x-molis-plugin-page"] !== undefined) throw new ActionError("actions.forbidden", "Conversation surface access denied", { text_key: "common.error.forbidden" });
    const page = pluginPageRequest(request), at = { session_id: url.searchParams.get("session") ?? "", run_id: url.searchParams.get("run") ?? "" };
    const entry: SurfaceEntry = { ...await surfaceOf(ports, at, page?.plugin_id), ...(page ? { page } : {}) };
    const call = { host: ports.host, request, entry, signal: responseAbortSignal(response), assertCurrent: control.assertCurrent };
    const body = request.method === "POST" ? await readLocalWebBody(request) : undefined;
    const answer = body === undefined ? await door.invoke(call, agentSurfaceActions.read.definition, at)
      : await door.invoke(call, agentSurfaceActions.handBack.definition, { ...at, surface: body.hand_back as HostSurfaceKind });
    control.assertCurrent();
    sendLocalWebJson(response, 200, answer);
  } catch (error) { const refusal = localizeActionErrorResponse(error); writeLocalJson(response, refusal.status, refusal.body); }
  return true;
}

/** One round of a conversation of this project; a page asks only about its own plugin's. */
async function surfaceOf({ host, agentHost, projectId }: AgentSurfaceHttpPorts, { session_id, run_id }: { readonly session_id: string; readonly run_id: string }, pluginId: string | undefined): Promise<Pick<SurfaceEntry, "need" | "handBack">> {
  const missing = () => new ActionError("actions.missing", "Conversation not found here", { text_key: "common.error.not-found" });
  const adapter = agentHost.adapter(RUNTIME), session = { runtime_id: RUNTIME, session_id }, permissions = host.permissions?.service;
  if (!adapter.readSessionStatus || !permissions) throw missing();
  const { owner } = await adapter.readSessionStatus(session).catch(() => { throw missing(); });
  if (owner.project_id !== projectId || pluginId !== undefined && owner.plugin_id !== pluginId) throw missing();
  const blocked = async (): Promise<AgentSurfaceBlock[]> => [
    ...(permissions.agentNetworkOpen(projectId) ? [] : ["project-network" as const]),
    ...((await adapter.conversation?.read(session))?.network === "off" ? ["conversation-network" as const] : []),
    // Their refusal, which is what a press can lift.
    ...(permissions.listGrantsSync({ subjectKey: pluginSubjectKey(owner.plugin_id), capabilityPrefix: capability.sidePanel, effect: "deny" })
      .some(row => row.capability === capability.sidePanel && (row.scope.kind === "home" || permissionScopeKey(row.scope) === permissionScopeKey({ kind: "partition", partitionId: projectId }))) ? ["plugin" as const] : []),
    ...(browserSurfacesFor(host)?.off?.() ? ["ai" as const] : [])];
  const need = async (): Promise<AgentSurfaceNeed> => {
    const view = await adapter.read({ ...session, run_id }).catch(() => { throw missing(); });
    if (view.surface_wait?.for === "person") return { hand_back: view.surface_wait.surface };
    return view.no_browser && isTerminalOrReconcilingAgentPhase(view.phase) ? { blocked: await blocked() } : {};
  };
  return { need, async handBack(surface) {
    // Given back already, or never taken: nothing of the person's is let go for a round that does not wait for it.
    if ((await need()).hand_back !== surface) return;
    if (surface === "desktop") { computerSurfacesFor(host)?.handBack?.(); return; }
    const { conversation } = await adapter.conversationOf?.(session_id) ?? {};
    if (conversation !== undefined) browserSurfacesFor(host)?.handBack?.(projectId, conversation);
  } };
}
