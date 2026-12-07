import { hostLog } from "./host-log.js";
import { randomUUID } from "node:crypto";
import type { IntegrationDriverDefinition } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import type { PluginContribution, PluginDefinition, PluginIntegrationContribution, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationBinding, IntegrationKind, IntegrationSourceBinding, OAuthGrant, PluginAuthMethodDeclaration, PluginConnectionServiceDeclaration, PluginMcpMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { assertContributionMatchesManifest, installIdentity, resolveActionProviderId, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { checkedSourcePresentation, checkedSourcePresentationInput, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import type { SourcePresentation, SourcePresentationInput } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorConnectionDeclarer } from "./connectors/index.js";
import { IntegrationDeclarations, type RegisteredConnectionService, type RegisteredIntegration } from "./integration-declarations.js";
import { assertConnectorText, builtinConnectorText, type ConnectorWordReader } from "./connector-words.js";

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

/** A connector driver of the Host's own build while it is enabled: the identity its declarations are pinned to, and what it handed over. */
interface BuiltinDriver {
  readonly install_id: string;
  readonly installation_generation: string;
  readonly contribution: PluginIntegrationContribution;
  /** Whether the driver holds `permission` while it is enabled: the permissions its Manifest declares (install means grant). */
  granted(permission: string): boolean;
  end(): Promise<void>;
}

/** A package's instance in one partition: what it contributes, whether it still runs as the installation recorded, and what that installation holds. */
interface PackageInstance {
  contribution: () => PluginContribution | null;
  live: () => boolean;
  granted: (permission: string) => boolean;
}

/**
 * What one source call's account may reach (S-95, C7), read from the Home's registry and never from anything the integration says: the
 * service it pulls, the origins its package declared for it (used only when the platform's request table has no such service), the
 * installation the call runs as (a connection pinned to another one is refused for it, T-134), and whether that installation holds a
 * permission now.
 */
export interface SourceAccountScope {
  readonly service_id: string;
  readonly origins?: readonly string[];
  readonly install_id: string | undefined;
  /** Whether the integration this scope was read for still runs: the same driver, its instance not let go (stopped, disabled, uninstalled). */
  live(): boolean;
  granted(permission: string): boolean;
}

/**
 * What a driver is handed of a source's binding (S-95, C7): an installed package gets whether the source has an account and never its
 * connection id or credential reference; its pulls reach the account only through `ConnectorCallControl.account`. A driver of the Host's
 * build still gets both until its `ConnectorSourceAccount.credential()` goes (transitional, removed with N9; then every driver gets the
 * package's shape).
 */
function handedBinding(driver: IntegrationDriver, binding: IntegrationSourceBinding): IntegrationBinding {
  const has_account = binding.connection_id !== null;
  return driver.declarer
    ? { source_id: binding.source_id, connection_id: null, credential_ref: null, has_account, config: binding.config }
    : { ...binding, has_account };
}

/** What answers for an integration now: the same contribution, whether the Host's build or an installed code package handed it over. */
interface IntegrationDriver {
  /** Set for a package: the installation its connections are pinned to. */
  readonly declarer?: ConnectorConnectionDeclarer;
  readonly builtin?: BuiltinDriver;
  /**
   * Set for a package: the instance of the installation in each partition where it runs (user decision 2026-11-28, batch 109-3). Its sources
   * are the installation's, declared once; each partition's pulls go through that partition's own instance.
   */
  readonly instances?: Map<string, PackageInstance>;
  /** The declarations the package's instances were attached with: a release that declares otherwise replaces them. */
  readonly declared?: string;
  contribution(partitionId?: string): PluginContribution | null;
}

/**
 * The Home's integration registry (PG-046): built only from the declarations of the integrations enabled in it, plus the platform's own
 * list of services. It names no service and no integration, and runs no plugin: a built-in integration is a connector driver of the
 * platform (D3 A), handed over once in this process, and an installed integration code package (BL-530) runs in the ExtensionHost under
 * each partition's plugin runtime, which hands the registry its declarations and the Host's proxy (`attach`) while that instance is enabled and takes them back
 * (`detach`) when it is switched off or removed. Both hand over the same contribution, held and bound the same way; what differs between
 * the sources of an integration arrives as a binding when one is asked for.
 *
 * An id is held by whoever declared it first (`IntegrationDeclarations`): an integration enabled later that declares a held id fails to
 * enable and the holder is not touched.
 */
export class IntegrationRegistry {
  private readonly declarations: IntegrationDeclarations;
  private readonly drivers = new Map<string, IntegrationDriver>();
  private tail: Promise<unknown> = Promise.resolve();

  constructor(options: { platform?: readonly PluginConnectionServiceDeclaration[] } = {}) {
    this.declarations = new IntegrationDeclarations(options.platform);
  }

  /** Take in one driver of the Host's build. Enabling goes one at a time, so two cannot both pass the check for the same id. */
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
   * Holds the ids of an installed code package and binds its sources to what that instance contributes. Goes in
   * turn with enabling, so a package and a plugin cannot both pass the check for the same id; `live` is asked in that turn, and a package
   * switched off meanwhile is not attached. A crash does not let its ids go: its sources are unavailable until it runs again.
   * `installId` is the Home's install record for it, never anything the package says.
   *
   * An installed integration package is installed into partitions (batch 109-3) and runs as one instance in each. Its sources belong to the
   * installation, at the Home level like its secrets (user decision 2026-11-28): the first partition's instance declares them, another
   * partition's instance of the same installation joins without declaring again, and a pull from a partition goes through that partition's
   * instance (`bind`). `partitionId` names the partition the instance runs in.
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
      // Validate the replacement before releasing anything the current installation holds. The queue keeps this change atomic.
      // Same-partition re-attachment (e.g. same-UUID replacement with updated locale packs) must release and re-declare so
      // prior word readers revoke immediately, while retaining other live partitions of the same installation.
      const carried = held?.instances && held.declarer?.install_id === installId && held.declared === declared
        ? [...held.instances.entries()].filter(([id, entry]) => id !== partitionId && entry.live())
        : [];
      const instances = new Map<string, PackageInstance>([...carried, [partitionId, { contribution, live, granted }]]);
      const driver: IntegrationDriver = { declarer: { plugin_id: parsed.plugin_uuid, install_id: installId, plugin_title: parsed.name }, instances, declared,
        contribution: (partition?: string) => {
          const chosen = partition === undefined ? [...instances.values()].find(item => item.live()) : instances.get(partition);
          return chosen?.live() ? chosen.contribution() : null;
        } };
      if (held) this.declarations.release(parsed.plugin_uuid);
      this.declarations.declare(parsed, source);
      this.drivers.set(parsed.plugin_uuid, driver);
      return true;
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * Lets an attached package's instance in a partition go. Its ids go with the last one: its sources are unavailable from then on, and its
   * services leave the settings page. Without `partitionId`, every instance goes.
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
   * Refuses a package whose plugin id, services or integrations are another's, or that carries an OAuth flow as data: asked before
   * anything of its install is written.
   */
  assertFree(manifest: PluginManifest): void {
    const parsed = parsePluginManifest(manifest);
    if (this.drivers.get(parsed.plugin_uuid)?.builtin) throw pluginErrors.integration_declaration_conflict(`插件 ${parsed.plugin_uuid} 已由宿主自带的集成占用；请给这个包换一个插件 ID`);
    // An `oauth` or `mcp` method with its flow as data is declared only by code the Host's build owns (W5-11 §2.8, S-101):
    // a package's would send the product client, the person's secret and refresh tokens to endpoints it chose.
    const carried = parsed.connection_services?.find(service => service.auth.methods.some(method => (method.kind === "oauth" || method.kind === "mcp") && Object.keys(method).length > 1));
    if (carried) throw pluginErrors.declaration_invalid(`插件安装包不能写带数据的 OAuth 或 MCP 方法：${carried.service_id} 的授权流程只由宿主构建的插件声明`);
    this.declarations.assertFree(parsed);
  }

  /**
   * The Host-built plugin that declares a service now, the installation it runs as and its `oauth` method if it
   * declares one (W5-11 §3.2). An authorization is pinned to this when it starts and refused at its callback once any of it changed.
   * A package's or the platform's service has none: the OAuth flow is the Host's build's only (§2.8).
   */
  oauthOwner(serviceId: string, grant: OAuthGrant = "authorization_code"): OAuthServiceOwner | undefined {
    const service = this.declaredService(serviceId), builtin = service && this.drivers.get(service.owner)?.builtin;
    if (!service || !builtin) return undefined;
    const method = service.declaration.auth.methods.find(entry => entry.kind === "oauth" && entry.grant === grant) ?? null;
    return { plugin_id: service.owner, install_id: builtin.install_id, method, word: service.word };
  }

  mcpOwner(serviceId: string): McpServiceOwner | undefined {
    const service = this.declaredService(serviceId), builtin = service && this.drivers.get(service.owner)?.builtin;
    const method = service?.declaration.auth.methods.find((entry): entry is PluginMcpMethodDeclaration => entry.kind === "mcp" && "endpoint" in entry);
    if (!service || !builtin || !method) return undefined;
    return { plugin_id: service.owner, install_id: builtin.install_id, installation_generation: builtin.installation_generation,
      state: "running", method };
  }

  /**
   * The attached package that declares a service now, which a connection made for it is pinned to (T-134). A service the Host's build or
   * the platform declares has none: its connections are pinned to nothing and stay usable as they are.
   */
  connectionDeclarer(serviceId: string): ConnectorConnectionDeclarer | undefined {
    const service = this.declaredService(serviceId);
    return service && this.drivers.get(service.owner)?.declarer;
  }

  /**
   * The account scope of one source call of `integrationId`, pulled through the partition `partitionId` names (as `bind` picks the
   * instance), or nothing when no enabled integration answers for it. A package's grants are its instance's in that partition, asked on
   * every use; a built-in driver's are its Manifest's while it is enabled.
   */
  sourceAccount(integrationId: string, partitionId?: string): SourceAccountScope | undefined {
    const entry = this.declarations.integration(integrationId);
    if (!entry) return undefined;
    const service_id = entry.declaration.service_id, service = this.declaredService(service_id), driver = this.drivers.get(entry.plugin_id);
    if (!driver) return undefined;
    const instance = driver.instances && (partitionId !== undefined ? driver.instances.get(partitionId) : [...driver.instances.values()].find(item => item.live()));
    const live = () => this.drivers.get(entry.plugin_id) === driver && (driver.builtin !== undefined || (instance !== undefined && instance.live()));
    const granted = (permission: string) => driver.builtin ? driver.builtin.granted(permission) : live() && instance!.granted(permission);
    const origins = service?.owner === entry.plugin_id ? service.declaration.origins : undefined;
    return { service_id, ...(origins ? { origins: [...origins] } : {}), install_id: driver.declarer?.install_id ?? driver.builtin?.install_id, live, granted };
  }

  private declaredService(serviceId: string): RegisteredConnectionService | undefined {
    return this.declarations.connectionServices().find(entry => entry.declaration.service_id === serviceId);
  }

  connectionServices(): readonly RegisteredConnectionService[] {
    return this.declarations.connectionServices();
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
    const driver = this.drivers.get(entry.plugin_id), contribution = driver?.contribution();
    const current = () => {
      if (this.declarations.presentation(id) !== entry || this.drivers.get(entry.plugin_id) !== driver || !contribution || driver?.contribution() !== contribution) {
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
    // A package's source is pulled through the instance of the partition that asks (a pull names its project); a built-in driver has one.
    const instance = (driver: IntegrationDriver | undefined) => driver?.instances && partitionId !== undefined ? driver.contribution(partitionId) : driver?.contribution();
    // The partition's instance entry itself, not only what it contributes: the installation attached again in that partition joins the same
    // driver with a new entry, so a check held for the instance before it does not come back with it (RAC-2615).
    const slot = (driver: IntegrationDriver | undefined) => driver?.instances
      && (partitionId !== undefined ? driver.instances.get(partitionId) : [...driver.instances.values()].find(item => item.live()));
    const driver = this.drivers.get(entry.plugin_id), contribution = instance(driver), held = slot(driver);
    const current = () => {
      if (this.declarations.integration(integrationId) !== entry || this.drivers.get(entry.plugin_id) !== driver
        || !contribution || instance(driver) !== contribution || slot(driver) !== held) throw pluginErrors.integration_unavailable(`集成 ${integrationId} 的原提供实例已变化`);
    };
    // Captured before binding can wait: even its failure belongs to this producer instance.
    retain?.(current);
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
    // A service the Host builds reaches only the platform's table (S-69): origins are an installed package's own (S-95).
    const declared = manifest.connection_services?.find(service => service.origins !== undefined);
    if (declared) throw pluginErrors.declaration_invalid(`宿主构建的插件不写服务的来源：${declared.service_id} 的地址只在平台的请求表里`);
    const builtin = await startBuiltinDriver(definition, manifest);
    this.declarations.declare(manifest, source);
    this.drivers.set(manifest.plugin_uuid, { builtin, contribution: () => builtin.contribution });
  }

  private async disableOnce(pluginId: string): Promise<void> {
    const builtin = this.drivers.get(pluginId)?.builtin;
    if (!builtin) return;
    this.drivers.delete(pluginId);
    this.declarations.release(pluginId);
    await builtin.end();
  }
}

/**
 * A driver of the Host's build, handed over in this process: the identity is the one the Host's build gives its plugins, its grants are the
 * permissions its Manifest declares (install means grant), and they end with it.
 */
async function startBuiltinDriver(definition: PluginDefinition, manifest: PluginManifest): Promise<BuiltinDriver> {
  // A driver the build ships runs in the Host's process; an installed code package (`execution: "sandbox"`) is never one (as `assertInstallIdentity` refuses for owned code).
  if (definition.execution === "sandbox") throw pluginErrors.grant_denied("宿主自带的集成在宿主进程里运行：装好的代码包不能作为它启动");
  const install_id = installIdentity(manifest), installation_generation = randomUUID();
  const grants = Object.freeze(manifest.permissions.map(permission => permission.permission));
  let live = true;
  const context: PluginStartContext = Object.freeze({
    install_id, installation_generation, plugin_id: manifest.plugin_uuid, deployment: "local", grants,
    provider_id: resolveActionProviderId({ plugin_id: manifest.plugin_uuid }),
    requireGrant(permission: string) {
      if (!live || !grants.includes(permission)) throw pluginErrors.grant_denied(`Plugin 没有 ${permission} grant`);
    },
  });
  const end = async () => {
    live = false;
    await definition.stop?.(context);
  };
  try {
    const contribution = await definition.start(context);
    assertContributionMatchesManifest(manifest, contribution);
    if (contribution.kind !== "integration") throw pluginErrors.contribution_kind_invalid("Integration Plugin 必须返回 Integration contribution");
    return { install_id, installation_generation, contribution, end, granted: permission => live && grants.includes(permission) };
  } catch (error) {
    await end().catch(cleanup => hostLog.warn("connections", "builtin_driver_stop_failed", cleanup, { plugin_id: manifest.plugin_uuid }));
    throw error;
  }
}
