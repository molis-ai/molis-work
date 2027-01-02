import { pluginMemoryPreview, type PluginMemoryPreview } from "./memory/memory-cards.js";
import { randomUUID } from "node:crypto";
import { ActionError, type ActionExecutionContext, asActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { declaresOnly, type PluginEarlierVersion, pluginErrors, type PluginInstanceRecord, type PluginManifest, type PluginPackageBundle, type PluginTrialSource } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginSceneName } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { ClosedPluginPermission, KeptPlugin, PluginEarlierKept, PluginEarlierRows, PluginInstalledView, PluginInUseBy, PluginInstallPreview, PluginReplaceEffects, PluginUninstallTarget, ProjectPluginInstalledView, RestorablePlugin } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { SkillInstallPreview, SkillSceneChoice } from "@molis-ai/molis-work-contracts/services/skills";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { activeLocale, captureWebSessionAuthority, hostLog, readWorkbenchText, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { assertIdUnowned, assertOwnedNames, declarationsNeedingConsent, inspectPluginHomeSchema, parsePluginPackage, type PluginConsentLedger, pluginPackageDigest, projectStateMachines, requiredCapabilities } from "@molis-ai/molis-work-plugin-runtime";
import { codePackageFiles } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { describeSqliteSchema, listSqliteObjects, openHomeSqliteFile } from "@molis-ai/molis-work-storage";
import { projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import { type AgentPromptInstallPreview, agentPromptInstallPreviews } from "./agent-question-surfaces.js";
import { readBundledPackages } from "./bundled-packages.js";
import { assertConnectorText, connectorWords, hasIntegrationDeclarations, installedAuthPins } from "@molis-ai/molis-work-service-connectors";
import { HOST_CODE_OWNERS } from "./host-code-owners.js";
import { releasePackagesFor } from "./host-plugin-ids.js";
import type { PluginClearEarlierInput, PluginEarlierInput, PluginInstallConfirmInput, PluginInstallPreviewInput, PluginPermissionsInput, PluginRestoreInput, PluginTrialKeepInput, PluginInstallWaitInput } from "./installed-plugin-consent-actions.js";
import { agreedToHere, hasPackage, type InstalledPackageRepair, type InstalledRelease, isPendingUninstall, sameInstalledRelease, unreadableOf } from "./installed-release.js";
import { artifactReadViews, installationChangedError, installedPageRelease, type InstalledPluginEntry, installedPluginViews, isPackageReadFailure, jobViews, permissionViews } from "./installed-stage-identity.js";
import { type ActiveSkillScene, builtinActiveSkillScenes, skillAudienceActive, skillSceneChoicesOf } from "./plugin-scenes.js";
import type { PluginPackageStore } from "./plugin-package-store.js";
import { assertSafeManifestPatterns, type KeptPackage, readKeptPackage } from "./plugin-package.js";
import { PREINSTALLED_LIST, type PreinstalledDeclaration, preinstalledFile, preinstalledPackageOf, preinstalledRelease } from "./preinstalled-packages.js";
import { pluginPermissionSettingsDoor } from "./board-permission.js";
import { skillInstallPreviews } from "./skill-authoring.js";
import { assertSurfacePresentation, type SurfaceInstallCatalog, withSurfacePresentationCheck } from "./surface-installation.js";
import { directoryWordResolver, manifestWordResolver } from "./ui-text-provider.js";
import type { PackageControlOutcome } from "./code-package.js";
import type { PluginInUse } from "./plugin-in-use.js";
import { renewTrial, type TrialConsent, trialPreview, type TrialPreview, type TrialRenewal, type TrialRenewalPorts, type TrialRenewalResult } from "./plugin-trial.js";

function completed(record: PluginInstanceRecord | null): record is PluginInstanceRecord {
  return !!record && record.install_id === record.plugin_id && record.state === "uninstalled" && record.execution === "sandbox"
    && record.package_source === "release" && hasPackage(record) && !isPendingUninstall(record);
}

// Explicit recovery reads even the optional files. A missing or damaged one changes the digest.
// Nothing supplied by the browser or stored in the Home can replace an application file.
function intact(entry: PreinstalledDeclaration): boolean {
  try {
    const files = [...codePackageFiles(entry.manifest).paths].flatMap(path => {
      const bytes = preinstalledFile(entry, path);
      return bytes ? [{ path, content_base64: bytes.toString("base64") }] : [];
    });
    const { payload } = parsePluginPackage({ payload: { manifest: entry.manifest, files } });
    return pluginPackageDigest(payload) === entry.package_digest;
  } catch { return false; }
}

export function restorablePlugins(records: readonly PluginInstanceRecord[], locale?: string): RestorablePlugin[] {
  const removed = new Map(records.filter(completed).map(record => [record.plugin_id, record]));
  return PREINSTALLED_LIST.flatMap(entry => {
    const record = removed.get(entry.plugin_uuid);
    if (!record) return [];
    const { manifest, package_digest } = entry;
    const { name } = projectDirectoryWords(manifest, manifestWordResolver(preinstalledRelease(entry).packaged.localePacks ?? null, locale));
    return [{ plugin_id: record.plugin_id, target: installedPageRelease(record), package_digest, name,
      runtime_scope: manifest.runtime?.scope === "home" ? "home" : "project", data_kept: record.retain_private_data, damaged: !intact(entry) }];
  });
}

/** The old digest may belong to a previous release. The new digest must be the running application's. */
export function restoreRelease(input: PluginRestoreInput, record: PluginInstanceRecord | null) {
  const entry = preinstalledPackageOf(input.plugin_id, input.package_digest);
  if (!entry || !completed(record) || record.plugin_id !== input.plugin_id || !sameInstalledRelease(input.target, record))
    throw new ActionError("actions.provider_changed", "Uninstalled plugin or release changed", { text_key: "workbench.installed.error.changed" });
  if (!intact(entry)) throw pluginErrors.package_invalid("Damaged application package", { key: "workbench.installed.error.reinstall-app" });
  return preinstalledRelease(entry);
}

/** At most this many unconfirmed previews wait in memory at once (FIFO eviction, no wall-clock TTL under Decision 70). */
const MAX_PREVIEWS = 16;

export type ProjectPackageControl = { plugin_id: string } & (
  | { action: "enable"; expected_installation: SurfaceInstallationRef & { scope: "project" }; caller: ActionExecutionContext }
  | { action: "disable" | "uninstall"; keep_data: boolean; target?: PluginUninstallTarget; assertCurrent?: () => void }
);

export interface PluginInstallPorts {
  dependencies?(manifest: PluginManifest, projectId: string, requires: readonly PluginRequirementPreview[], resolve: ReturnType<typeof manifestWordResolver>, locale?: string): Promise<PluginInstallPreview["dependencies"]>;
  skillStates?(scopeRef: string, installId: string): ReadonlyMap<string, import("@molis-ai/molis-work-contracts/services/skills").SkillState>;
  activeSkillScenes?(projectId: string | null, locale?: string): Promise<ReadonlyMap<string, ActiveSkillScene>>;
  ledger: PluginConsentLedger;
  packages: PluginPackageStore;
  /** `over`: it took the place of another version, or the same one ran elsewhere already. Either way other spaces have it, and are not agreed for. */
  recordInstallConsent(manifest: PluginManifest, projectId: string | null, caller: ActionExecutionContext, over?: "another" | "same"): Promise<void>;
  /** What the person turned off among what this Manifest declares, in this project (`closedPluginPermissions`). */
  closedPermissions?(manifest: PluginManifest, projectId: string | null): readonly ClosedPluginPermission[];
  openPermissions?(manifest: PluginManifest, projectId: string | null, caller: ActionExecutionContext, shown: readonly Pick<ClosedPluginPermission, "permission" | "expected">[]): readonly ClosedPluginPermission[];
  /** What this Manifest asks for and nobody has decided about in this project yet. */
  unagreedPermissions?(manifest: PluginManifest, projectId: string): readonly string[];
  agreePermissions?(manifest: PluginManifest, projectId: string, caller: ActionExecutionContext, named: readonly string[]): readonly string[];
  closePermissions?(manifest: PluginManifest, projectId: string | null, caller: ActionExecutionContext, rows: readonly Pick<ClosedPluginPermission, "permission" | "scopes">[]): Promise<void>;
  predecessorInfo?(manifest: PluginManifest, projectId: string): Promise<{ name: string | null; can_inherit_grants: boolean }>;
  inheritPredecessorGrants?(manifest: PluginManifest, projectId: string, caller: ActionExecutionContext): Promise<number>;
  installInProject(projectId: string, release: InstalledRelease, assertCurrent?: () => void, complete?: () => void, beforeInstall?: () => void, trial?: PluginTrialSource | null,
    /** What the record of the installation this puts back said of the version before it. */
    undoes?: PluginEarlierVersion): Promise<void>;
  /** The person's agreement that better versions of what they are trying come by themselves (`plugin-trial.ts`). */
  trials?: TrialConsent;
  /** Where the person has a plugin changed that they made on this computer. */
  madeHere?(pluginId: string): PluginInstalledView["made_here"];
  /** The uninstalled plugins of which something the person kept is still there, but for those that shipped with the application. */
  keptData?(locale: string | undefined): KeptPlugin[];
  /** The name of a plugin whose package cannot be read and comes back without a file the person would have to find; `in_studio`: only the Studio has it still. */
  putsBack?(record: PluginInstanceRecord, locale: string | undefined): Promise<{ readonly name: string; readonly in_studio: boolean } | undefined>;
  /** Told of each package that was installed, and of a plugin that went with its data (`plugin_studio_installs`). */
  settled?(pluginId: string, packageDigest: string | null): void;
  /** What the package changes besides, for the person who is about to let it take the installed one's place (`plugin-replace-effects.ts`). */
  effects?(next: PluginManifest, call: { readonly locale: string | null; readonly goesBack: boolean; readonly again: boolean; readonly signal?: AbortSignal }): Promise<PluginReplaceEffects | undefined>;
  /** Whether the person may be in this space now, and a listener for each time that may have changed. */
  access?: { may(projectId: string): boolean; changed(look: () => void): () => void };
  /** The Assistant's conversation a round belongs to, by its session. */
  workOf?(sessionId: string): string | undefined;
  /** Who is in the middle of something with the plugin now. */
  underWay?(pluginId: string): Promise<PluginInUse | undefined>;
  /** One read of an installed plugin as the person makes it in this space (`plugin-trial.ts`). */
  read?(projectId: string, pluginId: string, capabilityId: string, input: object, signal: AbortSignal): Promise<unknown>;
  /** What the plugin keeps in this space (`plugin-trial.ts`). */
  kept?(projectId: string): TrialRenewalPorts<unknown>["kept"];
  /** What is left of the version before (`plugin-earlier.ts`): told for an installation, let go by its record, and emptied. */
  earlier?: {
    kept(record: PluginInstanceRecord, manifest: PluginManifest): PluginEarlierKept;
    forget(projectId: string, record: PluginInstanceRecord, what: "previous" | "all", assertCurrent: () => void): Promise<void>;
    empty(record: PluginInstanceRecord, manifest: PluginManifest, assertCurrent: () => void): PluginEarlierKept["held"];
    /** What the rows say that did not come along in one space. */
    rows(record: PluginInstanceRecord, manifest: PluginManifest, projectId: string): PluginEarlierRows;
  };
  /** The installation goes on as it is, no longer a trial. */
  endTrial?(projectId: string, record: PluginInstanceRecord, assertCurrent: () => void): Promise<void>;
  /** A trial is over and the plugin stands: where it was held back for it, it is on again. */
  trialOver?(pluginId: string): Promise<void>;
  /** Starts it again in this project, or with `everywhere` in every open one, so it runs with what it now holds. */
  reloadInstalled?(projectId: string, pluginId: string, everywhere?: boolean): Promise<void>;
  runHomeInstallation?<Result>(operation: (assertOpen: () => void) => Promise<Result>): Promise<Result>;
  presentationCatalog?(projectId: string | null): Promise<SurfaceInstallCatalog>;
  assertIntegrationsFree?(manifest: PluginManifest): Promise<void>;
  /** The name of the plugin that already holds an ID this Manifest declares, asked by the same rule that refused it. */
  integrationHolder?(manifest: PluginManifest): string | undefined;
  installed(projectId: string, keptFor?: string): Promise<InstalledPluginEntry[]>;
  offers?(projectId: string, reference: { capability_id: string }, pluginId: string): boolean;
  /** The plugin that offers the capability wherever it is on, so the person is told which one to switch on. */
  offeredWhenOn?(capabilityId: string, pluginId: string, locale?: string): PluginInstallCompanion | undefined;
  /** The other plugins installing this one turns on in the project with it (`dependencies[].enable_with`, required ports), which are not on it yet. */
  turnsOn?(manifest: PluginManifest, projectId: string, locale?: string): Promise<readonly PluginInstallCompanion[]>;
  control(projectId: string, input: ProjectPackageControl): Promise<PackageControlOutcome>;
  repair?(input: InstalledPackageRepair, caller: ActionExecutionContext): Promise<{ plugin_id: string }>;
  homeInstalled?(keptFor?: string): Promise<InstalledPluginEntry[]>;
  personalSpaceInstalled?(): Promise<InstalledPluginEntry[]>;
  bundledDirectory?: string;
  now?(): string;
}

export interface BundledPluginView {
  plugin_id: string;
  package_digest: string;
  name: string;
  summary: string | null;
  runtime_scope: "home" | "project";
  publisher: { publisher_id: string };
}

export interface BundledPluginList {
  plugins: BundledPluginView[];
  refused: Array<{ file: string; code: string; message: string }>;
}

export interface PluginInstallPreviewResult {
  already_installed: boolean;
  already_installed_here: boolean;
  /** It is in place here and does not start: what is asked for has been done, and nobody can use it. */
  stopped?: true;
  replacing: boolean;
  replacing_author?: string;
  takes_over_uninstalled?: { data_kept: boolean; agreements_kept: boolean };
  preview_id: string;
  name: string;
  runtime_scope: "home" | "project";
  preview: PluginInstallPreview;
  publisher: { publisher_id: string };
  skills?: SkillInstallPreview[];
  agent_prompts?: AgentPromptInstallPreview[];
  skill_scenes?: SkillSceneChoice[];
  requires?: PluginRequirementPreview[];
  /** The names of the other plugins that agreeing turns on in this project with it. */
  turns_on?: readonly string[];
  /** Parallel plugin UUIDs for `turns_on`, so UI surfaces deduplicate companions by UUID rather than display name. */
  turns_on_ids?: readonly string[];
  origins?: Array<{ service_id: string; title: string; origins: string[]; added?: string[] }>;
  auth_pins?: Array<{ title: string; method: string; addresses: string[]; added?: string[] }>;
  local_access?: { files: boolean; network: boolean; reason: string };
  /** The categories of the person's memories it brings, and those of others its AI asks to read (Manifest `memory`). */
  memory?: PluginMemoryPreview;
  predecessor?: { plugin_id: string; name: string | null; can_inherit_grants: boolean };
  /** Among what the package asks for, what the person had turned off for this plugin: the sheet marks each, and only then may agreeing turn it on again. */
  closed_permissions?: readonly ClosedPluginPermission[];
  /** What installing it does to a trial: starts one, carries it on, or ends the one that stands (batch 114-2). */
  trial?: TrialPreview;
  /** It is the version that ran here before, kept since then: the person goes back to it (S-plugin-earlier-version). */
  goes_back?: { replaced_at: string; /** Nobody tried on a copy whether it still reads what the installed one left. */ untried?: true };
  /** What it changes besides, where it takes the installed one's place. */
  effects?: PluginReplaceEffects;
  /** Where it takes an installed one's place, or is installed in other spaces already: what of it nobody has agreed to in this space yet, which agreeing now does. */
  asks_here?: readonly string[];
}

export interface PluginInstallCompanion { plugin_id: string; name: string }

export interface PluginRequirementPreview { capability_id: string; optional: boolean; reason: string; satisfied: boolean; provider?: string }

type PreviewOwner = { project_id: string; actor_id: string };
type InstallAuthority = Pick<ActionExecutionContext, "beforeEffect" | "signal" | "assert_authority_current"> & { locale?: string };

interface Held extends PreviewOwner {
  /** The session it was shown in: what it agreed to ends with that, also where the same person signs in again. */
  stillSigned(): void;
  /** Aborted once the person may not be in the space it is for, also where they may again by now (C-09). */
  readonly gone: AbortSignal;
  letGo(): void;
  priorDigest?: string; /** The installation it takes the place of: another one since is not what they saw. */ priorGeneration?: string;
  /** What it takes the place of has nothing but declarations, and is not kept (S-content-package). */
  priorOnlyDeclares?: true;
  /** It is the version kept from before: since when. Once that is cleared, there is nothing to go back to. */
  previousAt?: string;
  digest: string;
  bundle: PluginPackageBundle;
  pkg: KeptPackage;
  view: PluginInstallPreviewResult;
  /** Whose work it is, when it was handed over as a trial. */
  trial?: PluginTrialSource;
}

/**
 * What confirming answers: the installed plugin. `in_use`: nothing was installed, as it was to be only while nobody is in the middle of anything with the
 * plugin and these are; the sheet stands, to be confirmed again.
 */
export interface PluginInstallConfirmResult { plugin_id: string; in_use?: readonly PluginInUseBy[] }

export function assertInstallAuthority(caller?: InstallAuthority): void {
  const signal = caller?.signal;
  if (signal?.aborted) {
    const reason: unknown = signal.reason;
    throw reason instanceof ActionError ? reason : new ActionError("actions.cancelled", "Plugin operation cancelled", { text_key: "common.error.cancelled" });
  }
  requireSynchronous(caller?.assert_authority_current?.());
}

function requireHeldPreview(held: Held | undefined, who: PreviewOwner): Held {
  if (!held || held.project_id !== who.project_id || held.actor_id !== who.actor_id)
    throw pluginErrors.preview_unknown("Install preview unavailable for this caller or already used", { key: "workbench.plugin-install.error.preview-expired" });
  held.stillSigned();
  held.gone.throwIfAborted();
  return held;
}

const scopeOf = (manifest: KeptPackage["manifest"]): "home" | "project" => manifest.runtime?.scope === "home" ? "home" : "project";

function assertCleanupFinished(record: PluginInstanceRecord | null | undefined): void {
  if (record && isPendingUninstall(record))
    throw pluginErrors.uninstall_cleanup_pending("Previous uninstall cleanup is incomplete", { key: "workbench.plugin-install.error.uninstall-pending" });
}

async function readBundledBundle(ports: PluginInstallPorts, reference: { plugin_id: string; package_digest: string }): Promise<unknown> {
  if (!ports.bundledDirectory) throw pluginErrors.definition_missing("Release has no bundled plugins", { key: "workbench.plugin-install.error.none-bundled" });
  const { packages, refused } = await readBundledPackages(ports.bundledDirectory);
  const found = packages.find(item => item.manifest.plugin_uuid === reference.plugin_id);
  if (!found) throw refused.find(item => item.file === `${reference.plugin_id}.json`)?.error ?? pluginErrors.definition_missing("Bundled plugin not found", { key: "workbench.plugin-install.error.bundled-missing" });
  if (pluginPackageDigest(found.bundle.payload) !== reference.package_digest)
    throw pluginErrors.definition_missing("Bundled plugin digest changed", { key: "workbench.plugin-install.error.bundled-changed" });
  return found.bundle;
}

/** The package that ran before the installation the person acted on, read from the Home's store: nobody hands it in. */
function earlierBundle({ packages }: PluginInstallPorts, { plugin_id, target }: NonNullable<PluginInstallPreviewInput["previous"]>): unknown {
  const record = packages.record(plugin_id);
  if (!record?.previous || record.state === "uninstalled" || !sameInstalledRelease(target, record)) throw installationChangedError();
  return packages.bundleOf(plugin_id, record.previous.package_digest);
}

function requirementOffered(ports: PluginInstallPorts, projectId: string, capabilityId: string, pluginId: string): boolean {
  if (!ports.offers) throw pluginErrors.state_invalid("Cannot validate required plugin actions without an offer catalog", { key: "common.error.invalid" });
  return ports.offers(projectId, { capability_id: capabilityId }, pluginId);
}

/** A plugin that cannot start without a capability this project does not have is refused before anything is written. */
function assertRequirementsOffered(ports: PluginInstallPorts, projectId: string, manifest: PluginManifest, plugin: string, locale?: string): void {
  const missing = requiredCapabilities(manifest).find(({ capability_id }) => !requirementOffered(ports, projectId, capability_id, manifest.plugin_uuid));
  if (!missing) return;
  const provider = ports.offeredWhenOn?.(missing.capability_id, manifest.plugin_uuid, locale)?.name;
  throw pluginErrors.capability_missing(`Required capability ${missing.capability_id} is not offered here`, provider
    ? { key: "workbench.plugin-install.error.requirement-off", args: { plugin, provider } }
    : { key: "workbench.plugin-install.error.requirement-missing", args: { plugin, reason: missing.reason } });
}

async function assertIntegrationsFree(ports: PluginInstallPorts, manifest: KeptPackage["manifest"]): Promise<void> {
  if (!hasIntegrationDeclarations(manifest)) return;
  if (!ports.assertIntegrationsFree) throw pluginErrors.home_scope_unavailable("No Home available to register plugin integrations", { key: "common.error.invalid" });
  await ports.assertIntegrationsFree(manifest);
}

async function activeSkillScenesFor(ports: PluginInstallPorts, runtimeScope: "home" | "project", projectId: string, locale?: string): Promise<ReadonlyMap<string, ActiveSkillScene>> {
  return ports.activeSkillScenes ? await ports.activeSkillScenes(runtimeScope === "home" ? null : projectId, locale) : builtinActiveSkillScenes();
}

function assertMethodsAudienceActive(
  manifest: KeptPackage["manifest"], installed: NonNullable<InstalledRelease["packaged"]> | undefined, activeScenes: ReadonlyMap<string, ActiveSkillScene>,
): void {
  for (const method of manifest.methods ?? []) {
    const preserved = installed?.manifest.methods?.some(old => old.skill_id === method.skill_id && old.applies_to === method.applies_to) ?? false;
    if (!preserved && !skillAudienceActive(method.applies_to, activeScenes, manifest.memory_scene)) {
      throw pluginErrors.declaration_invalid(`Skill ${method.skill_id} targets an unavailable scene: ${method.applies_to}`,
        { key: "workbench.plugin-install.error.scene-unavailable", args: { skill: method.name } });
    }
  }
}

async function requirePresentationCatalog(ports: PluginInstallPorts, projectId: string | null): Promise<SurfaceInstallCatalog> {
  const catalog = await ports.presentationCatalog?.(projectId);
  if (!catalog || catalog.projectId !== projectId) throw pluginErrors.declaration_invalid("Presentation action catalog unavailable for this project", { key: "common.error.invalid" });
  return catalog;
}

function previewConnectorDetails(manifest: PluginManifest, installedManifest: PluginManifest | undefined, localePacks: KeptPackage["localePacks"]) {
  const word = connectorWords(pluginTextOwner(manifest), localePacks);
  const readPostsByService = (source: PluginManifest | undefined): Map<string, readonly string[]> => {
    const byService = new Map<string, Set<string>>();
    for (const integration of source?.integrations ?? []) {
      if (integration.kind === "site_reader" || !integration.read_posts?.length) continue;
      let urls = byService.get(integration.service_id);
      if (!urls) byService.set(integration.service_id, urls = new Set());
      for (const post of integration.read_posts) urls.add(`POST ${post.url}`);
    }
    return new Map([...byService].map(([serviceId, urls]) => [serviceId, [...urls]]));
  };
  const serviceDestinations = (
    service: NonNullable<PluginManifest["connection_services"]>[number],
    readPosts: ReadonlyMap<string, readonly string[]>,
  ): readonly string[] => {
    const destinations = new Set([...service.origins ?? [], ...service.account_origins ?? []]);
    if (service.tenant) {
      destinations.add(`https://*.${service.tenant.domain}`);
      if (service.tenant.gateway) destinations.add(service.tenant.gateway.origin);
    }
    const reader = service.account_reader;
    if (reader?.origin) destinations.add(reader.origin);
    if (reader?.read_methods) destinations.add(`account_reader.read_methods = ${reader.read_methods.join(", ")}`);
    for (const post of readPosts.get(service.service_id) ?? []) destinations.add(post);
    return [...destinations];
  };
  const declaredOrigins = (source: PluginManifest | undefined) => {
    const readPosts = readPostsByService(source);
    return (source?.connection_services ?? []).map(service => ({ service, destinations: serviceDestinations(service, readPosts) })).filter(entry => entry.destinations.length > 0);
  };
  const before = installedManifest && new Map(declaredOrigins(installedManifest).map(entry => [entry.service.service_id, new Set(entry.destinations)]));
  const origins = declaredOrigins(manifest).map(({ service, destinations }) => {
    const added = before && destinations.filter(origin => !before.get(service.service_id)?.has(origin));
    return { service_id: service.service_id, title: word(service.title), origins: [...destinations], ...(added?.length ? { added } : {}) };
  });
  const serviceTitles = new Map(manifest.connection_services?.map(service => [service.service_id, word(service.title)]));
  const previousPins = installedManifest && installedAuthPins(installedManifest);
  const auth_pins = installedAuthPins(manifest).map(({ service_id, method, addresses }) => {
    const prior = previousPins?.find(pin => pin.service_id === service_id && pin.method === method);
    const added = previousPins && addresses.filter(address => !prior?.addresses.includes(address));
    const label = method === "cli" ? readWorkbenchText("workbench.connector-methods.cli-run-program")
      : method === "stdio" ? readWorkbenchText("workbench.connector-methods.mcp-run-program")
      : method === "loopback" ? readWorkbenchText("workbench.connector-methods.mcp-desktop") : method;
    return { title: serviceTitles.get(service_id) ?? service_id, method: label, addresses, ...(added?.length ? { added } : {}) };
  });
  return { origins, auth_pins };
}

async function buildInstallPreview(ports: PluginInstallPorts, input: PluginInstallPreviewInput, who: PreviewOwner, caller?: InstallAuthority): Promise<Held> {
  const stillSigned = captureWebSessionAuthority();
  const bundle = parsePluginPackage(input.bundled ? await readBundledBundle(ports, input.bundled) : input.previous ? earlierBundle(ports, input.previous) : structuredClone(input.bundle));
  assertSafeManifestPatterns(bundle.payload.manifest);
  const pkg = readKeptPackage(bundle.payload);
  const { manifest } = pkg, runtime_scope = scopeOf(manifest);
  if (manifest.databases?.partition) {
    inspectPluginHomeSchema(manifest.databases.partition, {
      scratch: () => openHomeSqliteFile(":memory:"), objects: db => listSqliteObjects(db), shape: db => describeSqliteSchema(db),
    });
  }
  if (hasIntegrationDeclarations(manifest)) assertConnectorText(manifest, { reader: pkg.localePacks });
  await assertIntegrationsFree(ports, manifest);
  // The same refusals the Runtime makes at install (S-75.2, S-reserved-host-prefix), here before anything is confirmed (S-84).
  assertIdUnowned(manifest.plugin_uuid, HOST_CODE_OWNERS);
  if (HOST_CODE_OWNERS.preinstalled.has(manifest.plugin_uuid)) {
    throw pluginErrors.id_namespace_conflict(`Plugin UUID ${manifest.plugin_uuid} is preinstalled with the app`, { key: "workbench.plugin-runtime.error.already-included" });
  }
  assertOwnedNames(manifest, HOST_CODE_OWNERS);
  const rows = await ports.installed(who.project_id, manifest.plugin_uuid);
  const here = rows.find(({ record }) => record.plugin_id === manifest.plugin_uuid && record.state !== "uninstalled");
  const stored = ports.packages.record(manifest.plugin_uuid);
  const prior = here?.record ?? (stored?.state !== "uninstalled" ? stored : null);
  const digest = pluginPackageDigest(bundle.payload);
  const shipped = releasePackagesFor(ports.bundledDirectory);
  if (!prior && shipped.has(manifest.plugin_uuid) && !shipped.matches(manifest.plugin_uuid, digest)) {
    throw pluginErrors.id_namespace_conflict("First install requires the bundled plugin contents", { key: "workbench.plugin-install.error.bundled-first" });
  }
  // Going back is no other work: what is on trial stays so.
  const source = input.trial ?? (input.previous ? prior?.trial?.source : undefined), trial = trialPreview(source, prior, { project_id: who.project_id, runtime_scope, digest }, ports.trials);
  if (manifest.presentation !== undefined) assertSurfacePresentation(manifest, await requirePresentationCatalog(ports, who.project_id));
  const installed = prior?.package_digest ? ports.packages.installed(prior).packaged : undefined;
  const skills = skillInstallPreviews(pkg, installed);
  const locale = caller?.locale ?? activeLocale();
  const agent_prompts = agentPromptInstallPreviews(pkg, installed, locale ?? undefined);
  const resolve = manifestWordResolver(pkg.localePacks, locale);
  const name = projectDirectoryWords(manifest, resolve).name;
  let skill_scenes: SkillSceneChoice[] | undefined;
  if ((manifest.methods?.length ?? 0) > 0 || skills.length > 0) {
    const activeScenes = await activeSkillScenesFor(ports, runtime_scope, who.project_id, locale ?? undefined);
    assertMethodsAudienceActive(manifest, installed, activeScenes);
    if (skills.length > 0) {
      skill_scenes = skillSceneChoicesOf(activeScenes);
      if (isPluginSceneName(manifest.memory_scene) && !activeScenes.has(manifest.memory_scene)) {
        skill_scenes = [...skill_scenes, { scene: manifest.memory_scene, name: name.trim() || manifest.memory_scene, scope: runtime_scope }];
      }
    }
  }
  if (here) {
    const states = ports.skillStates?.(who.project_id, here.record.install_id);
    for (const skill of skills) skill.state = states?.get(skill.skill_id) ?? "auto";
  }
  const companions = await ports.turnsOn?.(manifest, who.project_id, locale ?? undefined) ?? [];
  const turnsOnIds = new Set(companions.map(item => item.plugin_id));
  const turns_on = companions.map(item => item.name);
  const turns_on_ids = companions.map(item => item.plugin_id);
  const requires = (manifest.requires ?? []).flatMap(({ capability_id, optional, reason }) => {
    const satisfied = requirementOffered(ports, who.project_id, capability_id, manifest.plugin_uuid);
    const provider = satisfied ? undefined : ports.offeredWhenOn?.(capability_id, manifest.plugin_uuid, locale ?? undefined);
    // What a plugin turned on with it offers is there once it is installed; one the package cannot start without stops the installation first.
    if (optional && provider && turnsOnIds.has(provider.plugin_id)) return [];
    return [{ capability_id, optional: optional === true, reason, satisfied, ...(provider ? { provider: provider.name } : {}) }];
  });
  const { origins, auth_pins } = previewConnectorDetails(manifest, installed?.manifest ?? here?.manifest, pkg.localePacks);
  const local = manifest.local_access, local_access = local && (local.files || local.network)
    ? { files: local.files === true, network: local.network === true, reason: resolveManifestText(pluginTextOwner(manifest), "", local.reason_text, resolve) } : undefined;
  const memory = pluginMemoryPreview(manifest, resolve);
  const dependencies = await ports.dependencies?.(manifest, who.project_id, requires, resolve, locale ?? undefined);
  const machines = manifest.state_machines?.length
    ? projectStateMachines([{ plugin_id: manifest.plugin_uuid, source: "installed", manifest }]).find(entry => entry.owner === "plugin")?.machines
    : undefined;
  let predecessor: PluginInstallPreviewResult["predecessor"];
  if (manifest.supersedes) {
    const info = await ports.predecessorInfo?.(manifest, who.project_id);
    const localMatch = rows.find(({ record }) => record.plugin_id === manifest.supersedes);
    predecessor = {
      plugin_id: manifest.supersedes,
      name: info?.name ?? (localMatch?.manifest ? projectDirectoryWords(localMatch.manifest).name : null),
      can_inherit_grants: info?.can_inherit_grants === true,
    };
  }
  if (caller) await caller.beforeEffect();
  assertInstallAuthority(caller);
  const preview_id = randomUUID();
  const closed_permissions = ports.closedPermissions?.(manifest, who.project_id) ?? [];
  const replacing = prior && prior.package_digest !== digest ? prior : null, earlier = replacing?.previous?.package_digest === digest && replacing.went_back !== "is" ? replacing.previous : undefined;
  const left = !prior && stored?.state === "uninstalled" && stored.package_digest !== digest ? stored : null;
  const leftData = left?.retain_private_data === true;
  const leftAgreements = left ? ports.ledger.consents(manifest.plugin_uuid).some(row => row.revoked_at === null) : false;
  const previous = replacing ?? (leftData || leftAgreements ? left : null);
  const asks_here = prior && (replacing || !here) ? ports.unagreedPermissions?.(manifest, who.project_id) : undefined;
  const told = replacing ? await ports.effects?.(manifest, { locale: locale ?? null, goesBack: earlier !== undefined, again: replacing.went_back === "is", ...(caller?.signal ? { signal: caller.signal } : {}) }) : undefined;
  const { files: _files, network: _network, ...more } = told?.more ?? {} as PluginReplaceEffects["more"];
  const effects = told && { ...told, ...(asks_here ? { more: { ...more, ...(asks_here.includes(capability.localFiles) ? { files: true as const } : {}), ...(asks_here.includes(capability.localNetwork) ? { network: true as const } : {}) } } : {}), ...(installed && !declaresOnly(installed.manifest) ? { kept: true as const } : {}) };
  const view: PluginInstallPreviewResult = {
    preview_id, name, runtime_scope, replacing: replacing !== null, ...(asks_here ? { asks_here } : {}),
    ...(previous && previous.publisher_id && manifest.publisher?.publisher_id && previous.publisher_id !== manifest.publisher.publisher_id ? { replacing_author: previous.publisher_id } : {}),
    ...(!replacing && previous ? { takes_over_uninstalled: { data_kept: leftData, agreements_kept: leftAgreements } } : {}),
    already_installed: prior?.package_digest === digest, already_installed_here: here?.record.package_digest === digest, ...(here?.record.package_digest === digest && (here.record.state === "crashed" || here.record.state === "quarantined") ? { stopped: true as const } : {}),
    ...(skills.length ? { skills } : {}), ...(agent_prompts.length ? { agent_prompts } : {}), ...(skill_scenes ? { skill_scenes } : {}),
    ...(requires.length ? { requires } : {}), ...(turns_on.length ? { turns_on, turns_on_ids } : {}), ...(origins.length ? { origins } : {}), ...(auth_pins.length ? { auth_pins } : {}),
    ...(local_access ? { local_access } : {}), ...(memory ? { memory } : {}), ...(predecessor ? { predecessor } : {}), ...(closed_permissions.length ? { closed_permissions } : {}), ...(trial ? { trial } : {}), ...(earlier ? { goes_back: { replaced_at: earlier.replaced_at, ...(ports.madeHere?.(manifest.plugin_uuid) ? {} : { untried: true as const }) } } : {}), ...(effects ? { effects } : {}),
    publisher: { publisher_id: manifest.publisher?.publisher_id ?? "" },
    preview: { plugin_id: manifest.plugin_uuid, permissions: permissionViews(manifest, resolve), artifact_reads: artifactReadViews(manifest), declarations: declarationsNeedingConsent(manifest), jobs: jobViews(manifest),
      ...(dependencies?.length ? { dependencies } : {}), ...(machines?.length ? { state_machines: machines } : {}) },
  };
  return { gone: new AbortController().signal, letGo() {}, stillSigned, bundle, pkg, view, digest, priorDigest: prior?.package_digest, ...(prior ? { priorGeneration: prior.installation_generation } : {}), ...(replacing?.previous?.package_digest === digest ? { previousAt: replacing.previous.replaced_at } : {}), ...(replacing && installed && declaresOnly(installed.manifest) ? { priorOnlyDeclares: true as const } : {}), project_id: who.project_id, actor_id: who.actor_id, ...(source ? { trial: source } : {}) };
}

async function rollbackAfterGrantInheritance(
  ports: PluginInstallPorts, held: Held, release: InstalledRelease, prior: PluginInstanceRecord | null, stored: PluginInstanceRecord | null, error: unknown,
): Promise<never> {
  const id = held.pkg.manifest.plugin_uuid;
  let rollbackFailure: unknown;
  const active = ports.packages.record(id);
  if (active && active.state !== "uninstalled" && active.package_digest === release.digest) {
    try {
      if (prior?.package_digest) await ports.installInProject(held.project_id, ports.packages.installed(prior), undefined, undefined, undefined, undefined, prior);
      else await ports.control(held.project_id, { action: "uninstall", plugin_id: id, keep_data: stored?.state === "uninstalled" ? stored.retain_private_data : false });
    } catch (failure) { rollbackFailure = failure; }
  }
  // The package of an installation that was taken off again is not kept for a retry here, as one that did not start is.
  if (ports.packages.record(id)?.state === "uninstalled" && stored?.package_digest !== release.digest) ports.packages.discard(id, release.digest);
  if (rollbackFailure) {
    throw asActionError(Object.assign(
      new AggregateError([error, rollbackFailure], "Plugin install rollback after grant inheritance failed", { cause: error }),
      { code: "actions.execution_failed", text_key: "workbench.installed.error.rollback-incomplete", recovery: "check_result" as const },
    ));
  }
  throw error;
}

/**
 * Whether a running plugin has to start again to use what was just turned on. A platform service is asked for on every use, so what runs goes
 * on; the computer's own files and network, and a background job that keeps only while all it declares is held, are settled at the start.
 */
const fixedAtStart = (manifest: PluginManifest, opened: readonly Pick<ClosedPluginPermission, "permission">[]) => opened.some(({ permission }) =>
  permission.startsWith("local:") || manifest.background?.jobs.some(job => job.permissions.includes(permission)));

async function finalizeConfirmedInstall(
  ports: PluginInstallPorts, held: Held, release: InstalledRelease, prior: PluginInstanceRecord | null, stored: PluginInstanceRecord | null,
  runtimeScope: "home" | "project", caller: ActionExecutionContext | undefined, assertCurrent: () => void, inheritPredecessorGrants: boolean, reopen: boolean,
): Promise<void> {
  const id = held.pkg.manifest.plugin_uuid;
  // Record the person's confirmed install consent (and optional intersected predecessor grants, S14) ONLY after the installation
  // commits, so a failed, refused (S-80/S-82), or cancelled (C-09) install writes zero grants.
  if (caller) {
    try {
      if (inheritPredecessorGrants && held.pkg.manifest.supersedes && ports.inheritPredecessorGrants) {
        assertCurrent();
        await ports.inheritPredecessorGrants(held.pkg.manifest, held.project_id, caller);
      }
      assertCurrent();
    } catch (error) {
      await rollbackAfterGrantInheritance(ports, held, release, prior, stored, error);
    }
    // Agreeing on a sheet that marked what the person had turned off turns exactly that on again; anything turned off since stays off (C-09).
    let reopened: readonly ClosedPluginPermission[] = [];
    // A version that takes the installed one's place leaves them off, and its sheet says so.
    if (reopen && !prior && held.view.closed_permissions?.length) {
      try { reopened = ports.openPermissions?.(held.pkg.manifest, held.project_id, caller, held.view.closed_permissions) ?? []; }
      catch (error) { hostLog.warn("plugins", "install_reopen_unrecorded", error, { plugin_id: id }); }
    }
    try { await ports.recordInstallConsent(held.pkg.manifest, runtimeScope === "home" ? null : held.project_id, caller, prior ? prior.package_digest === release.digest ? "same" : "another" : undefined); }
    catch (error) { hostLog.warn("plugins", "install_consent_unrecorded", error, { plugin_id: id }); }
    // Only the sheet that started the trial said that later versions come by themselves; one that carries it on leaves the person's choice as it is.
    if (held.trial && held.view.trial?.state === "starts") {
      try { ports.trials?.record(held.pkg.manifest, held.view.name, held.trial, caller); }
      catch (error) { hostLog.warn("plugins", "trial_consent_unrecorded", error, { plugin_id: id }); }
    }
    if ((fixedAtStart(held.pkg.manifest, reopened) || held.pkg.manifest.supersedes || held.pkg.manifest.local_access?.files || held.pkg.manifest.local_access?.network) && ports.reloadInstalled) {
      assertCurrent();
      try { await ports.reloadInstalled(held.project_id, id, reopened.some(row => row.scopes.includes("home"))); }
      catch (error) { hostLog.warn("plugins", "install_consent_reload_failed", error, { plugin_id: id }); }
    }
  }
  if (held.view.trial?.state === "ends") { await endTrialConsent(ports, id); await ports.trialOver?.(id); }
}

/** What is left of it only lets a trial be renewed, and there is none any more: a write that fails is worth a log line, not the person's act. */
const endTrialConsent = async (ports: PluginInstallPorts, pluginId: string): Promise<void> => {
  await ports.trials?.end(pluginId).catch((error: unknown) => hostLog.warn("plugins", "trial_consent_unended", error, { plugin_id: pluginId }));
};

function sweep(packages: PluginPackageStore, pluginId: string, over?: readonly (string | undefined)[]): void {
  try { packages.sweep(pluginId, over); }
  catch (error) { hostLog.warn("plugins", "packages_unswept", error, { plugin_id: pluginId }); }
}

async function confirmHeld(
  ports: PluginInstallPorts, held: Held, caller?: ActionExecutionContext, assertOpen?: () => void, complete?: () => void, inheritPredecessorGrants = false, reopen = false,
): Promise<PluginInstallConfirmResult> {
  const { runtime_scope } = held.view;
  if (scopeOf(held.pkg.manifest) !== runtime_scope) throw pluginErrors.preview_unknown("Plugin scope changed after preview", { key: "workbench.plugin-install.error.preview-changed" });
  await assertIntegrationsFree(ports, held.pkg.manifest);
  const id = held.pkg.manifest.plugin_uuid;
  const entries = await ports.installed(held.project_id);
  const present = entries.find(item => item.record.plugin_id === id);
  const stored = ports.packages.record(id);
  assertCleanupFinished(stored);
  assertCleanupFinished(present?.record);
  const upgraded = present?.record.state === "uninstalled" ? undefined : present;
  const prior = upgraded?.record ?? (stored?.state !== "uninstalled" ? stored : null);
  const result: PluginInstallConfirmResult = { plugin_id: id };
  if (upgraded && prior?.package_digest === held.digest) {
    await caller?.beforeEffect();
    assertInstallAuthority(caller);
    assertCleanupFinished(ports.packages.record(id));
    complete?.();
    return result;
  }
  if (prior?.package_digest !== held.priorDigest || prior && prior.installation_generation !== held.priorGeneration) throw pluginErrors.preview_unknown("Installed package changed after preview", { key: "workbench.plugin-install.error.preview-changed" });
  // What it goes back to was cleared meanwhile, with the entries it would show.
  if (held.previousAt !== undefined && prior?.previous?.replaced_at !== held.previousAt) throw pluginErrors.preview_unknown("The version before is not kept any more", { key: "workbench.plugin-install.error.preview-changed" });
  // Kept, uninstalled or put on trial meanwhile: what the sheet said about the trial is no longer so.
  if (trialPreview(held.trial, prior, { project_id: held.project_id, runtime_scope, digest: held.digest }, ports.trials)?.state !== held.view.trial?.state) {
    throw pluginErrors.preview_unknown("The trial changed after preview", { key: "workbench.plugin-install.error.preview-changed" });
  }
  const currentInstalled = prior?.package_digest ? ports.packages.installed(prior).packaged : undefined;
  if ((held.pkg.manifest.methods?.length ?? 0) > 0) {
    const activeScenes = await activeSkillScenesFor(ports, runtime_scope, held.project_id, caller?.locale ?? activeLocale() ?? undefined);
    assertMethodsAudienceActive(held.pkg.manifest, currentInstalled, activeScenes);
  }
  assertRequirementsOffered(ports, held.project_id, held.pkg.manifest, held.view.name, caller?.locale ?? activeLocale() ?? undefined);
  const catalog = held.pkg.manifest.presentation === undefined ? undefined : await requirePresentationCatalog(ports, held.project_id);
  await caller?.beforeEffect();
  const assertCurrent = () => { assertOpen?.(); assertInstallAuthority(caller); };
  assertCurrent();
  const keep = async () => {
    assertCurrent();
    assertCleanupFinished(ports.packages.record(id));
    const release = ports.packages.save(held.bundle, held.pkg);
    const { state } = held.view.trial ?? {};
    await ports.installInProject(held.project_id, release, assertCurrent, complete, undefined, state === "starts" ? held.trial : state === "ends" ? null : undefined);
    await finalizeConfirmedInstall(ports, held, release, prior, stored, runtime_scope, caller, assertCurrent, inheritPredecessorGrants, reopen);
    return result;
  };
  return catalog ? withSurfacePresentationCheck(held.pkg.manifest, catalog, keep) : keep();
}

function installedPluginViewsFor(ports: PluginInstallPorts, entries: InstalledPluginEntry[], locale?: string): PluginInstalledView[] {
  const targetLocale = locale ?? activeLocale();
  return installedPluginViews(entries.map(entry => {
    const { record, manifest } = entry;
    if (!hasPackage(record)) return entry;
    try {
      const { localePacks, iconDataUris } = ports.packages.installed(record).packaged;
      return { ...entry, localePacks, iconDataUris };
    } catch (error) {
      if (!manifest || declaresOnly(manifest)) return entry;
      const code = (error as { code?: unknown } | null)?.code;
      return { ...entry, manifest: undefined, recoveryCode: typeof code === "string" ? code : "plugin.package_invalid" };
    }
  }), ports.ledger, entry => manifestWordResolver(entry.localePacks ?? null, targetLocale),
    manifest => ports.integrationHolder?.(manifest));
}

export class PluginInstallService {
  private readonly held = new Map<string, Held>();
  constructor(private readonly ports: PluginInstallPorts) {}

  /** The packages this release ships, read and verified now; listing them installs nothing and registers nothing. */
  async bundled(): Promise<BundledPluginList> {
    const { packages, refused } = this.ports.bundledDirectory ? await readBundledPackages(this.ports.bundledDirectory) : { packages: [], refused: [] };
    const locale = activeLocale();
    return {
      plugins: packages.map(({ manifest, localePacks, bundle }) => {
        const { name, summary } = projectDirectoryWords(manifest, localePacks && locale ? directoryWordResolver(localePacks, locale) : undefined);
        return {
          plugin_id: manifest.plugin_uuid, package_digest: pluginPackageDigest(bundle.payload), name, summary: summary ?? null,
          runtime_scope: scopeOf(manifest), publisher: { publisher_id: manifest.publisher?.publisher_id ?? "" },
        };
      }),
      refused: refused.map(({ file, error }) => ({
        file, code: error.code,
        message: resolveActionErrorText(error, locale) ?? readWorkbenchText("workbench.plugin-install.error.bundled-unreadable", locale),
      })),
    };
  }

  /** Checks a package and says what installing it means. Writes nothing durable: the preview is held in memory for the confirmation. */
  async preview(input: PluginInstallPreviewInput, who: PreviewOwner, caller?: InstallAuthority): Promise<PluginInstallPreviewResult> {
    const built = await buildInstallPreview(this.ports, input, who, caller), { access } = this.ports, control = new AbortController();
    // The space goes, and with it what was agreed to for it: a press that waits does not outlive that, whoever gives it back meanwhile.
    const letGo = access?.changed(() => { if (!access.may(who.project_id)) control.abort(pluginErrors.preview_unknown("The space was not the person's for a while", { key: "workbench.plugin-install.error.preview-expired" })); }) ?? (() => {});
    const held: Held = { ...built, gone: control.signal, letGo };
    if (this.held.size >= MAX_PREVIEWS) this.drop(this.held.keys().next().value!);
    this.held.set(held.view.preview_id, held);
    return structuredClone(held.view);
  }

  /** It is in by then: what cannot be written down about it takes nothing of that back. */
  private settled(pluginId: string, digest: string | null): void {
    try { this.ports.settled?.(pluginId, digest); } catch (error) { hostLog.warn("plugins", "install_unrecorded", error, { plugin_id: pluginId }); }
  }

  /** With the way to each conversation of this space, where what is waited for may be waiting for the person. */
  private told(by: readonly PluginInUseBy[], projectId: string): readonly PluginInUseBy[] {
    return by.map(one => {
      const work_id = one.by === "assistant" && one.session_id !== undefined && (one.project_id ?? PERSONAL_SPACE_PROJECT_ID) === projectId ? this.ports.workOf?.(one.session_id) : undefined;
      return work_id === undefined ? one : { ...one, work_id };
    });
  }

  private drop(previewId: string): void { this.held.get(previewId)?.letGo(); this.held.delete(previewId); }

  /** Read what the person would have seen at preview, with the same owner checks as confirmation. */
  readPreview(previewId: string, who: PreviewOwner): PluginInstallPreviewResult {
    return structuredClone(requireHeldPreview(this.held.get(previewId), who).view);
  }

  /**
   * Installs what a preview showed. `complete` is a trusted owner commit supplied by Host composition. Whatever runs in the version it takes the place of
   * ends with that, unless it was to be only while nothing does (`unless_in_use`). Who would rather wait does so outside this, with `onceFree`: it holds the
   * installation and its project's line of work, and what is waited for may need either.
   */
  async confirm(input: PluginInstallConfirmInput, who: PreviewOwner, caller?: ActionExecutionContext, complete?: () => void): Promise<PluginInstallConfirmResult> {
    const shown = () => requireHeldPreview(this.held.get(input.preview_id), who), held = shown(), plugin_id = held.pkg.manifest.plugin_uuid;
    if (input.consent !== true && !held.view.already_installed_here) {
      throw pluginErrors.consent_required("Plugin permissions were not confirmed", { key: "workbench.plugin-install.error.confirm-permissions" });
    }
    return this.ports.packages.withInstallation(plugin_id, async () => {
      // Used by another press while this one stood in line.
      shown();
      const use = input.unless_in_use === true ? await this.ports.underWay?.(plugin_id) : undefined;
      if (use) return { plugin_id, in_use: this.told(use.by, who.project_id) };
      this.drop(input.preview_id);
      // Of its packages only those its installation names are left afterwards: what it runs, and what the person may go back to.
      try {
        const done = await confirmHeld(this.ports, held, caller, undefined, complete, input.inherit_predecessor_grants === true, input.reopen_permissions === true);
        sweep(this.ports.packages, plugin_id, held.priorOnlyDeclares ? [held.priorDigest] : []);
        this.settled(plugin_id, held.digest);
        return done;
      } catch (error) { sweep(this.ports.packages, plugin_id, [held.digest]); throw error; }
    });
  }

  /**
   * For whoever agreed to a version and would rather wait than end what somebody is in the middle of: answers as soon as one of them is done, with who is
   * left. It holds neither the installation nor the project's line of work, and the preview stands.
   */
  async waitFree({ preview_id }: PluginInstallWaitInput, who: PreviewOwner, caller: ActionExecutionContext): Promise<{ in_use: readonly PluginInUseBy[] }> {
    const held = () => requireHeldPreview(this.held.get(preview_id), who), { pkg: { manifest: { plugin_uuid: plugin_id } }, gone } = held(), use = await this.ports.underWay?.(plugin_id);
    if (!use) return { in_use: [] };
    const signal = caller.signal ? AbortSignal.any([caller.signal, gone]) : gone;
    let leave = (): void => undefined;
    const over = new Promise<never>((_resolve, reject) => { leave = () => { reject(signal.reason); }; });
    signal.addEventListener("abort", leave, { once: true });
    try { signal.throwIfAborted(); await Promise.race([use.ended, over]); } finally { signal.removeEventListener("abort", leave); }
    assertInstallAuthority(caller);
    // What is waited for may have taken long: the press stands only for what it was made for.
    held();
    return { in_use: this.told((await this.ports.underWay?.(plugin_id))?.by ?? [], who.project_id) };
  }

  keptData(locale?: string): KeptPlugin[] { return this.ports.keptData?.(locale ?? activeLocale() ?? undefined) ?? []; }

  restorable(locale?: string) {
    return restorablePlugins(this.ports.packages.records(), locale ?? activeLocale() ?? undefined);
  }

  /** Rejoin this partition through the ordinary installation and compensation path (C-09/C-11). */
  async restore(input: PluginRestoreInput, projectId: string, caller: ActionExecutionContext): Promise<PluginInstallConfirmResult> {
    const { plugin_id } = input;
    const assertCurrent = () => { pluginPermissionSettingsDoor.entryOf(caller); assertInstallAuthority(caller); };
    return this.ports.packages.withInstallation(plugin_id, async () => {
      assertCurrent();
      const selected = () => restoreRelease(input, this.ports.packages.record(plugin_id));
      const release = selected(), { manifest } = release.packaged;
      const catalog = manifest.presentation === undefined ? undefined : await requirePresentationCatalog(this.ports, projectId);
      await caller.beforeEffect();
      assertCurrent();
      const install = async () => {
        await this.ports.installInProject(projectId, release, assertCurrent, undefined, () => { assertCurrent(); selected(); });
        return { plugin_id };
      };
      return catalog ? withSurfacePresentationCheck(manifest, catalog, install) : install();
    });
  }

  /**
   * The person turns on again what they had turned off for an installed plugin, or takes that press back (C-09, C-11); or agrees to what the version that
   * took another one's place asks for here and they have not been asked about yet. Only what the row they acted on showed, for the installation it showed.
   */
  async permissions(input: PluginPermissionsInput, projectId: string, caller: ActionExecutionContext): Promise<{ permissions: readonly ClosedPluginPermission[]; agreed?: readonly string[] }> {
    const { plugin_id, target } = input;
    return this.ports.packages.withInstallation(plugin_id, async () => {
      const selected = async () => {
        const entry = (await this.ports.installed(projectId)).find(({ record }) => record.plugin_id === plugin_id && record.state !== "uninstalled");
        if (!entry?.manifest || !sameInstalledRelease(target, entry.record)) throw installationChangedError();
        return { manifest: entry.manifest, failed: entry.record.state === "crashed" || entry.recoveryCode !== undefined };
      };
      await selected();
      await caller.beforeEffect();
      const { manifest, failed } = await selected();
      pluginPermissionSettingsDoor.entryOf(caller);
      assertInstallAuthority(caller);
      if ("close" in input && input.close) {
        await this.ports.closePermissions?.(manifest, projectId, caller, input.close);
        return { permissions: [] };
      }
      const startAgain = async (held: readonly Pick<ClosedPluginPermission, "permission">[], everywhere: boolean) => {
        if (!held.length || !failed && !fixedAtStart(manifest, held)) return;
        try { await this.ports.reloadInstalled?.(projectId, plugin_id, everywhere); }
        catch (error) { hostLog.warn("plugins", "permission_reload_failed", error, { plugin_id }); }
      };
      if ("agree" in input && input.agree) {
        const agreed = this.ports.agreePermissions?.(manifest, projectId, caller, input.agree) ?? [];
        await startAgain(agreed.map(permission => ({ permission })), false);
        return { permissions: [], agreed };
      }
      const permissions = this.ports.openPermissions?.(manifest, projectId, caller, input.open ?? []) ?? [];
      await startAgain(permissions, permissions.some(row => row.scopes.includes("home")));
      return { permissions };
    });
  }

  #earlierOf({ plugin_id, target }: PluginEarlierInput) {
    const { earlier, packages } = this.ports, record = packages.record(plugin_id), manifest = record && packages.installedManifest(record);
    if (!earlier) throw pluginErrors.state_invalid("The version before is not looked after here", { key: "common.error.invalid" });
    if (!record || !manifest || record.state === "uninstalled" || !sameInstalledRelease(target, record)) throw installationChangedError();
    return { earlier, record, manifest };
  }

  /** What is kept of the version before the installed one, and whether all of its data came along in each space. Counted now. */
  earlier(input: PluginEarlierInput): PluginEarlierKept {
    const { earlier, record, manifest } = this.#earlierOf(input);
    return earlier.kept(record, manifest);
  }

  /** What the rows say that did not come along in this space. */
  earlierRows(input: PluginEarlierInput, projectId: string): PluginEarlierRows {
    const { earlier, record, manifest } = this.#earlierOf(input);
    return earlier.rows(record, manifest, projectId);
  }

  /**
   * Clears it for good (S-plugin-earlier-version), where nothing keeps it. Once it has begun nobody goes back; what a space did not let go of then is told,
   * and the same press goes on with it.
   */
  async clearEarlier(input: PluginClearEarlierInput, projectId: string, caller: ActionExecutionContext): Promise<PluginEarlierKept> {
    return this.ports.packages.withInstallation(input.plugin_id, async () => {
      this.#earlierOf(input);
      await caller.beforeEffect();
      const assertCurrent = () => { pluginPermissionSettingsDoor.entryOf(caller); assertInstallAuthority(caller); };
      assertCurrent();
      const { earlier, record, manifest } = this.#earlierOf(input), now = earlier.kept(record, manifest);
      if ((record.previous?.replaced_at ?? null) !== input.replaced_at) throw installationChangedError();
      if (!now.clears) return now;
      await earlier.forget(projectId, record, "previous", assertCurrent);
      sweep(this.ports.packages, input.plugin_id);
      const left = earlier.empty(record, manifest, assertCurrent);
      // That they went back once is told by what is left until nothing is.
      if (!left.length) await earlier.forget(projectId, record, "all", assertCurrent);
      const after = this.#earlierOf(input);
      const then = after.earlier.kept(after.record, after.manifest);
      return left.length ? { ...then, clears: false, held: left } : then;
    });
  }

  /** Switches a package installation of the project off or on, or takes it off (BL-623). */
  async control(input: ProjectPackageControl, who: { project_id: string }, caller?: InstallAuthority): Promise<PackageControlOutcome> {
    const lockOptions = input.action === "uninstall" ? undefined : { partitionId: who.project_id };
    return this.ports.packages.withInstallation(
      input.plugin_id,
      async () => {
        const outcome = await this.ports.control(who.project_id, input.action === "enable" ? input : { ...input, assertCurrent: () => assertInstallAuthority(caller) });
        if (input.action === "uninstall") {
          await endTrialConsent(this.ports, input.plugin_id);
          sweep(this.ports.packages, input.plugin_id);
          if (!input.keep_data) this.settled(input.plugin_id, null);
        }
        return outcome;
      },
      lockOptions,
    );
  }

  /** The person keeps what they were trying: from here on every replacement is theirs to press. Nothing else of it changes, and nothing is asked again. */
  async keepTrial({ plugin_id, target }: PluginTrialKeepInput, projectId: string, caller: ActionExecutionContext): Promise<{ plugin_id: string }> {
    return this.ports.packages.withInstallation(plugin_id, async () => {
      const selected = () => {
        const record = this.ports.packages.record(plugin_id);
        if (!record || record.state === "uninstalled" || !sameInstalledRelease(target, record))
          throw installationChangedError();
        return record;
      };
      selected();
      await caller.beforeEffect();
      assertInstallAuthority(caller);
      const record = selected();
      if (record.trial) await this.ports.endTrial?.(projectId, record, () => assertInstallAuthority(caller));
      await endTrialConsent(this.ports, plugin_id);
      if (record.trial) await this.ports.trialOver?.(plugin_id);
      return { plugin_id };
    });
  }

  /**
   * Puts a better version of what the person is trying in its place with nobody pressing (S-plugin-trial). No action reaches it: the Host part of the
   * plugin that made the version calls it, and it goes through what a confirmed sheet goes through, up to what only a person can agree to.
   */
  async renewTrial(input: TrialRenewal): Promise<TrialRenewalResult> {
    const { ports } = this, who = { project_id: PERSONAL_SPACE_PROJECT_ID, actor_id: LOCAL_PERSON_ACTOR_ID };
    if (!ports.trials) throw pluginErrors.trial_renewal_denied("Trials need the permission service", { key: "workbench.plugin-trial.error.not-agreed" });
    // A package that did not stay is let go once the one before is back, whatever became of it.
    return await renewTrial<Held>({
      consent: ports.trials, packages: ports.packages,
      installedHere: async pluginId => (await ports.installed(who.project_id)).find(({ record }) => record.plugin_id === pluginId && record.state !== "uninstalled")?.record,
      preview: (bundle, trial) => buildInstallPreview(ports, { bundle: bundle as Record<string, unknown>, trial }, who),
      install: async (held, assertOpen, settled) => {
        const done = await confirmHeld({ ...ports, installInProject: async (...given) => { await ports.installInProject(...given); await settled(); } }, held, undefined, assertOpen);
        this.settled(input.plugin_id, held.digest);
        return done;
      },
      kept: ports.kept?.(who.project_id) ?? { ids: () => new Set(), stamp: () => "", left: () => undefined },
      read: async (pluginId, capabilityId, read, signal) => {
        if (!ports.read) throw pluginErrors.state_invalid("Plugin reads are not configured", { key: "common.error.invalid" });
        return ports.read(who.project_id, pluginId, capabilityId, read, signal);
      },
      installRelease: (release, was) => ports.installInProject(who.project_id, release, undefined, undefined, undefined, undefined, was),
      underWay: async pluginId => ports.underWay?.(pluginId),
    }, input).finally(() => ports.packages.withInstallation(input.plugin_id, async () => sweep(ports.packages, input.plugin_id)));
  }

  async repair(input: InstalledPackageRepair, caller: ActionExecutionContext): Promise<{ plugin_id: string }> {
    const repairPort = this.ports.repair;
    if (!repairPort) throw pluginErrors.state_invalid("Plugin package repair is not configured", { key: "common.error.invalid" });
    return this.ports.packages.withInstallation(input.plugin_id, () => repairPort(input, caller));
  }

  /** The personal space's plugins as the settings page shows them (「个人空间里的插件」): the same view as a project's. */
  async homeInstalled(locale?: string): Promise<PluginInstalledView[]> {
    const entries = await (this.ports.personalSpaceInstalled?.() ?? this.ports.homeInstalled?.() ?? []);
    const back = await this.backOf(entries, locale);
    return installedPluginViewsFor(this.ports, entries, locale).map((view, index) => ({ ...view, ...this.closedOf(entries[index]!, PERSONAL_SPACE_PROJECT_ID), ...back[index] }));
  }

  /** The project's installed plugins as their detail page shows them: permissions, jobs and the person's agreements. */
  async installed(projectId: string, locale?: string): Promise<ProjectPluginInstalledView[]> {
    const entries = await this.ports.installed(projectId), back = await this.backOf(entries, locale);
    return installedPluginViewsFor(this.ports, entries, locale).map((view, index) => {
      const { installation_generation, manifest_digest } = entries[index]!.record;
      return { ...view, ...this.closedOf(entries[index]!, projectId), ...back[index], installation_generation, manifest_digest };
    });
  }

  private backOf(entries: readonly InstalledPluginEntry[], locale: string | undefined): Promise<Pick<PluginInstalledView, "puts_back" | "unreadable">[]> {
    return Promise.all(entries.map(async ({ record, recoveryCode }) => {
      if (!isPackageReadFailure(recoveryCode) || record.state === "uninstalled") return {};
      const back = await this.ports.putsBack?.(record, locale ?? activeLocale() ?? undefined);
      return { unreadable: unreadableOf(record, back?.in_studio === true), ...(back ? { puts_back: { name: back.name } } : {}) };
    }));
  }

  private closedOf({ record, manifest }: InstalledPluginEntry, projectId: string): Pick<PluginInstalledView, "closed_permissions" | "unagreed_permissions" | "previous" | "made_here" | "made_elsewhere"> {
    if (!manifest || record.state === "uninstalled") return {};
    const closed_permissions = this.ports.closedPermissions?.(manifest, projectId) ?? [];
    // Switching a plugin on agrees to what it asks for (S-84), so one that is off says it before that.
    const unagreed_permissions = !agreedToHere(record) ? [] : this.ports.unagreedPermissions?.(manifest, projectId) ?? [];
    const { previous } = record;
    const made_here = this.ports.madeHere?.(record.plugin_id);
    // A package somebody else made says by whom; one that shipped with Molis Work does too.
    const made_elsewhere = !made_here && this.ports.madeHere !== undefined && hasPackage(record) && !manifest.publisher?.publisher_id && !declaresOnly(manifest);
    return { ...(made_here ? { made_here } : {}), ...(made_elsewhere ? { made_elsewhere } : {}), ...(closed_permissions.length ? { closed_permissions } : {}), ...(unagreed_permissions.length ? { unagreed_permissions } : {}), ...(previous ? { previous: { replaced_at: previous.replaced_at } } : {}) };
  }
}
