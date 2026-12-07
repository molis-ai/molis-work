import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  connectorRequestServiceFrom,
  type ConnectorRequestService,
  type IntegrationKind,
  type PluginConnectionServiceDeclaration,
  type PluginIntegrationDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { connectorWords, platformConnectorWords, type ConnectorGuide, type ConnectorTextSource, type ConnectorWordReader } from "./connector-words.js";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Who holds a service or an integration when the platform itself declared it. */
export const PLATFORM_OWNER = "platform";

const liveCapability = (key: string) => ({ label: { key }, fulfillment: "live" as const });

/**
 * The two platform infrastructure key services (`model-api` for unified ModelProviderRecord keys — text, image, TypeSafe — and
 * `mcp-bearer` for generic remote MCP endpoints; SLIM-11 removed plugin-specific `image-api` and `typesafe` platform entries).
 */
export const HOST_CORE_CONNECTION_SERVICES: readonly PluginConnectionServiceDeclaration[] = [
  {
    service_id: "model-api", title: { key: "workbench.connection-service.model-api.title" }, group_id: "work", auth_kind: "token",
    summary: { key: "workbench.connection-service.model-api.summary" },
    auth: { methods: [{ kind: "token", label: { key: "workbench.connection-service.model-api.token" }, placeholder: "sk-…" }] },
    capabilities: [liveCapability("workbench.connection-service.model-api.inference"), liveCapability("workbench.connection-service.model-api.choose")],
  },
  {
    service_id: "mcp-bearer", title: { key: "workbench.connection-service.mcp-bearer.title" }, group_id: "code", auth_kind: "token",
    summary: { key: "workbench.connection-service.mcp-bearer.summary" },
    auth: { methods: [{ kind: "token", label: "Bearer Token" }] },
    capabilities: [liveCapability("workbench.connection-service.mcp-bearer.tools"), { label: "Coding Agent", fulfillment: "live" }],
  },
];

export interface RegisteredConnectionService {
  readonly declaration: PluginConnectionServiceDeclaration;
  /** A plugin id, or `platform`. */
  readonly owner: string;
  readonly word: ConnectorWordReader;
  readonly guides: readonly ConnectorGuide[];
}

export interface RegisteredIntegration {
  readonly declaration: PluginIntegrationDeclaration;
  readonly plugin_id: string;
}

/**
 * What the Home's plugins have declared (PG-046): the services and the integrations, each held by whoever declared it first. It reads
 * Manifests and nothing else, so the registry that starts the plugins and the settings page that lists the services use the same
 * rule. A plugin that declares an id someone holds is refused and the holder is not touched; platform declarations are first.
 */
export class IntegrationDeclarations {
  private readonly services = new Map<string, RegisteredConnectionService>();
  private readonly integrations = new Map<string, RegisteredIntegration>();
  private readonly presentations = new Map<string, { readonly plugin_id: string }>();
  private readonly declared = new Map<string, { services: readonly string[]; integrations: readonly string[]; presentations: readonly string[] }>();
  /** The display name each declaring plugin's Manifest gives it, for the cards that say where a service comes from. */
  private readonly names = new Map<string, () => string>();

  constructor(platform: readonly PluginConnectionServiceDeclaration[] = []) {
    for (const declaration of platform) {
      if (this.services.has(declaration.service_id)) throw pluginErrors.integration_declaration_conflict(`平台声明了重复的连接服务 ${declaration.service_id}`);
      this.services.set(declaration.service_id, { declaration, owner: PLATFORM_OWNER, word: platformConnectorWords, guides: [] });
    }
  }

  /** Refuse when an id this Manifest declares is held by another. Nothing is recorded. */
  assertFree(manifest: PluginManifest): void {
    for (const id of manifest.source_presentations ?? []) {
      const holder = this.presentations.get(id);
      if (holder && holder.plugin_id !== manifest.plugin_uuid) throw conflict("来源展示", id, holder.plugin_id);
    }
    for (const service of manifest.connection_services ?? []) {
      const holder = this.services.get(service.service_id);
      if (holder && holder.owner !== manifest.plugin_uuid) throw conflict("连接服务", service.service_id, holder.owner);
    }
    // T-302 二审登记 (T-330): a document import is known by its document_source, which the Home's `documentImports` reads as a table.
    // Two plugins writing one source would silently replace the first (an artifact document import would read with the later plugin's
    // service); one Manifest writing it twice is the same collision one step earlier.
    const documentSources = new Map<string, string>();
    for (const integration of manifest.integrations ?? []) {
      const holder = this.integrations.get(integration.integration_id);
      if (holder && holder.plugin_id !== manifest.plugin_uuid) throw conflict("集成", integration.integration_id, holder.plugin_id);
      if (integration.kind !== "document_import" || integration.document_source === undefined) continue;
      const declared = documentSources.get(integration.document_source);
      if (declared) throw pluginErrors.integration_declaration_conflict(
        `文档来源 ${integration.document_source} 在同一个 Manifest 里声明了两次（${declared} 与 ${integration.integration_id}）`);
      documentSources.set(integration.document_source, integration.integration_id);
      const owner = [...this.integrations.values()].find(entry => entry.declaration.kind === "document_import"
        && entry.declaration.document_source === integration.document_source && entry.plugin_id !== manifest.plugin_uuid);
      if (owner) throw conflict("文档来源", integration.document_source, owner.plugin_id);
    }
  }

  declare(manifest: PluginManifest, source?: ConnectorTextSource): void {
    if (this.declared.has(manifest.plugin_uuid)) return;
    this.assertFree(manifest);
    const services = manifest.connection_services ?? [];
    const integrations = manifest.integrations ?? [];
    const presentations = manifest.source_presentations ?? [];
    const held = { services: services.map(item => item.service_id), integrations: integrations.map(item => item.integration_id), presentations };
    const current = () => this.declared.get(manifest.plugin_uuid) === held && source?.current?.() !== false;
    const word = connectorWords(pluginTextOwner(manifest), source?.reader ?? null, current);
    this.names.set(manifest.plugin_uuid, () => manifest.name_text === undefined || !current() ? manifest.name : word(manifest.name_text));
    for (const declaration of services) {
      const guides = source?.guides?.[declaration.service_id] ?? [];
      this.services.set(declaration.service_id, { declaration, owner: manifest.plugin_uuid, word, guides });
    }
    for (const declaration of integrations) this.integrations.set(declaration.integration_id, { declaration, plugin_id: manifest.plugin_uuid });
    for (const id of presentations) this.presentations.set(id, { plugin_id: manifest.plugin_uuid });
    this.declared.set(manifest.plugin_uuid, held);
  }

  /** The ids this plugin held are free again. */
  release(pluginId: string): void {
    const held = this.declared.get(pluginId);
    if (!held) return;
    this.declared.delete(pluginId);
    this.names.delete(pluginId);
    for (const id of held.services) this.services.delete(id);
    for (const id of held.integrations) this.integrations.delete(id);
    for (const id of held.presentations) this.presentations.delete(id);
  }

  has(pluginId: string): boolean {
    return this.declared.has(pluginId);
  }

  /** The name a Manifest gives a declaring plugin, or undefined when it declares nothing here. */
  pluginName(pluginId: string): string | undefined {
    return this.names.get(pluginId)?.();
  }

  /** Every registered service: the platform's first, then each plugin's in the order they were declared. */
  connectionServices(): readonly RegisteredConnectionService[] {
    return [...this.services.values()];
  }

  /** One registered service by id, or undefined when undeclared. */
  connectionService(serviceId: string): RegisteredConnectionService | undefined {
    return this.services.get(serviceId);
  }

  /** Manifest-declared outbound HTTP request profile (`origins`/`tenant`/`request_credential`/`refresh`), or undefined. */
  requestService(serviceId: string): ConnectorRequestService | undefined {
    const declaration = this.services.get(serviceId)?.declaration;
    return declaration ? connectorRequestServiceFrom(declaration) : undefined;
  }

  /** Manifest-declared OAuth identity/context origins (`{account}`), kept strictly separate from plugin request origins (S-69). */
  accountOrigins(serviceId: string): readonly string[] {
    return this.services.get(serviceId)?.declaration.account_origins ?? [];
  }

  /** Whether a Feed can pull from this service's account. */
  hasSource(serviceId: string): boolean {
    return this.listIntegrations("source").some(entry => entry.declaration.service_id === serviceId);
  }

  integration(integrationId: string): RegisteredIntegration | undefined {
    return this.integrations.get(integrationId);
  }

  presentation(id: string): { readonly plugin_id: string } | undefined {
    return this.presentations.get(id);
  }

  listIntegrations(kind?: IntegrationKind): readonly RegisteredIntegration[] {
    return [...this.integrations.values()].filter(entry => kind === undefined || entry.declaration.kind === kind);
  }
}

/** What a reader of the declarations may do: look, never declare. */
export type IntegrationDeclarationsView = Pick<
  IntegrationDeclarations,
  "connectionServices" | "connectionService" | "requestService" | "accountOrigins" | "hasSource" | "integration" | "listIntegrations" | "pluginName"
>;

function conflict(what: string, id: string, holder: string): Error {
  return pluginErrors.integration_declaration_conflict(`${what} ${id} 已由 ${holder} 登记；后来的插件不能取代它，请换一个 id`);
}
