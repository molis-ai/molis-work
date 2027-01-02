import type { ActionAccount } from "@molis-ai/molis-work-contracts/platform/actions";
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
import type { ConnectorVerb } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import {
  type TextOwner,
  UI_TEXT_UNAVAILABLE,
  WORKBENCH_TEXT_OWNER,
  directoryPackProblems,
  pluginTextOwner,
  tryOwnedTextRef,
  ownedTextRef,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { connectorHost } from "./connector-host.js";
import type { HomeServices } from "./service-records.js";
import { platformText } from "@molis-ai/molis-work-host-base";

export type ConnectorWordReader = (word: PluginConnectionWord) => string;
export const literalConnectorWord: ConnectorWordReader = word => typeof word === "string" ? word : "literal" in word ? word.literal : UI_TEXT_UNAVAILABLE;

export interface ConnectorTextSource {
  readonly reader: PluginLocaleReader | null;
  current?(): boolean;
}

/** Project the declaration's actual words while keeping every machine value, URL and setting in the source declaration. */
export function connectorWords(owner: TextOwner, reader: PluginTextReader | null, current?: () => boolean): ConnectorWordReader {
  return word => {
    if (typeof word === "string") return word;
    const ref = tryOwnedTextRef(word, owner);
    return ref === null ? UI_TEXT_UNAVAILABLE : "literal" in ref ? ref.literal
      : current?.() === false ? UI_TEXT_UNAVAILABLE : connectorHost().text.words(reader)(ref, UI_TEXT_UNAVAILABLE);
  };
}

export const platformConnectorWords: ConnectorWordReader = word => connectorWords(WORKBENCH_TEXT_OWNER, platformText().words)(word);
export const connectorLinks = (links: readonly PluginConnectionLink[], word: ConnectorWordReader) => links.map(({ label, url }) => ({ label: word(label), url }));

/** Declarations supplied at registration, before any code is called. */
export function hasIntegrationDeclarations(manifest: PluginManifest): boolean {
  return !!(manifest.connection_services || manifest.integrations || manifest.source_presentations);
}

/** The declaring installation supplies its locale reader. Shared words come from the workbench. */
export function assertConnectorText(manifest: PluginManifest, source?: ConnectorTextSource): void {
  const reader = source?.reader, declared = manifest.ui.locales;
  if (declared && (!reader || reader.owner !== manifest.plugin_uuid || reader.default !== declared.default
    || reader.available.length !== declared.available.length || declared.available.some(locale => !reader.pack(locale)))) {
    throw pluginErrors.declaration_invalid(`Locale packs do not match plugin ${manifest.plugin_uuid}`, { key: "common.error.invalid" });
  }
  const { languages, words } = platformText();
  const common = languages.languages.flatMap(({ tag }) => words.pack(tag) ?? []);
  const shared = common.flatMap(pack => directoryPackProblems(manifest, pack, "locales/" + pack.locale + ".json", words.default));
  const own = (declared?.available ?? []).flatMap(locale => directoryPackProblems(manifest, reader!.pack(locale)!, "locales/" + locale + ".json"));
  const problems = [...own, ...shared];
  if (problems.length) throw pluginErrors.declaration_invalid(`Plugin ${manifest.plugin_uuid} has ${problems.length} invalid directory text references`, { key: "common.error.invalid" });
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
    card: { preferred_method: "token", purpose: { key: "workbench.settings-connector-guide.save-key-remote-tool-service-choose-in-plugin" } },
    summary: { key: "workbench.connection-service.mcp-bearer.summary" },
    auth: { methods: [{ kind: "token", label: { key: "workbench.connection-service.mcp-bearer.token" } }] },
    capabilities: [liveCapability("workbench.connection-service.mcp-bearer.tools"), liveCapability("workbench.connection-service.mcp-bearer.choose")],
  },
];

/** The account may outlive the executable plugin. A read and a delivery can share a path. */
export function serviceDeclaration(manifest: PluginManifest, declaration: PluginConnectionServiceDeclaration) {
  const sendRequests = (manifest.actions ?? []).flatMap(({ action }) =>
    action.effect === "external_send" && action.account?.service_id === declaration.service_id && action.account.send
      ? [{ method: action.account.send.method, path: action.account.send.path }] : []);
  const reads = (manifest.actions ?? []).filter(({ action }) => action.effect === "read" && action.account?.service_id === declaration.service_id);
  const actionScopes: Record<string, ("token" | "oauth")[]> = {};
  for (const { action: { account } } of manifest.actions ?? []) {
    if (account?.service_id !== declaration.service_id) continue;
    for (const scope of account.scopes ?? []) actionScopes[scope] = [...new Set([...actionScopes[scope] ?? [], ...account.methods])];
  }
  return { declaration, sendRequests, actionScopes, verbs: [
    ...(reads.some(({ action }) => !action.finds) ? ["read" as const] : []), ...(reads.some(({ action }) => action.finds) ? ["find" as const] : []),
    ...(sendRequests.length ? ["write" as const] : []),
  ] };
}

export interface RegisteredConnectionService {
  readonly sendRequests: readonly Pick<NonNullable<ActionAccount["send"]>, "method" | "path">[];
  /** Each permission its plugin's actions need, with the ways of connecting those actions take an account from. */
  readonly actionScopes: Readonly<Record<string, readonly ("token" | "oauth")[]>>;
  /** What its plugin's actions do with an account. Watching is a source's, so it is read with the integrations. */
  readonly verbs: readonly Exclude<ConnectorVerb, "watch">[];
  readonly installId?: string;
  readonly generation?: string;
  readonly pluginName?: string;
  readonly markUri?: string;
  readonly declaration: PluginConnectionServiceDeclaration;
  readonly facts?: { readonly origins: readonly string[] };
  /** A plugin id, or `platform`. */
  readonly owner: string;
  readonly word: ConnectorWordReader;
  readonly textOwner: TextOwner;
}

export function acceptsAccounts(service: RegisteredConnectionService | undefined): boolean {
  return !!service && (service.declaration.auth_kind !== "none" || service.declaration.auth.methods.length > 0);
}

/** Catalog provenance, including the localized fallback for a surface without the producer's language pack. */
export function catalogLabel(service: RegisteredConnectionService, title = service.declaration.title) {
  const ref = typeof title === "string" ? { literal: title } : ownedTextRef(title, service.textOwner);
  return { plugin_id: service.owner, label_ref: "key" in ref ? { ...ref, fallback: service.word(title) } : ref };
}

/** Wildcards include subdomains, never the name itself. Two wildcard suffixes may overlap. */
export function matchesSite(pattern: string, hostname: string): boolean {
  return pattern === hostname || pattern.startsWith("*.") && hostname.endsWith(pattern.slice(1));
}

export interface RegisteredIntegration<K extends IntegrationKind = IntegrationKind> {
  readonly declaration: PluginIntegrationDeclaration & { readonly kind: K };
  readonly limits?: PluginManifest["limits"];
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

  constructor(platform: readonly PluginConnectionServiceDeclaration[] = [], private readonly home?: HomeServices) {
    for (const declaration of platform) {
      if (this.services.has(declaration.service_id)) throw pluginErrors.integration_declaration_conflict(`Duplicate platform connection service ${declaration.service_id}`, { key: "common.error.invalid" });
      this.services.set(declaration.service_id, { declaration, sendRequests: [], actionScopes: {}, verbs: [], owner: PLATFORM_OWNER, word: platformConnectorWords, textOwner: WORKBENCH_TEXT_OWNER });
    }
  }

  /** The build can reserve a service after a different owner registered it in this Home. */
  assertFree(manifest: PluginManifest, build?: () => IntegrationDeclarationsView) {
    const displaced = new Map<string, string>();
    for (const id of manifest.source_presentations ?? []) {
      const holder = this.presentations.get(id);
      if (holder && holder.plugin_id !== manifest.plugin_uuid) throw conflict("Source presentation", id, holder.plugin_id, this.pluginName(holder.plugin_id));
    }
    for (const service of manifest.connection_services ?? []) {
      const holder = this.connectionService(service.service_id);
      if (!holder || holder.owner === manifest.plugin_uuid) continue;
      if (!this.home || this.services.has(service.service_id) || build?.().connectionService(service.service_id)?.owner !== manifest.plugin_uuid)
        throw conflict("Connection service", service.service_id, holder.owner, holder.pluginName ?? this.pluginName(holder.owner));
      displaced.set(service.service_id, holder.owner);
    }
    // T-302 二审登记 (T-330): a document import is known by its document_source, which the Home's `documentImports` reads as a table.
    // Two plugins writing one source would silently replace the first (an artifact document import would read with the later plugin's
    // service); one Manifest writing it twice is the same collision one step earlier.
    const documentSources = new Map<string, string>();
    const searchServices = new Set<string>();
    const mailServices = new Set<string>();
    const sites = this.listIntegrations("site_reader").filter(entry => entry.plugin_id !== manifest.plugin_uuid)
      .flatMap(entry => entry.declaration.hosts.map(host => ({ host, owner: entry.plugin_id })));
    for (const integration of manifest.integrations ?? []) {
      const holder = this.integrations.get(integration.integration_id);
      if (holder && holder.plugin_id !== manifest.plugin_uuid) throw conflict("Integration", integration.integration_id, holder.plugin_id, this.pluginName(holder.plugin_id));
      if (integration.kind === "site_reader") {
        for (const host of integration.hosts) {
          const held = sites.find(site => matchesSite(site.host, host) || matchesSite(host, site.host));
          if (held) throw conflict("Site reader", host, held.owner, this.pluginName(held.owner));
          sites.push({ host, owner: manifest.plugin_uuid });
        }
      }
      if (integration.kind === "recent_mail") {
        if (mailServices.has(integration.service_id)) throw conflict("Recent mail", integration.service_id, manifest.plugin_uuid, undefined);
        mailServices.add(integration.service_id);
      }
      // The saved web search source is an account of one service, so it must have one search driver.
      if (integration.kind === "web_search") {
        if (searchServices.has(integration.service_id)) throw pluginErrors.integration_declaration_conflict(`Duplicate web search integration for ${integration.service_id}`, { key: "common.error.invalid" });
        const owner = this.listIntegrations("web_search").find(entry => entry.declaration.service_id === integration.service_id && entry.plugin_id !== manifest.plugin_uuid);
        if (owner) throw conflict("Web search", integration.service_id, owner.plugin_id, this.pluginName(owner.plugin_id));
        searchServices.add(integration.service_id);
      }
      if (integration.kind !== "document_import" || integration.document_source === undefined) continue;
      const declared = documentSources.get(integration.document_source);
      if (declared) throw pluginErrors.integration_declaration_conflict(
        `Duplicate document source ${integration.document_source} in ${declared} and ${integration.integration_id}`, { key: "common.error.invalid" });
      documentSources.set(integration.document_source, integration.integration_id);
      const owner = [...this.integrations.values()].find(entry => entry.declaration.kind === "document_import"
        && entry.declaration.document_source === integration.document_source && entry.plugin_id !== manifest.plugin_uuid);
      if (owner) throw conflict("Document source", integration.document_source, owner.plugin_id, this.pluginName(owner.plugin_id));
    }
    return displaced;
  }

  declare(manifest: PluginManifest, source?: ConnectorTextSource, icons?: Readonly<Record<string, string>>, installId = manifest.plugin_uuid,
    build?: () => IntegrationDeclarationsView): void {
    const displaced = this.assertFree(manifest, build);
    this.home?.register(manifest, installId, source?.reader ?? null, icons, displaced);
    const services = this.home ? [] : manifest.connection_services ?? [];
    const integrations = manifest.integrations ?? [];
    const presentations = manifest.source_presentations ?? [];
    const held = { services: services.map(item => item.service_id), integrations: integrations.map(item => item.integration_id), presentations };
    const current = () => this.declared.get(manifest.plugin_uuid) === held && source?.current?.() !== false;
    const textOwner = pluginTextOwner(manifest);
    const word = connectorWords(textOwner, source?.reader ?? null, current);
    // Keep the current activation until validation and the Home transaction have succeeded.
    this.release(manifest.plugin_uuid);
    this.names.set(manifest.plugin_uuid, () => manifest.name_text === undefined || !current() ? manifest.name : word(manifest.name_text));
    for (const declaration of services) {
      const markUri = declaration.mark && icons?.[declaration.mark.svg_path];
      this.services.set(declaration.service_id, { ...serviceDeclaration(manifest, declaration), facts: { origins: declaration.origins ?? [] }, owner: manifest.plugin_uuid, textOwner, word, markUri });
    }
    for (const declaration of integrations) this.integrations.set(declaration.integration_id, { declaration, plugin_id: manifest.plugin_uuid, ...(manifest.limits && { limits: manifest.limits }) });
    for (const id of presentations) this.presentations.set(id, { plugin_id: manifest.plugin_uuid });
    this.declared.set(manifest.plugin_uuid, held);
  }

  /** A partition releases live integrations and presentations. Home services have their own lifetime. */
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
    return [...this.services.values(), ...this.home?.list() ?? []];
  }

  /** One registered service by id, or undefined when undeclared. */
  connectionService(serviceId: string): RegisteredConnectionService | undefined {
    return this.services.get(serviceId) ?? this.home?.get(serviceId);
  }

  /** Manifest-declared outbound HTTP request profile (`origins`/`tenant`/`request_credential`/`refresh`), or undefined. */
  requestService(serviceId: string): ConnectorRequestService | undefined {
    const declaration = this.connectionService(serviceId)?.declaration;
    return declaration ? connectorRequestServiceFrom(declaration) : undefined;
  }

  /** Manifest-declared OAuth identity/context origins (`{account}`), kept strictly separate from plugin request origins (S-69). */
  accountOrigins(serviceId: string): readonly string[] {
    return this.connectionService(serviceId)?.declaration.account_origins ?? [];
  }

  /** Whether a Feed can pull from this service's account. */
  hasSource(serviceId: string): boolean {
    return acceptsAccounts(this.connectionService(serviceId)) && this.listIntegrations("source").some(({ declaration }) => declaration.service_id === serviceId && !declaration.only_messages);
  }

  integration(integrationId: string): RegisteredIntegration | undefined {
    return this.integrations.get(integrationId);
  }

  presentation(id: string): { readonly plugin_id: string } | undefined {
    return this.presentations.get(id);
  }

  listIntegrations<K extends IntegrationKind = IntegrationKind>(kind?: K): readonly RegisteredIntegration<K>[] {
    return [...this.integrations.values()].filter((entry): entry is RegisteredIntegration<K> => kind === undefined || entry.declaration.kind === kind);
  }
}

/** What a reader of the declarations may do: look, never declare. */
export type IntegrationDeclarationsView = Pick<
  IntegrationDeclarations,
  "connectionServices" | "connectionService" | "requestService" | "accountOrigins" | "hasSource" | "integration" | "listIntegrations" | "pluginName"
>;

/** Says who holds the id, by the name that plugin's own Manifest gives it. */
function conflict(what: string, id: string, holder: string, name: string | undefined): Error {
  const message = `${what} ${id} is already registered by ${holder}`;
  return name === undefined ? pluginErrors.integration_declaration_conflict(message, { key: "workbench.integration.error.already-registered" })
    : pluginErrors.integration_declaration_conflict(message, { key: "workbench.integration.error.already-registered-by", args: { plugin: name } }, { holder: name });
}
