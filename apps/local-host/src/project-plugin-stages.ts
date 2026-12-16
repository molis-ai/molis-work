import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { directoryRegistry, placedDirectoryViews, stageOnlyDirectoryViews, type PluginDirectory } from "@molis-ai/molis-work-ui-host";
import { stageContributionId, stageDataAction, stageObjectAction, stageOpeningView, stageSurfaceDescriptors, renderStagePage, viewContributionId, type PreparedStageView, type RenderedStagePage, type PluginRestartOffer, type UnavailablePluginStage } from "@molis-ai/molis-work-app-workbench";
import { buildRegistration, type ProjectRuntimeDeclaration } from "./plugin-registry.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import { isFrozenRegisteredManifest, type PluginRuntime, type PluginSupervisor } from "@molis-ai/molis-work-plugin-runtime";
import { lookingForArea, optionalPluginQuery, type MolisWorkWebView } from "./web-view.js";
import type { UiPageContribution, UiRenderRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginSupervisorState } from "@molis-ai/molis-work-plugin-runtime";
import { installedProjectPlugins } from "./effective-plugin-manifests.js";
import { hasStoredPackage } from "./installed-release.js";
import { hostLog } from "./host-log.js";
import type { LocalProjectDatabase } from "./project-database.js";
import type { ProjectPluginHttpPorts } from "./project-plugin-http.js";
import type { PluginPlatform } from "./plugin-platform.js";
import { projectPluginPlatform, projectPluginProblem, type ProjectPluginState } from "./project-plugins.js";
import { describePluginTablesRefusal } from "./home-unavailable-owners.js";
import { runWithRegisteredText } from "./web-locale.js";
import { pluginViewText } from "./plugin-host-services.js";
import { installedManifestMatches, runningInstallationMatches, installedStageIdentity, installedStagePath } from "./installed-stage-identity.js";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";

/** A plugin whose stage the project page draws: a catalog registration. */
export type StageEntry = Pick<ProjectRuntimeDeclaration, "manifest" | "workbench">;

/** Locate the first declared main surface on this running contribution. */
export function projectHomeStageLocation(manifest: PluginManifest, contribution: UiPageContribution) {
  const view = stageOpeningView(manifest);
  if (!view) return undefined;
  const name = view.stage_surfaces?.[0] ?? "workbench";
  const main = contribution.descriptor.surfaces?.find(surface => surface.surface_id === name
    && surface.target_slot_id === "workbench.main" && surface.format === "declarative-html");
  return main && { view_id: view.view_id, surface: main.surface_id };
}

/** What a project page's plugin surfaces are drawn with: the project plugin services plus the page's escape. */
export interface ProjectPluginSurfacePorts extends ProjectPluginHttpPorts {
  escapeHtml(value: unknown): string;
}

export interface ProjectRuntimeStageOptions {
  page_owner?: string;
  routePrefix?: string;
  /** The plugins this project shows. */
  shown: readonly string[];
  /** Exact contribution/surface pairs another stage path has already drawn. */
  drawn: ReadonlyArray<Pick<UiRenderRequest, "contribution_id" | "surface">>;
  /** Prepared once before reads; each wrapper retains its actual running owner. */
  views?: Readonly<Record<string, PreparedStageView | null>>;
  /** The model a plugin's stage is drawn with: the one the shell would give the same stage. */
  model(projectPluginId: string): unknown;
  /** The Home the library is in: with it, a plugin whose tables an upgrade left behind gets the upgrade card (U3 §2.4). */
  homeDirectory?: string;
}

/**
 * Draws the selected partition stages from their already-prepared views.
 */
export function renderPartitionPluginStages(
  entries: readonly StageEntry[],
  options: { page_owner?: string; directory?: PluginDirectory; model(projectPluginId: string): unknown; views?: Readonly<Record<string, PreparedStageView | null>> },
) {
  const html: string[] = [], overlays: string[] = [], panels: Record<string, string> = {};
  const surfaces: Array<Pick<UiRenderRequest, "contribution_id" | "surface">> = [], unavailable: UnavailablePluginStage[] = [];
  let page: RenderedStagePage | undefined;
  for (const entry of entries) {
    const view = options.views?.[`project:${entry.manifest.plugin_uuid}`];
    if (!view) continue;
    try {
      const result = renderStagePage(view, options.model(entry.manifest.plugin_uuid), entry.manifest.plugin_uuid,
        options.page_owner === entry.manifest.plugin_uuid, view.render, { manifest: entry.manifest, producer: view.producer, projection: view.projection,
          title: options.directory?.find(item => item.plugin_id === entry.manifest.plugin_uuid)?.name, client: entry.workbench });
      if (result.page) page = result.page;
      if (result.html) html.push(result.html);
      if (result.panels) panels[entry.manifest.plugin_uuid] = result.panels;
      if (result.overlays) overlays.push(result.overlays);
      surfaces.push(...result.surfaces);
    } catch (error) {
      hostLog.warn("plugins", "partition_stage_render_failed", error, { plugin_id: entry.manifest.plugin_uuid });
    }
  }
  return { html, panels, overlays, surfaces, unavailable, ...(page ? { page } : {}) };
}

/**
 * W5-06 (PG-060): the stage of a built-in plugin this project's Runtime runs is drawn by its running instance, not from the build
 * catalog, so a stopped, failed or refused instance does not come back on the page from the catalog; it gets the unavailable
 * shell in its stage instead. Each stage drawn here is reported by its contribution id, so the shell's declared stages do not draw
 * it again. Partition-scoped plugin stages are rendered by `renderPartitionPluginStages`.
 */
export function renderProjectRuntimeStages(state: ProjectPluginState, store: LocalProjectDatabase,
  options: ProjectRuntimeStageOptions) {
  const runs = new Set(state.plugins ?? []), shown = new Set(options.shown);
  const html: string[] = [], overlays: string[] = [], panels: Record<string, string> = {};
  const surfaces: Array<Pick<UiRenderRequest, "contribution_id" | "surface">> = [];
  let page: RenderedStagePage | undefined;
  const unavailable: UnavailablePluginStage[] = [];
  const catalog = installedProjectPlugins(options.homeDirectory);
  for (const { manifest, source } of catalog) {
    if (!manifest || !shown.has(manifest.plugin_uuid) || source !== "builtin") continue;
    const entry = buildRegistration(manifest);
    const contributionId = stageContributionId(manifest);
    if (!entry) continue;
    const pluginId = manifest.plugin_uuid;
    if (!runs.has(pluginId) || !contributionId) continue;
    const key = `project:${pluginId}`;
    const prepared = options.views ? options.views[key] : undefined;
    const stage = runtimeStage(state, store, entry, options, prepared);
    if ("html" in stage) {
      if (stage.page) page = stage.page;
      if (stage.html) html.push(stage.html);
      if (stage.panels) panels[entry.manifest.plugin_uuid] = stage.panels;
      if (stage.overlays) overlays.push(stage.overlays);
      surfaces.push(...stage.surfaces);
    } else unavailable.push(stage);
  }
  return { html, panels, overlays, surfaces, unavailable, ...(page ? { page } : {}) };
}

function runtimeStage(state: ProjectPluginState, store: LocalProjectDatabase, entry: StageEntry,
  options: ProjectRuntimeStageOptions, prepared: PreparedStageView | null | undefined): ReturnType<typeof renderStagePage> | UnavailablePluginStage {
  const { homeDirectory, model, drawn } = options;
  const pluginId = entry.manifest.plugin_uuid;
  const platform = projectPluginPlatform(state, pluginId), contribution = platform?.supervisor.contribution(pluginId);
  if (!contribution) {
    const active = platform?.supervisor.state(pluginId);
    const running = active?.status === "running" && active.install_id && platform?.runtime.get(active.install_id).state === "running";
    const record = active?.install_id ? platform?.runtime.get(active.install_id) : undefined;
    const partitionFailure = state.partitions?.failure(pluginId);
    const partitionCode = partitionFailure?.code;
    const code = partitionCode ?? record?.last_error_code;
    const details = partitionFailure?.details ?? active?.details;
    const upgradeRefusal = code ? { code, ...(details ? { details } : {}) } : undefined;
    const upgrade = homeDirectory && upgradeRefusal ? describePluginTablesRefusal(homeDirectory, pluginId, store.path, upgradeRefusal) : undefined;
    if (upgrade) return { ...unavailableStage(state, entry, ""), restart: null,
      upgrade: { title: entry.manifest.name, reason: upgrade.reason, diagnostic_id: upgrade.diagnostic_id, reload_href: partitionCode && upgrade.reason === "structure_mismatch" ? objectLinkAt(options.routePrefix ?? ".", { surface: entry.manifest.plugin_uuid }) : null } };
    return unavailableStage(state, entry, projectPluginProblem(state, store, pluginId)?.reason
      ?? uiText.text(active?.status === "starting" ? "workbench.project-plugin-stages.starting" : running
        ? "workbench.project-plugin-stages.plugin-running-but-has-not-provided-page" : "workbench.project-plugin-stages.plugin-not-running"));
  }
  const owner = options.views ? undefined : captureRuntimeStageOwner(platform, "project", entry);
  const view = prepared ?? (owner && preparedStageView(owner));
  if (!view) return unavailableStage(state, entry, uiText.text("workbench.project-plugin-stages.plugin-page-not-registered"));
  try {
    const own = model(pluginId);
    const manifest = owner?.entry.manifest ?? entry.manifest;
    return renderStagePage(view, own, entry.manifest.plugin_uuid, options.page_owner === pluginId,
      view.render, { manifest, rendered: drawn, client: entry.workbench,
        producer: view.producer });
  } catch (error) {
    hostLog.warn("plugins", "project_stage_failed", error, { plugin_id: pluginId });
    return unavailableStage(state, entry, uiText.text("workbench.project-plugin-stages.plugin-page-could-not-be-loaded"));
  }
}

/**
 * The placeholder says why (the supervisor's status, code and message) and, when the person can do something about it, offers it
 * (W5-06 余项 3, BL-430). The Host decides the offer from the instance, never from the page: the shell's button only names it.
 */
function unavailableStage(state: ProjectPluginState, entry: StageEntry, reason: string): UnavailablePluginStage {
  const pluginId = entry.manifest.plugin_uuid, platform = projectPluginPlatform(state, pluginId), active = platform?.supervisor.state(pluginId);
  return { surface: entry.manifest.plugin_uuid, label: entry.manifest.name, reason, scope: "project", plugin_id: pluginId,
    ...(active && active.status !== "running" && active.code !== "plugin.revoked" ? { status: active.status, code: active.code } : {}), restart: restartOffer(platform, active) };
}

/**
 * An instance that failed or crashed is started again; a quarantined one is released first (the supervisor's own restart takes each
 * of these states). A plugin the person switched off or whose consent was withdrawn (`plugin.revoked`), one the Runtime blocks, one
 * that was only stopped and one that was uninstalled get no button: a restart must never turn a switched-off plugin back on.
 */
function restartOffer(platform: PluginPlatform | null, active: PluginSupervisorState | null | undefined): PluginRestartOffer | null {
  if (!platform || !active?.install_id || (active.status === "blocked" || active.status === "starting") || active.code === "plugin.revoked") return null;
  const installed = platform.runtime.get(active.install_id).state;
  if (installed === "quarantined") return "release-quarantine";
  return installed !== "uninstalled" && (installed === "crashed" || active.status === "failed") ? "restart" : null;
}

/** An actual running stage owner, retained for one request only. */
export interface RuntimeStageOwner {
  readonly scope: "home" | "project";
  readonly entry: StageEntry;
  readonly install_id: string;
  /** Public instance binding, not a page credential. Reusing a logical name never revives old rendered references. */
  readonly producer: string;

  readonly installation_generation: string;
  readonly installation: SurfaceInstallationRef;
  readonly packaged: boolean;
  readonly view: UiPageContribution;
  assertCurrent(): void;
}

/** Capture the running Manifest, contribution, installation generation and grants together. */
export function captureRuntimeStageOwner(platform: { runtime: PluginRuntime; supervisor: PluginSupervisor } | undefined | null,
  scope: RuntimeStageOwner["scope"], entry: StageEntry, contributionId = stageContributionId(entry.manifest)): RuntimeStageOwner | undefined {
  if (!platform) return undefined;
  const pluginId = entry.manifest.plugin_uuid, active = platform.supervisor.state(pluginId), manifest = platform.supervisor.manifest(pluginId);
  if (active?.status !== "running" || !active.install_id || !manifest) return undefined;
  const record = platform.runtime.get(active.install_id), contribution = platform.supervisor.contribution(pluginId);
  const source = platform.supervisor.activeInstance(pluginId)?.source?.();
  if (!source || !runningInstallationMatches(record, source) || !installedManifestMatches(record, manifest) || !contribution) return undefined;
  const view = contribution.views?.find(item => item.descriptor.contribution_id === contributionId);
  if (!view) return undefined;
  const identity = installedStageIdentity(scope, record);
  // The supervisor's Manifest is the platform's deep-frozen copy (`platformDefinition`) unless the declaration was not plain data:
  // that copy cannot serialize differently later, so it is not serialized on every check; any other Manifest is compared as before.
  const frozen = isFrozenRegisteredManifest(manifest);
  const descriptor = JSON.stringify(view.descriptor), declaration = frozen ? "" : JSON.stringify(manifest), render = view.render, grants = [...record.grants].sort().join("\0");
  const assertCurrent = () => {
    const now = platform.supervisor.state(pluginId), installed = platform.runtime.get(record.install_id);
    const currentSource = platform.supervisor.activeInstance(pluginId)?.source?.();
    if (!currentSource || !runningInstallationMatches(installed, currentSource) || installed.plugin_id !== pluginId || now?.status !== "running" || now.install_id !== identity.install_id
      || installed.installation_generation !== identity.installation_generation || installed.manifest_digest !== identity.manifest_digest
      || [...installed.grants].sort().join("\0") !== grants || platform.supervisor.manifest(pluginId) !== manifest
      || !(frozen && isFrozenRegisteredManifest(manifest)) && JSON.stringify(manifest) !== declaration
      || platform.supervisor.contribution(pluginId) !== contribution || !contribution.views?.includes(view) || view.render !== render
      || JSON.stringify(view.descriptor) !== descriptor) throw new ActionError("actions.provider_changed", "Stage instance, declaration or grant changed", { text_key: "workbench.project.error.plugin-changed" });
  };
  assertCurrent();
  return { scope, entry: { manifest }, install_id: record.install_id, installation_generation: record.installation_generation,
    installation: identity, packaged: hasStoredPackage(record), producer: JSON.stringify([scope, identity.install_id, identity.installation_generation, identity.manifest_digest, grants]), view, assertCurrent };
}

/** Bind a side view to its own live contribution, including plugins with no main stage. */
export function runtimeSideView(platform: Parameters<typeof captureRuntimeStageOwner>[0], entry: StageEntry, viewId: string) {
  const declaration = entry.manifest.ui.views?.find(view => view.view_id === viewId && view.slot === "side");
  if (!declaration) return;
  const contribution = viewContributionId(entry.manifest, declaration);
  const owner = captureRuntimeStageOwner(platform, "project", entry, contribution);
  if (!owner) return;
  const sides = owner.view.descriptor.surfaces?.filter(item => item.target_slot_id === "workbench.side" && item.format === "declarative-html") ?? [];
  const surface = sides.find(item => item.surface_id === viewId) ?? (sides.length === 1 ? sides[0] : undefined);
  if (surface) return { owner, mount: { contribution_id: contribution, surface: surface.surface_id, target_slot_id: surface.target_slot_id } };
}

/** The owner of the stage, without reading its data or rendering it. */
export function runtimeStageOwner(state: ProjectPluginState, entry: StageEntry): { scope: RuntimeStageOwner["scope"]; owner?: RuntimeStageOwner } {
  const platform = projectPluginPlatform(state, entry.manifest.plugin_uuid);
  const project = captureRuntimeStageOwner(platform, "project", entry);
  return project ? { scope: "project", owner: project }
    : { scope: entry.manifest.runtime?.scope === "home" ? "home" : "project" };
}

/**
 * Bind one read the owner's Manifest declares for the person's page (a stage, object or subject-context read) and pin the provider of the
 * owner's selected half: the action must be the Manifest's only declaration of that id, a query that only reads, for the person.
 */
export async function pinOwnerRead(owner: RuntimeStageOwner, action: ActionDefinition, bind: (action: ActionDefinition, owner: RuntimeStageOwner) => BoundActionClient):
  Promise<{ client: BoundActionClient; pinned: ActionDefinition }> {
  owner.assertCurrent();
  if (owner.entry.manifest.actions?.filter(item => item.capability_id === action.capability_id).length !== 1 || action.operation !== "query"
    || action.action.effect !== "read" || !action.action.audiences.includes("user")) throw new ActionError("actions.input_invalid", "Expected one user read action in the page manifest", { text_key: "common.error.invalid" });
  const client = bind(action, owner), matches = (await client.discover()).filter(view => view.capability_id === action.capability_id
    && view.provider.plugin_id === owner.entry.manifest.plugin_uuid && view.provider.plugin_install_id === owner.install_id && (owner.scope === "home" ? !view.provider.project_id : Boolean(view.provider.project_id)));
  owner.assertCurrent();
  if (matches.length !== 1) throw new ActionError("actions.forbidden", "Plugin read provider no longer resolves uniquely", { text_key: "common.error.forbidden" });
  return { client, pinned: { ...action, provider_id: matches[0]!.provider.provider_id } };
}

/** Request-local stage-read refusals associated with a web view without changing its JSON payload. */
const stageReadErrors = new WeakMap<MolisWorkWebView, Readonly<Record<string, ActionError>>>();

export function setStageErrors(view: MolisWorkWebView, errors: Readonly<Record<string, ActionError>>): MolisWorkWebView {
  if (Object.keys(errors).length > 0) stageReadErrors.set(view, errors);
  return view;
}

export function stageErrorsOf(view: MolisWorkWebView): Readonly<Record<string, ActionError>> | undefined {
  return stageReadErrors.get(view);
}

/** Invoke exactly this actual owner's declaration and pin the provider of its selected half. */
export async function readRuntimeStageOwner(owner: RuntimeStageOwner, bind: (action: ActionDefinition, owner: RuntimeStageOwner) => BoundActionClient,
  input: Readonly<Record<string, string>>, object = false, optional = !object): Promise<unknown> {
  owner.assertCurrent();
  const manifest = owner.entry.manifest, action = object ? stageObjectAction(manifest) : stageDataAction(manifest);
  if (!action) { if (object) throw new ActionError("actions.missing", "Plugin did not declare an object reader", { text_key: "common.error.not-found" }); return undefined; }
  const { client, pinned } = await pinOwnerRead(owner, action, bind);
  const result = optional ? await optionalPluginQuery(client, pinned, input) : await lookingForArea(() => client.invoke(pinned, input));
  owner.assertCurrent();
  return result;
}

/** Resolve a stage by the running partition's UUID. Client bindings belong only to the build's own installation. */
export function stageEntryFor(state: ProjectPluginState, pluginId: string): StageEntry | undefined {
  const platform = projectPluginPlatform(state, pluginId);
  const manifest = platform?.supervisor.manifest(pluginId);
  if (!platform || !manifest || manifest.plugin_uuid !== pluginId) return undefined;
  const active = platform.supervisor.state(pluginId);
  const build = active?.install_id && !hasStoredPackage(platform.runtime.get(active.install_id)) && buildRegistration(manifest);
  return build ? { ...build, manifest } : { manifest };
}

function shownStageEntries(state: ProjectPluginState, showing: ReadonlySet<string>): StageEntry[] {
  return [...showing].flatMap(id => stageEntryFor(state, id) ?? []);
}

/** The running owners of the plugins a project page shows that have a stage, in the order the Host lists its plugins (GAS-01). */
export function shownRuntimeOwners(state: ProjectPluginState, shown: readonly string[]): RuntimeStageOwner[] {
  const showing = new Set(shown);
  const entries = shownStageEntries(state, showing);
  return entries.flatMap(entry => stageContributionId(entry.manifest) ? runtimeStageOwner(state, entry).owner ?? [] : []);
}

function preparedStageView(owner: RuntimeStageOwner, prefix = ""): PreparedStageView {
  const render = owner.view.render;
  return {
    producer: owner.producer,
    projection: owner.packaged ? installedStagePath(prefix, owner.entry.manifest.plugin_uuid, owner.installation) : undefined,
    get descriptor() { owner.assertCurrent(); return owner.view.descriptor; },
    render: render && (request => { owner.assertCurrent(); return render.call(owner.view, request); }),
    drawText(draw) {
      owner.assertCurrent();
      const reader = pluginViewText(owner.view);
      return reader ? runWithRegisteredText(reader, draw) : draw();
    },
  };
}

/** Choose once, read once, and keep only request-local guarded view references for later synchronous rendering. */
export async function readRuntimeStageData(state: ProjectPluginState, shown: readonly string[],
  bind: (action: ActionDefinition, owner: RuntimeStageOwner) => BoundActionClient, requests: Readonly<Record<string, Readonly<Record<string, string>>>> = {}, pageOwner?: RuntimeStageOwner,
  renderPackageDirectory?: (owner: RuntimeStageOwner, surfaces: readonly string[], data: unknown) => string, prefix = "") {
  const showing = new Set(shown), data: Record<string, unknown> = {}, views: Record<string, PreparedStageView | null> = {}, errors: Record<string, ActionError> = {};
  const panels: Record<string, string> = {};
  const entries = shownStageEntries(state, showing);
  for (const entry of entries) {
    if (!stageContributionId(entry.manifest)) continue;
    const selected = pageOwner?.entry.manifest.plugin_uuid === entry.manifest.plugin_uuid ? { scope: pageOwner.scope, owner: pageOwner } : runtimeStageOwner(state, entry);
    const key = `${selected.scope}:${entry.manifest.plugin_uuid}`, owner = selected.owner;
    views[key] = null;
    // The Home renderer uses this presence mark for installed packages and opens their own authorized page.
    if (!owner) continue;
    let directorySurfaces: string[];
    try {
      directorySurfaces = stageSurfaceDescriptors(owner.entry.manifest, owner.view)
        .filter(surface => surface.target_slot_id === "workbench.directory").map(surface => surface.surface_id);
    }
    catch (error) { hostLog.warn("plugins", "stage_surface_invalid", error, { plugin_id: entry.manifest.plugin_uuid }); continue; }
    // A hidden stage needs no data. Open pages read from the pinned provider when their frame becomes visible.
    if (!owner.view.render && owner !== pageOwner) {
      views[key] = preparedStageView(owner, prefix);
      continue;
    }
    const packageDocument = owner.packaged && owner.view.render;
    if (packageDocument && owner !== pageOwner && !(renderPackageDirectory && directorySurfaces.length)) continue;
    try {
      const result = await readRuntimeStageOwner(owner, bind, requests[entry.manifest.plugin_uuid] ?? {}, false, false);
      owner.assertCurrent();
      if (result === undefined && stageDataAction(owner.entry.manifest)) continue;
      if (result !== undefined && (!packageDocument || owner === pageOwner)) data[entry.manifest.plugin_uuid] = result;
      if (packageDocument) {
        if (renderPackageDirectory && directorySurfaces.length) {
          try { panels[entry.manifest.plugin_uuid] = renderPackageDirectory(owner, directorySurfaces, result); }
          catch (error) { hostLog.warn("plugins", "partition_stage_render_failed", error, { plugin_id: entry.manifest.plugin_uuid }); }
        }
        continue;
      }
      views[key] = preparedStageView(owner, prefix);
    } catch (error) {
      // A matched page or fragment answers its own read refusal. Other stages still only tolerate the expected absences.
      if (!(error instanceof ActionError) || (owner !== pageOwner && !["actions.forbidden", "actions.plugin_disabled", "actions.missing", "actions.provider_changed", "actions.input_invalid"].includes(error.code))) throw error;
      errors[entry.manifest.plugin_uuid] = error;
    }
  }
  return { data, views, errors, panels, entries };
}

/** Rank the project home cards by the shell's rail (ui-host's one placement rule), with one directory entry per shell key. */
export function projectHomeRailOrder(entries: PluginDirectory): ReadonlyMap<string, number> {
  const directory = [...new Map(entries.map(entry => [entry.plugin_id, entry])).values()];
  const registry = directoryRegistry(directory, directory.map(entry => entry.plugin_id));
  return new Map([...placedDirectoryViews(registry, "navigator"), ...stageOnlyDirectoryViews(registry)].map(({ id }, index) => [id, index]));
}
