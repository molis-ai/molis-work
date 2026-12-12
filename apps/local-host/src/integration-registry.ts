import { randomUUID } from "node:crypto";
import type { WebSearchDriver } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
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
import { currentPluginInvocation, definitionOrigin, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { checkedSourcePresentation, checkedSourcePresentationInput, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { registeredByHost } from "./host-code-registration.js";
import { builtinPluginByManifestId, PLATFORM_PLUGIN_REGISTRATIONS } from "./plugin-registry.js";
import { registeredBuiltinText } from "./ui-text-provider.js";
import { openPersonalPlugins } from "./home-side.js";
import { installedAuthPins } from "./connectors/install-auth.js";
import type { ConnectorConnectionDeclarer } from "./connectors/store.js";
import { anonymousWebSearch } from "./anysearch-web-search.js";
import { homeKey } from "./permission-host.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import {
  HOST_CORE_CONNECTION_SERVICES,
  IntegrationDeclarations,
  assertConnectorText,
  hasIntegrationDeclarations,
  type ConnectorWordReader,
  type IntegrationDeclarationsView,
  type RegisteredConnectionService,
  type RegisteredIntegration,
} from "./integration-declarations.js";
import { inLanguagePreview, languagePreviewUnavailable } from "./web-locale.js";

export type { IntegrationDeclarationsView } from "./integration-declarations.js";

export interface OAuthServiceOwner {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly method: PluginAuthMethodDeclaration | null;
  readonly word?: ConnectorWordReader;
  readonly declarer?: ConnectorConnectionDeclarer;
  readonly installation_generation?: string;
  readonly requestService?: ConnectorRequestService;
  readonly accountOrigins?: readonly string[];
}

/** The actual running Host instance that contributes a remote MCP method. */
export interface McpServiceOwner {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly installation_generation: string;
  readonly state: "running";
  readonly declarer?: ConnectorConnectionDeclarer;
  readonly method: PluginMcpMethodDeclaration;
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
 * read methods, the installation the call runs as (a connection pinned to another one is refused for it, T-134), and whether that
 * installation holds a permission now.
 */
export interface SourceAccountScope {
  readonly service_id: string;
  readonly origins?: readonly string[];
  readonly requestService?: ConnectorRequestService;
  readonly readMethods?: readonly IntegrationSourceReadMethod[];
  readonly install_id: string | undefined;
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
  readonly installation_generation: string;
  readonly instances: Map<string, PackageInstance>;
  readonly declared: string;
}

/** A search source advertised by this registry. Account sources use a call-scoped handle to the selected connection. */
export interface RegisteredWebSearch {
  readonly id: string;
  readonly title: string;
  readonly max_query_characters?: number;
  readonly account?: SourceAccountScope;
  resolve(): Promise<WebSearchDriver>;
}

export class IntegrationRegistry {
  private readonly declarations: IntegrationDeclarations;
  private readonly registrations = new Map<string, Registration>();

  constructor(options: { platform?: readonly PluginConnectionServiceDeclaration[] } = {}) {
    this.declarations = new IntegrationDeclarations(options.platform);
  }

  /** One declaration per installation. Each partition answers only for its own live activation. */
  attach(instance: PackageInstance, reader: PluginLocaleReader | null = null, iconDataUris?: Readonly<Record<string, string>>): boolean {
    const { definition, installId, partitionId } = instance;
    const { manifest } = definition;
    // S-75 / S-104: only the definition registered by the Host carries its authorization.
    const confirmed = registeredByHost(definitionOrigin(definition));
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
    this.declarations.assertFree(manifest);
    if (held) this.declarations.release(id);
    const declarer = confirmed ? undefined : { plugin_id: id, install_id: installId, plugin_title: manifest.name };
    this.declarations.declare(manifest, source, iconDataUris, declarer);
    this.registrations.set(id, { install_id: installId, installation_generation: randomUUID(), instances, declared });
    return true;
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
  assertFree(manifest: PluginManifest, definition?: PluginDefinition): void {
    if (definition && definition.manifest === manifest && registeredByHost(definition)) return this.declarations.assertFree(manifest);
    const parsed = parsePluginManifest(manifest);
    if (builtinPluginByManifestId(parsed.plugin_uuid)) {
      throw pluginErrors.integration_declaration_conflict(`插件 ${parsed.plugin_uuid} 已由宿主自带的插件占用；请给这个包换一个插件 ID`);
    }
    installedAuthPins(parsed);
    builtinIntegrationDeclarations().assertFree(parsed);
    this.declarations.assertFree(parsed);
  }

  /**
   * The enabled integration that declares a service now, the installation it runs as and its `oauth` method if it declares one
   * (W5-11 §3.2, S-101). An authorization is pinned to this when it starts and refused at its callback once any of it changed.
   */
  oauthOwner(serviceId: string, grant: OAuthGrant = "authorization_code"): OAuthServiceOwner | undefined {
    const service = this.declarations.connectionService(serviceId), owner = service && this.authOwner(service);
    if (!service || !owner) return undefined;
    const method = service.declaration.auth.methods.find(entry => entry.kind === "oauth" && entry.grant === grant) ?? null;
    return { ...owner, method, word: service.word, ...(owner.declarer ? { requestService: connectorRequestServiceFrom(service.declaration), accountOrigins: service.declaration.account_origins } : {}) };
  }

  mcpOwner(serviceId: string): McpServiceOwner | undefined {
    const service = this.declarations.connectionService(serviceId), owner = service && this.authOwner(service);
    const method = service?.declaration.auth.methods.find(declaredMcpMethod);
    return owner && method ? { ...owner, method, state: "running" } : undefined;
  }

  private authOwner({ owner: plugin_id, declarer }: RegisteredConnectionService) {
    const held = this.registrations.get(plugin_id);
    if (!held || ![...held.instances.values()].some(instance => instance.live())) return undefined;
    const { install_id, installation_generation } = held;
    return { plugin_id, install_id, installation_generation, declarer };
  }

  /**
   * The attached package that declares a service now, which a connection made for it is pinned to (T-134).
   */
  connectionDeclarer(serviceId: string): ConnectorConnectionDeclarer | undefined {
    return this.declarations.connectionService(serviceId)?.declarer;
  }

  /**
   * The account scope of one source call of `integrationId`, pulled through the partition `partitionId` names (as `bind` picks the
   * instance), or nothing when no enabled integration answers for it. Request origins, credential scheme, refresh policy, and
   * allowed read methods all come directly from the declaring integration's Manifest (C-04, S-69, S-95).
   */
  sourceAccount(integrationId: string, partitionId = PERSONAL_SPACE_PROJECT_ID): SourceAccountScope | undefined {
    const entry = this.declarations.integration(integrationId);
    if (!entry) return undefined;
    const service_id = entry.declaration.service_id;
    const service = this.declarations.connectionService(service_id);
    const held = this.registrations.get(entry.plugin_id), instance = held?.instances.get(partitionId);
    if (!held || !instance) return undefined;
    const live = () => this.registrations.get(entry.plugin_id)?.instances.get(partitionId) === instance && instance.live();
    const granted = (permission: string) => live() && instance.granted(permission);
    const ownService = service?.owner === entry.plugin_id ? service.declaration : undefined;
    const origins = ownService?.origins;
    const requestService = ownService ? connectorRequestServiceFrom(ownService) : undefined;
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

  webSearchProviders(partitionId = PERSONAL_SPACE_PROJECT_ID): RegisteredWebSearch[] {
    const providers: RegisteredWebSearch[] = [anonymousWebSearch];
    for (const { declaration, plugin_id } of this.listIntegrations("web_search")) {
      const id = declaration.integration_id;
      const service = this.connectionService(declaration.service_id);
      const instance = this.registrations.get(plugin_id)?.instances.get(partitionId);
      const account = this.sourceAccount(id, partitionId);
      if (!instance || !service || !account?.live()) continue;
      const searches = instance.contribution()?.web_search;
      const search = searches && Object.hasOwn(searches, id) ? searches[id] : undefined;
      if (typeof search?.search !== "function") continue;
      providers.push({
        id: declaration.service_id, title: service.word(service.declaration.title), account,
        max_query_characters: declaration.max_query_characters,
        async resolve() {
          if (!account.live() || instance.contribution()?.web_search?.[id] !== search) throw pluginErrors.integration_unavailable(`集成 ${id} 的网页搜索不可用`);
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

  listIntegrations(kind?: IntegrationKind, partitionId?: string): readonly RegisteredIntegration[] {
    const entries = this.declarations.listIntegrations(kind);
    return partitionId === undefined ? entries : entries.filter(entry => this.registrations.get(entry.plugin_id)?.instances.get(partitionId)?.live());
  }

  /** No source binding, account, credential or transport enters this pure presentation call. */
  async presentSource(id: string, input: SourcePresentationInput, partitionId = PERSONAL_SPACE_PROJECT_ID): Promise<SourcePresentation> {
    const checked = checkedSourcePresentationInput(input), entry = this.declarations.presentation(id);
    if (!entry) throw pluginErrors.integration_unavailable(`来源展示 ${id} 没有已启用的提供方`);
    const current = this.capture(entry.plugin_id, partitionId);
    const contribution = current();
    if (!contribution.presentSource) throw pluginErrors.integration_unavailable(`来源展示 ${id} 没有运行中的实现`);
    const answer = await contribution.presentSource(id, checked);
    current();
    return checkedSourcePresentation(answer);
  }

  /** The driver and adapter of one source of an integration. A missing integration, or one of another kind, is unavailable. */
  async bind(integrationId: string, kind: IntegrationKind, binding: IntegrationSourceBinding,
    retain?: (validate: () => void) => void, partitionId = PERSONAL_SPACE_PROJECT_ID): Promise<BoundSource> {
    const entry = this.declarations.integration(integrationId);
    if (!entry) throw pluginErrors.integration_unavailable(`集成 ${integrationId} 不可用：没有已启用的插件登记它`);
    if (entry.declaration.kind !== kind) {
      throw pluginErrors.integration_unavailable(`集成 ${integrationId} 是 ${entry.declaration.kind}，不能当 ${kind} 用`);
    }
    const current = this.capture(entry.plugin_id, partitionId);
    // A failed bind belongs to this activation too (RAC-2615).
    retain?.(current);
    const sources = current().sources;
    const source = sources && Object.hasOwn(sources, integrationId) ? sources[integrationId] : undefined;
    if (!source) throw pluginErrors.integration_unavailable(`来源 ${integrationId} 不可用`);
    // A producer stopped while its worker loads or binds must not hand out the binding (RAC-2615).
    const bound = await source(handedBinding(binding));
    current();
    return bound;
  }

  private capture(pluginId: string, partitionId: string) {
    const instance = this.registrations.get(pluginId)?.instances.get(partitionId);
    const contribution = instance?.contribution();
    return () => {
      if (!instance || !contribution || this.registrations.get(pluginId)?.instances.get(partitionId) !== instance
        || !instance.live() || instance.contribution() !== contribution) {
        throw pluginErrors.integration_unavailable(`插件 ${pluginId} 在这个分区的原提供实例已变化`);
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
    for (const { manifest, iconDataUris } of PLATFORM_PLUGIN_REGISTRATIONS) {
      if (!hasIntegrationDeclarations(manifest)) continue;
      const source = { reader: registeredBuiltinText(manifest) };
      assertConnectorText(manifest, source);
      declarations.declare(manifest, source, iconDataUris);
    }
    builtinDeclarations = declarations;
  }
  return builtinDeclarations;
}

const registries = new Map<string, IntegrationRegistry>();

export const syncIntegrationRegistry = (home?: string): IntegrationRegistry | undefined => home ? registries.get(homeKey(home)) : undefined;

export function integrationRegistryFor(home: string): IntegrationRegistry {
  const key = homeKey(home);
  let registry = registries.get(key);
  if (!registry) {
    registry = new IntegrationRegistry({ platform: HOST_CORE_CONNECTION_SERVICES });
    registries.set(key, registry);
  }
  return registry;
}

/** Resolves a service's Manifest-declared outbound request profile from the Home's live registry (including attached packages) or shipped Manifests. */
export function declaredRequestService(serviceId: string, home?: string): ConnectorRequestService | undefined {
  return syncIntegrationRegistry(home)?.requestService(serviceId) ?? builtinIntegrationDeclarations().requestService(serviceId);
}

/** Resolves a service's Manifest-declared OAuth identity/context origins (`{account}`), never exposed to plugin `services.connections` requests (S-69). */
export function declaredAccountOrigins(serviceId: string, home?: string): readonly string[] {
  const fromHome = syncIntegrationRegistry(home)?.accountOrigins(serviceId);
  return fromHome?.length ? fromHome : builtinIntegrationDeclarations().accountOrigins(serviceId);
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
