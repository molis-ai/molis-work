import { installedAuthPins } from "./connectors/install-auth.js";
import { projectDirectoryWords } from '@molis-ai/molis-work-ui-host';
import { isPluginSceneName } from '@molis-ai/molis-work-contracts/platform/plugin-agent';
import { builtinActiveSkillScenes, skillAudienceActive, skillSceneChoicesOf, type ActiveSkillScene } from './memory/memory-plugin-scene.js';
import { directoryWordResolver, manifestWordResolver, registeredInstallationText } from './ui-text-provider.js';
import { activeLocale } from './web-locale.js';
/** A preview binds the package bytes to the person, project and installation they reviewed. */
import { randomUUID } from 'node:crypto';
import { ActionError, requireSynchronous, type ActionExecutionContext } from '@molis-ai/molis-work-contracts/platform/actions';
import { pluginErrors, type PluginInstanceRecord, type PluginManifest, type PluginPackageBundle } from '@molis-ai/molis-work-contracts/platform/plugin';
import { hostLog } from "./host-log.js";
import type { SurfaceInstallationRef } from '@molis-ai/molis-work-contracts/services/surface-composition';
import type { SkillInstallPreview, SkillSceneChoice } from '@molis-ai/molis-work-contracts/services/skills';
import type { PluginInstalledView, PluginInstallPreview, PluginUninstallTarget, ProjectPluginInstalledView } from '@molis-ai/molis-work-contracts/platform/plugin-trust';
import { assertIdUnowned, assertOwnedNames, declarationsNeedingConsent, inspectPluginHomeSchema, pluginPackageDigest, parsePluginPackage, type PluginConsentLedger } from '@molis-ai/molis-work-plugin-runtime';
import { describeSqliteSchema, listSqliteObjects, openHomeSqliteFile } from '@molis-ai/molis-work-storage';
import { hasStoredPackage, isPendingUninstall, type InstalledPackageRepair, type InstalledRelease } from './installed-release.js';
import { assertSafeManifestPatterns, readKeptPackage, type KeptPackage } from './plugin-package.js';
import { skillInstallPreviews } from './skill-install-preview.js';
import { agentPromptInstallPreviews, type AgentPromptInstallPreview } from './agent-prompt-install-preview.js';
import type { PluginPackageStore } from './plugin-package-store.js';
import { HOST_CODE_OWNERS } from './host-code-owners.js';
import { releasePackagesFor } from './host-plugin-ids.js';
import { installedPluginViews, artifactReadViews, jobViews, permissionViews, type InstalledPluginEntry } from './plugin-installed-view.js';
import { assertConnectorText, connectorWords } from "./connectors/store.js";
import { pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assertSurfacePresentation, withSurfacePresentationCheck, type SurfaceInstallCatalog } from './surface-installation.js';
import { readBundledPackages } from './bundled-packages.js';
import type { PackageControlOutcome } from './uninstall-retained.js';

/** At most this many unconfirmed previews wait in memory at once (FIFO eviction, no wall-clock TTL under Decision 70). */
const MAX_PREVIEWS = 16;

export type ProjectPackageControl = { plugin_id: string } & (
  | { action: 'enable'; expected_installation: SurfaceInstallationRef & { scope: 'project' }; caller: ActionExecutionContext }
  | { action: 'disable' | 'uninstall'; keep_data: boolean; target?: PluginUninstallTarget; assertCurrent?: () => void }
);

export interface PluginInstallPorts {
  skillStates?(scopeRef: string, installId: string): ReadonlyMap<string, import("@molis-ai/molis-work-contracts/services/skills").SkillState>;
  /** Whether a scene the package declares is one this running Home's memory does not list yet (BL-b44-coding-scene-enum). */
  sceneAfterRestart?(scene: unknown): boolean;
  /** Active plugin scenes registered in the target scope (`null` for Home, or a project id); without it, built-in scenes only. */
  activeSkillScenes?(projectId: string | null, locale?: string): Promise<ReadonlyMap<string, ActiveSkillScene>>;
  ledger: PluginConsentLedger;
  packages: PluginPackageStore;
  /**
   * Records what the person agreed to on the sheet as lasting allows under the plugin's UUID (`recordInstallConsent`): its `local_access` in
   * the Home scope, and each platform service it declares that is used only on a stored allow, in the space it was installed in, or in the
   * Home scope for a Home-level package (`projectId` null). Only items with no record yet are written: a revocation stays a revocation through a reinstall.
   */
  recordInstallConsent(manifest: PluginManifest, projectId: string | null, caller: ActionExecutionContext): Promise<void>;
  /** Resolves predecessor display name and whether lasting grants can be inherited for a `supersedes` preview (S14). */
  predecessorInfo?(manifest: PluginManifest, projectId: string): Promise<{ name: string | null; can_inherit_grants: boolean }>;
  /** Copies intersected lasting grants from `manifest.supersedes` when the person opted in on confirm (S14, C-11). */
  inheritPredecessorGrants?(manifest: PluginManifest, projectId: string, caller: ActionExecutionContext): Promise<number>;
  /** Installs a release in the current project. The owner runs `complete` synchronously after refresh and authority checks, inside its compensation window. */
  installInProject(projectId: string, release: InstalledRelease, assertCurrent?: () => void, complete?: () => void): Promise<void>;
  /** Reloads a newly installed `supersedes` plugin instance right after install consent is recorded so its live activation receives `services.predecessor`. */
  reloadInstalled?(projectId: string, pluginId: string): Promise<void>;
  runHomeInstallation?<Result>(operation: (assertOpen: () => void) => Promise<Result>): Promise<Result>;
  presentationCatalog?(projectId: string | null): Promise<SurfaceInstallCatalog>;
  /**
   * Refuses an integration package (BL-530) whose plugin id, services or integrations the Home's registry already has from another,
   * built-in or installed (`plugin.integration_declaration_conflict`, naming the id and its holder).
   */
  assertIntegrationsFree?(manifest: PluginManifest): Promise<void>;
  /** The plugins installed in the project, each with the Manifest it was installed with. */
  installed(projectId: string, keptFor?: string): Promise<InstalledPluginEntry[]>;
  /** Whether some provider offers this action in the project now: what the preview says of each of a package's `requires`. A Host without it previews no package that requires any. */
  offers?(projectId: string, reference: { capability_id: string }): boolean;
  /** Switches one installation of a package off or on, or takes it off; answers the state it is in afterwards. */
  control(projectId: string, input: ProjectPackageControl): Promise<PackageControlOutcome>;
  /** Repairs exactly the installation granted by a protected settings entry. */
  repair?(input: InstalledPackageRepair, caller: ActionExecutionContext): Promise<{ plugin_id: string }>;
  /** The plugins that run as the Home's own instance (BL-700); a Host without a Home leaves it out. */
  homeInstalled?(keptFor?: string): Promise<InstalledPluginEntry[]>;
  /** What 「个人空间里的插件」 lists: the Home's own surfaces and the personal partition's members (batch 109); the whole Home table when absent. */
  personalSpaceInstalled?(): Promise<InstalledPluginEntry[]>;
  /** The release's folder of the packages it ships uninstalled (`bundledPackagesDirectory`); a Host without one ships none. */
  bundledDirectory?: string;
  now?(): string;
}

/**
 * A package this release ships uninstalled, as the person's list shows it (`plugins.bundled.list@1`): who it is, what it says it is,
 * and its author label. Installing it is `preview` with `bundled`.
 */
export interface BundledPluginView {
  plugin_id: string;
  package_digest: string;
  name: string;
  summary: string | null;
  runtime_scope: 'home' | 'project';
  publisher: { publisher_id: string };

}

/** The packages this release ships, and each file in their folder the Host would not take, with why. */
export interface BundledPluginList {
  plugins: BundledPluginView[];
  refused: Array<{ file: string; code: string; message: string }>;
}

/** What a preview checks: a package handed in whole, or one this release ships, named by the UUID and digest the person saw. */
export type PluginInstallPreviewInput = { bundle: unknown } | { bundled: { plugin_id: string; package_digest: string } };

export interface PluginInstallPreviewResult {
  already_installed: boolean;
  already_installed_here: boolean;
  /** Other content of this UUID is installed: confirming replaces it. */
  replacing: boolean;
  /** The previous author label, only when the replacement (or the uninstalled plugin it takes over from) names a different author. */
  replacing_author?: string;
  /**
   * Nothing of this UUID is installed, but an earlier uninstall of it left what the new content would take over: the data the person
   * chose to keep, or agreements that are still in force (they are kept by plugin UUID, never by content). Only when the content differs
   * from what was uninstalled; the same bytes coming back are that plugin itself.
   */
  takes_over_uninstalled?: { data_kept: boolean; agreements_kept: boolean };
  preview_id: string;
  name: string;
  /** Where confirming installs it: the Home (one instance for every project, which reads no project's content) or the project the person is in. */
  runtime_scope: 'home' | 'project';
  preview: PluginInstallPreview;
  publisher: { publisher_id: string };
  /** Every Skill the package declares (its Manifest's `methods`), and in an upgrade what changed (specs/skill-packs/contract-design.md §5). */
  skills?: SkillInstallPreview[];
  /**
   * Every Agent prompt a code package ships (`prompts/`, S-105), named as the person will find it in “Prompt 与 Character”, with its
   * opening, and in an upgrade what changed (RAC-2640, RAC-2643).
   */
  agent_prompts?: AgentPromptInstallPreview[];
  /** Active plugin scenes (plus this package's own declared scene, if any) for formatting `skills` in the install review. */
  skill_scenes?: SkillSceneChoice[];
  /** The actions the Manifest `requires`, each with whether a provider offers it in this project now. */
  requires?: PluginRequirementPreview[];
  /** The package declares a scene this running Molis Work does not list yet: its memories in that scene start after the next restart (BL-b44-coding-scene-enum). */
  memory_scene_after_restart?: true;
  /**
   * Only an integration package's: per service it declares that the platform's request table does not have, the exact origins its requests
   * with the person's account may reach (S-95, C7). They are what the installation keeps: another set comes only with another package and
   * its own preview. A service the table has is sent only by the table's definition, so it is not listed. In an upgrade, `added` names the
   * origins the installed version did not have: none of them receives a request until the person confirms this preview.
   */
  origins?: Array<{ service_id: string; title: string; origins: string[]; added?: string[] }>;
  auth_pins?: Array<{ title: string; method: string; addresses: string[]; added?: string[] }>;
  /**
   * The package's own code reads and writes this computer's files or goes online by itself (Manifest `local_access`, spec §3.4), with its
   * reason in the person's language: confirming records it as a lasting allow the person can turn off item by item.
   */
  local_access?: { files: boolean; network: boolean; reason: string };
  /** Present when the package declares `supersedes`: the predecessor plugin whose data this plugin may read once installed, and whether lasting grants can be inherited (S14). */
  predecessor?: { plugin_id: string; name: string | null; can_inherit_grants: boolean };
}

/** One of a Manifest's `requires`, as the preview says it: an unmet required one makes its Skills unavailable, an unmet optional one only less. */
export interface PluginRequirementPreview { capability_id: string; optional: boolean; reason: string; satisfied: boolean }

type PreviewOwner = { project_id: string; actor_id: string };
type InstallAuthority = Pick<ActionExecutionContext, 'beforeEffect' | 'signal' | 'assert_authority_current'> & { locale?: string };

interface Held extends PreviewOwner {
  priorDigest?: string;
  digest: string;
  bundle: PluginPackageBundle;
  pkg: KeptPackage;
  view: PluginInstallPreviewResult;
}

/** What confirming answers: the installed plugin. */
export interface PluginInstallConfirmResult { plugin_id: string }
export interface PluginInstallConfirmInput {
  preview_id: string;
  consent: boolean;
  /** Opt-in: copy lasting grants from `manifest.supersedes` intersected with this package's declared capabilities (default `false`, S14/C-11). */
  inherit_predecessor_grants?: boolean;
}

export function assertInstallAuthority(caller?: InstallAuthority): void {
  const signal = caller?.signal;
  if (signal?.aborted) {
    const reason: unknown = signal.reason;
    throw reason instanceof ActionError ? reason : new ActionError('actions.cancelled', '这次插件操作已取消');
  }
  requireSynchronous(caller?.assert_authority_current?.());
}

function requireHeldPreview(held: Held | undefined, who: PreviewOwner): Held {
  if (!held || held.project_id !== who.project_id || held.actor_id !== who.actor_id) throw pluginErrors.preview_unknown('没有这次安装的预览，或它已用过；请重新预览');
  return held;
}

const scopeOf = (manifest: KeptPackage['manifest']): 'home' | 'project' => manifest.runtime?.scope === 'home' ? 'home' : 'project';

function assertCleanupFinished(record: PluginInstanceRecord | null | undefined): void {
  if (record && isPendingUninstall(record)) throw pluginErrors.uninstall_cleanup_pending('上次卸载还没清理完，请先重试卸载');
}

export class PluginInstallService {
  private readonly held = new Map<string, Held>();
  constructor(private readonly ports: PluginInstallPorts) {}


  /** The packages this release ships, read and verified now; listing them installs nothing and registers nothing. */
  async bundled(): Promise<BundledPluginList> {
    const { packages, refused } = this.ports.bundledDirectory ? await readBundledPackages(this.ports.bundledDirectory) : { packages: [], refused: [] };
    const locale = activeLocale();
    const view = (manifest: PluginManifest, localePacks: KeptPackage['localePacks'], package_digest: string): BundledPluginView => {
      const { name, summary } = projectDirectoryWords(manifest, localePacks && locale ? directoryWordResolver(localePacks, locale) : undefined);
      return { plugin_id: manifest.plugin_uuid, package_digest, name, summary: summary ?? null,
        runtime_scope: scopeOf(manifest), publisher: { publisher_id: manifest.publisher?.publisher_id ?? "" } };
    };
    return {
      plugins: packages.map(({ manifest, localePacks, bundle }) => view(manifest, localePacks, pluginPackageDigest(bundle.payload))),
      refused: refused.map(({ file, error }) => ({ file, code: error.code, message: error.message })),
    };
  }

  /**
   * The bundle a bundled package is, as its file lies now: the UUID and content digest the person saw in the list, or the refusal its file
   * raises. It is then previewed as any package is, with the same structural and resource checks.
   */
  private async bundledBundle(reference: { plugin_id: string; package_digest: string }): Promise<unknown> {
    if (!this.ports.bundledDirectory) throw pluginErrors.definition_missing('这个安装包没有随包带上的插件');
    const { packages, refused } = await readBundledPackages(this.ports.bundledDirectory);
    const found = packages.find(item => item.manifest.plugin_uuid === reference.plugin_id);
    if (!found) throw refused.find(item => item.file === reference.plugin_id + '.json')?.error ?? pluginErrors.definition_missing('找不到这个随包插件');
    if (pluginPackageDigest(found.bundle.payload) !== reference.package_digest) throw pluginErrors.definition_missing('随包内容已变化，请重新打开列表');
    return found.bundle;
  }

  /** Checks a package and says what installing it means. Writes nothing durable: the preview is held in memory for the confirmation. */
  async preview(input: PluginInstallPreviewInput, who: PreviewOwner, caller?: InstallAuthority): Promise<PluginInstallPreviewResult> {
    const bundle = parsePluginPackage('bundled' in input ? await this.bundledBundle(input.bundled) : structuredClone(input.bundle));
    assertSafeManifestPatterns(bundle.payload.manifest);
    const pkg = readKeptPackage(bundle.payload);
    const { manifest } = pkg, runtime_scope = scopeOf(manifest);
    // User A5-1 (#74): external sandboxed code packages declaring `runtime.scope: "home"` install into Personal Space
    // (activating across all projects after explicit consent on the install sheet), alongside personal Skill packs.
    if (manifest.databases?.partition) {
      inspectPluginHomeSchema(manifest.databases.partition, {
        scratch: () => openHomeSqliteFile(":memory:"),
        objects: db => listSqliteObjects(db),
        shape: db => describeSqliteSchema(db),
      });
    }
    if (manifest.integrations?.length) assertConnectorText(manifest, { reader: pkg.localePacks });
    await this.assertIntegrationsFree(manifest);
    // The same refusals the Runtime makes at install (S-75.2, S-reserved-host-prefix), here before anything is confirmed (S-84): an id, a
    // default-rule key or a word prefix that has an owner is not this package's to take.
    assertIdUnowned(manifest.plugin_uuid, HOST_CODE_OWNERS);
    assertOwnedNames(manifest, HOST_CODE_OWNERS);
    const rows = await this.ports.installed(who.project_id, manifest.plugin_uuid);
    const here = rows.find(({ record }) => record.plugin_id === manifest.plugin_uuid && record.state !== 'uninstalled');
    const stored = this.ports.packages.record(manifest.plugin_uuid);
    const prior = here?.record ?? (stored?.state !== 'uninstalled' ? stored : null);
    const digest = pluginPackageDigest(bundle.payload);
    const shipped = releasePackagesFor(this.ports.bundledDirectory);
    if (!prior && shipped.has(manifest.plugin_uuid) && !shipped.matches(manifest.plugin_uuid, digest)) {
      throw pluginErrors.id_namespace_conflict('首次安装这个随包插件需要使用应用附带的内容');
    }
    if (manifest.presentation !== undefined) assertSurfacePresentation(manifest, await this.presentationCatalog(who.project_id));
    const current = here;
    const installed = prior?.package_digest ? this.ports.packages.load(manifest.plugin_uuid, prior.package_digest).packaged : undefined;
    const skills = skillInstallPreviews(pkg, installed);
    const locale = caller?.locale ?? activeLocale();
    const agent_prompts = agentPromptInstallPreviews(pkg, installed, locale ?? undefined);
    const resolve = manifestWordResolver(pkg.localePacks, locale);
    const name = projectDirectoryWords(manifest, resolve).name;
    let skill_scenes: SkillSceneChoice[] | undefined;
    if ((manifest.methods?.length ?? 0) > 0 || skills.length > 0) {
      const activeScenes = await this.activeSkillScenesFor(runtime_scope, who.project_id, locale ?? undefined);
      this.assertMethodsAudienceActive(manifest, installed, activeScenes);
      if (skills.length > 0) {
        skill_scenes = skillSceneChoicesOf(activeScenes);
        if (isPluginSceneName(manifest.memory_scene) && !activeScenes.has(manifest.memory_scene)) {
          const ownChoice: SkillSceneChoice = { scene: manifest.memory_scene, name: name.trim() || manifest.memory_scene, scope: runtime_scope };
          skill_scenes = [...skill_scenes, ownChoice];
        }
      }
    }
    if (current) {
      // A pack's Skills keep their state in the partition the pack installs into.
      const states = this.ports.skillStates?.(who.project_id, current.record.install_id);
      for (const skill of skills) skill.state = states?.get(skill.skill_id) ?? "off";
    }
    const requires = (manifest.requires ?? []).map(({ capability_id, optional, reason }) => ({ capability_id, optional: optional === true, reason,
      satisfied: this.offers(who.project_id, { capability_id }) }));
    if (caller) await caller.beforeEffect();
    assertInstallAuthority(caller);
    const preview_id = randomUUID();
    const word = connectorWords(pluginTextOwner(manifest), pkg.localePacks);
    const serviceDestinations = (service: NonNullable<PluginManifest['connection_services']>[number]): readonly string[] => {
      if (service.origins?.length) return service.origins;
      if (service.tenant) {
        const list = [`https://*.${service.tenant.domain}`];
        if (service.tenant.gateway?.origin) list.push(service.tenant.gateway.origin);
        return list;
      }
      return [];
    };
    const declaredOrigins = (services: PluginManifest['connection_services']) =>
      (services ?? []).map(service => ({ service, destinations: serviceDestinations(service) })).filter(entry => entry.destinations.length > 0);
    // What the installation in place declares: its kept package's Manifest, or the one its row runs with.
    const installedManifest = installed?.manifest ?? here?.manifest;
    const before = installedManifest && new Map(declaredOrigins(installedManifest.connection_services).map(entry => [entry.service.service_id, new Set(entry.destinations)]));
    const origins = declaredOrigins(manifest.connection_services).map(({ service, destinations }) => {
      const added = before && destinations.filter(origin => !before.get(service.service_id)?.has(origin));
      return { service_id: service.service_id, title: word(service.title), origins: [...destinations], ...(added?.length ? { added } : {}) };
    });
    const serviceTitles = new Map(manifest.connection_services?.map(service => [service.service_id, word(service.title)]));
    const previousPins = installedManifest && installedAuthPins(installedManifest);
    const auth_pins = installedAuthPins(manifest).map(({ service_id, method, addresses }) => {
      const prior = previousPins?.find(pin => pin.service_id === service_id && pin.method === method);
      const added = previousPins && addresses.filter(address => !prior?.addresses.includes(address));
      return { title: serviceTitles.get(service_id) ?? service_id, method, addresses, ...(added?.length ? { added } : {}) };
    });
    const local = manifest.local_access, local_access = local && (local.files || local.network)
      ? { files: local.files === true, network: local.network === true, reason: resolveManifestText(pluginTextOwner(manifest), '', local.reason_text, resolve) } : undefined;
    let predecessor: PluginInstallPreviewResult['predecessor'];
    if (manifest.supersedes) {
      const info = await this.ports.predecessorInfo?.(manifest, who.project_id);
      const localMatch = rows.find(({ record }) => record.plugin_id === manifest.supersedes);
      const fallbackName = localMatch?.manifest ? projectDirectoryWords(localMatch.manifest).name : null;
      predecessor = {
        plugin_id: manifest.supersedes,
        name: info?.name ?? fallbackName,
        can_inherit_grants: info?.can_inherit_grants === true,
      };
    }
    const replacing = prior && prior.package_digest !== digest ? prior : null;
    // Uninstalled, other content: what the uninstall kept goes to whoever comes with this UUID, so the person is told the same as for a replacement.
    const left = !prior && stored?.state === 'uninstalled' && stored.package_digest !== digest ? stored : null;
    const leftData = left?.retain_private_data === true;
    const leftAgreements = left ? this.ports.ledger.consents(manifest.plugin_uuid).some(row => row.revoked_at === null) : false;
    const previous = replacing ?? (leftData || leftAgreements ? left : null);
    const view: PluginInstallPreviewResult = { preview_id, name, runtime_scope, replacing: replacing !== null,
      ...(previous && previous.publisher_id && manifest.publisher?.publisher_id && previous.publisher_id !== manifest.publisher.publisher_id ? { replacing_author: previous.publisher_id } : {}),
      ...(!replacing && previous ? { takes_over_uninstalled: { data_kept: leftData, agreements_kept: leftAgreements } } : {}),
      already_installed: prior?.package_digest === digest,
      already_installed_here: here?.record.package_digest === digest, ...(skills.length ? { skills } : {}), ...(agent_prompts.length ? { agent_prompts } : {}), ...(skill_scenes ? { skill_scenes } : {}), ...(requires.length ? { requires } : {}),
      ...(this.ports.sceneAfterRestart?.(manifest.memory_scene) ? { memory_scene_after_restart: true as const } : {}), ...(origins.length ? { origins } : {}), ...(auth_pins.length ? { auth_pins } : {}), ...(local_access ? { local_access } : {}), ...(predecessor ? { predecessor } : {}),
      publisher: { publisher_id: manifest.publisher?.publisher_id ?? "" },
      preview: { plugin_id: manifest.plugin_uuid,
        permissions: permissionViews(manifest, resolve), artifact_reads: artifactReadViews(manifest), declarations: declarationsNeedingConsent(manifest), jobs: jobViews(manifest) } };
    if (this.held.size >= MAX_PREVIEWS) this.held.delete(this.held.keys().next().value!);
    this.held.set(preview_id, { bundle, pkg, view, digest, priorDigest: prior?.package_digest, project_id: who.project_id, actor_id: who.actor_id });
    return structuredClone(view);
  }

  /** Read what the person would have seen at preview, with the same owner checks as confirmation. */
  readPreview(previewId: string, who: PreviewOwner): PluginInstallPreviewResult {
    return structuredClone(requireHeldPreview(this.held.get(previewId), who).view);
  }

  private offers(projectId: string, reference: { capability_id: string }): boolean {
    if (!this.ports.offers) throw pluginErrors.state_invalid('这个宿主核对不了插件依赖的动作，装不了写了 requires 的包');
    return this.ports.offers(projectId, reference);
  }

  private async assertIntegrationsFree(manifest: KeptPackage['manifest']): Promise<void> {
    if (!manifest.integrations?.length) return;
    if (!this.ports.assertIntegrationsFree) throw pluginErrors.home_scope_unavailable('这里装不了集成包：没有可登记它的 Home');
    await this.ports.assertIntegrationsFree(manifest);
  }

  private async activeSkillScenesFor(runtimeScope: 'home' | 'project', projectId: string, locale?: string): Promise<ReadonlyMap<string, ActiveSkillScene>> {
    return this.ports.activeSkillScenes
      ? await this.ports.activeSkillScenes(runtimeScope === 'home' ? null : projectId, locale)
      : builtinActiveSkillScenes();
  }

  private assertMethodsAudienceActive(
    manifest: KeptPackage['manifest'],
    installed: NonNullable<InstalledRelease['packaged']> | undefined,
    activeScenes: ReadonlyMap<string, ActiveSkillScene>,
  ): void {
    for (const method of manifest.methods ?? []) {
      const preserved = installed?.manifest.methods?.some(old => old.skill_id === method.skill_id && old.applies_to === method.applies_to) ?? false;
      if (!preserved && !skillAudienceActive(method.applies_to, activeScenes, manifest.memory_scene)) {
        throw pluginErrors.declaration_invalid(`方法 ${method.skill_id} 的 applies_to「${method.applies_to}」不是这里有的场景：只能是 assistant、both，或这个插件或当前已启用插件申报的场景名`);
      }
    }
  }

  private async presentationCatalog(projectId: string | null): Promise<SurfaceInstallCatalog> {
    const catalog = await this.ports.presentationCatalog?.(projectId);
    if (!catalog || catalog.projectId !== projectId) throw pluginErrors.declaration_invalid('这个宿主核对不了完整的呈现动作目录');
    return catalog;
  }

  /**
   * `complete` is a trusted owner commit supplied by Host composition, never by the preview or action input.
   * Installs what a preview showed. An answer the person can correct (no consent yet, kept data not yet chosen) leaves the preview for
   * the next try (B-13); from the first install step on, the preview is used up, whatever happens.
   */
  async confirm(input: PluginInstallConfirmInput, who: PreviewOwner, caller?: ActionExecutionContext, complete?: () => void): Promise<PluginInstallConfirmResult> {
    const held = requireHeldPreview(this.held.get(input.preview_id), who);
    if (input.consent !== true && !held.view.already_installed) throw pluginErrors.consent_required('安装前请确认插件要使用的权限');
    this.held.delete(input.preview_id);
    // The agreement covers every permission the preview listed (install means grant, user decision 2026-11-28): there is no choice per permission.
    return this.ports.packages.withInstallation(held.pkg.manifest.plugin_uuid, () => this.confirmHeld(held, caller, undefined, complete, input.inherit_predecessor_grants === true));
  }

  private async confirmHeld(held: Held, caller?: ActionExecutionContext, assertOpen?: () => void, complete?: () => void, inheritPredecessorGrants = false): Promise<PluginInstallConfirmResult> {
    const { runtime_scope } = held.view;
    // The range the person saw is the range of the package: checked again, as another preview may have been confirmed since.
    if (scopeOf(held.pkg.manifest) !== runtime_scope) throw pluginErrors.preview_unknown('预览之后这个包的运行范围变了，请重新预览');
    // Another package may have taken one of its ids since the preview.
    await this.assertIntegrationsFree(held.pkg.manifest);
    // Both personal Skill packs and external personal-space code packages (`runtime.scope: "home"`, user A5-1 / #74) install
    // through `installInProject` and become members of every partition; their permissions live in the Home scope (`null`).
    const id = held.pkg.manifest.plugin_uuid;
    const entries = await this.ports.installed(held.project_id);
    const present = entries.find(item => item.record.plugin_id === id);
    const stored = this.ports.packages.record(id);
    assertCleanupFinished(stored);
    assertCleanupFinished(present?.record);
    const upgraded = present?.record.state === 'uninstalled' ? undefined : present;
    const prior = upgraded?.record ?? (stored?.state !== 'uninstalled' ? stored : null);
    const result: PluginInstallConfirmResult = { plugin_id: id };
    if (upgraded && prior?.package_digest === held.digest) {
      await caller?.beforeEffect();
      assertInstallAuthority(caller);
      assertCleanupFinished(this.ports.packages.record(id));
      complete?.();
      return result;
    }
    if (prior?.package_digest !== held.priorDigest) throw pluginErrors.preview_unknown('当前安装已经变化，请重新预览');
    const currentInstalled = prior?.package_digest ? this.ports.packages.load(id, prior.package_digest).packaged : undefined;
    if ((held.pkg.manifest.methods?.length ?? 0) > 0) {
      // A scene plugin active at preview may have been disabled, uninstalled, or revoked before confirmation.
      const activeScenes = await this.activeSkillScenesFor(runtime_scope, held.project_id, caller?.locale ?? activeLocale() ?? undefined);
      this.assertMethodsAudienceActive(held.pkg.manifest, currentInstalled, activeScenes);
    }
    const catalog = held.pkg.manifest.presentation === undefined ? undefined : await this.presentationCatalog(held.project_id);
    await caller?.beforeEffect();
    const assertCurrent = () => { assertOpen?.(); assertInstallAuthority(caller); };
    assertCurrent();
    const keep = async () => {
      assertCurrent();
      assertCleanupFinished(this.ports.packages.record(id));
      const release = this.ports.packages.save(held.bundle, held.pkg);
      try {
        await this.ports.installInProject(held.project_id, release, assertCurrent, complete);
      } catch (error) {
        // A committed schema switch may retain the candidate even if activation failed.
        const active = this.ports.packages.record(id)?.package_digest;
        if (active !== release.digest && prior?.package_digest !== release.digest) this.ports.packages.discard(id, release.digest);
        throw error;
      }
      const obsolete = prior?.package_digest ?? stored?.package_digest;
      if (obsolete && obsolete !== release.digest) this.ports.packages.discard(id, obsolete);
      // Record the person's confirmed install consent (and optional intersected predecessor grants, S14) ONLY after the installation
      // commits, so a failed, refused (S-80/S-82), or cancelled (C-09) install writes zero grants. Predecessor inheritance runs before
      // `recordInstallConsent` so carried-over denies are never overwritten by new allows (C-09/C-11).
      if (caller) {
        if (inheritPredecessorGrants && held.pkg.manifest.supersedes && this.ports.inheritPredecessorGrants) {
          assertCurrent();
          try { await this.ports.inheritPredecessorGrants(held.pkg.manifest, held.project_id, caller); }
          catch (error) { hostLog.warn("plugins", "predecessor_grants_not_inherited", error, { plugin_id: held.pkg.manifest.plugin_uuid, supersedes: held.pkg.manifest.supersedes }); }
        }
        assertCurrent();
        try { await this.ports.recordInstallConsent(held.pkg.manifest, runtime_scope === 'home' ? null : held.project_id, caller); }
        catch (error) { hostLog.warn("plugins", "install_consent_unrecorded", error, { plugin_id: held.pkg.manifest.plugin_uuid }); }
        if ((held.pkg.manifest.supersedes || held.pkg.manifest.local_access?.files || held.pkg.manifest.local_access?.network) && this.ports.reloadInstalled) {
          assertCurrent();
          try { await this.ports.reloadInstalled(held.project_id, held.pkg.manifest.plugin_uuid); }
          catch (error) { hostLog.warn("plugins", "install_consent_reload_failed", error, { plugin_id: held.pkg.manifest.plugin_uuid }); }
        }
      }
      return result;
    };
    return catalog ? withSurfacePresentationCheck(held.pkg.manifest, catalog, keep) : keep();
  }

  /** Switches a package installation of the project off or on, or takes it off (BL-623); a plugin that did not come from a package is not touched here. */
  async control(input: ProjectPackageControl, who: { project_id: string }, caller?: InstallAuthority): Promise<PackageControlOutcome> {
    return this.ports.control(who.project_id, input.action === 'enable' ? input : { ...input, assertCurrent: () => assertInstallAuthority(caller) });
  }

  async repair(input: InstalledPackageRepair, caller: ActionExecutionContext): Promise<{ plugin_id: string }> {
    if (!this.ports.repair) throw pluginErrors.state_invalid('这个宿主没有插件包恢复入口');
    return this.ports.repair(input, caller);
  }

  /**
   * An installed code package's saved package is read again for each listing, so one that can no longer be read (`plugin.package_invalid`) is
   * shown with that recovery code instead of its permissions.
   */
  private assertPackageReadable(entry: InstalledPluginEntry): void {
    if (!hasStoredPackage(entry.record) || entry.manifest?.kind !== 'app') return;
    this.ports.packages.load(entry.record.plugin_id, entry.record.package_digest);
  }

  private localeReaderFor(entry: InstalledPluginEntry) {
    if (!hasStoredPackage(entry.record)) return registeredInstallationText(entry.record);
    try {
      return this.ports.packages.load(entry.record.plugin_id, entry.record.package_digest).packaged.localePacks ?? null;
    } catch {
      return null;
    }
  }

  private views(entries: InstalledPluginEntry[], locale?: string): PluginInstalledView[] {
    const targetLocale = locale ?? activeLocale();
    return installedPluginViews(entries.map(entry => {
      try {
        this.assertPackageReadable(entry);
        return entry;
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        return { ...entry, manifest: undefined, recoveryCode: typeof code === 'string' ? code : 'plugin.package_invalid' };
      }
    }), this.ports.ledger, entry => manifestWordResolver(this.localeReaderFor(entry), targetLocale));
  }

  /** The personal space's plugins as the settings page shows them (「个人空间里的插件」): the same view as a project's. */
  async homeInstalled(locale?: string): Promise<PluginInstalledView[]> {
    return this.views(await (this.ports.personalSpaceInstalled?.() ?? this.ports.homeInstalled?.() ?? []), locale);
  }

  /** The project's installed plugins as their detail page shows them: permissions, jobs and the person's agreements. */
  async installed(projectId: string, locale?: string): Promise<ProjectPluginInstalledView[]> {
    const entries = await this.ports.installed(projectId);
    return this.views(entries, locale).map((view, index) => {
      const { installation_generation, manifest_digest } = entries[index]!.record;
      return { ...view, installation_generation, manifest_digest };
    });
  }
}
