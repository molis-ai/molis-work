import { resolve } from "node:path";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionSubjectContext, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { PROJECT_WORKSPACE_PROVIDER_ID, projectPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_ICON_NAMES, pluginTextOwner, type PresentationFormValues } from "@molis-ai/molis-work-plugin-sdk/ui";
import { presentationOwnerHue } from "@molis-ai/molis-work-design-system";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { SurfaceHomePlugin, SurfacePlugin } from "@molis-ai/molis-work-service-surfaces";
import { currentReadCheckGeneration, currentTurn, installIdentity, pluginManifestDigest, resolveActionProviderId } from "@molis-ai/molis-work-plugin-runtime";
import { currentHomeStageHalves } from "./home-plugin-http.js";
import type { HomePluginHost } from "./home-plugins.js";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { installedManifestMatches, installedStageIdentity, installedStageReleaseMatches, sameInstalledRelease } from "./installed-stage-identity.js";
import { installedStageSurface } from "./installed-stage-section.js";
import { installedPluginEntries } from "./plugin-installation-directory.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { PLUGIN_INSTALL_PROVIDER_ID, pluginControlActions } from "./plugin-install-actions.js";
import { availableProjectPluginIds, PLATFORM_PLUGIN_REGISTRATIONS } from "./plugin-registry.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import type { LocalProjectDatabase } from "./project-database.js";
import { currentProjectPluginState, projectPluginPlatform } from "./project-plugins.js";
import { projectHomeRailOrder, projectHomeStageLocation, runtimeStageOwner, type RuntimeStageOwner } from "./project-plugin-stages.js";

export type SurfaceHomeCatalogReader = <Result>(operation: (catalog: MolisWorkProjectCatalog) => Result) => Result | undefined;

interface DirectoryPorts {
  readonly store: LocalProjectDatabase;
  readonly reference: LocalHostProjectReference;
  readonly homeDirectory: string;
  readonly home?: HomePluginHost;
  readonly readCatalog: SurfaceHomeCatalogReader;
}

type Route = { view_id: string; shell: string; surface: string } &
  ({ kind: "native"; owner: RuntimeStageOwner } | { kind: "package" });
type SignedForm = NonNullable<ReturnType<ReturnType<typeof pluginPagesFor>["installedStartForm"]>>;

export interface HomeDirectoryEntry {
  readonly record: PluginInstanceRecord;
  readonly installation: SurfaceInstallationRef;
  readonly plugin: SurfacePlugin & { readonly home: SurfaceHomePlugin };
  readonly route?: Route;
  readonly signedForms: readonly SignedForm[];
  readonly display: PresentationFormValues["ownerDisplay"];
}

/** Locate the reader's own stage, or the actual stage of its registered dual native owner. */
export function objectStageLocation(entries: readonly HomeDirectoryEntry[], entry: HomeDirectoryEntry, open: ActionSubjectContext["open"]) {
  if (!open) return undefined;
  const stage = entry.route ? entry : entries.find(item => item.route?.kind === "native" && entry.record.publisher_trust === "host"
    && item.plugin.plugin_id === entry.plugin.plugin_id && item.record.publisher_signature === entry.record.publisher_signature);
  const route = stage?.route;
  if (!stage || !route || stage.record.state !== "running") return undefined;
  const main = open.surface === route.shell || open.surface === route.surface;
  if (!main && (route.kind !== "native" || !route.owner.view.descriptor.surfaces?.some(item =>
    item.surface_id === open.surface && item.target_slot_id === "workbench.main"))) return undefined;
  return { stage, viewId: route.view_id, id: open.id, surface: main ? route.surface : open.surface };
}

const projectEnable = { kind: "project_installation", action: { capability_id: pluginControlActions.enable.capability_id,
  version: pluginControlActions.enable.version, provider_id: PLUGIN_INSTALL_PROVIDER_ID } } as const;
/** A removed native plugin comes back through Projects' own membership write (batch 20), not through its installation. */
const MEMBERSHIP_ENABLE = { capability_id: projectPluginActions.set.capability_id, version: projectPluginActions.set.version,
  provider_id: PROJECT_WORKSPACE_PROVIDER_ID } as const;

function homeMembership(ports: DirectoryPorts) {
  const { reference: { project_id, storage_key } } = ports;
  const membership = ports.readCatalog(catalog => {
    if (resolve(catalog.getProject(project_id).database_path) !== storage_key || catalog.recycle.isRecycled(project_id))
      throw new ActionError("actions.scope_mismatch", "原项目已关闭或变化");
    const { plugins, revision } = catalog.projectPluginMembershipWithRevision(project_id);
    const reach = availableProjectPluginIds(plugins);
    const removed = new Set(PLATFORM_PLUGIN_REGISTRATIONS.filter(entry => !reach.has(entry.project_plugin_id)
      && catalog.wasProjectPluginRemoved(project_id, entry.project_plugin_id)).map(entry => entry.project_plugin_id));
    return { shown: new Set(plugins), removed, revision };
  });
  if (!membership) throw new ActionError("actions.unavailable", "项目目录尚未打开");
  return membership;
}

function nativeRoute(owner: RuntimeStageOwner, manifest: PluginManifest): Route | undefined {
  const stage = projectHomeStageLocation(manifest, owner.view);
  return stage ? { kind: "native", ...stage, shell: owner.entry.project_plugin_id, owner } : undefined;
}

function formsFor(ports: DirectoryPorts, record: PluginInstanceRecord, scope: SurfaceInstallationRef["scope"], manifest: PluginManifest | undefined,
  stage: Route | undefined) {
  const signedForms: SignedForm[] = [];
  const forms = (manifest?.presentation?.overview?.start ?? []).flatMap(declaration => {
    // The form a starting point opens is its action's own (contract-design §2.4): the overview names the action, the intake says how it starts.
    const intake = manifest?.actions?.find(item => item.capability_id === declaration.capability_id && item.version === declaration.version)?.action.intake;
    const open = intake && "start" in intake ? intake.start?.open : undefined;
    if (!open || !stage || stage.view_id !== open.view_id) return [];
    let action: ExactActionReference | undefined;
    if (stage.kind === "package") {
      const form = pluginPagesFor(ports.homeDirectory).installedStartForm(record.plugin_id, scope === "home" ? null : ports.reference.project_id,
        LOCAL_PERSON_ACTOR_ID, record, open.panel, declaration);
      if (form) { signedForms.push(form); action = form.action; }
    } else if (stage.owner.view.descriptor.surfaces?.some(surface => surface.surface_id === open.panel
      && surface.target_slot_id === "workbench.overlay" && surface.format === "declarative-html")) {
      const target = manifest?.actions?.find(item => item.capability_id === declaration.capability_id && item.version === declaration.version && item.action.scope === scope);
      if (target) action = { capability_id: target.capability_id, version: target.version,
        provider_id: resolveActionProviderId(record) };
    }
    return action ? [{ ...open, action }] : [];
  });
  return { forms, signedForms };
}

function projectPackageRoute(record: PluginInstanceRecord, manifest: PluginManifest, installed: ReturnType<typeof currentInstalledPluginHost>): Route | undefined {
  if (record.state !== "running" || installed?.recoveryErrors.has(record.plugin_id)) return undefined;
  const release = installed?.releaseFor(record.plugin_id), stage = projectHomeStageLocation(manifest);
  if (!stage || !installedStageReleaseMatches(record, release, manifest)) return undefined;
  return { kind: "package", ...stage, shell: installedStageSurface(release) };
}

/** The generation of a card drawn from the build's Manifest for a built-in plugin that never ran in this partition: no installation stands behind it. */
export const UNSTARTED_GENERATION = "unstarted";

/**
 * A built-in plugin added to a partition and taken out before the partition ever ran it has no row in the Home's install table to keep (WBR-23,
 * user 2026-11-29): its 「加回」 card is drawn from the build's own Manifest, switched off, as the row it would have had.
 */
function unstartedBuiltinRecord(manifest: PluginManifest): PluginInstanceRecord {
  return { install_id: installIdentity(manifest), installation_generation: UNSTARTED_GENERATION, plugin_id: manifest.plugin_uuid, version: manifest.version,
    publisher_id: manifest.publisher.publisher_id, publisher_signature: manifest.publisher.signature, manifest_digest: pluginManifestDigest(manifest),
    deployment: "local", selected_entrypoint: "", grants: [], execution: "host", publisher_trust: "host", state: "disabled", recovery_count: 0,
    last_error_code: null, installed_at: "", updated_at: "", uninstalled_at: null, retain_private_data: true };
}

/** One synchronous sample of the existing Catalog, both installation owners and the workbench's own stage choice. */
function sample(ports: DirectoryPorts): HomeDirectoryEntry[] {
  const { store, reference: { project_id }, home } = ports;
  const membership = homeMembership(ports);
  const project = currentProjectPluginState(store, project_id), installed = currentInstalledPluginHost(store, project_id);
  const halves = currentHomeStageHalves(home);
  // The Home's one install table lists every installation (batch 109), but since 109-3 the Home runs only its own surfaces: a package
  // installed for projects is this partition's entry alone, never a second Home card over it (a partition's 「停用」 keeps its enable).
  const homeOwn = new Set((home?.registered() ?? []).map(entry => entry.manifest.plugin_uuid));
  const installedHere = installedPluginEntries(store.db);
  const entries = [
    ...installedHere.map(item => ({ ...item, scope: "project" as const })),
    // Taken out before it ever ran here: no row to keep, so its card comes from the build's Manifest (the catalog read only when one was taken out).
    ...(membership.removed.size ? PLATFORM_PLUGIN_REGISTRATIONS.filter(entry => entry.project_runtime && membership.removed.has(entry.project_plugin_id)
      && !installedHere.some(item => item.record.plugin_id === entry.manifest.plugin_uuid)) : [])
      .map(entry => ({ record: unstartedBuiltinRecord(entry.manifest), manifest: entry.manifest, scope: "project" as const })),
    ...(home?.installations(false, true) ?? []).filter(record => record.state !== "uninstalled" && homeOwn.has(record.plugin_id)).map(record =>
      ({ record, manifest: home?.manifest(record.plugin_id), scope: "home" as const })),
  ];
  const rows = entries.flatMap(({ record, manifest, scope }) => {
    const id = record.plugin_id;
    const builtin = PLATFORM_PLUGIN_REGISTRATIONS.find(item => item.manifest.plugin_uuid === id && item.manifest.publisher.signature === record.publisher_signature
      && record.publisher_trust === "host");
    const fromHome = halves?.entries.find(item => item.manifest.plugin_uuid === id && item.manifest.publisher.signature === record.publisher_signature);
    const sandbox = record.execution === "sandbox" && record.publisher_trust !== "host";
    // A plugin outside the build's catalog that the partition's platform runs in its process is a Host's test fixture, enabled where it runs
    // (`partitionPluginMembers`): its stage is the one its running Manifest declares.
    const fixture = !builtin && !fromHome && !sandbox && scope === "project" && record.publisher_trust !== "host" && project
      ? projectPluginPlatform(project, id)?.supervisor.manifest(id) : undefined;
    const stage = builtin ?? fromHome ?? (fixture ? { project_plugin_id: id, manifest: fixture } : undefined);
    const key = stage?.project_plugin_id ?? id;
    if (!stage && !sandbox) return [];
    const wanted = membership.shown.has(key);
    // Taking a plugin out of a partition is the partition's membership (`partition_plugins`); its Home installation stays as it was (batch 109-3,
    // WBR-23), so what is left of it here is that Home row while nothing of it runs in this partition, drawn as the card that adds it back.
    const removed = !!builtin?.project_runtime && scope === "project" && !wanted && membership.removed.has(key) && record.state !== "running";
    if (builtin && !wanted && !removed || !builtin && !fromHome && !fixture && !sandbox) return [];
    const exact = installedManifestMatches(record, manifest) ? manifest : undefined;
    if (exact && exact.kind !== "app" && exact.kind !== "native") return [];
    const platform = scope === "home" ? home?.surfacePlatform() : sandbox ? installed?.platform : project && projectPluginPlatform(project, id);
    const activation = platform?.supervisor.state(id);
    const active = record.state === "running" && activation?.status === "running" && activation.install_id === record.install_id && !!exact;
    const owner = active && stage && !sandbox ? runtimeStageOwner(project ?? { platform: null }, stage, halves).owner : undefined;
    const route = active && exact ? sandbox
      ? scope === "project" ? projectPackageRoute(record, exact, installed)
        : undefined
      : owner?.scope === scope && sameInstalledRelease(owner.installation, record) ? nativeRoute(owner, exact) : undefined
      : undefined;
    const { forms, signedForms } = formsFor(ports, record, scope, exact, route);
    // The member revision read in this same Catalog sample goes into the card and back, unchanged, to the setter.
    const enable = removed ? { kind: "project_membership" as const, action: MEMBERSHIP_ENABLE, expected_revision: membership.revision }
      : record.state !== "disabled" || record.publisher_trust !== "pinned" ? undefined
        : scope === "project" && installedStageReleaseMatches(record, installed?.releaseFor(id), exact) ? projectEnable : undefined;
    const unavailable = record.state === "running" ? !active : record.state === "disabled" && !!builtin?.project_runtime && scope === "project" && !removed;
    const installation = installedStageIdentity(scope, record);
    const contribution = active ? platform?.supervisor.contribution(id) : undefined;
    const slots = contribution?.kind === "app" ? contribution.views?.flatMap(view => view.descriptor.slots) ?? [] : [];
    const directory = { id: route?.shell ?? key, plugin_id: id, name: exact?.name ?? stage?.manifest.name ?? id,
      chosen: builtin !== undefined, ui: { views: exact?.ui.views ?? [] } };
    const words = pluginTextOwner(exact ?? stage?.manifest ?? { plugin_uuid: id });
    return [{ record: removed ? { ...record, state: "disabled" as const } : record, installation, route, directory, presentation: exact?.presentation, slots, words,
      forms, signedForms, enable, unavailable }];
  });
  const ordered = projectHomeRailOrder(rows.map(row => row.directory));
  return rows.map(({ record, installation, route, directory: entry, presentation, slots, words, forms, signedForms, enable, unavailable }) => ({
    record, installation, route, signedForms, display: { name: entry.name, hue: presentationOwnerHue(record.plugin_id), icon: PLUGIN_ICON_NAMES.find(icon => icon === (entry.ui.views?.find(view => view.slot === "navigator")?.icon ?? entry.ui.views?.find(view => view.slot === "stage")?.icon)) },
    plugin: { plugin_id: record.plugin_id, text_owner: words, install_id: record.install_id, scope: installation.scope,
      revision: JSON.stringify([installation, record.publisher_signature, record.publisher_trust]), state: record.state, presentation, slots,
      home: { order: ordered.get(entry.id) ?? ordered.size, installation_generation: installation.installation_generation,
        version: installation.version, manifest_digest: installation.manifest_digest, ...(route ? { stage_view_id: route.view_id } : {}),
        ...(forms.length ? { forms } : {}), ...(enable ? { enable } : {}), ...(unavailable ? { unavailable: true } : {}) } },
  }));
}

const facts = (entries: readonly HomeDirectoryEntry[]) => JSON.stringify(entries.map(({ plugin, route }) =>
  [plugin.plugin_id, plugin.scope, plugin.install_id, plugin.revision, plugin.state, plugin.home, route?.shell, route?.surface,
    route?.kind === "native" ? route.owner.producer : undefined]));

export function surfaceHomeDirectory(ports: DirectoryPorts) {
  const entries = sample(ports), original = facts(entries);
  // A Home read asks this at every step; the catalog only changes from another request, in a turn of its own (`currentTurn`), so within
  // a turn it is sampled once.
  let sampledIn: object | undefined, sampledGeneration = -1;
  return { entries, plugins: entries.map(entry => entry.plugin), assertProjectCurrent() {
    // Revalidates this project's path and recycling state even after a command changes its own installation.
    homeMembership(ports);
  }, isShownMember(member: string) {
    return homeMembership(ports).shown.has(member);
  }, assertCurrent() {
    const turn = currentTurn(), generation = currentReadCheckGeneration();
    if (!ports.store.db.open || (sampledIn !== turn || sampledGeneration !== generation) && facts(sample(ports)) !== original)
      throw new ActionError("actions.provider_changed", "首页的插件目录已变化，请重新读取");
    sampledIn = turn;
    sampledGeneration = generation;
    for (const { route } of entries) if (route?.kind === "native") route.owner.assertCurrent();
  } };
}
