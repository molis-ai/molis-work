import { isDeepStrictEqual } from "node:util";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { skillErrors } from "@molis-ai/molis-work-contracts/services/skills";
import { installedHomePlugins, installedPluginsInProject, observedHomePlugins, type ProjectPluginHost } from "./project-plugin-ports.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { installedPluginEntries } from "./plugin-installation-directory.js";
import type { InstalledPluginEntry } from "./plugin-installed-view.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { KitSource } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { pluginManifestDigest, type PluginHostLifecycle } from "@molis-ai/molis-work-plugin-runtime";
import { pluginTextReader, pluginNameWords, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { runningProjectPluginPlatforms } from "./project-plugins.js";
import { directoryWordResolver, registeredInstallationManifest, registeredInstallationText } from "./ui-text-provider.js";
import { isInstalledPackage, isPersonalSkillPack } from "./installed-plugin-common.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { builtinPluginByManifestId } from "./plugin-registry.js";
import { cachedProjectReachablePlugins, pluginReachable } from "./project-action-availability.js";
import { readPartitionMembership } from "./project-plugin-enablement.js";
import { existingPartitionPluginHost } from "./partition-plugin-host.js";

/** One installation a call's scope reaches: the Home's, or the calling project's, with a check that it is still the one read. */
export interface ScopeInstallation extends InstalledPluginEntry {
  scope: "home" | "project";
  /** The captured installation still holds (its identity and state); throws `not_current` otherwise. */
  assertCurrent(): void;
  readLocalePacks(): PluginTextReader | null;
}

/** Installation identity, including its current state, is rechecked after any asynchronous permission check. */
function currentInstallation(record: PluginInstanceRecord, current: () => PluginInstanceRecord | null): () => void {
  const identity = (value: PluginInstanceRecord) => [value.install_id, value.installation_generation, value.plugin_id, value.version,
    value.publisher_signature, value.manifest_digest, value.state, value.grants];
  const expected = identity(record);
  return () => {
    const now = current();
    if (!now || !isDeepStrictEqual(identity(now), expected)) throw skillErrors.read_refused("技能所在的安装已变化，请重新选择", { reason: "not_current" });
  };
}

/**
 * The words of an installation: its running instance's, else, for a part this build ships, its registered language files when the
 * installed declaration is the build's (`registeredInstallationText`). Since 109-3 no Home host runs a hosted surface such as Shelf, and a
 * partition may list its installation without running it there, so a running instance alone would leave its name and summary unread.
 */
function currentWords(record: PluginInstanceRecord, supervisors: readonly (PluginHostLifecycle | undefined)[]): PluginTextReader | null {
  for (const supervisor of supervisors) {
    const source = supervisor?.activeInstance?.(record.plugin_id)?.source?.();
    if (source && source.activation.install_id === record.install_id && source.activation.installation_generation === record.installation_generation
      && source.manifest.version === record.version && source.manifest.publisher.signature === record.publisher_signature
      && pluginManifestDigest(source.manifest) === record.manifest_digest) return pluginTextReader(source.activation);
  }
  return registeredInstallationText(record);
}

/**
 * The installations a call reaches, read once: the Home's and, with a project, the project's. A project installation shadows the same
 * identity's Home installation; two publishers remain distinct. The Skill catalog and the AI kit's reporters read the same list.
 */
type ScopeSnapshot = { reference?: LocalHostProjectReference; installations: ScopeInstallation[] };

export async function scopeInstallations(source: ProjectPluginHost, caller: ActionCallContext): Promise<ScopeSnapshot> {
  return scopeInstallationsFor(source, caller.project_id);
}

/** Scope installations for either a project (`projectId` non-null) or the personal Home (`projectId` null/undefined). */
export async function scopeInstallationsFor(source: ProjectPluginHost, projectId?: string | null): Promise<ScopeSnapshot> {
  const reference = projectId ? source.host.projects().find(project => project.project_id === projectId) : undefined;
  if (projectId && !reference) throw new ActionError("actions.scope_mismatch", "需要当前项目");
  const home = source.homePlugins(), homeRows = await installedHomePlugins(home);
  const projectRows = reference ? await installedPluginsInProject(source, reference.project_id) : [];
  return collectInstallations(source, homeRows, reference, projectRows);
}

/** Recommendations reuse the catalog's installation readers without preparing a project or reconciling publishers. */
export async function observedScopeInstallations(source: ProjectPluginHost, reference: LocalHostProjectReference): Promise<ScopeSnapshot> {
  const home = source.homePlugins();
  const ready = await home?.ready({ start: false }).then(() => true, () => false);
  return collectInstallations(source, home && ready ? observedHomePlugins(home) : [], reference);
}

function livePartitionRecord(source: ProjectPluginHost, reference: LocalHostProjectReference | undefined, installId: string): PluginInstanceRecord | null {
  if (!reference || source.ownerClosing?.() || source.host.lifecycle() !== "running") return null;
  const open = source.host.projects().find(row => row.project_id === reference.project_id);
  if (!open || open.state !== "ready") return null;
  const runtime = source.host.openRuntimes().find(item => item.project_id === reference.project_id);
  if (!runtime || !runtime.store.db.open) return null;
  try { return pluginInstallRecords(runtime.store.db).get(installId); }
  catch { return null; }
}

async function collectInstallations(source: ProjectPluginHost, homeRows: InstalledPluginEntry[], reference?: LocalHostProjectReference,
  preparedProjectRows?: InstalledPluginEntry[]): Promise<ScopeSnapshot> {
  const home = source.homePlugins();
  const homePlatform = home ? await home.ready({ start: false }).catch(() => undefined) : undefined;
  const homeSupervisor = homePlatform?.supervisor;
  const homeOwn = new Set(home?.registered().map(entry => entry.manifest.plugin_uuid) ?? []);
  const project = reference ? await source.host.withExistingRuntime(reference, async runtime => {
    // Built-in and installed plugins run on the project's one platform (47-1 B).
    const platforms = await runningProjectPluginPlatforms(runtime.store, runtime.project_id);
    const supervisors = platforms.map(platform => platform.supervisor);
    const rows = preparedProjectRows ?? installedPluginEntries(runtime.store.db);
    return { rows, supervisors };
  }) : null;
  // A personal Skill pack runs in the partition as a member of every partition, and is the person's (user decision 2026-11-28): its scope is the Home's.
  const projectInstallations: ScopeInstallation[] = (project?.rows ?? []).map((row): ScopeInstallation => ({
    ...row, scope: isPersonalSkillPack(row.manifest) ? "home" : "project",
    readLocalePacks: () => currentWords(row.record, project!.supervisors),
    assertCurrent: currentInstallation(row.record, () => livePartitionRecord(source, reference, row.record.install_id)),
  }));
  // A personal Skill pack runs in the partitions, not in the Home's own host (user decision 2026-11-28): a Home-level read takes its verified
  // Manifest from its kept package, so the person's own Skills are offered without a project too.
  const homeDir = source.options.homeDirectory;
  const packages = homeDir ? new PluginPackageStore(homeDir) : undefined;
  const personal = (record: PluginInstanceRecord) => {
    const manifest = packages?.installedManifest(record);
    return isPersonalSkillPack(manifest) ? manifest : undefined;
  };
  // At Home scope (no project), partition-run plugins (built-in and installed alike) belong to the personal space (`personal`): their durable
  // Home install row stays `installed` (batch 109-3), so we reflect their actual membership, switch-off (`disabled_at`), startup failure, and
  // live personal runtime state without waking a closed partition or special-casing any plugin.
  const personalRef = !reference ? source.host.projects().find(row => row.project_id === PERSONAL_SPACE_PROJECT_ID) : undefined;
  const personalLive = personalRef ? await source.host.withExistingRuntime(personalRef, async runtime => {
    const platforms = await runningProjectPluginPlatforms(runtime.store, runtime.project_id);
    return {
      rows: new Map(installedPluginEntries(runtime.store.db).map(row => [row.record.install_id, row])),
      supervisors: platforms.map(platform => platform.supervisor),
    };
  }) : null;
  const personalMembership = !reference && homeDir ? await readPartitionMembership(homeDir, catalog => {
    const reachable = cachedProjectReachablePlugins(catalog, PERSONAL_SPACE_PROJECT_ID);
    if (reachable === null) return null;
    return {
      reachable,
      plugins: new Set(catalog.projectPluginMembership(PERSONAL_SPACE_PROJECT_ID).plugins),
      disabled: new Set(catalog.disabledPartitionPlugins(PERSONAL_SPACE_PROJECT_ID)),
    };
  }) : undefined;
  const partitionHost = existingPartitionPluginHost(homeDir);
  const partitionState = (record: PluginInstanceRecord, live: PluginInstanceRecord | null, disabled: boolean): PluginInstanceRecord => {
    if (live && live.state !== "installed") return live;
    if (record.state !== "installed") return record;
    if (disabled) return { ...record, state: "disabled" };
    if (!reference && partitionHost?.failure(record.plugin_id, PERSONAL_SPACE_PROJECT_ID)) return record;
    return { ...record, state: "running" };
  };
  const projectHomeRecord = (record: PluginInstanceRecord, live: PluginInstanceRecord | null, existingManifest?: PluginManifest): {
    include: boolean; record: PluginInstanceRecord; manifest?: PluginManifest;
  } => {
    if (homeOwn.has(record.plugin_id)) return { include: true, record, manifest: existingManifest };
    const personalSkill = personal(record);
    if (personalSkill) {
      const disabled = personalMembership?.state === "known" && personalMembership.disabled.has(record.plugin_id);
      return { include: true, record: partitionState(record, live, disabled), manifest: existingManifest ?? personalSkill };
    }
    if (reference) {
      // A non-personal signed package belongs only to partitions that installed it; `projectInstallations` already carries `reference`'s own.
      return { include: !isInstalledPackage(record), record, manifest: existingManifest };
    }
    if (personalMembership?.state !== "known") {
      return { include: true, record: live && live.state !== "installed" ? live : record, manifest: existingManifest };
    }
    const builtin = builtinPluginByManifestId(record.plugin_id);
    if (builtin) {
      if (!pluginReachable(builtin, personalMembership.reachable)) return { include: false, record, manifest: existingManifest };
      const disabled = personalMembership.disabled.has(record.plugin_id) || personalMembership.disabled.has(builtin.project_plugin_id);
      return { include: true, record: partitionState(record, live, disabled), manifest: existingManifest ?? registeredInstallationManifest(record) };
    }
    if (isInstalledPackage(record)) {
      if (!personalMembership.plugins.has(record.plugin_id)) return { include: false, record, manifest: existingManifest };
      return { include: true, record: partitionState(record, live, personalMembership.disabled.has(record.plugin_id)), manifest: existingManifest ?? packages?.installedManifest(record) };
    }
    return { include: true, record: live && live.state !== "installed" ? live : record, manifest: existingManifest };
  };
  // Include per-partition-library built-in records from the Home install table when resolving personal space membership at Home scope,
  // so `databases.partition` and `databases.project` plugins follow the exact same rule.
  const allHomeRows = new Map<string, InstalledPluginEntry>(homeRows.map(row => [row.record.install_id, row]));
  if (!reference && personalMembership?.state === "known" && homePlatform) {
    for (const record of homePlatform.runtime.list()) {
      if (record.state !== "uninstalled" && !allHomeRows.has(record.install_id)) {
        allHomeRows.set(record.install_id, { record, manifest: home?.manifest(record.plugin_id) });
      }
    }
  }
  const readHomeRecord = (installId: string): PluginInstanceRecord | null => {
    const live = !reference ? livePartitionRecord(source, personalRef, installId) : null;
    const platform = home?.surfacePlatform();
    let now: PluginInstanceRecord | null = null;
    if (platform) {
      try { now = platform.runtime.get(installId); } catch { now = null; }
    } else {
      now = home?.installation(installId) ?? null;
    }
    if (!now || now.state === "uninstalled") return null;
    const projected = projectHomeRecord(now, live);
    return projected.include ? projected.record : null;
  };
  const homeInstallations: Array<readonly [string, ScopeInstallation]> = [];
  for (const row of allHomeRows.values()) {
    const liveRow = !reference ? personalLive?.rows.get(row.record.install_id) : undefined;
    const projected = projectHomeRecord(row.record, liveRow?.record ?? null, liveRow?.manifest ?? row.manifest);
    if (!projected.include) continue;
    homeInstallations.push([row.record.install_id, {
      ...row,
      record: projected.record,
      manifest: projected.manifest,
      scope: "home" as const,
      readLocalePacks: () => currentWords(row.record, [homeSupervisor, ...(personalLive?.supervisors ?? [])]),
      assertCurrent: currentInstallation(projected.record, () => readHomeRecord(row.record.install_id)),
    }]);
  }
  const installations = new Map<string, ScopeInstallation>([
    ...homeInstallations,
    ...projectInstallations.map(row => [row.record.install_id, row] as const),
  ]);
  // Decision 67: in a partition, a catalog plugin that partition has not enabled offers nothing there. Its installation is the Home's, so
  // without this its methods, roles and Agent declarations would be listed in every partition; the judgement is the one actions use
  // (`projectPluginReach`), read now. Packages outside the catalog are not its to judge (`undefined`) and stay. A Host with no project catalog
  // has no partition plugins to enable, so nothing there is the catalog's to judge either.
  const reaches = reference && source.localHost ? await source.localHost.projectPluginReach(reference.project_id).catch((error: unknown) => {
    if ((error as { code?: string })?.code === "host.catalog_unavailable") return undefined;
    throw error;
  }) : undefined;
  return { reference, installations: [...installations.values()].filter(row => reaches?.(row.record.plugin_id) !== false) };
}

/**
 * Installations taken off with their data kept, in the call's scope: the AI kit shows each as a header with the way back (§4.4).
 * Read from the install records, which keep them; nothing of what they held is read.
 */
export async function keptUninstalled(source: ProjectPluginHost, reference: LocalHostProjectReference | undefined): Promise<PluginInstanceRecord[]> {
  const kept = (records: readonly PluginInstanceRecord[]) => records.filter(record => record.state === "uninstalled" && record.retain_private_data);
  const home = kept(source.homePlugins()?.installations() ?? []);
  const project = reference ? await source.host.withRuntime(reference, runtime => kept(pluginInstallRecords(runtime.store.db).list())) : [];
  return [...home, ...project];
}

/**
 * Who an installation is, as the AI kit names a plugin source (§4.5): from the install record and its verified Manifest, never from what
 * a plugin says. `localKey` is this Home's own publisher key. Where it runs is the only difference the source carries (batch 113 X-1a:
 * no trust tiers): code the Host runs itself, a package this Home made, or another package.
 */
export function kitPluginSource(record: PluginInstanceRecord, manifest: PluginManifest | undefined, context: { localKey: string | null }, title = manifest?.name ?? record.plugin_id): Extract<KitSource, { kind: "plugin" }> {
  return { kind: "plugin", plugin_id: record.plugin_id, title, version: record.version, install_id: record.install_id,
    publisher_label: manifest?.publisher.publisher_id ?? record.publisher_id,
    trust: record.execution !== "sandbox" ? "host" : record.publisher_signature === context.localKey ? "home_local" : "pinned" };
}

// An installation that does not run here (the Home row of a plugin that runs in the partitions) has no live Manifest; it is named by the declaration it was installed with, which the build
// registered when the digests match (the same source its words come from), and by its UUID only when neither is there.
export function kitPluginWords({ manifest, record, readLocalePacks }: ScopeInstallation, locale?: string): { name: string; summary?: string } {
  const declared = manifest ?? registeredInstallationManifest(record);
  return declared ? pluginNameWords(declared, directoryWordResolver(readLocalePacks(), locale)) : { name: record.plugin_id };
}
