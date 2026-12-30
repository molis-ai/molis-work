import { AsyncLocalStorage } from "node:async_hooks";
import { resolve } from "node:path";
import type { AttentionSurfaceEntry } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { PROJECT_WORKSPACE_PROVIDER_ID, partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, type ActionSubjectContext, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { FormKind } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { HomeViewOffer, SurfaceGroup, SurfaceInstallationRef, SurfaceSlot } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { presentationOwnerHue } from "@molis-ai/molis-work-design-system";
import type { RetainedActionDirectory } from "@molis-ai/molis-work-kernel";
import { currentReadCheckGeneration, currentTurn, installIdentity, pluginManifestDigest, resolveActionProviderId } from "@molis-ai/molis-work-plugin-runtime";
import { PLUGIN_ICON_NAMES, pluginTextOwner, t, type PresentationFormValues } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { startSurfaceRead, SurfaceActionDirectory, SurfaceComposePorts, SurfaceFallbackProof, SurfaceHomePlugin, SurfacePlugin } from "@molis-ai/molis-work-service-surfaces";
import { projectDirectoryWords, type PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";
import { installedProjectPlugins, partitionReachesPlugin } from "./effective-plugin-manifests.js";
import { withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { hasPackage } from "./installed-release.js";
import { installedManifestMatches, installedStageIdentity, installedStageReleaseMatches, runningInstallationMatches, sameInstalledRelease, takesOwnedId } from "./installed-stage-identity.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { PLUGIN_INSTALL_PROVIDER_ID, pluginControlActions } from "./plugin-install-actions.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { installedPluginEntries } from "./installed-stage-identity.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import type { LocalProjectDatabase } from "./project-database-schema.js";
import { currentProjectPluginState, projectPluginPlatform } from "./project-plugin-state.js";
import { captureRuntimeStageOwner, projectHomeRailOrder, projectHomeStageLocation, type RuntimeStageOwner } from "./project-plugin-stages.js";
import { manifestWordResolver, pluginDisplayName, pluginPackageText } from "./ui-text-provider.js";

export type SurfaceHomeCatalogReader = <Result>(operation: (catalog: MolisWorkProjectCatalog) => Result) => Result | undefined;

interface DirectoryPorts {
  readonly store: LocalProjectDatabase;
  readonly reference: LocalHostProjectReference;
  readonly homeDirectory: string;
  readonly readCatalog: SurfaceHomeCatalogReader;
}

type Route = { view_id: string; shell: string; surface: string; kind: "native" | "package"; owner: RuntimeStageOwner };

export interface HomeDirectoryEntry {
  readonly record: PluginInstanceRecord;
  readonly installation: SurfaceInstallationRef;
  readonly plugin: SurfacePlugin & { readonly home: SurfaceHomePlugin };
  readonly route?: Route;
  /** What the plugin draws itself for the home (`slot: "home"`), while it runs: listing it starts nothing. */
  readonly homeViews: readonly HomeViewOffer[];
  readonly display: PresentationFormValues["ownerDisplay"];
}

/** C-10/C-11: an object is opened by the installation that proved it. */
export function objectStageLocation(stage: HomeDirectoryEntry, open: ActionSubjectContext["open"]) {
  const route = stage.route;
  if (!open || !route || stage.record.state !== "running") return undefined;
  const main = open.surface === route.shell || open.surface === route.surface;
  if (!main && !route.owner.view.descriptor.surfaces?.some(item =>
    item.surface_id === open.surface && item.target_slot_id === "workbench.main")) return undefined;
  return { stage, viewId: route.view_id, id: open.id, surface: main ? route.surface : open.surface };
}

const projectEnable = { kind: "project_installation", action: { capability_id: pluginControlActions.enable.capability_id,
  provider_id: PLUGIN_INSTALL_PROVIDER_ID } } as const;
const MEMBERSHIP_ENABLE = { capability_id: partitionPluginActions.set.capability_id,
  provider_id: PROJECT_WORKSPACE_PROVIDER_ID } as const;

function homeMembership(ports: DirectoryPorts) {
  const { reference: { project_id, storage_key } } = ports;
  const membership = ports.readCatalog(catalog => {
    if (resolve(catalog.getProject(project_id).database_path) !== storage_key || catalog.recycle.isRecycled(project_id))
      throw new ActionError("actions.scope_mismatch", "Original project closed or replaced", { text_key: "workbench.local.error.project-closed" });
    const { plugins, revision } = catalog.projectPluginMembershipWithRevision(project_id);
    const reach = new Set(plugins);
    const removed = new Set(catalog.projectPluginRemovals(project_id).filter(id => !reach.has(id)));
    return { shown: reach, disabled: new Set(catalog.disabledPartitionPlugins(project_id)), removed, revision };
  });
  if (!membership) throw new ActionError("actions.unavailable", "Project catalog not open", { text_key: "common.error.unavailable" });
  return membership;
}

function homeRoute(owner: RuntimeStageOwner): Route | undefined {
  const stage = projectHomeStageLocation(owner.entry.manifest, owner.view);
  return stage ? { kind: owner.packaged ? "package" : "native", ...stage, shell: owner.entry.manifest.plugin_uuid, owner } : undefined;
}

function formsFor(record: PluginInstanceRecord, scope: SurfaceInstallationRef["scope"], manifest: PluginManifest | undefined,
  stage: Route | undefined) {
  return (manifest?.presentation?.overview?.start ?? []).flatMap(declaration => {
    const target = manifest?.actions?.find(item => item.capability_id === declaration.capability_id && item.action.scope === scope);
    const intake = target?.action.intake;
    const open = intake && "start" in intake ? intake.start?.open : undefined;
    if (!target || !open || !stage || stage.view_id !== open.view_id || !stage.owner.view.descriptor.surfaces?.some(surface =>
      surface.surface_id === open.panel && surface.target_slot_id === "workbench.overlay" && surface.format === "declarative-html")) return [];
    const action: ExactActionReference = { capability_id: target.capability_id, provider_id: resolveActionProviderId(record) };
    return [{ ...open, action }];
  });
}

/** The generation of a card drawn from the build's Manifest for a built-in plugin that never ran in this partition: no installation stands behind it. */
export const UNSTARTED_GENERATION = "unstarted";

function unstartedPluginRecord(manifest: PluginManifest): PluginInstanceRecord {
  return { install_id: installIdentity(manifest), installation_generation: UNSTARTED_GENERATION, plugin_id: manifest.plugin_uuid,
    publisher_id: manifest.publisher?.publisher_id ?? "", manifest_digest: pluginManifestDigest(manifest),
    deployment: "local", selected_entrypoint: "", grants: [], execution: "sandbox", state: "disabled", recovery_count: 0,
    last_error_code: null, installed_at: "", updated_at: "", uninstalled_at: null, retain_private_data: true };
}

/** What an installed Manifest says of itself in the reader's language, by its digest: a release does not change its words. */
type WordedManifests = Map<string, PluginDirectoryEntry>;

/** One synchronous sample of the existing Catalog, both installation owners and the workbench's own stage choice. */
function sample(ports: DirectoryPorts, worded: WordedManifests): HomeDirectoryEntry[] {
  const { store, reference: { project_id } } = ports;
  const catalogPlugins = installedProjectPlugins(ports.homeDirectory);
  const membership = homeMembership(ports);
  const project = currentProjectPluginState(store, project_id), installed = currentInstalledPluginHost(store, project_id);
  const installedHere = installedPluginEntries(store.db);
  const entries = [
    ...installedHere.map(item => ({ ...item, scope: "project" as const })),
    ...(membership.removed.size ? catalogPlugins.filter(entry => entry.manifest && membership.removed.has(entry.manifest.plugin_uuid)
      && !installedHere.some(item => item.record.plugin_id === entry.manifest!.plugin_uuid)) : [])
      .map(entry => ({ record: unstartedPluginRecord(entry.manifest!), manifest: entry.manifest!, scope: "project" as const })),
  ];
  const rows = entries.flatMap(({ record, manifest, scope }) => {
    const id = record.plugin_id;
    const packaged = hasPackage(record);
    if (takesOwnedId(record)) return [];
    const fixture = !packaged ? existingPartitionPluginHost(ports.homeDirectory)?.fixtureManifest(id) : undefined;
    const catalogEntry = !packaged && !fixture ? catalogPlugins.find(item => item.plugin_id === id && item.manifest) : undefined;
    const stage = fixture ? { manifest: fixture } : catalogEntry?.manifest ? { manifest: catalogEntry.manifest } : undefined;
    if (!stage && !packaged) return [];
    const exact = installedManifestMatches(record, manifest) ? manifest : undefined;
    const wanted = partitionReachesPlugin(id, exact, membership.shown, membership.disabled, !!fixture);
    const switchedOffHere = packaged && record.state === "disabled" && membership.disabled.has(id);
    const removed = !wanted && !switchedOffHere && membership.removed.has(id) && (record.state === "disabled" || record.state === "installed");
    if (!wanted && !removed && !switchedOffHere) return [];
    if (exact && !exact.ui.views?.length) return [];
    const platform = packaged ? installed?.platformFor(id) : project && projectPluginPlatform(project, id);
    const activation = platform?.supervisor.state(id);
    const producer = platform?.supervisor.activeInstance(id)?.source?.();
    const active = activation?.status === "running" && activation.install_id === record.install_id && !!producer && runningInstallationMatches(record, producer) && !!exact;
    const release = packaged ? installed?.releaseFor(id) : undefined;
    const readable = !packaged || (!installed?.recoveryErrors.has(id) && installedStageReleaseMatches(record, release, exact));
    const owner = active && exact && readable ? captureRuntimeStageOwner(platform, scope, { manifest: exact }) : undefined;
    const route = owner && sameInstalledRelease(owner.installation, record) ? homeRoute(owner) : undefined;
    const forms = formsFor(record, scope, exact, route);
    const enable = removed ? { kind: "project_membership" as const, action: MEMBERSHIP_ENABLE, expected_revision: membership.revision }
      : record.state !== "disabled" || !packaged ? undefined
        : installedStageReleaseMatches(record, installed?.releaseFor(id), exact) ? projectEnable : undefined;
    const unavailable = record.state === "running" ? !active : record.state === "disabled" && !removed && !enable;
    const installation = installedStageIdentity(scope, record);
    const contribution = active ? platform?.supervisor.contribution(id) : undefined;
    const slots = contribution?.views?.flatMap(view => view.descriptor.slots) ?? [];
    const known = exact && worded.get(record.manifest_digest);
    const directory: PluginDirectoryEntry = known ?? (exact
      ? { plugin_id: id, ...projectDirectoryWords(exact, manifestWordResolver(pluginPackageText(exact, ports.homeDirectory))) }
      : { plugin_id: id, name: stage ? pluginDisplayName(stage.manifest, null) : t.text("workbench.immersive-shell.plugin"), ui: { views: [] } });
    if (exact) worded.set(record.manifest_digest, directory);
    const words = pluginTextOwner(exact ?? stage?.manifest ?? { plugin_uuid: id });
    const homeViews = active ? directory.ui.views.flatMap(view => view.slot === "home" ? [{ plugin_id: id, view_id: view.view_id, title: view.title, height: view.home_height ?? "medium" as const }] : []) : [];
    return [{ record: removed ? { ...record, state: "disabled" as const } : record, installation, route, directory, presentation: exact?.presentation, slots, words, forms, enable, unavailable, homeViews }];
  });
  const ordered = projectHomeRailOrder(rows.map(row => row.directory));
  return rows.map(({ record, installation, route, directory: entry, presentation, slots, words, forms, enable, unavailable, homeViews }) => {
    const rawIcon = entry.ui.views?.find(view => view.slot === "navigator")?.icon ?? entry.ui.views?.find(view => view.slot === "stage")?.icon ?? entry.ui.icon;
    return {
      record, installation, route, homeViews,
      display: { name: entry.name, hue: presentationOwnerHue(record.plugin_id), icon: typeof rawIcon === "string" ? PLUGIN_ICON_NAMES.find(icon => icon === rawIcon) : undefined },
      plugin: {
        plugin_id: record.plugin_id, text_owner: words, install_id: record.install_id, scope: installation.scope,
        revision: JSON.stringify([installation, record.execution]), state: record.state, presentation, slots,
        home: {
          order: ordered.get(entry.plugin_id) ?? ordered.size, installation_generation: installation.installation_generation,
          manifest_digest: installation.manifest_digest, ...(route ? { stage_view_id: route.view_id } : {}),
          ...(forms.length ? { forms } : {}), ...(enable ? { enable } : {}), ...(unavailable ? { unavailable: true } : {}),
        },
      },
    };
  });
}

/**
 * The versions of all `sample` reads: the change stamps of the catalog, the Home's plugin library and the project's database, and which
 * of its installations run, by identity. The same versions give the same sample. None while one of the databases is inside a transaction.
 */
function versions(ports: DirectoryPorts): readonly unknown[] | undefined {
  const { store, homeDirectory, reference: { project_id } } = ports, { db } = store;
  const catalog = ports.readCatalog(open => open.catalogDataStamp());
  if (!catalog || db.inTransaction) return undefined;
  const library = withReadOnlyHomePluginStore(homeDirectory, (_, stamp) => stamp);
  const project = currentProjectPluginState(store, project_id), installed = currentInstalledPluginHost(store, project_id), fixtures = existingPartitionPluginHost(homeDirectory);
  const running = pluginInstallRecords(db).list().flatMap(({ plugin_id: id }): unknown[] => [
    ...[project?.partitions?.platform(id), installed?.platformFor(id)].flatMap(platform => {
      const state = platform?.supervisor.state(id);
      return [platform, state?.status, state?.install_id, JSON.stringify(platform?.supervisor.activeInstance(id)?.source?.()), platform?.supervisor.contribution(id)];
    }), installed?.releaseFor(id), installed?.recoveryErrors.has(id), fixtures?.fixtureManifest(id)]);
  return [catalog, library, JSON.stringify([db.prepare("PRAGMA data_version").get(), db.prepare("SELECT total_changes() AS n").get()]), project, installed, fixtures, ...running];
}
const sameVersions = (now: readonly unknown[] | undefined, then: readonly unknown[] | undefined) =>
  now !== undefined && now.length === then?.length && now.every((value, index) => Object.is(value, then[index]));

const facts = (entries: readonly HomeDirectoryEntry[]) => JSON.stringify(entries.map(({ plugin, route }) =>
  [plugin.plugin_id, plugin.scope, plugin.install_id, plugin.revision, plugin.state, plugin.home, route?.shell, route?.surface, route?.owner.producer]));

export function surfaceHomeDirectory(ports: DirectoryPorts) {
  // Each check while the page is read samples everything that may have changed, and words are none of it.
  const worded: WordedManifests = new Map(), before = versions(ports), entries = sample(ports, worded), original = facts(entries);
  // Taken around the sample: what changed while it was read is not taken for its version.
  let sampledAt = sameVersions(versions(ports), before) ? before : undefined;
  let sampledIn: object | undefined, sampledGeneration = -1;
  return {
    partition: ports.reference.project_id, entries, plugins: entries.map(entry => entry.plugin),
    assertProjectCurrent() { homeMembership(ports); },
    isShownMember(member: string) { return homeMembership(ports).shown.has(member); },
    assertCurrent() {
      const turn = currentTurn(), generation = currentReadCheckGeneration();
      const changed = () => new ActionError("actions.provider_changed", "Home plugin directory changed", { text_key: "workbench.surfaces.error.home-changed" });
      if (!ports.store.db.open) throw changed();
      if (sampledIn !== turn || sampledGeneration !== generation) {
        const now = versions(ports);
        if (!sameVersions(now, sampledAt)) {
          if (facts(sample(ports, worded)) !== original) throw changed();
          sampledAt = now;
        }
      }
      sampledIn = turn;
      sampledGeneration = generation;
      for (const { route } of entries) route?.owner.assertCurrent();
    },
  };
}

type SurfaceSample = {
  store: LocalProjectDatabase;
  position: SurfaceSlot["kind"];
  pending: boolean;
  catalog: ReturnType<typeof surfaceHomeDirectory>;
  catalogRetained?: true;
  deadline?: ReturnType<typeof startSurfaceRead>;
  readonly views: Set<ActionView>;
  readonly fallbacks: Map<string, SurfaceFallbackProof>;
  currentSubjects?: ReadonlySet<string>;
  actionsCurrent?: () => void;
  directory?: RetainedActionDirectory;
  attention?: readonly AttentionSurfaceEntry[];
  rules?: { forms: readonly FormKind[]; pin: boolean };
  discussion?: SurfaceComposePorts["discussion"];
  request?: { signal: AbortSignal; assertCurrent(): void };
};

const reading = new AsyncLocalStorage<SurfaceSample>();

/** The protected entry receives the original sample, not a later lookup by returned action or installation ids. */
export async function withSurfaceSample<Result>(store: LocalProjectDatabase, position: SurfaceSample["position"],
  catalog: SurfaceSample["catalog"], deadline: SurfaceSample["deadline"], compose: () => Promise<Result>,
  discussionViews?: NonNullable<SurfaceComposePorts["discussion"]>["views"], request?: SurfaceSample["request"]) {
  let discussionGroups: readonly SurfaceGroup[] | undefined;
  let discussionReasons: readonly (OwnedTextRef | undefined)[] | undefined;
  const sampleState: SurfaceSample = {
    store, position, catalog, deadline, request, pending: true, views: new Set(), fallbacks: new Map(),
    ...(discussionViews ? { discussion: { views: discussionViews, keep(groups, reasons) { discussionGroups = groups; discussionReasons = reasons; } } } : {}),
  };
  try {
    const description = await reading.run(sampleState, compose);
    const { catalog: retainedCatalog, actionsCurrent, views } = sampleState;
    if (!sampleState.catalogRetained) throw new ActionError("actions.unavailable", "Presentation plugin directory missing", { text_key: "common.error.unavailable" });
    const assertCurrent = () => { sampleState.actionsCurrent?.(); retainedCatalog.assertCurrent(); };
    assertCurrent();
    return {
      description, catalog: retainedCatalog, assertCurrent, actionsCurrent, views, deadline, discussionGroups, attention: sampleState.attention,
      position: sampleState.rules && { kind: position, ...sampleState.rules, ...(discussionReasons ? { reasons: discussionReasons } : {}) },
      directory: sampleState.directory?.views ?? [], fallbacks: sampleState.fallbacks, currentSubjects: sampleState.currentSubjects,
      retainGuard() {
        const active = sampleState.actionsCurrent;
        return () => { active?.(); retainedCatalog.assertCurrent(); };
      },
      pin(selected: readonly ActionView[]) {
        if (!sampleState.directory) throw new ActionError("actions.unavailable", "Presentation action directory missing", { text_key: "common.error.unavailable" });
        const current = sampleState.directory.pin(selected);
        current();
        return current;
      },
      retain(selected: readonly ActionView[]) {
        if (!sampleState.directory) throw new ActionError("actions.unavailable", "Presentation action directory missing", { text_key: "common.error.unavailable" });
        sampleState.actionsCurrent = sampleState.directory.retain(selected);
        for (const view of selected) views.add(view);
        assertCurrent();
      },
    };
  } finally { sampleState.pending = false; }
}

/** A trusted slot correction uses the same single-contribution catalog as its rendering. */
export function withSlotCorrectionCatalog<Result>(store: LocalProjectDatabase, catalog: SurfaceSample["catalog"], correct: () => Promise<Result>) {
  return reading.run({ store, position: "plugin-slot", pending: true, catalog, views: new Set(), fallbacks: new Map() }, correct);
}

export function surfaceSampleFor(store: LocalProjectDatabase, position: SurfaceSample["position"]) {
  const sampleState = reading.getStore();
  if (!sampleState?.pending || sampleState.store !== store || sampleState.position !== position) return undefined;
  sampleState.pending = false;
  return sampleState;
}

export function retainSurfaceDirectory(directory: RetainedActionDirectory, sampleState: SurfaceSample | undefined): SurfaceActionDirectory {
  if (!sampleState) return directory;
  sampleState.directory = directory;
  return {
    views: directory.views,
    retain(views) {
      const guard = directory.retain(views);
      sampleState.actionsCurrent = guard;
      for (const view of views) sampleState.views.add(view);
      return guard;
    },
  };
}
