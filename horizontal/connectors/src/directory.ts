import { readWorkbenchText, activeLocale } from "@molis-ai/molis-work-host-base";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type ActionCallContext, ActionError, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { type IntegrationKind, type PluginConnectionCardDeclaration, type PluginConnectionServiceDeclaration, connectorRequestServiceFrom } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { CONNECTOR_USES, type ConnectorCardView, type ConnectorConnectionRecord, type ConnectorDirectoryEntry, type ConnectorDoes, type ConnectorUse, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { listConnectorConnectionViews } from "./access-sources.js";
import { connectorMethodsOf } from "./agent-connector-ports.js";
import { connectorCli } from "./cli.js";
import { connectorHost, type ConnectorIntegrations } from "./connector-host.js";
import { connectorMcpProviderId } from "./connector-permissions.js";
import { acceptsAccounts, connectorLinks, type ConnectorWordReader, type IntegrationDeclarationsView, PLATFORM_OWNER, type RegisteredConnectionService } from "./integration-declarations.js";
import type { StoredMcpConfiguration } from "./mcp-pool.js";
import { connectorAuthorizationInitiator, connectorAuthorizationStatus } from "./oauth-authorization.js";
import { withConnectorConnections, withConnectorObservations, withConnectorProtocols } from "./store-lifecycle.js";
import { projectConnectorStatus, refreshRefused } from "./store.js";

// ---------------------------------------------------------------------------
// connector-directory.ts
// ---------------------------------------------------------------------------

export const CONNECTOR_RECORDS_READ_CAPABILITY_ID = "connectors.records.read";

/** Capability projection and execution use the same existing read adapter declaration. */
export const supportsConnectorRecords = (connection: Pick<ConnectorConnectionRecord, "auth_method" | "service_id">, registry: ConnectorIntegrations): boolean =>
  connection.auth_method === "cli" ? Boolean(connectorCli(registry.connectionService(connection.service_id))?.read)
    : ["token", "oauth"].includes(connection.auth_method) && Boolean(registry.accountSource(connection.service_id));

/** Where a card comes from: the plugin that declared the service and the name its Manifest gives it; null for the platform's own. */
export interface ConnectorDeclaredBy {
  readonly plugin_id: string;
  readonly title: string;
}

export interface ConnectorDirectoryEntryWithSource extends ConnectorDirectoryEntry {
  readonly declared_by: ConnectorDeclaredBy | null;
  readonly generation?: string;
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
    ...(declaration.category === undefined ? {} : { category: declaration.category }),
    ...(declaration.ui_kind === undefined ? {} : { ui_kind: declaration.ui_kind }),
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

function cardView({ purpose, provider, client_note, credential, does: _does, ...shape }: PluginConnectionCardDeclaration, word: ConnectorWordReader): ConnectorCardView {
  return { ...shape, ...(purpose === undefined ? {} : { purpose: word(purpose) }), ...(provider === undefined ? {} : { provider: word(provider) }),
    ...(client_note === undefined ? {} : { client_note: word(client_note) }),
    ...(credential === undefined ? {} : { credential: { ...credential, fields: credential.fields.map(field => ({ ...field, label: word(field.label) })) } }) };
}

/** What the service's accounts can be used for, read from what is declared, in `CONNECTOR_USES` order (§13.7). */
function connectorUses(kinds: ReadonlySet<IntegrationKind> | undefined, declaration: PluginConnectionServiceDeclaration): Pick<ConnectorDirectoryEntry, "uses" | "categories"> {
  const has: Record<ConnectorUse, boolean> = {
    source_pull: kinds?.has("source") === true && Boolean(connectorRequestServiceFrom(declaration)),
    document_import: kinds?.has("document_import") === true,
    assistant_read: kinds?.has("source") === true || declaration.auth.methods.some(method => method.kind === "cli" && method.read),
    web_search: kinds?.has("web_search") === true,
    category: Boolean(declaration.categories?.length),
  };
  return { uses: CONNECTOR_USES.filter(use => has[use]), ...(declaration.categories?.length ? { categories: [...declaration.categories] } : {}) };
}

function connectorDoes({ declaration, verbs, word }: RegisteredConnectionService, uses: readonly ConnectorUse[] | undefined): ConnectorDoes {
  const said = declaration.card?.does;
  return { verbs: [...verbs, ...(uses?.includes("source_pull") ? ["watch" as const] : [])],
    ...(said?.things === undefined ? {} : { things: word(said.things) }), ...(said?.writes === undefined ? {} : { writes: word(said.writes) }),
    ...(said?.watches === undefined ? {} : { watches: word(said.watches) }) };
}

/** Only services with an account have a connection card. */
export function connectorDirectory(declarations: IntegrationDeclarationsView & Partial<Pick<ConnectorIntegrations, "mcpOwner">>): readonly ConnectorDirectoryEntryWithSource[] {
  connectorHost().text.install();
  const byService = new Map<string, Set<IntegrationKind>>();
  const declaredSources = new Set<string>();
  for (const { plugin_id, declaration: { service_id, kind, setup, only_messages } } of declarations.listIntegrations()) {
    if (service_id === undefined || setup || only_messages) continue;
    if (kind === "source") {
      declaredSources.add(service_id);
      if (declarations.connectionService(service_id)?.owner !== plugin_id) continue;
    }
    const kinds = byService.get(service_id) ?? new Set<IntegrationKind>();
    kinds.add(kind);
    byService.set(service_id, kinds);
  }
  return declarations.connectionServices().filter(acceptsAccounts).map(service => {
    const { declaration, owner, word } = service;
    const uses = owner === PLATFORM_OWNER ? {} : connectorUses(byService.get(declaration.service_id), declaration);
    const entry = directoryEntry(declaration, word, owner === PLATFORM_OWNER ? undefined : declaredSources.has(declaration.service_id));
    const method_options = connectorMethodsOf(service, declarations.mcpOwner?.(declaration.service_id));
    return {
      ...entry,
      ...uses,
      ...(owner === PLATFORM_OWNER ? {} : { does: connectorDoes(service, uses.uses) }),
      generation: service.generation,
      method_options,
      setup_links: entry.setup_links?.length ? entry.setup_links : method_options.flatMap((method) => method.links),
      // The card says which package declared it: the name its Manifest gives it, the id only when there is no name.
      declared_by: owner === PLATFORM_OWNER ? null : { plugin_id: owner, title: service.pluginName || declarations.pluginName(owner) || owner },
    };
  });
}

/**
 * The Home keeps its services available in settings even while no partition runs their plugins.
 */
export async function homeConnectorDirectory(home: string): Promise<readonly ConnectorDirectoryEntryWithSource[]> {
  const list = async () => connectorDirectory(await connectorHost().integrations.running(home));
  return activeLocale() === null ? connectorHost().text.background(home, list) : list();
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
    return { row, configured: store.configurationState({ ...row, enabled: true, disconnected_at: null }) === "connected" };
  }, true);
  if (!found) throw connectorErrors["connector.connection.not_found"]("Connection not found", { key: "workbench.connectors.error.missing" });
  const { row, configured } = found;
  const protocol = withConnectorProtocols(home, store => store.get<StoredMcpConfiguration>(id), true);
  const observations = withConnectorObservations(home, store => store.read(id), true) ?? {};
  return projectConnectorStatus({ revision: row.updated_at, enabled: row.enabled, active: row.enabled && !row.disconnected_at,
    configured: configured && (row.auth_method !== "mcp" && row.auth_method !== "cli" || Boolean(protocol)), source: "connection-owner",
    observations, caller, refreshRefused: row.auth_method === "oauth" && refreshRefused(home, row, observations.check ?? null),
    noAuthentication: row.auth_method === "none" || protocol?.protocol === "mcp" && protocol.mode === "none",
    actions: actions.filter(view => view.provider.provider_id === connectorMcpProviderId(id)
      || supportsConnectorRecords(row, connectorHost().integrations.of(home)) && view.capability_id === CONNECTOR_RECORDS_READ_CAPABILITY_ID),
  });
}

// ---------------------------------------------------------------------------
// connector-setup-checker.ts
// ---------------------------------------------------------------------------

type Checker = NonNullable<NonNullable<PrologueNodeAdapterOptions["checks"]>["owned"]>[number];
export type ConnectorSetupCheckScope = Parameters<Checker["authorize"]>[0];
export const CONNECTOR_SETUP_CHECKER = "molis.connector-setup";

/** The owner proves the request's caller; current Assistant grants are checked independently on every look. */
export function connectorSetupChecker(home: string, authorize: (scope: ConnectorSetupCheckScope) => Promise<void>): Checker {
  const params = { type: "object", properties: { authorization_id: { type: "string" } }, required: ["authorization_id"] };
  const idOf = (input: unknown) => (input as { authorization_id: string }).authorization_id;
  return {
    id: CONNECTOR_SETUP_CHECKER, params,
    checkParams: input => {
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1
        || !isUuid(idOf(input))) return "$.authorization_id";
      return undefined;
    },
    authorize: async (scope, input) => {
      const request = connectorAuthorizationInitiator(home, idOf(input));
      if (scope.plugin_id !== ASSISTANT_PLUGIN_ID || !request || request.runtime_session_id !== scope.session_id || request.actor_id !== scope.actor_id
        || request.project_id !== scope.project_id) throw new ActionError("actions.forbidden", "Setup request belongs to another assistant session", { text_key: "workbench.connectors.error.foreign-request" });
      await authorize(scope);
    },
    read: async (_scope, input, signal) => {
      signal.throwIfAborted();
      const request = connectorAuthorizationStatus(home, idOf(input));
      if (!request) return { status: "failed", note: readWorkbenchText("workbench.connectors.error.setup-missing") };
      const source = { ref: `connector-setup:${request.id}` };
      if (request.status === "prepared" || request.status === "pending") return { status: "pending", source, note: readWorkbenchText("workbench.connectors.setup.waiting") };
      if (request.status !== "connected") return { status: "failed", source, note: request.status === "cancelled"
        ? readWorkbenchText("workbench.connectors.error.setup-cancelled") : request.status === "expired"
          ? readWorkbenchText("workbench.connectors.error.expired") : readWorkbenchText("workbench.connectors.error.setup-failed") };
      const connection = listConnectorConnectionViews(home, request.service_id).find(row => row.connection_id === request.connection_id);
      if (!connection?.enabled || connection.state !== "connected") return { status: "failed", source, note: readWorkbenchText("workbench.connectors.error.disconnected") };
      return { status: "satisfied", source, note: readWorkbenchText("workbench.connectors.setup.submitted", undefined, textArgs({ name: connection.display_name })) };
    },
  };
}
