import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  connectorRequestServiceFrom,
  type ConnectorRequestService,
  type IntegrationKind,
  type PluginConnectionLink,
  type PluginConnectionServiceDeclaration,
  type PluginConnectionWord,
  type PluginIntegrationDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorMethodOption } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import {
  type PluginLocaleRead,
  type TextOwner,
  UI_TEXT_UNAVAILABLE,
  WORKBENCH_TEXT_OWNER,
  directoryPackProblems,
  localeMessageArguments,
  pluginLocaleReader,
  pluginTextOwner,
  tryOwnedTextRef,
  ownedTextRef,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { directoryWordResolver, workbenchPlatformText } from "./ui-text-provider.js";
import { WORKBENCH_LANGUAGES } from "./web-locale.js";

export type ConnectorGuide = Pick<ConnectorMethodOption, "kind" | "support"> & {
  readonly note: PluginConnectionWord;
  readonly connected_note?: PluginConnectionWord;
  readonly links: readonly PluginConnectionLink[];
};
export type ConnectorWordReader = (word: PluginConnectionWord) => string;
export const literalConnectorWord: ConnectorWordReader = word => typeof word === "string" ? word : "literal" in word ? word.literal : UI_TEXT_UNAVAILABLE;

export interface ConnectorTextSource {
  readonly reader: PluginLocaleReader | null;
  readonly guides?: Readonly<Record<string, readonly ConnectorGuide[]>>;
  current?(): boolean;
}

export interface BuiltinConnectorText {
  readonly readLocale: PluginLocaleRead;
  readonly guides: Readonly<Record<string, readonly ConnectorGuide[]>>;
}

export function builtinConnectorText(manifest: PluginManifest, source?: BuiltinConnectorText): ConnectorTextSource | undefined {
  return source ? { reader: pluginLocaleReader(manifest, source.readLocale), guides: source.guides } : undefined;
}

/** Project the declaration's actual words while keeping every machine value, URL and setting in the source declaration. */
export function connectorWords(owner: TextOwner, reader: PluginTextReader | null, current?: () => boolean): ConnectorWordReader {
  const resolve = directoryWordResolver(reader);
  return word => {
    if (typeof word === "string") return word;
    const ref = tryOwnedTextRef(word, owner);
    return ref === null ? UI_TEXT_UNAVAILABLE : "literal" in ref ? ref.literal
      : current?.() === false ? UI_TEXT_UNAVAILABLE : resolve(ref, UI_TEXT_UNAVAILABLE);
  };
}

export const platformConnectorWords = connectorWords(WORKBENCH_TEXT_OWNER, workbenchPlatformText);
export const connectorLinks = (links: readonly PluginConnectionLink[], word: ConnectorWordReader) => links.map(({ label, url }) => ({ label: word(label), url }));

/** Built-ins add guide words alongside their actual declaration. Installed data has already passed the same file validator. */
export function assertConnectorText(manifest: PluginManifest, source?: ConnectorTextSource): void {
  const reader = source?.reader, declared = manifest.ui.locales;
  if (declared && (!reader || reader.owner !== manifest.plugin_uuid || reader.default !== declared.default
    || reader.available.length !== declared.available.length || declared.available.some(locale => !reader.pack(locale)))) {
    throw pluginErrors.declaration_invalid(`集成 ${manifest.plugin_uuid} 的语言文件与声明不符`);
  }
  const common = WORKBENCH_LANGUAGES.languages.flatMap(({ tag }) => workbenchPlatformText.pack(tag) ?? []);
  const shared = common.flatMap(pack => directoryPackProblems(manifest, pack, "locales/" + pack.locale + ".json", workbenchPlatformText.default));
  if (shared.length) throw pluginErrors.declaration_invalid(shared.map(item => item.reason).join("；"));
  for (const [service, methods] of Object.entries(source?.guides ?? {})) {
    if (!manifest.connection_services?.some(item => item.service_id === service)) throw pluginErrors.declaration_invalid(`集成没有声明连接服务 ${service}`);
    for (const method of methods) for (const word of [method.note, method.connected_note, ...method.links.map(link => link.label)]) {
      if (word === undefined || typeof word === "string") continue;
      const ref = tryOwnedTextRef(word, pluginTextOwner(manifest));
      if (ref && "literal" in ref) continue;
      const shared = ref?.key.startsWith("common.") ? workbenchPlatformText : null;
      const packs = shared ? common : (reader?.available ?? []).map(locale => reader?.pack(locale));
      const exact = shared ?? reader;
      const baseline = exact?.pack(exact.default);
      const value = ref && baseline?.messages[ref.key];
      if (!ref || ref.args !== undefined || ref.fallback !== undefined || typeof value !== "string" || packs.some(pack => {
        const message = pack?.messages[ref.key]; return message !== undefined && (typeof message !== "string" || localeMessageArguments(message).length > 0);
      })) throw pluginErrors.declaration_invalid(`连接服务 ${service} 的指南文字没有可用的无参默认词`);
    }
  }
}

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
    // R8 catalog data. Presentation of this platform service in connector settings.
    ui_kind: "models",
    card: { preferred_method: "token", purpose: { key: "workbench.settings-connector-guide.choose-text-models-molis-can-use" } },
    summary: { key: "workbench.connection-service.model-api.summary" },
    auth: { methods: [{ kind: "token", label: { key: "workbench.connection-service.model-api.token" }, placeholder: "sk-…" }] },
    capabilities: [liveCapability("workbench.connection-service.model-api.inference"), liveCapability("workbench.connection-service.model-api.choose")],
  },
  {
    service_id: "mcp-bearer", title: { key: "workbench.connection-service.mcp-bearer.title" }, group_id: "code", auth_kind: "token",
    // R8 catalog data. Presentation of this platform service in connector settings.
    ui_kind: "mcp",
    card: { preferred_method: "token", purpose: { key: "workbench.settings-connector-guide.save-key-remote-tool-service-choose-coding" } },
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
  readonly textOwner: TextOwner;
  readonly guides: readonly ConnectorGuide[];
}

/** Catalog provenance, including the localized fallback for a surface without the producer's language pack. */
export function catalogLabel(service: RegisteredConnectionService, title = service.declaration.title) {
  const ref = typeof title === "string" ? { literal: title } : ownedTextRef(title, service.textOwner);
  return { plugin_id: service.owner, label_ref: "key" in ref ? { ...ref, fallback: service.word(title) } : ref };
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
      this.services.set(declaration.service_id, { declaration, owner: PLATFORM_OWNER, word: platformConnectorWords, textOwner: WORKBENCH_TEXT_OWNER, guides: [] });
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
    const textOwner = pluginTextOwner(manifest);
    const word = connectorWords(textOwner, source?.reader ?? null, current);
    this.names.set(manifest.plugin_uuid, () => manifest.name_text === undefined || !current() ? manifest.name : word(manifest.name_text));
    for (const declaration of services) {
      const guides = source?.guides && Object.hasOwn(source.guides, declaration.service_id) ? source.guides[declaration.service_id]! : [];
      this.services.set(declaration.service_id, { declaration, owner: manifest.plugin_uuid, textOwner, word, guides });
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
