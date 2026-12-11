import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { IntegrationDriverDefinition, WebSearchDriver } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import type { PluginContribution, PluginDefinition, PluginIntegrationContribution, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import {
  connectorRequestServiceFrom,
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
import { assertContributionMatchesManifest, installIdentity, resolveActionProviderId, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { checkedSourcePresentation, checkedSourcePresentationInput, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { builtinIntegrationDrivers } from "./builtin-drivers.js";
import type { ConnectorConnectionDeclarer } from "./connectors/store.js";
import { homeExtensionHost } from "./extension-host/home-extension-host.js";
import { BUILTIN_PLUGINS_DIRECTORY } from "./extension-host/launch.js";
import { anonymousWebSearch } from "./anysearch-web-search.js";
import { homeKey, homePermissionServiceFor, recordHomeEnabledConsent, servicePermission } from "./permission-host.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { hostLog } from "./host-log.js";
import { integrationCodeDefinition } from "./installed-code-definition.js";
import {
  HOST_CORE_CONNECTION_SERVICES,
  IntegrationDeclarations,
  assertConnectorText,
  builtinConnectorText,
  type ConnectorGuide,
  type ConnectorWordReader,
  type IntegrationDeclarationsView,
  type RegisteredConnectionService,
  type RegisteredIntegration,
} from "./integration-declarations.js";
import type { IntegrationProviderFactory } from "./integration-providers.js";
import { inLanguagePreview, languagePreviewUnavailable } from "./web-locale.js";

export type { IntegrationDeclarationsView } from "./integration-declarations.js";

export interface OAuthServiceOwner {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly method: PluginAuthMethodDeclaration | null;
  readonly word?: ConnectorWordReader;
}

/** The actual running Host instance that contributes a remote MCP method. */
export interface McpServiceOwner {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly installation_generation: string;
  readonly state: "running";
  readonly method: PluginMcpMethodDeclaration;
}

/**
 * One enabled integration driver: either a confined ExtensionHost driver (`execution: "sandbox"`, started lazily on first
 * `bind()` / `presentSource()` so reading Manifests spawns zero workers) or an in-process test fixture (`execution !== "sandbox"`).
 */
interface EnabledDriver {
  readonly install_id: string;
  readonly installation_generation: string;
  readonly sandboxed: boolean;
  readonly grants: readonly string[];
  /** The installation's live grant in the partition which owns this call. */
  granted(permission: string, partitionId?: string): boolean;
  /** Current started contribution, or `null` if not started yet or already stopped. */
  currentContribution(): PluginIntegrationContribution | null;
  /** Starts the driver if lazy-pending, returning its live contribution. Starting it reads no account and opens no Home permission store. */
  ensureContribution(): Promise<PluginIntegrationContribution>;
  /**
   * Records the Home's enabled consent for this shipped driver once, before anything of it can reach an account (a source bound, a
   * search resolved). A pure presentation never calls it, so it needs no Home (RAC-2507).
   */
  consent(): Promise<void>;
  end(): Promise<void>;
}

/** A package's instance in one partition: what it contributes, whether it still runs as the installation recorded, and what that installation holds. */
interface PackageInstance {
  contribution: () => PluginContribution | null;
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

/**
 * What a driver is handed of a source's binding (S-95, C7): every ExtensionHost driver (shipped official integrations, Studio
 * packages, and installed packages alike) receives only `has_account` and NEVER `connection_id` or `credential_ref`; its pulls
 * reach the account exclusively through `ConnectorCallControl.account` (C-02). Only in-process test fixtures receive raw fields.
 */
function handedBinding(driver: IntegrationDriver, binding: IntegrationSourceBinding): IntegrationBinding {
  const has_account = binding.connection_id !== null;
  return driver.declarer || driver.enabled?.sandboxed
    ? { source_id: binding.source_id, connection_id: null, credential_ref: null, has_account, config: binding.config }
    : { ...binding, has_account };
}

/** What answers for an integration now: the same contribution, whether a shipped ExtensionHost driver or an installed package. */
interface IntegrationDriver {
  /** Set for an attached package: the installation its connections are pinned to. */
  readonly declarer?: ConnectorConnectionDeclarer;
  readonly enabled?: EnabledDriver;
  /**
   * Set for an attached package: the instance of the installation in each partition where it runs (batch 109-3). Its sources
   * are the installation's, declared once; each partition's pulls go through that partition's own instance.
   */
  readonly instances?: Map<string, PackageInstance>;
  /** The declarations the package's instances were attached with: a release that declares otherwise replaces them. */
  readonly declared?: string;
  currentContribution(partitionId?: string): PluginContribution | null;
  ensureContribution(partitionId?: string): Promise<PluginContribution | null>;
}

/**
 * The Home's integration registry (PG-046): built strictly from Manifest declarations (shipped official integrations running inside
 * the confined ExtensionHost, installed/Studio packages attached in partitions, and platform core services). Zero static service
 * tables and zero host-only driver restrictions: official, Studio, and installed integrations all run in ExtensionHost and reach
 * user accounts strictly through `control.account` (C-02, C-04, C-10).
 */
export type ReservedIntegrationDeclarations = Pick<IntegrationDeclarations, "has" | "assertFree">;

/** A search source advertised by this registry. Account sources use a call-scoped handle to the selected connection. */
export interface RegisteredWebSearch {
  readonly id: string;
  readonly title: string;
  readonly account?: SourceAccountScope;
  resolve(): Promise<WebSearchDriver>;
}

export class IntegrationRegistry {
  private readonly declarations: IntegrationDeclarations;
  private readonly reserved?: ReservedIntegrationDeclarations;
  private readonly drivers = new Map<string, IntegrationDriver>();
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: { home?: string; platform?: readonly PluginConnectionServiceDeclaration[]; reserved?: ReservedIntegrationDeclarations } = {}) {
    this.declarations = new IntegrationDeclarations(options.platform);
    this.reserved = options.reserved;
  }

  /** Enable one integration driver (confined ExtensionHost or test fixture). Serialized so two cannot both claim the same id. */
  enable(definition: IntegrationDriverDefinition): Promise<void> {
    const run = this.tail.then(() => this.enableOnce(definition));
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** Let one go; the ids it held are free again. */
  disable(pluginId: string): Promise<void> {
    const run = this.tail.then(() => this.disableOnce(pluginId));
    this.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * Enable what is already installed, oldest installation first: when two of them declare the same id the earlier one holds it and
   * the later one is refused. A refusal is reported, never thrown, so one bad plugin does not keep the others from starting.
   */
  async restore(installed: ReadonlyArray<{ definition: PluginDefinition; installed_at: string }>): Promise<Array<{ plugin_id: string; error: unknown }>> {
    const ordered = installed.map((entry, index) => ({ ...entry, index }))
      .sort((a, b) => a.installed_at < b.installed_at ? -1 : a.installed_at > b.installed_at ? 1 : a.index - b.index);
    const refused: Array<{ plugin_id: string; error: unknown }> = [];
    for (const entry of ordered) {
      try { await this.enable(entry.definition); } catch (error) { refused.push({ plugin_id: entry.definition.manifest.plugin_uuid, error }); }
    }
    return refused;
  }

  /**
   * Holds the ids of an installed code package and binds its sources to what that instance contributes.
   */
  attach(manifest: PluginManifest, installId: string, contribution: () => PluginContribution | null, live: () => boolean, reader: PluginLocaleReader | null = null,
    partitionId = "", granted: (permission: string) => boolean = () => false): Promise<boolean> {
    const run = this.tail.then(() => {
      const parsed = parsePluginManifest(manifest);
      this.assertFree(parsed);
      const source = { reader, current: live };
      assertConnectorText(parsed, source);
      if (!live()) return false;
      const held = this.drivers.get(parsed.plugin_uuid);
      const declared = JSON.stringify(parsed);
      if (held?.instances && held.declarer?.install_id === installId && held.declared === declared && !held.instances.has(partitionId)) {
        held.instances.set(partitionId, { contribution, live, granted });
        return true;
      }
      const carried = held?.instances && held.declarer?.install_id === installId && held.declared === declared
        ? [...held.instances.entries()].filter(([id, entry]) => id !== partitionId && entry.live())
        : [];
      const instances = new Map<string, PackageInstance>([...carried, [partitionId, { contribution, live, granted }]]);
      const pick = (partition?: string) => {
        const chosen = partition === undefined ? [...instances.values()].find(item => item.live()) : instances.get(partition);
        return chosen?.live() ? chosen.contribution() : null;
      };
      const driver: IntegrationDriver = {
        declarer: { plugin_id: parsed.plugin_uuid, install_id: installId, plugin_title: parsed.name },
        instances,
        declared,
        currentContribution: pick,
        ensureContribution: async (partition?: string) => pick(partition),
      };
      if (held) this.declarations.release(parsed.plugin_uuid);
      this.declarations.declare(parsed, source);
      this.drivers.set(parsed.plugin_uuid, driver);
      return true;
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * Lets an attached package's instance in a partition go. Its ids go with the last one.
   */
  detach(pluginId: string, partitionId?: string): Promise<void> {
    const run = this.tail.then(() => {
      const driver = this.drivers.get(pluginId);
      if (!driver?.declarer) return;
      if (partitionId !== undefined && driver.instances) {
        driver.instances.delete(partitionId);
        if (driver.instances.size) return;
      }
      this.drivers.delete(pluginId);
      this.declarations.release(pluginId);
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * Refuses a package whose plugin id, services or integrations are another's, or that carries an OAuth/MCP flow as data:
   * asked before anything of its install is written (S-101).
   */
  assertFree(manifest: PluginManifest): void {
    const parsed = parsePluginManifest(manifest);
    if (this.drivers.get(parsed.plugin_uuid)?.enabled || this.reserved?.has(parsed.plugin_uuid)) {
      throw pluginErrors.integration_declaration_conflict(`插件 ${parsed.plugin_uuid} 已由宿主自带的集成占用；请给这个包换一个插件 ID`);
    }
    const carried = parsed.connection_services?.find(service => service.auth.methods.some(method => (method.kind === "oauth" || method.kind === "mcp") && Object.keys(method).length > 1));
    if (carried) throw pluginErrors.declaration_invalid(`插件安装包不能写带数据的 OAuth 或 MCP 方法：${carried.service_id} 的授权流程只由宿主构建的插件声明`);
    // Shipped service/integration ids stay reserved even if a shipped integration is disabled or failed to start, preventing an
    // attached package from hijacking unpinned shipped-service credentials (C-02, C-04, S-69, S-95, T-134).
    this.reserved?.assertFree(parsed);
    this.declarations.assertFree(parsed);
  }

  /**
   * The enabled integration that declares a service now, the installation it runs as and its `oauth` method if it declares one
   * (W5-11 §3.2, S-101). An authorization is pinned to this when it starts and refused at its callback once any of it changed.
   */
  oauthOwner(serviceId: string, grant: OAuthGrant = "authorization_code"): OAuthServiceOwner | undefined {
    const service = this.declarations.connectionService(serviceId), enabled = service && this.drivers.get(service.owner)?.enabled;
    if (!service || !enabled) return undefined;
    const method = service.declaration.auth.methods.find(entry => entry.kind === "oauth" && entry.grant === grant) ?? null;
    return { plugin_id: service.owner, install_id: enabled.install_id, method, word: service.word };
  }

  mcpOwner(serviceId: string): McpServiceOwner | undefined {
    const service = this.declarations.connectionService(serviceId), enabled = service && this.drivers.get(service.owner)?.enabled;
    const method = service?.declaration.auth.methods.find((entry): entry is PluginMcpMethodDeclaration => entry.kind === "mcp" && "endpoint" in entry);
    if (!service || !enabled || !method) return undefined;
    return {
      plugin_id: service.owner,
      install_id: enabled.install_id,
      installation_generation: enabled.installation_generation,
      state: "running",
      method,
    };
  }

  /**
   * The attached package that declares a service now, which a connection made for it is pinned to (T-134).
   */
  connectionDeclarer(serviceId: string): ConnectorConnectionDeclarer | undefined {
    const service = this.declarations.connectionService(serviceId);
    return service && this.drivers.get(service.owner)?.declarer;
  }

  /**
   * The account scope of one source call of `integrationId`, pulled through the partition `partitionId` names (as `bind` picks the
   * instance), or nothing when no enabled integration answers for it. Request origins, credential scheme, refresh policy, and
   * allowed read methods all come directly from the declaring integration's Manifest (C-04, S-69, S-95).
   */
  sourceAccount(integrationId: string, partitionId?: string): SourceAccountScope | undefined {
    const entry = this.declarations.integration(integrationId);
    if (!entry) return undefined;
    const service_id = entry.declaration.service_id;
    const service = this.declarations.connectionService(service_id);
    const driver = this.drivers.get(entry.plugin_id);
    if (!driver) return undefined;
    const instance = driver.instances && (partitionId !== undefined ? driver.instances.get(partitionId) : [...driver.instances.values()].find(item => item.live()));
    const live = () => this.drivers.get(entry.plugin_id) === driver && (driver.enabled !== undefined || (instance !== undefined && instance.live() && (partitionId === undefined || driver.instances?.get(partitionId) === instance)));
    const granted = (permission: string) => live() && (driver.enabled ? driver.enabled.granted(permission, partitionId) : instance!.granted(permission));
    const ownService = service?.owner === entry.plugin_id ? service.declaration : undefined;
    const origins = ownService?.origins;
    const requestService = ownService ? connectorRequestServiceFrom(ownService) : undefined;
    const readMethods = entry.declaration.read_methods;
    return {
      service_id,
      ...(origins ? { origins: [...origins] } : {}),
      ...(requestService ? { requestService } : {}),
      ...(readMethods ? { readMethods: [...readMethods] } : {}),
      install_id: driver.declarer?.install_id ?? driver.enabled?.install_id,
      live,
      granted,
    };
  }

  /** A registered Home driver can use the account service only if it declared it. Installed packages have partition supervisors. */
  bundledAccountEnabled(pluginId: string): boolean {
    return this.drivers.get(pluginId)?.enabled?.grants.includes(PLUGIN_CONNECTIONS_PERMISSION) === true;
  }

  webSearchProviders(partitionId?: string): RegisteredWebSearch[] {
    const providers: RegisteredWebSearch[] = [anonymousWebSearch];
    for (const { declaration, plugin_id } of this.listIntegrations("web_search")) {
      const id = declaration.integration_id;
      const service = this.connectionService(declaration.service_id);
      const driver = this.drivers.get(plugin_id);
      const partition = driver?.instances ? partitionId ?? PERSONAL_SPACE_PROJECT_ID : partitionId;
      const account = this.sourceAccount(id, partition);
      if (!driver || !service || !account?.live()) continue;
      const implementation = (entry: PluginContribution | null) => {
        const searches = entry?.kind === "integration" ? entry.web_search : undefined;
        const search = searches && Object.hasOwn(searches, id) ? searches[id] : undefined;
        return typeof search?.search === "function" ? search : undefined;
      };
      if (driver.instances && !implementation(driver.currentContribution(partition))) continue;
      providers.push({
        id: declaration.service_id, title: service.word(service.declaration.title), account,
        async resolve() {
          await driver.enabled?.consent();
          const search = implementation(await driver.ensureContribution(partition));
          if (!account.live() || !search) throw pluginErrors.integration_unavailable(`集成 ${id} 的网页搜索不可用`);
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

  listIntegrations(kind?: IntegrationKind): readonly RegisteredIntegration[] {
    return this.declarations.listIntegrations(kind);
  }

  /** No source binding, account, credential or transport enters this pure presentation call. */
  async presentSource(id: string, input: SourcePresentationInput): Promise<SourcePresentation> {
    const checked = checkedSourcePresentationInput(input), entry = this.declarations.presentation(id);
    if (!entry) throw pluginErrors.integration_unavailable(`来源展示 ${id} 没有已启用的提供方`);
    const driver = this.drivers.get(entry.plugin_id);
    const contribution = driver ? await driver.ensureContribution() : null;
    const current = () => {
      if (this.declarations.presentation(id) !== entry || this.drivers.get(entry.plugin_id) !== driver || !contribution || driver?.currentContribution() !== contribution) {
        throw pluginErrors.integration_unavailable(`来源展示 ${id} 的原提供实例已变化`);
      }
    };
    current();
    if (contribution?.kind !== "integration" || !contribution.presentSource) throw pluginErrors.integration_unavailable(`来源展示 ${id} 没有运行中的实现`);
    const answer = await contribution.presentSource(id, checked);
    current();
    return checkedSourcePresentation(answer);
  }

  /** The driver and adapter of one source of an integration. A missing integration, or one of another kind, is unavailable. */
  async bind(integrationId: string, kind: IntegrationKind, binding: IntegrationSourceBinding,
    retain?: (validate: () => void) => void, partitionId?: string): Promise<ReturnType<PluginIntegrationContribution["bind"]>> {
    const entry = this.declarations.integration(integrationId);
    if (!entry) throw pluginErrors.integration_unavailable(`集成 ${integrationId} 不可用：没有已启用的插件登记它`);
    if (entry.declaration.kind !== kind) {
      throw pluginErrors.integration_unavailable(`集成 ${integrationId} 是 ${entry.declaration.kind}，不能当 ${kind} 用`);
    }
    const driver = this.drivers.get(entry.plugin_id);
    const targetPartition = driver?.instances ? partitionId : undefined;
    const slot = (currentDriver: IntegrationDriver | undefined) => currentDriver?.instances
      && (partitionId !== undefined ? currentDriver.instances.get(partitionId) : [...currentDriver.instances.values()].find(item => item.live()));
    const held = slot(driver);
    let contribution = driver?.currentContribution(targetPartition) ?? null;
    const current = () => {
      if (this.declarations.integration(integrationId) !== entry || this.drivers.get(entry.plugin_id) !== driver
        || !contribution || driver?.currentContribution(targetPartition) !== contribution || slot(driver) !== held) {
        throw pluginErrors.integration_unavailable(`集成 ${integrationId} 的原提供实例已变化`);
      }
    };
    // Captured synchronously before any await or contribution recovery: even a failure belongs to this producer instance (RAC-2615).
    retain?.(current);
    await driver?.enabled?.consent();
    if (!contribution && driver) {
      contribution = await driver.ensureContribution(targetPartition);
    }
    current();
    if (contribution?.kind !== "integration") throw pluginErrors.integration_unavailable(`集成 ${integrationId} 的插件没有在运行`);
    const bound = contribution.bind(handedBinding(driver!, binding));
    // Handed over a turn later and checked again (RAC-2615): a producer stopped before the caller holds the binding wins.
    await Promise.resolve();
    current();
    return bound;
  }

  private async enableOnce(definition: IntegrationDriverDefinition): Promise<void> {
    const manifest = parsePluginManifest(definition.manifest);
    if (this.declarations.has(manifest.plugin_uuid)) return;
    this.declarations.assertFree(manifest);
    const source = builtinConnectorText(manifest, definition.connectionText);
    assertConnectorText(manifest, source);
    const enabled = await createEnabledDriver(definition, manifest, this.options.home);
    this.declarations.declare(manifest, source);
    this.drivers.set(manifest.plugin_uuid, {
      enabled,
      currentContribution: () => enabled.currentContribution(),
      ensureContribution: () => enabled.ensureContribution(),
    });
  }

  private async disableOnce(pluginId: string): Promise<void> {
    const enabled = this.drivers.get(pluginId)?.enabled;
    if (!enabled) return;
    this.drivers.delete(pluginId);
    this.declarations.release(pluginId);
    await enabled.end();
  }
}

/**
 * Starts an integration driver under the unified lifecycle: confined ExtensionHost drivers (`execution: "sandbox"`) start lazily
 * on first `bind()` / `presentSource()` so listing services spawns zero workers; in-process test fixtures start eagerly.
 */
async function createEnabledDriver(definition: PluginDefinition, manifest: PluginManifest, home?: string): Promise<EnabledDriver> {
  const install_id = installIdentity(manifest), installation_generation = randomUUID();
  const grants = Object.freeze(manifest.permissions.map(permission => permission.permission));
  const sandboxed = definition.execution === "sandbox";
  let live = true;
  let contribution: PluginIntegrationContribution | null = null;
  let starting: Promise<PluginIntegrationContribution> | null = null;

  const record = { plugin_id: manifest.plugin_uuid, grants };
  const granted = (permission: string, partitionId?: string) => live && grants.includes(permission)
    && (home ? servicePermission(() => homePermissionServiceFor(home), partitionId ?? null)(record, permission) : !sandboxed);
  const context: PluginStartContext = Object.freeze({
    install_id, installation_generation, plugin_id: manifest.plugin_uuid, deployment: "local", grants,
    provider_id: resolveActionProviderId({ plugin_id: manifest.plugin_uuid }),
    requireGrant(permission: string) {
      if (!granted(permission)) throw pluginErrors.grant_denied(`Plugin 没有 ${permission} grant`);
    },
  });

  let stopPromise: Promise<void> | null = null;
  const stopOnce = (): Promise<void> => {
    stopPromise ??= Promise.resolve(definition.stop?.(context)).then(() => {});
    return stopPromise;
  };

  const startNow = async (): Promise<PluginIntegrationContribution> => {
    if (!live) throw pluginErrors.integration_unavailable(`集成 ${manifest.plugin_uuid} 已停用`);
    try {
      const started = await definition.start(context);
      assertContributionMatchesManifest(manifest, started);
      if (started.kind !== "integration") throw pluginErrors.contribution_kind_invalid("Integration Plugin 必须返回 Integration contribution");
      if (!live) {
        await stopOnce().catch(cleanup => hostLog.warn("connections", "integration_driver_stop_failed", cleanup, { plugin_id: manifest.plugin_uuid }));
        throw pluginErrors.integration_unavailable(`集成 ${manifest.plugin_uuid} 已停用`);
      }
      contribution = started;
      return started;
    } catch (error) {
      contribution = null;
      if (live) {
        await stopOnce().catch(cleanup => hostLog.warn("connections", "integration_driver_stop_failed", cleanup, { plugin_id: manifest.plugin_uuid }));
      }
      throw error;
    }
  };

  let consented: Promise<void> | null = null;
  const consent = (): Promise<void> => {
    if (!home) return Promise.resolve();
    consented ??= recordHomeEnabledConsent(homePermissionServiceFor(home), [manifest]).catch(error => { consented = null; throw error; });
    return consented;
  };

  const ensureContribution = async (): Promise<PluginIntegrationContribution> => {
    if (!live) throw pluginErrors.integration_unavailable(`集成 ${manifest.plugin_uuid} 已停用`);
    if (contribution) return contribution;
    starting ??= startNow().finally(() => { starting = null; });
    return starting;
  };

  if (!sandboxed) {
    try {
      await ensureContribution();
    } catch (error) {
      live = false;
      throw error;
    }
  }

  return {
    install_id,
    installation_generation,
    sandboxed,
    grants,
    granted,
    currentContribution: () => (live ? contribution : null),
    ensureContribution,
    consent,
    async end() {
      live = false;
      const inFlight = starting;
      if (inFlight) await inFlight.catch(() => {});
      const hadStarted = contribution !== null || inFlight !== null;
      contribution = null;
      if (hadStarted) await stopOnce();
    },
  };
}

/** Static Manifest + locale + guide metadata built by `scripts/build-builtin-plugins.mjs` into `dist/builtin-plugins/integrations/manifests.json`. */
interface ShippedIntegrationRecord {
  readonly plugin_uuid: string;
  readonly manifest: PluginManifest;
  readonly locales: Readonly<Record<string, string>>;
  readonly guides: Readonly<Record<string, readonly ConnectorGuide[]>>;
}

let cachedShipped: readonly ShippedIntegrationRecord[] | undefined;

function readShippedIntegrations(): readonly ShippedIntegrationRecord[] {
  if (!cachedShipped) {
    const file = join(BUILTIN_PLUGINS_DIRECTORY, "integrations", "manifests.json");
    cachedShipped = JSON.parse(readFileSync(file, "utf8")) as ShippedIntegrationRecord[];
  }
  return cachedShipped;
}

/** The Manifests of every official integration bundled into this build, read from `manifests.json` with zero worker spawns. */
export function shippedIntegrationManifests(): readonly PluginManifest[] {
  return readShippedIntegrations().map(entry => entry.manifest);
}

function shippedConnectionText(entry: ShippedIntegrationRecord) {
  return {
    readLocale: (path: string) => (Object.hasOwn(entry.locales, path) ? entry.locales[path]! : null),
    guides: entry.guides,
  };
}

function shippedIntegrationDefinitions(home: string, override?: IntegrationProviderFactory, now?: () => Date): IntegrationDriverDefinition[] {
  const entries = readShippedIntegrations();
  if (override) {
    const textByUuid = new Map(entries.map(entry => [entry.plugin_uuid, shippedConnectionText(entry)]));
    return builtinIntegrationDrivers({
      provider: (integrationId: string) => (binding: IntegrationBinding) => override(integrationId, binding),
      now,
    }).map(definition => ({
      ...definition,
      connectionText: textByUuid.get(definition.manifest.plugin_uuid) ?? definition.connectionText,
    }));
  }
  const host = () => homeExtensionHost(home);
  return entries.map(entry => ({
    ...integrationCodeDefinition(entry.manifest, join(BUILTIN_PLUGINS_DIRECTORY, entry.plugin_uuid, "index.mjs"), { host }),
    connectionText: shippedConnectionText(entry),
  }));
}

let builtinDeclarations: IntegrationDeclarations | undefined;

function builtinIntegrationDeclarationsStore(): IntegrationDeclarations {
  if (!builtinDeclarations) {
    const declarations = new IntegrationDeclarations(HOST_CORE_CONNECTION_SERVICES);
    for (const entry of readShippedIntegrations()) {
      const source = builtinConnectorText(entry.manifest, shippedConnectionText(entry));
      assertConnectorText(entry.manifest, source);
      declarations.declare(entry.manifest, source);
    }
    builtinDeclarations = declarations;
  }
  return builtinDeclarations;
}

/** The declarations of the shipped integrations and the platform's core services, read from Manifests only: zero workers started. */
export function builtinIntegrationDeclarations(): IntegrationDeclarationsView {
  return builtinIntegrationDeclarationsStore();
}

/** Keep successful enables in their original registry. Concurrent callers join one pass over the remaining drivers. */
function homeRegistry(definitions: IntegrationDriverDefinition[], home?: string) {
  const registry = new IntegrationRegistry({
    home, platform: HOST_CORE_CONNECTION_SERVICES,
    reserved: builtinIntegrationDeclarationsStore(),
  });
  let pending = definitions;
  let reading: Promise<IntegrationRegistry> | undefined;
  const load = () => {
    if (reading) return reading;
    reading = (async () => {
      const failed: IntegrationDriverDefinition[] = [];
      for (const definition of pending) {
        try { await registry.enable(definition); }
        catch (error) {
          hostLog.warn("connections", "builtin_driver_unavailable", error, { plugin_id: definition.manifest.plugin_uuid });
          failed.push(definition);
        }
      }
      pending = failed;
      return registry;
    })().finally(() => { if (pending.length) reading = undefined; });
    return reading;
  };
  return { load, registry, existing: () => reading ?? Promise.resolve(registry) };
}

const registries = new Map<string, ReturnType<typeof homeRegistry>>();

export const existingIntegrationRegistry = (home: string): Promise<IntegrationRegistry> | undefined => registries.get(homeKey(home))?.existing();

/** Synchronous lookup of a Home's already-initialized integration registry, when present. */
export const syncIntegrationRegistry = (home?: string): IntegrationRegistry | undefined => (home ? registries.get(homeKey(home))?.registry : undefined);

/** Resolves a service's Manifest-declared outbound request profile from the Home's live registry (including attached packages) or shipped Manifests. */
export function declaredRequestService(serviceId: string, home?: string): ConnectorRequestService | undefined {
  return syncIntegrationRegistry(home)?.requestService(serviceId) ?? builtinIntegrationDeclarations().requestService(serviceId);
}

/** Resolves a service's Manifest-declared OAuth identity/context origins (`{account}`), never exposed to plugin `services.connections` requests (S-69). */
export function declaredAccountOrigins(serviceId: string, home?: string): readonly string[] {
  const fromHome = syncIntegrationRegistry(home)?.accountOrigins(serviceId);
  return fromHome?.length ? fromHome : builtinIntegrationDeclarations().accountOrigins(serviceId);
}

/** The Home's registry. Every shipped official integration runs inside the confined ExtensionHost (`execution: "sandbox"`). A test provider gets a private registry. */
export async function homeIntegrationRegistry(home: string, providerFactory?: IntegrationProviderFactory, now?: () => Date): Promise<IntegrationRegistry> {
  let entry = registries.get(homeKey(home));
  if (inLanguagePreview()) {
    if (!entry) throw languagePreviewUnavailable();
    return entry.existing();
  }
  if (!entry || providerFactory) {
    builtinIntegrationDeclarations();
    entry = homeRegistry(shippedIntegrationDefinitions(home, providerFactory, now), providerFactory ? undefined : home);
    if (!providerFactory) registries.set(homeKey(home), entry);
  }
  return entry.load();
}
