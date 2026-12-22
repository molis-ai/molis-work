import type { WebSearchReader } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import type { BoundSource, PluginContribution, PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  connectorRequestServiceFrom,
  declaredMcpMethod,
  type ConnectorRequestService,
  type IntegrationBinding,
  type IntegrationKind,
  type IntegrationSourceBinding,
  type IntegrationSourceReadMethod,
  type OAuthGrant,
  type PluginAuthMethodDeclaration,
  type PluginConnectionServiceDeclaration,
  type PluginMcpMethodDeclaration,
  type SourcePresentation,
  type SourcePresentationInput,
} from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { currentPluginInvocation, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { checkedSourcePresentation, checkedSourcePresentationInput, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { builtinPluginByManifestId } from "./plugin-registry.js";
import { PREINSTALLED_LIST, isPreinstalledDefinition, preinstalledIcons, preinstalledRelease } from "./preinstalled-packages.js";
import { openPersonalPlugins } from "./home-side.js";
import { installedAuthPins } from "./connectors/service-records.js";
import { HomeServices } from "./connectors/service-records.js";
import { anonymousWebSearch } from "./anysearch-transport.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import {
  HOST_CORE_CONNECTION_SERVICES,
  IntegrationDeclarations,
  acceptsAccounts,
  assertConnectorText,
  hasIntegrationDeclarations,
  matchesSite,
  type ConnectorWordReader,
  type IntegrationDeclarationsView,
  type RegisteredConnectionService,
  type RegisteredIntegration,
} from "./integration-declarations.js";
import { inLanguagePreview, languagePreviewUnavailable } from "@molis-ai/molis-work-host-base";
import { existingHomeTable, homeSlot, homeTable } from "./home-tables.js";

export type { IntegrationDeclarationsView } from "./integration-declarations.js";

export interface OAuthServiceOwner {
  readonly additionalScopes?: readonly string[];
  readonly plugin_id: string;
  readonly install_id: string;
  readonly method: PluginAuthMethodDeclaration | null;
  readonly word?: ConnectorWordReader;
  readonly installation_generation: string;
  readonly requestService?: ConnectorRequestService;
  readonly accountOrigins?: readonly string[];
}

/** The service record that authorizes a remote MCP operation. */
export interface McpServiceOwner {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly installation_generation: string;
  readonly method: PluginMcpMethodDeclaration;
  /** The Home whose install table says which package the owner's installation runs (a product client asks it is the release's). */
  readonly home?: string;
}

/** A package's instance in one partition: what it contributes, whether it still runs as the installation recorded, and what that installation holds. */
interface PackageInstance {
  readonly definition: PluginDefinition;
  readonly installId: string;
  readonly partitionId: string;
  contribution: () => PluginContribution | null;
  current: () => boolean;
  live: () => boolean;
  granted: (permission: string) => boolean;
}

/**
 * What one source call's account may reach (S-95, C7), read from the Home's registry and never from anything the integration says:
 * the service it pulls, its Manifest-declared request profile (`origins` / `tenant` / `request_credential` / `refresh`) and allowed
 * read methods, the installation the call runs as, and whether that
 * installation holds a permission now.
 */
export interface SourceAccountScope {
  readonly service_id: string;
  readonly origins?: readonly string[];
  readonly requestService?: ConnectorRequestService;
  readonly readMethods?: readonly IntegrationSourceReadMethod[];
  readonly install_id: string;
  /** Whether the integration this scope was read for still runs: the same driver, its instance not let go (stopped, disabled, uninstalled). */
  live(): boolean;
  granted(permission: string): boolean;
}

/** S-95: the account can only be reached through the call's control.account. */
function handedBinding(binding: IntegrationSourceBinding): IntegrationBinding {
  return { source_id: binding.source_id, connection_id: null, credential_ref: null, has_account: binding.connection_id !== null, config: binding.config };
}

interface Registration {
  readonly install_id: string;
  readonly instances: Map<string, PackageInstance>;
  readonly declared: string;
  readonly reader: PluginLocaleReader | null;
}

/** A search source advertised by this registry. Account sources use a call-scoped handle to the selected connection. */
export interface RegisteredWebSearch {
  readonly id: string;
  readonly title: string;
  readonly max_query_characters?: number;
  readonly account?: SourceAccountScope;
  resolve(): Promise<WebSearchReader>;
}

export class IntegrationRegistry {
  private readonly declarations: IntegrationDeclarations;
  private readonly registrations = new Map<string, Registration>();

  constructor(options: { platform?: readonly PluginConnectionServiceDeclaration[] } = {}, private readonly home?: string) {
    this.declarations = new IntegrationDeclarations(options.platform, home ? new HomeServices(home) : undefined);
  }

  /** One declaration per installation. Each partition answers only for its own live activation. */
  attach(instance: PackageInstance, reader: PluginLocaleReader | null = null, iconDataUris?: Readonly<Record<string, string>>): boolean {
    const { definition, installId, partitionId } = instance;
    const { manifest } = definition;
    // S-75, S-104: only the release's own package of its UUID (its listed package and Manifest digests, in the extension process) carries
    // its authorization, and may take over a service id the Home holds for it.
    const confirmed = isPreinstalledDefinition(definition);
    if (!confirmed) this.assertFree(manifest);
    const id = manifest.plugin_uuid, held = this.registrations.get(id);
    const declared = JSON.stringify(manifest);
    if (held && held.install_id === installId && held.declared === declared && !held.instances.has(partitionId)) {
      if (!instance.current()) return false;
      held.instances.set(partitionId, instance);
      return true;
    }
    const instances = new Map<string, PackageInstance>();
    if (held?.install_id === installId && held.declared === declared) {
      for (const [key, value] of held.instances) if (value.live()) instances.set(key, value);
    }
    instances.set(partitionId, instance);
    const source = { reader, current: () => [...instances.values()].some(item => item.live()) };
    assertConnectorText(manifest, source);
    if (!instance.current()) return false;
    this.declarations.declare(manifest, source, iconDataUris, installId, confirmed ? builtinIntegrationDeclarations : undefined);
    this.registrations.set(id, { install_id: installId, instances, declared, reader });
    return true;
  }

  localeReader(pluginId: string): PluginLocaleReader | null {
    return this.registrations.get(pluginId)?.reader ?? null;
  }

  detach(pluginId: string, instance?: PackageInstance): void {
    const held = this.registrations.get(pluginId);
    if (!held) return;
    if (instance) {
      if (held.instances.get(instance.partitionId) !== instance) return;
      held.instances.delete(instance.partitionId);
      if (held.instances.size) return;
    }
    this.registrations.delete(pluginId);
    this.declarations.release(pluginId);
  }

  /** C-02 / S-95: the build's names belong to it even while no partition runs their owner. */
  assertFree(manifest: PluginManifest): void {
    const parsed = parsePluginManifest(manifest);
    if (builtinPluginByManifestId(parsed.plugin_uuid)) {
      throw pluginErrors.integration_declaration_conflict(`Plugin UUID ${parsed.plugin_uuid} is reserved by a built-in plugin`, { key: "workbench.integration.error.built-in-conflict" });
    }
    installedAuthPins(parsed);
    builtinIntegrationDeclarations().assertFree(parsed);
    this.declarations.assertFree(parsed);
  }

  /** Authorizations follow the service in the Home, independently of the partitions providing executable code. */
  oauthOwner(serviceId: string, grant: OAuthGrant = "authorization_code"): OAuthServiceOwner | undefined {
    const service = this.connectionService(serviceId);
    if (!service) return undefined;
    const { auth, account_origins: declaredAccountOrigins } = service.declaration;
    const method = auth.methods.find(entry => entry.kind === "oauth" && entry.grant === grant) ?? null;
    return { ...this.authOwner(service), method, additionalScopes: service.declaration.additional_scopes, word: service.word, requestService: connectorRequestServiceFrom(service.declaration),
      accountOrigins: declaredAccountOrigins };
  }

  mcpOwner(serviceId: string): McpServiceOwner | undefined {
    const service = this.connectionService(serviceId);
    const method = service?.declaration.auth.methods.find(declaredMcpMethod);
    if (!service || !method) return undefined;
    return { ...this.authOwner(service), method, ...(this.home ? { home: this.home } : {}) };
  }

  private authOwner({ owner: plugin_id, generation, installId }: RegisteredConnectionService) {
    return { plugin_id, install_id: installId ?? plugin_id, installation_generation: generation ?? plugin_id };
  }

  /**
   * A source uses its caller's partition. A missing instance means no scope in a project and a refusal in personal space.
   * The Home's service sets the request profile.
   * The integration declares which read methods it uses (C-04, S-69, S-95).
   */
  sourceAccount(integrationId: string, partitionId = PERSONAL_SPACE_PROJECT_ID): SourceAccountScope | undefined {
    const entry = this.declarations.integration(integrationId);
    if (!entry || entry.declaration.kind === "site_reader") return undefined;
    const service_id = entry.declaration.service_id;
    const service = this.declarations.connectionService(service_id);
    const held = this.registrations.get(entry.plugin_id), instance = held?.instances.get(partitionId);
    if (!instance && partitionId === PERSONAL_SPACE_PROJECT_ID) throw pluginErrors.integration_unavailable(`Plugin ${entry.plugin_id} is disabled in personal space`, { key: "workbench.integration.error.personal-disabled" });
    if (!held || !instance) return undefined;
    const live = () => this.registrations.get(entry.plugin_id)?.instances.get(partitionId) === instance && instance.live();
    const granted = (permission: string) => live() && instance.granted(permission);
    const origins = service?.declaration.origins;
    const requestService = service && connectorRequestServiceFrom(service.declaration);
    const readMethods = entry.declaration.read_methods;
    return {
      service_id,
      ...(origins ? { origins: [...origins] } : {}),
      ...(requestService ? { requestService } : {}),
      ...(readMethods ? { readMethods: [...readMethods] } : {}),
      install_id: held.install_id,
      live,
      granted,
    };
  }

  /** An account call is bound to the service and its live provider, including when the Host reads the identity. */
  accountProvider(serviceId: string, partitionId = PERSONAL_SPACE_PROJECT_ID) {
    const service = this.connectionService(serviceId);
    if (!service) throw pluginErrors.integration_unavailable("Account service is unavailable", { key: "common.error.unavailable" });
    const { owner, generation } = service;
    const instance = this.registrations.get(owner)?.instances.get(partitionId);
    const captured = this.capture(owner, partitionId);
    const current = () => {
      const contribution = captured();
      if (this.connectionService(serviceId)?.generation !== generation) throw pluginErrors.integration_unavailable("Account provider is unavailable", { key: "common.error.unavailable" });
      return contribution;
    };
    current();
    return { service, current, granted: (permission: string) => { current(); return instance!.granted(permission); } };
  }

  /** A service preview uses the source brought by its owner, never a different consumer of that service. */
  accountSource(serviceId: string, partitionId = PERSONAL_SPACE_PROJECT_ID) {
    const service = this.connectionService(serviceId);
    if (!service || !acceptsAccounts(service)) return;
    return this.listIntegrations("source", partitionId).find(entry => entry.plugin_id === service.owner && entry.declaration.service_id === serviceId)?.declaration;
  }

  /** Capture the same worker and grant through the caller's final save. */
  accountRead<K extends "documents" | "recent_mail">(key: K, id: string, partitionId = PERSONAL_SPACE_PROJECT_ID) {
    const entry = this.integration(id);
    const scope = this.sourceAccount(id, partitionId);
    const service = scope && this.connectionService(scope.service_id);
    if (!entry || !scope || !service || entry.plugin_id !== service.owner
      || entry.declaration.kind !== (key === "documents" ? "document_import" : "recent_mail")) {
      throw pluginErrors.integration_unavailable(`Account reader ${id} is unavailable`, { key: "common.error.unavailable" });
    }
    const captured = this.capture(entry.plugin_id, partitionId);
    const readers = captured()[key];
    const reader = readers && Object.hasOwn(readers, id) ? readers[id] : undefined;
    if (typeof reader?.read !== "function") throw pluginErrors.integration_unavailable(`Account reader ${id} is unavailable`, { key: "common.error.unavailable" });
    const current = () => {
      captured();
      if (!scope.granted("connections:use")) throw pluginErrors.grant_denied("Account access was withdrawn", { key: "common.error.forbidden" });
    };
    return { service, scope, reader: reader as NonNullable<PluginContribution[K]>[string], current };
  }

  mailboxes(partitionId = PERSONAL_SPACE_PROJECT_ID) {
    return this.listIntegrations("recent_mail", partitionId).map(({ declaration }) => {
      const { service_id, integration_id } = declaration;
      const { declaration: service, word } = this.connectionService(service_id)!;
      return { service_id, integration_id, title: word(service.title), account_title: word(service.card?.provider ?? service.title) };
    });
  }

  siteReader(hostname: string, partitionId = PERSONAL_SPACE_PROJECT_ID) {
    const entry = this.listIntegrations("site_reader", partitionId).find(({ declaration }) => declaration.hosts.some(host => matchesSite(host, hostname)));
    if (!entry) return;
    const instance = this.registrations.get(entry.plugin_id)!.instances.get(partitionId)!;
    const captured = this.capture(entry.plugin_id, partitionId);
    const reader = captured().site_readers?.[entry.declaration.integration_id];
    if (!reader || !instance.granted("materials:fetch")) return;
    const current = (permission = "materials:fetch") => {
      captured();
      if (!instance.granted(permission)) throw pluginErrors.grant_denied("Material access was withdrawn", { key: "common.error.forbidden" });
    };
    return { reader, current };
  }

  webSearchProviders(partitionId = PERSONAL_SPACE_PROJECT_ID): RegisteredWebSearch[] {
    const providers: RegisteredWebSearch[] = [anonymousWebSearch];
    for (const { declaration, plugin_id } of this.listIntegrations("web_search")) {
      const id = declaration.integration_id;
      const service = this.connectionService(declaration.service_id);
      const instance = this.registrations.get(plugin_id)?.instances.get(partitionId);
      if (!instance || !service) continue;
      const account = this.sourceAccount(id, partitionId);
      if (!account?.live()) continue;
      const searches = instance.contribution()?.web_search;
      const search = searches && Object.hasOwn(searches, id) ? searches[id] : undefined;
      if (typeof search?.search !== "function") continue;
      providers.push({
        id: declaration.service_id, title: service.word(service.declaration.title), account,
        max_query_characters: declaration.max_query_characters,
        async resolve() {
          if (!account.live() || instance.contribution()?.web_search?.[id] !== search) throw pluginErrors.integration_unavailable(`Web search integration ${id} is unavailable`, { key: "workbench.integration.error.search-unavailable" });
          return search;
        },
      });
    }
    return providers;
  }

  connectionServices(): readonly RegisteredConnectionService[] {
    return this.declarations.connectionServices();
  }

  connectionService(serviceId: string): RegisteredConnectionService | undefined {
    return this.declarations.connectionService(serviceId);
  }

  requestService(serviceId: string): ConnectorRequestService | undefined {
    return this.declarations.requestService(serviceId);
  }

  accountOrigins(serviceId: string): readonly string[] {
    return this.declarations.accountOrigins(serviceId);
  }

  /** The name a declaring plugin's Manifest gives it, for the cards that say where a service comes from. */
  pluginName(pluginId: string): string | undefined {
    return this.declarations.pluginName(pluginId);
  }

  hasSource(serviceId: string): boolean {
    return this.declarations.hasSource(serviceId);
  }

  integration(integrationId: string): RegisteredIntegration | undefined {
    return this.declarations.integration(integrationId);
  }

  listIntegrations<K extends IntegrationKind = IntegrationKind>(kind?: K, partitionId?: string): readonly RegisteredIntegration<K>[] {
    const entries = this.declarations.listIntegrations(kind);
    return partitionId === undefined ? entries : entries.filter(entry => this.registrations.get(entry.plugin_id)?.instances.get(partitionId)?.live());
  }

  /** No source binding, account, credential or transport enters this pure presentation call. */
  async presentSource(id: string, input: SourcePresentationInput, partitionId = PERSONAL_SPACE_PROJECT_ID): Promise<SourcePresentation> {
    const checked = checkedSourcePresentationInput(input), entry = this.declarations.presentation(id);
    if (!entry) throw pluginErrors.integration_unavailable(`No enabled provider for source presentation ${id}`, { key: "workbench.integration.error.presentation-unavailable" });
    const current = this.capture(entry.plugin_id, partitionId);
    const contribution = current();
    if (!contribution.presentSource) throw pluginErrors.integration_unavailable(`Source presentation ${id} is not running`, { key: "common.error.unavailable" });
    const answer = await contribution.presentSource(id, checked);
    current();
    return checkedSourcePresentation(answer);
  }

  /** The driver and adapter of one source of an integration. A missing integration, or one of another kind, is unavailable. */
  async bind(integrationId: string, kind: IntegrationKind, binding: IntegrationSourceBinding,
    retain?: (validate: () => void) => void, partitionId = PERSONAL_SPACE_PROJECT_ID): Promise<BoundSource> {
    const entry = this.declarations.integration(integrationId);
    if (!entry) throw pluginErrors.integration_unavailable(`No enabled plugin registered integration ${integrationId}`, { key: "workbench.integration.error.plugin-required" });
    if (entry.declaration.kind !== kind) {
      throw pluginErrors.integration_unavailable(`Integration ${integrationId} has kind ${entry.declaration.kind}, expected ${kind}`, { key: "common.error.unavailable" });
    }
    const current = this.capture(entry.plugin_id, partitionId);
    // A failed bind belongs to this activation too (RAC-2615).
    retain?.(current);
    const sources = current().sources;
    const source = sources && Object.hasOwn(sources, integrationId) ? sources[integrationId] : undefined;
    if (!source) throw pluginErrors.integration_unavailable(`Source ${integrationId} is unavailable`, { key: "workbench.integration.error.source-unavailable" });
    // A producer stopped while its worker loads or binds must not hand out the binding (RAC-2615).
    const bound = await source(handedBinding(binding));
    current();
    return bound;
  }

  private capture(pluginId: string, partitionId: string) {
    const instance = this.registrations.get(pluginId)?.instances.get(partitionId);
    if (!instance && partitionId === PERSONAL_SPACE_PROJECT_ID) throw pluginErrors.integration_unavailable(`Plugin ${pluginId} is disabled in personal space`, { key: "workbench.integration.error.personal-disabled" });
    const contribution = instance?.contribution();
    return () => {
      if (!instance || !contribution || this.registrations.get(pluginId)?.instances.get(partitionId) !== instance
        || !instance.live() || instance.contribution() !== contribution) {
        throw pluginErrors.integration_unavailable(`Provider instance changed for plugin ${pluginId}`, { key: "workbench.integration.error.provider-changed" });
      }
      return contribution;
    };
  }
}

let builtinDeclarations: IntegrationDeclarations | undefined;

/** The build's declarations are also the install-time ownership check, independent of who is running. */
export function builtinIntegrationDeclarations(): IntegrationDeclarationsView & Pick<IntegrationDeclarations, "assertFree"> {
  if (!builtinDeclarations) {
    const declarations = new IntegrationDeclarations(HOST_CORE_CONNECTION_SERVICES);
    for (const entry of PREINSTALLED_LIST) {
      const { manifest } = entry;
      if (!hasIntegrationDeclarations(manifest)) continue;
      // The listed package's own words, read from the package as any installation's are.
      const source = { reader: preinstalledRelease(entry).packaged.localePacks ?? null };
      assertConnectorText(manifest, source);
      declarations.declare(manifest, source, preinstalledIcons(entry));
    }
    builtinDeclarations = declarations;
  }
  return builtinDeclarations;
}

// It outlives a Host: the connectors and sessions read the same registry with or without one (user decision 2026-12-21).
const registries = homeSlot("integrations", home => new IntegrationRegistry({ platform: HOST_CORE_CONNECTION_SERVICES }, home), { lifetime: "process" });

export const syncIntegrationRegistry = (home?: string): IntegrationRegistry | undefined => home ? existingHomeTable(home, registries) : undefined;

export const integrationRegistryFor = (home: string): IntegrationRegistry => homeTable(home, registries);

/** Resolves a service's Manifest-declared outbound request profile from the Home's live registry (including attached packages) or shipped Manifests. */
export function declaredRequestService(serviceId: string, home?: string): ConnectorRequestService | undefined {
  return (home ? integrationRegistryFor(home) : builtinIntegrationDeclarations()).requestService(serviceId);
}

/** A running partition uses its own instances. Global settings open personal space even before the first project. */
export async function homeIntegrationRegistry(home: string): Promise<IntegrationRegistry> {
  if (inLanguagePreview()) {
    const registry = syncIntegrationRegistry(home);
    if (!registry) throw languagePreviewUnavailable();
    return registry;
  }
  if (!currentPluginInvocation()) await openPersonalPlugins(home);
  return integrationRegistryFor(home);
}
