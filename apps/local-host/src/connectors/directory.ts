import { type ActionCallContext, ActionError, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { type IntegrationKind, type PluginConnectionCardDeclaration, type PluginConnectionServiceDeclaration, connectorRequestServiceFrom } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { ASSISTANT_PERSONAL_OWNER, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { CONNECTOR_USES, type ConnectorCardView, type ConnectorConnectionRecord, type ConnectorDirectoryEntry, type ConnectorUse, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { accountDriver } from "../builtin-drivers.js";
import { connectorMethodsOf } from "../host-connector-methods.js";
import { PLATFORM_OWNER } from "../integration-declarations.js";
import { type IntegrationDeclarationsView, type IntegrationRegistry, homeIntegrationRegistry } from "../integration-registry.js";
import { runBackgroundWorkIn } from "../ui-locale-memory.js";
import { installHostUiText } from "../ui-text-provider.js";
import { activeLocale } from "../web-locale.js";
import { listConnectorConnectionViews } from "./access.js";
import { CONNECTOR_CLIS } from "./cli.js";
import type { StoredMcpConfiguration } from "./mcp-transport.js";
import { connectorAuthorizationInitiator, connectorAuthorizationStatus } from "./oauth.js";
import { connectorMcpProviderId } from "./outbound-mcp.js";
import { type ConnectorWordReader, connectorLinks, projectConnectorStatus, withConnectorConnections, withConnectorObservations, withConnectorProtocols } from "./store.js";

// ---------------------------------------------------------------------------
// connector-directory.ts
// ---------------------------------------------------------------------------

export const CONNECTOR_RECORDS_READ_CAPABILITY_ID = "connectors.records.read";
export const CONNECTOR_RECORDS_READ_VERSION = 1;

/** Capability projection and execution use the same existing read adapter declaration. */
export const supportsConnectorRecords = (connection: Pick<ConnectorConnectionRecord, "auth_method" | "service_id">): boolean =>
  connection.auth_method === "cli" ? Boolean(Object.hasOwn(CONNECTOR_CLIS, connection.service_id) ? CONNECTOR_CLIS[connection.service_id]?.read : undefined)
    : ["token", "oauth"].includes(connection.auth_method) && accountDriver(connection.service_id)?.source !== undefined;

/** Whether some account of the service can be read by `connectors.records.read@1`: the same readers `supportsConnectorRecords` takes. */
export const serviceHasRecordReader = (serviceId: string): boolean =>
  Boolean(Object.hasOwn(CONNECTOR_CLIS, serviceId) && CONNECTOR_CLIS[serviceId]?.read)
    || supportsConnectorRecords({ auth_method: "token", service_id: serviceId }) || supportsConnectorRecords({ auth_method: "oauth", service_id: serviceId });

/** Where a card comes from: the plugin that declared the service and the name its Manifest gives it; null for the platform's own. */
export interface ConnectorDeclaredBy {
  readonly plugin_id: string;
  readonly title: string;
}

export interface ConnectorDirectoryEntryWithSource extends ConnectorDirectoryEntry {
  readonly declared_by: ConnectorDeclaredBy | null;
}

/** The card for one declared service. A plugin's `source_available` reports its source declaration. */
function directoryEntry(declaration: PluginConnectionServiceDeclaration, word: ConnectorWordReader, sourceAvailable: boolean | undefined): ConnectorDirectoryEntry {
  const token = declaration.auth.methods.find(method => method.kind === "token");
  return {
    connector_id: declaration.service_id,
    title: word(declaration.title),
    availability: "live",
    auth_kind: declaration.auth_kind,
    group_id: declaration.group_id,
    summary: word(declaration.summary),
    ...(token ? {
      token_label: word(token.label),
      ...(token.placeholder === undefined ? {} : { token_placeholder: word(token.placeholder) }),
    } : {}),
    ...(declaration.auth_help === undefined ? {} : { auth_help: word(declaration.auth_help) }),
    ...(declaration.setup_links === undefined ? {} : { setup_links: connectorLinks(declaration.setup_links, word) }),
    ...(sourceAvailable === undefined ? {} : { source_available: sourceAvailable }),
    capabilities: declaration.capabilities.map(item => ({ ...item, label: word(item.label) })),
    ...(declaration.outbound_note === undefined ? {} : { outbound_note: word(declaration.outbound_note) }),
    ...(declaration.card === undefined ? {} : { card: cardView(declaration.card, word) }),
  };
}

function cardView({ purpose, provider, client_note, credential, ...shape }: PluginConnectionCardDeclaration, word: ConnectorWordReader): ConnectorCardView {
  return { ...shape, ...(purpose === undefined ? {} : { purpose: word(purpose) }), ...(provider === undefined ? {} : { provider: word(provider) }),
    ...(client_note === undefined ? {} : { client_note: word(client_note) }),
    ...(credential === undefined ? {} : { credential: { ...credential, fields: credential.fields.map(field => ({ ...field, label: word(field.label) })) } }) };
}

/** What the service's accounts can be used for, read from what is declared, in `CONNECTOR_USES` order (§13.7). */
function connectorUses(kinds: ReadonlySet<IntegrationKind> | undefined, declaration: PluginConnectionServiceDeclaration): Pick<ConnectorDirectoryEntry, "uses" | "categories"> {
  const has: Record<ConnectorUse, boolean> = {
    source_pull: kinds?.has("source") === true && Boolean(connectorRequestServiceFrom(declaration)),
    document_import: kinds?.has("document_import") === true,
    assistant_read: serviceHasRecordReader(declaration.service_id),
    web_search: kinds?.has("web_search") === true,
    category: Boolean(declaration.categories?.length),
  };
  return { uses: CONNECTOR_USES.filter(use => has[use]), ...(declaration.categories?.length ? { categories: [...declaration.categories] } : {}) };
}

/** The directory of services, in the order they were declared: built only from declarations, never from a list of names. */
export function connectorDirectory(declarations: IntegrationDeclarationsView & Partial<Pick<IntegrationRegistry, "mcpOwner">>): readonly ConnectorDirectoryEntryWithSource[] {
  installHostUiText();
  const byService = new Map<string, Set<IntegrationKind>>();
  const declaredSources = new Set<string>();
  for (const { declaration: { service_id, kind, integration_id } } of declarations.listIntegrations()) {
    if (service_id === undefined) continue;
    if (kind === "source") {
      declaredSources.add(service_id);
      if (integration_id !== service_id) continue;
    }
    const kinds = byService.get(service_id) ?? new Set<IntegrationKind>();
    kinds.add(kind);
    byService.set(service_id, kinds);
  }
  return declarations.connectionServices().map(service => {
    const { declaration, owner, word } = service;
    const uses = owner === PLATFORM_OWNER ? {} : connectorUses(byService.get(declaration.service_id), declaration);
    const entry = directoryEntry(declaration, word, owner === PLATFORM_OWNER ? undefined : declaredSources.has(declaration.service_id));
    const method_options = connectorMethodsOf(service, declarations.mcpOwner?.(declaration.service_id));
    return {
      ...entry,
      ...uses,
      method_options,
      setup_links: entry.setup_links?.length ? entry.setup_links : method_options.flatMap((method) => method.links),
      // The card says which package declared it: the name its Manifest gives it, the id only when there is no name.
      declared_by: owner === PLATFORM_OWNER ? null : { plugin_id: owner, title: declarations.pluginName(owner) || owner },
    };
  });
}

/**
 * The services a connection can be made to in this Home: what the Home's registry declares now, a built-in plugin's and an installed
 * integration package's alike. It is built on each call, so a package attached or detached is seen at once.
 */
export async function homeConnectorDirectory(home: string): Promise<readonly ConnectorDirectoryEntryWithSource[]> {
  const list = async () => connectorDirectory(await homeIntegrationRegistry(home));
  return activeLocale() === null ? runBackgroundWorkIn(home, list) : list();
}

/**
 * Whether the product can sign in to the service by its declared `oauth` method: a broker, or a client the declaration accepts.
 * Read from this Home's registry, so a service an installed package declares is answered the same way as a built-in one.
 */
export async function connectorLoginReady(home: string, serviceId: string): Promise<boolean> {
  const entry = (await homeConnectorDirectory(home)).find(row => row.connector_id === serviceId);
  return Boolean(entry?.method_options?.some(method => method.kind === "oauth" && method.login_ready));
}

/**
 * The services a connection can be made to in this Home, with whether their OAuth apps are configured; accounts are the connections
 * themselves. Read again on each listing: whether the product's client is configured may have changed.
 */
export async function listConnectorSettingsCards(home: string) {
  return homeConnectorDirectory(home);
}

// ---------------------------------------------------------------------------
// connector-status-view.ts
// ---------------------------------------------------------------------------

export type ConnectorActionInspector = (caller: ActionCallContext) => Promise<ActionView[]>;

/** Four independent projections. Historical checks and calls are labelled with the revision they actually observed. */
export function describeConnectorStatus(home: string, id: string, actions: readonly ActionView[], caller: ActionCallContext) {
  const found = withConnectorConnections(home, store => {
    const row = store.require(id);
    return { row, configured: store.state({ ...row, enabled: true, disconnected_at: null }) === "connected" };
  }, true);
  if (!found) throw connectorErrors["connector.connection.not_found"]("连接不存在");
  const { row, configured } = found;
  const protocol = withConnectorProtocols(home, store => store.get<StoredMcpConfiguration>(id), true);
  return projectConnectorStatus({ revision: row.updated_at, enabled: row.enabled, active: row.enabled && !row.disconnected_at,
    configured: configured && (row.auth_method !== "mcp" && row.auth_method !== "cli" || Boolean(protocol)), source: "connection-owner",
    observations: withConnectorObservations(home, store => store.read(id), true) ?? {}, caller,
    noAuthentication: row.auth_method === "none" || protocol?.protocol === "mcp" && protocol.mode === "none",
    actions: actions.filter(view => view.provider.provider_id === connectorMcpProviderId(id)
      || supportsConnectorRecords(row) && view.capability_id === CONNECTOR_RECORDS_READ_CAPABILITY_ID && view.version === CONNECTOR_RECORDS_READ_VERSION),
  });
}

// ---------------------------------------------------------------------------
// connector-setup-checker.ts
// ---------------------------------------------------------------------------

type Checker = NonNullable<NonNullable<PrologueNodeAdapterOptions["checks"]>["owned"]>[number];
export type ConnectorSetupCheckScope = Parameters<Checker["authorize"]>[0];
const CONNECTOR_SETUP_CHECKER = "molis.connector-setup";

/** The owner proves the request's caller; current Assistant grants are checked independently on every look. */
export function connectorSetupChecker(home: string, authorize: (scope: ConnectorSetupCheckScope) => Promise<void>): Checker {
  const params = { type: "object", properties: { authorization_id: { type: "string", minLength: 36, maxLength: 36 } }, required: ["authorization_id"] };
  const idOf = (input: unknown) => (input as { authorization_id: string }).authorization_id;
  return {
    id: CONNECTOR_SETUP_CHECKER, version: "1", params,
    checkParams: input => {
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1
        || typeof idOf(input) !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOf(input))) return "需要本会话准备接入后得到的 authorization_id";
      return undefined;
    },
    authorize: async (scope, input) => {
      const request = connectorAuthorizationInitiator(home, idOf(input));
      if (scope.plugin_id !== ASSISTANT_PLUGIN_ID || !request || request.runtime_session_id !== scope.session_id || request.actor_id !== scope.actor_id
        || (request.project_id ?? ASSISTANT_PERSONAL_OWNER) !== scope.project_id) throw new ActionError("actions.forbidden", "接入请求不属于当前助理会话");
      await authorize(scope);
    },
    read: async (_scope, input, signal) => {
      signal.throwIfAborted();
      const request = connectorAuthorizationStatus(home, idOf(input));
      if (!request) return { status: "failed", note: "接入请求已经不存在" };
      const source = { ref: `connector-setup:${request.id}` };
      if (request.status === "prepared" || request.status === "pending") return { status: "pending", source, note: "仍在等待本人完成接入；关闭页面不会取消" };
      if (request.status !== "connected") return { status: "failed", source, note: `接入请求已${request.status === "cancelled" ? "取消" : request.status === "expired" ? "过期" : "失败"}` };
      const connection = listConnectorConnectionViews(home, request.service_id).find(row => row.connection_id === request.connection_id);
      if (!connection?.enabled || connection.state !== "connected") return { status: "failed", source, note: "连接已停用、移除或需要重新授权" };
      return { status: "satisfied", source, note: `「${connection.display_name}」已提交接入；继续前核对当前账号、权限及实际能力。登录成功不代表原任务完成` };
    },
  };
}
