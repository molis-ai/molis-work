import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  type ActionAvailability,
  type ActionCallContext,
  type ActionDefinition,
  ActionError,
  type ActionExecutionContext,
  type ActionHandlerBinding,
  type ActionProvider,
  type ActionRegistryPort,
  type ActionSchema,
  type ActionView,
  type InferActionInput,
  bindActionHandler,
  defineErrorCodes,
  requireSynchronous,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, mcpReadTrust, permissionScopeKey, subjectKeyOf, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  type AgentMcpLibrary,
  type AgentMcpServerView,
  type AgentMcpToolDescriptor,
  type AgentMcpToolFacts,
  type AgentSkillOwner,
  type McpToolAnnotations,
  mcpToolEffect,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { defineConnectorUsagesAction } from "@molis-ai/molis-work-contracts/services/connector-host";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type HomeTables, homeSqlitePath, registerHomeTables, withHomeDatabase, withHomeTransaction } from "@molis-ai/molis-work-storage";
import { hostLog, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { EXTERNAL_MCP_CAPABILITY_PREFIX, EXTERNAL_MCP_PERMISSION } from "./connector-permissions.js";
import { oauthRefreshGuard } from "./oauth-authorization.js";
import { withConnectorConnections, withConnectorObservations } from "./store-lifecycle.js";
import { observeConnectionCall, projectConnectorStatus } from "./store.js";

// ---------------------------------------------------------------------------
// Shared MCP action contracts, schema normalization & registration set
// ---------------------------------------------------------------------------

/** A readable id segment; anything the id alphabet cannot hold gets a short hash so different names never collide. */
export function mcpIdPart(value: string): string {
  const clean = value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
  return clean === value ? clean : `${clean}_${createHash("sha256").update(value).digest("hex").slice(0, 8)}`;
}

const toolArguments = { type: "object" } as const;

/** An unsupported contract remains visible but cannot accept input; the raw schema stays in the server snapshot. */
export function mcpInputContract(declared: Record<string, unknown> | undefined): { schema: ActionSchema; availability: ActionAvailability } {
  try {
    const schema = mcpActionInputSchema(declared ?? toolArguments);
    compileActionSchema(schema);
    return { schema, availability: { available: true } };
  } catch {
    return {
      schema: { not: {} },
      availability: { available: false, code: "actions.schema_unsupported", reason: "Unsupported MCP tool input schema", text_key: "workbench.connectors.error.tool-schema" },
    };
  }
}

function mcpActionInputSchema(schema: ActionSchema): ActionSchema {
  const properties = schema.properties;
  if (!isRecord(properties)) return schema;
  const headers = new Set<string>();
  const parameters = Object.entries(properties).map(([name, value]) => {
    if (!isRecord(value) || !("x-mcp-header" in value)) return [name, value];
    const header = value["x-mcp-header"];
    if (
      typeof header !== "string" ||
      !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(header) ||
      !("type" in value) ||
      typeof value.type !== "string" ||
      !["string", "integer", "boolean"].includes(value.type) ||
      headers.has(header.toLowerCase())
    ) {
      throw new Error("MCP parameter header annotation is invalid");
    }
    headers.add(header.toLowerCase());
    const { "x-mcp-header": _header, ...parameter } = value;
    return [name, parameter];
  });
  return headers.size ? { ...schema, properties: Object.fromEntries(parameters) } : schema;
}

export function mcpToolDescription(serverLabel: string, description: string | undefined): string {
  return readWorkbenchText("workbench.mcp.external-tool", undefined, textArgs({ server: serverLabel, description: description ?? "" }));
}

/** Model-facing MCP tool description (Decision 74 / 92): stable English framing for KV-cache stability. */
export function mcpModelToolDescription(serverLabel: string, description: string | undefined): string {
  return readWorkbenchText("workbench.mcp.external-tool", "en", textArgs({ server: serverLabel, description: description ?? "" }));
}

function toolRegistration(definition: ActionDefinition, description: string | undefined) {
  return { ...definition, action: { ...definition.action, description } };
}

export function mcpToolAnnotations(value: unknown): McpToolAnnotations | undefined {
  if (!value || typeof value !== "object") return undefined;
  const hints = value as Record<string, unknown>, kept: Record<string, boolean> = {};
  for (const key of ["readOnlyHint", "destructiveHint", "openWorldHint", "idempotentHint"] as const) {
    if (typeof hints[key] === "boolean") kept[key] = hints[key];
  }
  return Object.keys(kept).length ? kept : undefined;
}

function mcpActionShape(annotations: McpToolAnnotations | undefined, trusted: boolean) {
  const effect = mcpToolEffect(annotations, trusted);
  return effect === "read" ? { operation: "query", kind: "query", effect } as const
    : { operation: "command", kind: "operation", effect } as const;
}

export function createRegistrationSet() {
  const entries = new Map<string, { signature: string; dispose: () => void; facts?: AgentMcpToolFacts }>();
  return {
    tool(key: string) { return entries.get(key)?.facts; },
    ensure(key: string, signature: string, register: () => () => void, facts?: AgentMcpToolFacts): void {
      const current = entries.get(key);
      if (current?.signature === signature) return;
      current?.dispose();
      entries.delete(key);
      entries.set(key, { signature, dispose: register(), facts });
    },
    retain(keys: ReadonlySet<string>): void {
      for (const [key, entry] of entries) {
        if (!keys.has(key)) { entry.dispose(); entries.delete(key); }
      }
    },
    clear(): void {
      for (const entry of entries.values()) entry.dispose();
      entries.clear();
    },
  };
}

const EXTERNAL_MCP_OUTPUT: ActionSchema = {
  type: "object",
  properties: { text: { type: "string" }, truncated: { type: "boolean" } },
  required: ["text", "truncated"],
};

/** One tool contract and one registration lifetime. Each transport keeps its own authorization and observation. */
export function registerMcpTool(options: {
  registry: ActionRegistryPort;
  set: ReturnType<typeof createRegistrationSet>;
  provider: ActionProvider;
  capabilityId: string;
  facts: AgentMcpToolFacts;
  description: string;
  permissions: readonly string[];
  trust?: string;
  availability(caller: ActionCallContext): ActionAvailability;
  libraryId?: number;
  enabled?: boolean;
  call(input: Record<string, unknown>, caller: ActionExecutionContext, readOnly: boolean): Promise<unknown>;
}) {
  const { facts, provider, capabilityId, description, trust } = options;
  const { operation, kind, effect } = mcpActionShape(facts.annotations, !!trust);
  const contract = mcpInputContract(facts.input_schema);
  const project = facts.scope.kind === "partition";
  const definition: ActionDefinition<InferActionInput<typeof toolArguments>> = {
    capability_id: capabilityId, operation,
    action: {
      title: facts.tool,
      description: mcpModelToolDescription(provider.title, description),
      kind, effect,
      scope: project ? "project" : "home", audiences: ["user", "workflow", "agent", "mcp", "plugin"],
      // Whatever it answers comes from what the person connected.
      permissions: options.permissions, tells_of: [PLUGIN_CONNECTIONS_PERMISSION], scheduling: "concurrent", execution: { cost: "unknown" }, subject_kinds: [],
      input_schema: contract.schema, output_schema: project ? EXTERNAL_MCP_OUTPUT : { type: "object" },
      ...(project ? { result_view: { summary: readWorkbenchText("common.presentation.done", "en"), summary_text: { owner: "workbench", key: "common.presentation.done" }, text_pointer: "/text" } } : {}),
    },
  };
  const signature = JSON.stringify([provider, toolRegistration(definition, description), facts, trust, options.enabled, options.libraryId]);
  options.set.ensure(capabilityId, signature, () => {
    const lifetime = effect === "read" ? new AbortController() : undefined;
    const dispose = options.registry.registerProvider({
      provider, availability: options.availability, definitions: [definition],
      handlers: [bindActionHandler(definition, async (input, caller) => {
        const signal = lifetime ? caller.signal ? AbortSignal.any([caller.signal, lifetime.signal]) : lifetime.signal : caller.signal;
        signal?.throwIfAborted();
        return options.call(input, { ...caller, signal }, effect === "read");
      }, { availability: () => contract.availability })],
    });
    return () => { lifetime?.abort(); dispose(); };
  }, facts);
}

// ---------------------------------------------------------------------------
// Unified SQLite storage in `home.db` (`outbound_mcp_state`)
// ---------------------------------------------------------------------------

const OUTBOUND_MCP_SCHEMA = `
  CREATE TABLE IF NOT EXISTS outbound_mcp_state (
    kind TEXT NOT NULL CHECK (kind IN ('connector_seen', 'external_seen')),
    scope_key TEXT NOT NULL,
    project_id TEXT,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (kind, scope_key)
  );
  CREATE INDEX IF NOT EXISTS idx_outbound_mcp_state_project
    ON outbound_mcp_state (project_id)
    WHERE project_id IS NOT NULL;
`;

/** Unified outbound MCP discovery cache in `home/home.db` (`SLIM-09`). */
export const OUTBOUND_MCP_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "horizontal/connectors",
  schema: OUTBOUND_MCP_SCHEMA,
  forgetProject: {
    id: "outbound-mcp",
    label: null,
    forget(db, projectId) {
      db.prepare("DELETE FROM outbound_mcp_state WHERE project_id = ?").run(projectId);
    },
  },
};

export type OutboundMcpStateKind = "connector_seen" | "external_seen";

export interface OutboundMcpStateRow {
  readonly scope_key: string;
  readonly project_id: string | null;
  readonly payload_json: string;
  readonly updated_at: string;
}

const hasHomeBlock = (home: string): boolean => existsSync(homeSqlitePath(home, OUTBOUND_MCP_HOME_TABLES.block));

export function readOutboundRows(home: string, kind: OutboundMcpStateKind, projectId?: string): OutboundMcpStateRow[] {
  if (!hasHomeBlock(home)) return [];
  registerHomeTables(OUTBOUND_MCP_HOME_TABLES);
  return withHomeDatabase(home, OUTBOUND_MCP_HOME_TABLES, ({ reader }) => (
    projectId === undefined
      ? reader.prepare("SELECT scope_key, project_id, payload_json, updated_at FROM outbound_mcp_state WHERE kind = ?").all(kind)
      : reader.prepare("SELECT scope_key, project_id, payload_json, updated_at FROM outbound_mcp_state WHERE kind = ? AND project_id = ?").all(kind, projectId)
  ) as unknown as OutboundMcpStateRow[]);
}

export function readOutboundRow(home: string, kind: OutboundMcpStateKind, scopeKey: string): OutboundMcpStateRow | undefined {
  if (!hasHomeBlock(home)) return undefined;
  registerHomeTables(OUTBOUND_MCP_HOME_TABLES);
  return withHomeDatabase(home, OUTBOUND_MCP_HOME_TABLES, ({ reader }) =>
    reader.prepare("SELECT scope_key, project_id, payload_json, updated_at FROM outbound_mcp_state WHERE kind = ? AND scope_key = ?").get(kind, scopeKey) as OutboundMcpStateRow | undefined);
}

export function writeOutboundRow(home: string, kind: OutboundMcpStateKind, scopeKey: string, payloadJson: string, projectId: string | null = null): void {
  registerHomeTables(OUTBOUND_MCP_HOME_TABLES);
  const now = new Date().toISOString();
  withHomeTransaction(home, OUTBOUND_MCP_HOME_TABLES, db => {
    db.prepare("INSERT OR REPLACE INTO outbound_mcp_state (kind, scope_key, project_id, payload_json, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(kind, scopeKey, projectId, payloadJson, now);
  });
}

export function deleteOutboundRow(home: string, kind: OutboundMcpStateKind, scopeKey: string): void {
  if (!hasHomeBlock(home)) return;
  registerHomeTables(OUTBOUND_MCP_HOME_TABLES);
  withHomeTransaction(home, OUTBOUND_MCP_HOME_TABLES, db => {
    db.prepare("DELETE FROM outbound_mcp_state WHERE kind = ? AND scope_key = ?").run(kind, scopeKey);
  });
}

/** Reads and validates JSON payloads for one outbound state kind, skipping malformed individual rows. */
export function readOutboundJsonMap<T>(home: string, kind: OutboundMcpStateKind, valid: (value: unknown) => value is T, projectId?: string): Record<string, T> {
  const out: Record<string, T> = {};
  for (const row of readOutboundRows(home, kind, projectId)) {
    try {
      const parsed: unknown = JSON.parse(row.payload_json);
      if (valid(parsed)) out[row.scope_key] = parsed;
    } catch { /* Malformed individual rows are skipped. */ }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Project-scoped external MCP directory (`mcp.external.*`) & status/management
// ---------------------------------------------------------------------------

export const projectMcpProviderId = (owner: AgentSkillOwner, id: string) => `${owner.plugin_id}#mcp:${id}`;

export function projectMcpRevision(home: string, server: AgentMcpServerView): string | undefined {
  if (!server.enabled) return undefined;
  if (!server.auth_connection_id) return server.connection_identity;
  return withConnectorConnections(home, store => {
    const row = store.get(server.auth_connection_id!);
    return row?.enabled && !row.disconnected_at ? server.connection_identity : undefined;
  }, true);
}

export function describeProjectMcpStatus(home: string, owner: AgentSkillOwner, server: AgentMcpServerView, actions: readonly ActionView[], caller: ActionCallContext) {
  const revision = projectMcpRevision(home, server);
  const status = projectConnectorStatus({
    revision: revision ?? String(server.version),
    configured: true, enabled: server.enabled, active: !!revision, source: "project-mcp-owner",
    noAuthentication: server.credential === "none", live: server.health === "connected",
    observations: withConnectorObservations(home, store => store.read(server.id), true) ?? {},
    caller,
    actions: actions.filter(view => view.provider.provider_id === projectMcpProviderId(owner, server.id)),
  });
  if (caller.project_id !== owner.project_id) {
    status.authorization.work = { state: "blocked", missing_permissions: [], source: "current-project", note: readWorkbenchText("workbench.connectors.status.other-project") };
    if (server.tools.length) status.capabilities.state = "blocked";
  }
  return status;
}

export type ExternalPlace = { project_id: string; storage_key: string };

/** Where the tools of a Home's MCP servers are registered, what the person trusts, and what keeps a project's tools to that project. */
export interface McpDirectoryHost {
  /** The actions of one project, or the Home's own. */
  actionRegistry(place?: ExternalPlace): ActionRegistryPort;
  readonly permissions: { readonly service: UnifiedPermissionService } | undefined;
  /** Refuses once the project was closed, moved or removed. */
  holdAuthorizationProject(place: ExternalPlace): () => void;
}

type ExternalSeen = ExternalPlace & { plugin_id: string; runtime_id: string; tools: Omit<AgentMcpToolDescriptor, "trusted_read">[] };

const isExternalSeen = (value: unknown): value is ExternalSeen => Boolean(value && typeof value === "object" && Array.isArray((value as ExternalSeen).tools));
const externalCapabilityId = (tool: ExternalSeen["tools"][number]) => `${EXTERNAL_MCP_CAPABILITY_PREFIX}${mcpIdPart(tool.server)}.${mcpIdPart(tool.tool)}`;

function writeExternalMcpSeen(homeDirectory: string | undefined, key: string, entry: ExternalSeen): void {
  if (!homeDirectory) return;
  try {
    if (entry.tools.length) writeOutboundRow(homeDirectory, "external_seen", key, JSON.stringify(entry), entry.project_id);
    else deleteOutboundRow(homeDirectory, "external_seen", key);
  } catch (error) {
    hostLog.warn("connections", "mcp_restart_copy_unwritten", error);
  }
}

function registerExternalServerTools(options: {
  homeDirectory?: string;
  permissions: UnifiedPermissionService | undefined;
  registry: ActionRegistryPort;
  set: ReturnType<typeof createRegistrationSet>;
  place: ExternalPlace;
  owner: AgentSkillOwner;
  library: AgentMcpLibrary;
  libId: number;
  server: AgentMcpServerView;
  tools: ExternalSeen["tools"];
}): void {
  const { homeDirectory, permissions, registry, set, place, owner, library, libId, server, tools } = options;
  const scope = { kind: "partition", partitionId: place.project_id } as const;
  const identity = server.connection_identity;
  const trust = permissions && identity ? mcpReadTrust(permissions, scope, server.id, identity) : undefined;
  const providerId = projectMcpProviderId(owner, server.id);
  for (const tool of tools) {
    if (tool.server !== server.id) continue;
    const label = tool.server_label, id = externalCapabilityId(tool);
    registerMcpTool({
      set, registry, capabilityId: id, description: tool.description, trust, enabled: server.enabled, libraryId: libId,
      provider: { provider_id: providerId, title: label, kind: "mcp", project_id: place.project_id },
      permissions: [EXTERNAL_MCP_PERMISSION],
      facts: { server: server.id, tool: tool.tool, scope, connection_identity: identity,
        input_schema: tool.input_schema, annotations: mcpToolAnnotations(tool.annotations) },
      availability: () => server.enabled ? { available: true }
        : { available: false, code: "actions.connection_unavailable", reason: "External MCP server disabled", text_key: "workbench.connectors.error.named-disabled", text_args: { name: label } },
      async call(input, caller, readOnly) {
        await caller.beforeEffect();
        const invoke = (onBusinessDispatch?: () => void, onBusinessResult?: (outcome: "succeeded" | "failed" | "unknown") => void) =>
          library.call!(owner, tool, input, {
            signal: caller.signal, beforeDispatch: caller.beforeEffect, assertCurrent: caller.assert_authority_current,
            onBusinessDispatch, onBusinessResult, trusted_read: readOnly, connection_identity: identity,
          });
        return homeDirectory
          ? observeConnectionCall(homeDirectory, server.id, { capability_id: id, provider_id: providerId }, caller,
              async () => {
                const current = (await library.list(owner)).find(row => row.id === server.id);
                return current ? projectMcpRevision(homeDirectory, current) : undefined;
              }, invoke)
          : invoke();
      },
    });
  }
}

/** Tools of connected external MCP servers enter the same project directory as every plugin action. */
export function createExternalMcpDirectory(options: { localHost: McpDirectoryHost; homeDirectory?: string }) {
  let closed = false;
  type Registration = { assertCurrent: () => void; refreshTrust?: (scope: string, subject: string) => void; set?: ReturnType<typeof createRegistrationSet>; restoring?: Promise<void> };
  const registered = new Map<string, Registration>();
  const currentEntry = (key: string) => {
    const entry = registered.get(key);
    if (!entry) return;
    try { entry.assertCurrent(); return entry; }
    catch (error) {
      if (!(error instanceof ActionError) || error.code !== "host.project_closing") throw error;
      registered.delete(key);
    }
  };
  const permissions = options.localHost.permissions?.service;
  const stopRevocations = permissions?.onRevoked(event => {
    if (event.capability !== capability.mcpTrustAnnotations) return;
    for (const key of registered.keys()) currentEntry(key)?.refreshTrust?.(event.scopeKey, event.subjectKey);
  });
  const libraries = new WeakMap<object, number>();
  let libraryCount = 0;
  const libraryId = (library: object) => {
    let id = libraries.get(library);
    if (id === undefined) libraries.set(library, id = ++libraryCount);
    return id;
  };
  const lastSeen = new Map<string, ExternalSeen["tools"]>();
  const readSeen = (projectId?: string) => options.homeDirectory ? readOutboundJsonMap(options.homeDirectory, "external_seen", isExternalSeen, projectId) : {};

  async function sync(place: ExternalPlace, runtimeId: string, library: AgentMcpLibrary, owner: AgentSkillOwner, check?: () => void | boolean): Promise<void> {
    if (closed || !library.tools || !library.call || !library.live) return;
    const pluginId = owner.plugin_id, key = JSON.stringify([place.project_id, pluginId]);
    if (!lastSeen.has(key)) {
      const saved = readSeen(place.project_id)[key];
      if (saved) lastSeen.set(key, saved.tools);
    }
    const live = await library.tools(owner);
    if (closed) return;
    const servers = new Map((await library.list(owner)).map(server => [server.id, server]));
    if (closed) return;
    const configured = new Set(servers.keys());
    const connected = new Set([...servers.values()].filter(server => server.health === "connected").map(server => server.id));
    const tools = [...live.map(({ trusted_read: _trust, ...tool }) => tool), ...(lastSeen.get(key) ?? []).filter(tool => configured.has(tool.server) && !connected.has(tool.server))];
    if (check?.() === false) return;
    lastSeen.set(key, tools);
    writeExternalMcpSeen(options.homeDirectory, key, { ...place, plugin_id: pluginId, runtime_id: runtimeId, tools });
    const registry = options.localHost.actionRegistry(place);
    const set = currentEntry(key)?.set ?? createRegistrationSet();
    const scope = { kind: "partition", partitionId: place.project_id } as const;
    set.retain(new Set(tools.map(externalCapabilityId)));
    const register = (server: AgentMcpServerView) =>
      registerExternalServerTools({ homeDirectory: options.homeDirectory, permissions, registry, set, place, owner, library, libId: libraryId(library), server, tools });
    registered.set(key, {
      set, assertCurrent: options.localHost.holdAuthorizationProject(place),
      refreshTrust: (scopeKey, subject) => {
        if (permissionScopeKey(scope) !== scopeKey) return;
        for (const server of servers.values()) if (subject === subjectKeyOf({ kind: "mcp", serverId: server.id })) register(server);
      },
    });
    for (const server of servers.values()) register(server);
  }

  return {
    holdTool(view: ActionView) {
      if (view.provider.kind !== "mcp") return undefined;
      const { provider_id, project_id } = view.provider;
      const key = JSON.stringify([project_id, provider_id.split("#mcp:")[0]]);
      const current = () => currentEntry(key)?.set?.tool(view.capability_id);
      const facts = current();
      if (!facts || !provider_id.endsWith(`#mcp:${facts.server}`)) return undefined;
      return { facts, assertCurrent() {
        if (current() !== facts) throw new ActionError("actions.provider_changed", "Connection tools changed", { text_key: "workbench.connectors.error.tools-changed" });
      } };
    },
    refresh: (reference: ExternalPlace, runtimeId: string, library: AgentMcpLibrary, owner: AgentSkillOwner) => sync(reference, runtimeId, library, owner),
    sync: (runtime: { readonly project_id: string; readonly store: { readonly path: string } }, runtimeId: string, library: AgentMcpLibrary, owner: AgentSkillOwner, check?: () => void) =>
      sync({ project_id: runtime.project_id, storage_key: runtime.store.path }, runtimeId, library, owner, check),
    async restore(reference: ExternalPlace, libraryFor: (runtimeId: string) => Promise<AgentMcpLibrary | undefined>): Promise<void> {
      if (closed) return;
      const pending = Object.entries(readSeen(reference.project_id))
        .filter(([, entry]) => entry.project_id === reference.project_id && entry.storage_key === reference.storage_key);
      await Promise.all(pending.map(([key, entry]) => {
        const current = currentEntry(key);
        if (current) return current.restoring;
        const registration: Registration = { assertCurrent: options.localHost.holdAuthorizationProject(reference) };
        registered.set(key, registration);
        registration.restoring = (async () => {
          try {
            const library = await libraryFor(entry.runtime_id);
            if (library && registered.get(key) === registration) {
              await sync(entry, entry.runtime_id, library, { project_id: entry.project_id, plugin_id: entry.plugin_id }, () => {
                registration.assertCurrent();
                return registered.get(key) === registration;
              });
            }
          } catch (error) {
            hostLog.warn("connections", "mcp_restore_failed", error, { runtime_id: entry.runtime_id });
          } finally {
            if (registered.get(key) === registration) registered.delete(key);
          }
        })();
        return registration.restoring;
      }));
    },
    close() {
      closed = true;
      stopRevocations?.();
      for (const { set } of registered.values()) set?.clear();
      registered.clear();
      lastSeen.clear();
    },
  };
}

export interface ProjectMcpManagementPort {
  library(): Promise<AgentMcpLibrary | undefined>;
  refresh(owner: AgentSkillOwner): Promise<void>;
}
export const noProjectMcp: ProjectMcpManagementPort = {
  library: async () => undefined,
  refresh: async () => { throw new Error("Project MCP runtime is missing"); },
};
const projectMcpErrors = defineErrorCodes("connector.project_mcp", { unknown: "not_found", changed: "conflict" });

const projectMcpView = (owner: AgentSkillOwner, server: AgentMcpServerView) => ({
  connection_id: server.id, service_id: "mcp-bearer", display_name: server.label, source: "project_mcp" as const,
  project_id: owner.project_id, source_plugin_id: owner.plugin_id, revision: String(server.version),
  enabled: server.enabled, transport: server.transport, state: server.health, credential: server.credential,
  ...(server.endpoint ? { endpoint: server.endpoint } : {}),
  tools: server.tools.map(tool => ({ tool: tool.tool })),
});

const managedCatalog = async (library: AgentMcpLibrary | undefined, caller: Pick<ActionCallContext, "project_id">) =>
  (await library?.catalog?.() ?? []).filter(({ owner }) => !caller.project_id || owner.project_id === caller.project_id);

export const projectMcpUsages = defineConnectorUsagesAction("connectors.project_mcp.usages", "Connections used by project MCP servers", ["connectors:management:read"], "home");

export function projectMcpUsagesHandler(home: string, port: ProjectMcpManagementPort, projectNames?: () => Promise<ReadonlyMap<string, string>>): ActionHandlerBinding {
  return bindActionHandler(projectMcpUsages, async ({ connection_id: id }, caller) => {
    const connection = withConnectorConnections(home, store => store.get(id), true);
    if (!connection || connection.auth_method !== "mcp" && connection.service_id !== "mcp-bearer") return { usages: [] };
    const library = await port.library();
    if (!library?.catalog) throw new ActionError("actions.unavailable", "Project MCP catalog unavailable", { text_key: "common.error.unavailable" });
    const matches = (await managedCatalog(library, caller)).filter(({ server }) => server.auth_connection_id === id);
    if (!matches.length) return { usages: [] };
    const names = await projectNames?.().catch(() => new Map<string, string>());
    return {
      usages: matches.map(({ server, owner }) => ({
        usage_id: server.id, title: `${names?.get(owner.project_id) ?? owner.project_id} · ${server.label}`, enabled: server.enabled, actions: [],
      })),
    };
  });
}

export async function listProjectMcpConnections(home: string, port: ProjectMcpManagementPort, actions: readonly ActionView[], caller: ActionCallContext) {
  return (await managedCatalog(await port.library(), caller)).map(({ owner, server }) => ({
    ...projectMcpView(owner, server),
    status: describeProjectMcpStatus(home, owner, server, actions, caller),
  }));
}

export async function manageProjectMcp(home: string, port: ProjectMcpManagementPort, caller: Parameters<ActionHandlerBinding["handle"]>[0],
  input: { connection_id: string; action: "check" | "enable" | "disable" | "remove" }) {
  const library = await port.library();
  const entry = (await managedCatalog(library, caller)).find(row => row.server.id === input.connection_id);
  if (!library || !entry) throw projectMcpErrors.unknown("Project MCP connection not found", { key: "workbench.connectors.error.project-missing" });
  const { owner, server } = entry;
  await caller.beforeEffect();
  let verification: { available: boolean; reason?: string } | undefined;
  if (input.action === "remove") {
    await library.control(owner, server.id, "remove", { expected_version: server.version, signal: caller.signal, beforeDispatch: caller.beforeEffect, assertCurrent: caller.assert_authority_current });
  } else if (input.action === "check") {
    await checkProjectMcp(home, library, owner, server, caller);
  } else {
    const saved = await library.save(owner, {
      id: server.id, expected_version: server.version, label: server.label, enabled: input.action === "enable",
      connect_timeout_ms: server.connect_timeout_ms, idle_timeout_ms: server.idle_timeout_ms, transport: server.transport,
      ...(server.transport === "stdio"
        ? { directory: server.directory, executable: server.executable, argv: server.argv }
        : { endpoint: server.endpoint, auth: { kind: server.credential === "present" ? "keep-existing" : "none" } }),
    }, { signal: caller.signal, beforeDispatch: caller.beforeEffect, assertCurrent: caller.assert_authority_current });
    if (input.action === "enable") {
      try {
        await checkProjectMcp(home, library, owner, saved, caller);
        verification = { available: true };
      } catch {
        await caller.beforeEffect(); caller.signal?.throwIfAborted();
        verification = { available: false, reason: readWorkbenchText("workbench.connectors.error.enabled-failed") };
      }
    }
  }
  await port.refresh(owner);
  const current = (await library.list(owner)).find(row => row.id === server.id);
  return {
    connection_id: server.id, connection: current ? projectMcpView(owner, current) : null, removed: !current,
    ...(verification ? { verification } : {}), service_authorization_revoked: false,
  };
}

async function checkProjectMcp(home: string, library: AgentMcpLibrary, owner: AgentSkillOwner, server: AgentMcpServerView, caller: Parameters<ActionHandlerBinding["handle"]>[0]) {
  const revision = projectMcpRevision(home, server);
  const accountCurrent = server.auth_connection_id && revision ? oauthRefreshGuard(home, server.auth_connection_id) : undefined;
  const remember = async (outcome: "connected" | "failed") => {
    await caller.beforeEffect(); caller.signal?.throwIfAborted();
    const current = (await library.list(owner)).find(row => row.id === server.id);
    caller.signal?.throwIfAborted();
    requireSynchronous(caller.assert_authority_current?.());
    accountCurrent?.();
    // A first handshake adds the actual directory or account source to the saved target's identity.
    // Only a successful connection of this same configuration may supply that identity.
    const verified = current && projectMcpRevision(home, current);
    const connecting = server.health !== "connected" && outcome === "connected";
    if (!revision || !verified || !current || current.version !== server.version || current.auth_connection_id !== server.auth_connection_id
      || outcome === "connected" && current.health !== "connected" || !connecting && verified !== revision) {
      throw projectMcpErrors.changed("Connection changed during verification", { key: "workbench.connectors.error.check-changed" });
    }
    withConnectorObservations(home, store => store.check(server.id, {
      at: new Date().toISOString(), revision: verified, outcome,
      authorization: server.credential === "none" ? "not-required" : outcome === "connected" ? "verified" : "unknown",
    }));
  };
  try {
    await library.control(owner, server.id, server.health === "connected" ? "refresh" : "connect", {
      expected_version: server.version, signal: caller.signal, beforeDispatch: caller.beforeEffect, assertCurrent: caller.assert_authority_current,
    });
  } catch (error) {
    await remember("failed").catch(() => undefined);
    throw error;
  }
  await remember("connected");
}
