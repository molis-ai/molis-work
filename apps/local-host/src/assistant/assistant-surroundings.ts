import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { assistantFailureWords, unavailableWords } from "./assistant-error.js";
import { pageByKey } from "@molis-ai/molis-work-plugin-sdk";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ActionView, BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMcpServerView, AgentMcpToolRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantWorkConnection, AssistantWorkSurroundings } from "@molis-ai/molis-work-contracts/services/assistant";
import { connectorManagementActions, type ManagedConnectorView } from "../connectors/actions.js";
import { WorkExecutor } from "./assistant-executor.js";
import { agentActions } from "./assistant-directory.js";
import type { AssistantServicePorts } from "./assistant-service.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";

const RUNTIME = "prologue";
/** One answer serves the panel's redraws for this long, while the work stays at the same revision. */
const HOLD_MS = 15_000;
const HELD_WORKS = 32;
type UnavailableTool = { key: string; title: string; provider: string; explain: () => string };
type Tools = Omit<AssistantWorkSurroundings["tools"], "unavailable"> & { unavailable: UnavailableTool[] };
type Connections = Pick<AssistantWorkSurroundings, "connections" | "connections_problem">;
type Snapshot = { environment: AssistantWorkSurroundings["environment"]; connections: Connections; tools: Tools; read_at: string };

/** Only the reads these groups need, as the person: the work's own discovery, its project's actions, the Home's, the project's name. */
export interface SurroundingsPorts extends Pick<AssistantServicePorts, "personActions" | "homeActions" | "projectTitle"> {
  authority(work: StoredWork): Promise<{ actions?(runtimeId: string): Promise<{ discover(): Promise<readonly ActionView[]> }> }>;
}

/**
 * Where a work runs and what it can reach and call (specs/visual-ui-experience VUX-08/09; the user's 2026-10-20 decision ②):
 * each part is read from its owner's own public read, as the person, when the panel asks, and kept nowhere.
 * - 工作环境: the work's scope; for a work a plugin carries, the session's directory (the executor's `state` and `session.read`).
 *   The Assistant reads a repository through the version-control plugin's own inspect action when it needs to (batch 109-2, the user's decision).
 * - 连接: the person's connections (`connectors.connections.read`), each by its own status.
 * - 工具: what the work's executor can call now, the same discovery its rounds use, split as a round's directory splits it;
 *   for an executor plugin, the MCP tools chosen for its session (`session.read`), each live only while its server is on, connected
 *   and still offers it (`state`), the way the plugin's own run checks them.
 * A part that cannot be read says why; the others still answer.
 */
export function assistantSurroundings(store: AssistantStore, ports: SurroundingsPorts, actorId: string) {
  const held = new Map<string, { at: number; revision: number; value: Promise<Snapshot> }>();
  return async (workId: string, page: PageRequest = {}): Promise<AssistantWorkSurroundings> => {
    const work = store.get(actorId, workId), now = Date.now();
    let hit = held.get(workId);
    if (!hit || now - hit.at >= HOLD_MS || hit.revision !== work.revision) {
      const value = read(work, ports);
      hit = { at: now, revision: work.revision, value };
      held.delete(workId);
      held.set(workId, hit);
      if (held.size > HELD_WORKS) held.delete(held.keys().next().value!);
      value.catch(() => { if (held.get(workId)?.value === value) held.delete(workId); });
    }
    const snapshot = await hit.value;
    const rows = snapshot.tools.unavailable;
    const result = pageByKey(rows, page, Math.max(1, rows.length), row => row.key, actorId, ["surroundings", workId]);
    return { ...snapshot, ...snapshot.connections, tools: { ...snapshot.tools, unavailable: {
      items: result.items.map(({ title, provider, explain }) => ({ title, provider, reason: explain() })), next_cursor: result.next_cursor, total: rows.length,
    } } };
  };
}


type ExecutorSetup = Awaited<ReturnType<WorkExecutor["setup"]>> & { actions: BoundActionClient };

async function read(work: StoredWork, ports: SurroundingsPorts): Promise<Snapshot> {
  // An executor work's directory and its tools come from the same two reads of the executor, asked once for both groups.
  const setup = work.executor.kind === "plugin" && work.executor.session_id && ports.personActions ? executorSetup(work.executor.plugin_id, work.executor.session_id, ports.personActions(work)) : null;
  setup?.catch(() => undefined);
  const [environment, connections, tools] = await Promise.all([environmentOf(work, ports, setup), connectionsOf(ports), toolsOf(work, ports, setup)]);
  return { environment, connections, tools, read_at: new Date().toISOString() };
}

async function executorSetup(pluginId: string, sessionId: string, person: Promise<BoundActionClient>): Promise<ExecutorSetup> {
  const actions = await person;
  return { ...await (await WorkExecutor.bind(actions, pluginId)).setup(sessionId), actions };
}

async function environmentOf(work: StoredWork, ports: SurroundingsPorts, setup: Promise<ExecutorSetup> | null): Promise<AssistantWorkSurroundings["environment"]> {
  const scope = { ...work.scope, title: work.scope_title ?? await ports.projectTitle?.(work.scope.project_id).catch(() => null) ?? null };
  if (!setup) return { scope };
  try {
    const { workspace } = await setup;
    return { scope, executor: { workspace: workspace && { name: workspace.name, path: workspace.path } } };
  } catch (error) { return { scope, executor: { workspace: null, get problem() { return assistantFailureWords(error); } } }; }
}

const available = (views: readonly ActionView[], reference: { capability_id: string }, provider?: string) =>
  views.find(view => view.capability_id === reference.capability_id && (!provider || view.provider.provider_id === provider) && view.availability.available);

const connectionState = (connection: ManagedConnectorView): AssistantWorkConnection["state"] => {
  const { configuration, connectivity, authorization } = connection.status;
  if (!connection.enabled || !configuration.enabled) return "off";
  if (configuration.state === "incomplete") return "incomplete";
  if (authorization.service.state === "required") return "needs-authorization";
  return connectivity.state === "unknown" ? "unchecked" : connectivity.state;
};

async function connectionsOf(ports: SurroundingsPorts): Promise<Connections> {
  if (!ports.homeActions) return { connections: [] };
  try {
    const actions = await ports.homeActions(), view = available(await actions.discover(), connectorManagementActions.list, "system.connectors");
    if (!view) return { connections: [] };
    const result = await actions.invoke({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, {}) as { connections: ManagedConnectorView[] };
    return { connections: result.connections.map(connection => ({ connection_id: connection.connection_id, title: connection.display_name, account: "account_label" in connection ? connection.account_label ?? null : null,
      state: connectionState(connection), tools: connection.status.capabilities.state })) };
  } catch (error) { return { connections: [], get connections_problem() { return assistantFailureWords(error); } }; }
}

/** One snapshot serves several redraws. Read the reason in the language of the page asking for it. */
function mcpBlocked(ref: AgentMcpToolRef, servers: readonly AgentMcpServerView[]) {
  const server = servers.find(one => one.id === ref.server);
  if (!server) return () => readWorkbenchText("workbench.assistant.error.service-removed");
  if (!server.enabled) return () => readWorkbenchText("workbench.assistant.error.service-off");
  if (server.health === "disconnected") return () => readWorkbenchText("workbench.assistant.error.service-disconnected");
  if (server.health === "unavailable") return () => readWorkbenchText("workbench.assistant.error.service-unavailable");
  if (server.health === "not-reattached") return () => readWorkbenchText("workbench.assistant.error.service-reconnect");
  return server.tools.some(tool => tool.tool === ref.tool) ? null : () => readWorkbenchText("workbench.assistant.error.tool-removed");
}

async function executorTools(setup: Promise<ExecutorSetup>): Promise<Tools> {
  try {
    const { mcp } = await setup, counts = new Map<string, number>(), unavailable: UnavailableTool[] = [];
    for (const ref of mcp.chosen) {
      const provider = mcp.servers.find(one => one.id === ref.server)?.label ?? ref.server_label ?? ref.server, explain = mcpBlocked(ref, mcp.servers);
      if (explain) unavailable.push({ key: JSON.stringify([ref.server, ref.tool]), title: ref.tool, provider, explain });
      else counts.set(provider, (counts.get(provider) ?? 0) + 1);
    }
    return { executor: "plugin", callable: [...counts].map(([provider, count]) => ({ provider, count })), unavailable };
  } catch (error) { return { executor: "plugin", callable: [], unavailable: [], get problem() { return assistantFailureWords(error); } }; }
}

async function toolsOf(work: StoredWork, ports: SurroundingsPorts, setup: Promise<ExecutorSetup> | null): Promise<Tools> {
  if (work.executor.kind === "plugin") return setup ? executorTools(setup) : { executor: "plugin", callable: [], unavailable: [] };
  try {
    const authority = await ports.authority(work);
    const { offered, unavailable } = agentActions(authority.actions ? await (await authority.actions(RUNTIME)).discover() : [], Number.MAX_SAFE_INTEGER);
    const counts = new Map<string, number>();
    for (const view of offered) counts.set(view.provider.title, (counts.get(view.provider.title) ?? 0) + 1);
    return { executor: "assistant", callable: [...counts].map(([provider, count]) => ({ provider, count })),
      unavailable: unavailable.map(view => ({ key: JSON.stringify([view.provider.provider_id, view.capability_id]), title: view.action.title, provider: view.provider.title, explain: () => unavailableWords(view.availability) })) };
  } catch (error) { return { executor: "assistant", callable: [], unavailable: [], get problem() { return assistantFailureWords(error); } }; }
}
