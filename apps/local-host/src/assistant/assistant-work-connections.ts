import { isDeepStrictEqual } from "node:util";
import { type ActionReference, ActionError, type ActionDefinition, type ActionView, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentQuestion, AgentQuestionAnswer } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { CONNECTOR_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/connector-host";
import { connectorAuthorizationInitiator } from "@molis-ai/molis-work-service-connectors";
import { connectorManagementActions, connectorRecordActions, listConnectorSettingsCards, type ManagedConnectorView } from "@molis-ai/molis-work-service-connectors";
import { accountQuestion, categoryAccountReader, homeCategoryAccounts, isAccountQuestionId, withWorkSkillConnections } from "../agent-definitions/skill-catalog.js";
import { assistantErrors, assistantFailureWords, unavailableWords } from "./assistant-errors.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { connectionNeedHtml, type ConnectionNeedView } from "@molis-ai/molis-work-app-workbench";
import type { AssistantCard, AssistantWorkConnection, AssistantWorkSurroundings } from "@molis-ai/molis-work-contracts/services/assistant";
import type { HostPersonEntry } from "../project-host-ports.js";
import { localWebActionContext } from "../local-web-actions.js";
import { LOCAL_OWNER_PERMISSIONS } from "../local-web-actions.js";
import { RUNTIME, workReference } from "./assistant-service-shared.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { pageByKey } from "@molis-ai/molis-work-plugin-sdk";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { AgentMcpServerView, AgentMcpToolRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { WorkExecutor } from "../work-executor.js";
import { agentActions } from "@molis-ai/molis-work-service-agent-host";
import type { AssistantServicePorts } from "./assistant-service.js";

export const workConnectionsKey = (workId: string) => `connection-choice:${workId}`;

type Choices = Pick<AssistantStore, "setting" | "setSetting">;

function choicesOf(store: Choices, work: StoredWork): Record<string, string> {
  return JSON.parse(store.setting(work.actor_id, workConnectionsKey(work.work_id)) ?? "{}");
}

export function readWorkSkills<T>(store: Choices, work: StoredWork, categories: Set<string>, read: () => T): T {
  const chosen = choicesOf(store, work);
  return withWorkSkillConnections({ chosen: category => chosen[category] ?? null, used: category => { categories.add(category); } }, read);
}

/** The round sees the work's actual choices, and its account reads obey them. The user's other works have their own choices. */
export function assistantWorkConnections(home: string, store: Choices, work: StoredWork, named: ReadonlySet<string> | undefined) {
  const categories = new Set(named);
  async function visibility(supplemented?: ReadonlySet<string>) {
    const chosen = choicesOf(store, work);
    const active = new Set([...categories, ...(supplemented ?? []), ...Object.keys(chosen)]);
    if (!active.size) return;
    const accounts = await homeCategoryAccounts(home);
    return (id: string) => {
      const now = choicesOf(store, work);
      return [...active].every(category => {
        const rows = accounts.get(category);
        return !rows?.some(row => row.connection_id === id) || (now[category] ? now[category] === id : rows.length === 1);
      });
    };
  }
  return Object.assign(async (action: ActionReference, input: unknown, invoke: () => Promise<unknown>,
    supplemented?: ReadonlySet<string>): Promise<unknown> => {
    if (action.provider_id === SKILLS_PROVIDER_ID && (action.capability_id === skillCatalogActions.readBodies.capability_id
      || action.capability_id === skillCatalogActions.readResource.capability_id))
      return readWorkSkills(store, work, categories, invoke);
    if (action.provider_id === CONNECTOR_PROVIDER_ID && action.capability_id === connectorRecordActions.read.capability_id
      && input && typeof input === "object" && "connection_id" in input) {
      const chosen = choicesOf(store, work);
      const active = new Set([...categories, ...(supplemented ?? []), ...Object.keys(chosen)]);
      if (!active.size) return invoke();
      const accounts = await homeCategoryAccounts(home);
      const requested = "connector_category" in input ? input.connector_category : undefined;
      const matching = [...active].filter(category => accounts.get(category)?.some(account => account.connection_id === input.connection_id));
      if (requested !== undefined && !matching.includes(String(requested)))
        throw assistantErrors.action_revoked("Account does not match the skill connection category", { key: "workbench.assistant.error.account-mismatch" });
      for (const category of requested === undefined ? matching : [String(requested)]) {
        const candidates = accounts.get(category)!;
        const selected = chosen[category];
        if (selected === input.connection_id || !selected && candidates.length === 1) continue;
        if (selected && candidates.some(account => account.connection_id === selected))
          throw assistantErrors.action_revoked("Account already selected for this category", { key: "workbench.assistant.error.account-selected" }, { reason: "account_already_selected", category, connection_id: selected });
        const question = accountQuestion(category, candidates);
        throw assistantErrors.action_revoked("Account selection required for this work", { key: "workbench.assistant.error.account-required" }, { reason: "account_choice_required", category, question_id: question.id, choices: question.choices });
      }
    }
    return invoke();
  }, { visibility });
}

/** A model can ask the question. The original answer's commit binds one current account to this work. Whether the question also offered
 * 「其他」 does not matter (Prologue opens it on a choice unless told not to): what binds is one listed account picked, no words of the person's own. */
export async function prepareWorkConnectionAnswer(home: string, store: Choices, work: StoredWork, questions: readonly AgentQuestion[],
  answers: readonly AgentQuestionAnswer[] | undefined): Promise<() => void> {
  const [question] = questions, [answer] = answers ?? [];
  if (questions.length !== 1 || answers?.length !== 1 || !question || !isAccountQuestionId(question.id)
    || question.type !== "choice" || !question.required || question.multiple
    || answer?.question !== question.index || answer.indexes?.length !== 1 || answer.other !== undefined || answer.value !== undefined) {
    throw assistantErrors.invalid("Account selection required for this work", { key: "workbench.assistant.error.account-required" });
  }
  const readAccounts = await categoryAccountReader(home);
  const accounts = readAccounts();
  const matched = [...accounts].map(([category, candidates]) => ({ category, current: accountQuestion(category, candidates) }))
    .find(row => row.current.id === question.id);
  if (!matched) throw assistantErrors.stale("Account choices changed", { key: "workbench.assistant.error.accounts-changed" });
  const { category, current } = matched;
  // The question id binds the ordered connection ids and labels. Option indexes belong to the question, not to the connection list.
  const position = question.options.findIndex(row => row.index === answer.indexes![0]);
  const choice = current.choices[position];
  if (!choice || new Set(question.options.map(row => row.index)).size !== question.options.length
    || !isDeepStrictEqual(current.choices.map(row => row.label), question.options.map(row => row.label))) {
    throw assistantErrors.stale("Account choices changed", { key: "workbench.assistant.error.accounts-changed" });
  }
  return () => {
    if (accountQuestion(category, readAccounts().get(category) ?? []).id !== current.id)
      throw assistantErrors.stale("Account choices changed", { key: "workbench.assistant.error.accounts-changed" });
    const chosen = choicesOf(store, work), prior = chosen[category];
    if (prior === choice.connection_id) return;
    if (prior && current.choices.some(row => row.connection_id === prior))
      throw assistantErrors.conflict("Account already selected for this category", { key: "workbench.assistant.error.account-selected" });
    store.setSetting(work.actor_id, workConnectionsKey(work.work_id), JSON.stringify({ ...chosen, [category]: choice.connection_id }));
  };
}

type Say = (text: string, values?: Record<string, string | number>) => string;

type Setup = { service_id: string; method: string; display_name: string; connection_id?: string };

/** What the page needs to go on in the card: the card itself, and the non-secret plan the person's own connections routes take. */
export type AssistantConnectionCardView = { state: "link" }
  | { state: "prepared" | "pending" | "connected" | "cancelled"; html: string; setup?: Setup & { setup_id: string; generation?: string } };

/**
 * The connection card of an Assistant result that declared a pending connection (`ActionResultView.pending_connection`, C5, ASC-69):
 * the same card a plugin page gets, drawn here from the request's real state. The request is read and cancelled only through the
 * registered actions, as the person in the work's own project and runtime session, so `requireConnectorInitiator` lets only whoever
 * prepared it through: another session's request id draws no card (the page keeps the 「继续接入」 link) and cannot be cancelled. The
 * id comes from the card the Host kept, never from the request. Expired or failed, the card gives way to the link too.
 */
export async function assistantConnectionCard(host: HostPersonEntry, home: string, work: StoredWork, card: AssistantCard, step: "read" | "cancel", say: Say, control?: { signal?: AbortSignal; assertCurrent?: () => void }): Promise<AssistantConnectionCardView> {
  const id = card.status === "done" ? card.presentation?.pending_connection?.authorization_id : undefined;
  if (!id) throw assistantErrors.not_found("Card has no pending connection", { key: "workbench.assistant.error.no-connection" });
  const reference = workReference(work);
  const caller = { ...await localWebActionContext(host, reference, LOCAL_OWNER_PERMISSIONS, control?.signal, control?.assertCurrent ? { assertCurrent: control.assertCurrent } : {}), ...(work.session_id ? { runtime_session_id: work.session_id } : {}) };
  const client = host.actionClient(reference);
  const call = async (definition: ActionDefinition) => await client.invoke(caller, { capability_id: definition.capability_id, provider_id: "system.connectors" }, { authorization_id: id }) as { status: string; setup?: Setup };
  let status: Awaited<ReturnType<typeof call>>;
  // Cancelling someone else's request is refused as it is (the caller hears why); reading one only falls back to the link.
  if (step === "cancel") status = await call(connectorManagementActions.cancel);
  else try { status = await call(connectorManagementActions.authorization); } catch (error) { if (error instanceof ActionError) return { state: "link" }; throw error; }
  const setup = status.setup, state = status.status;
  // Only a login in the browser or one pasted key is done in the card; every other way stays on the connections page.
  if (!setup || !["prepared", "pending", "connected", "cancelled"].includes(state) || !["oauth", "token"].includes(setup.method)) return { state: "link" };
  const title = (await listConnectorSettingsCards(home)).find(row => row.connector_id === setup.service_id)?.title ?? setup.display_name;
  const done = state === "connected" || state === "cancelled";
  const view: ConnectionNeedView & { read: NonNullable<ConnectionNeedView["read"]> } = {
    stage: done ? "line" : state === "pending" ? "running" : setup.method === "oauth" ? "ask" : "key", note: "", danger: false, busy: false, answered: done, accounts: [],
    read: { service_title: title, connection: null },
    ...(done ? { line: state === "connected" ? say("workbench.assistant-connection-card.connected-to-name", { name: title }) : say("workbench.assistant-connection-card.not-connected-nothing-changed-here") } : {}),
  };
  // Preserve the version the work prepared. A fresh directory read could instead identify a replacement service.
  const generation = !done && setup.method === "token" ? connectorAuthorizationInitiator(home, id)?.service_generation : undefined;
  return { state: state as "prepared", html: connectionNeedHtml(say, say("workbench.assistant-connection-card.assistant"), view),
    ...(done ? {} : { setup: { service_id: setup.service_id, method: setup.method, display_name: setup.display_name, setup_id: id,
      ...(generation ? { generation } : {}), ...(setup.connection_id ? { connection_id: setup.connection_id } : {}) } }) };
}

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
    const { offered, unavailable } = agentActions(authority.actions ? await (await authority.actions(RUNTIME)).discover() : []);
    const counts = new Map<string, number>();
    for (const view of offered) counts.set(view.provider.title, (counts.get(view.provider.title) ?? 0) + 1);
    return { executor: "assistant", callable: [...counts].map(([provider, count]) => ({ provider, count })),
      unavailable: unavailable.map(view => ({ key: JSON.stringify([view.provider.provider_id, view.capability_id]), title: view.action.title, provider: view.provider.title, explain: () => unavailableWords(view.availability) })) };
  } catch (error) { return { executor: "assistant", callable: [], unavailable: [], get problem() { return assistantFailureWords(error); } }; }
}
