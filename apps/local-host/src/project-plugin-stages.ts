import { renderStagePage, stageContributionId, stageDataAction, stageDataInput, stageObjectAction, stageOpeningView, stageSurfaceDescriptors, viewContributionId, type PluginRestartOffer, type PreparedStageView, type RenderedStagePage, type UnavailablePluginStage } from "@molis-ai/molis-work-app-workbench";
import { wayBackFrom } from "./plugin-version-open.js";
import { ActionError, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiPageContribution, UiRenderRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { isFrozenRegisteredManifest, type PluginRuntime, type PluginSupervisor, type PluginSupervisorState } from "@molis-ai/molis-work-plugin-runtime";
import { stageRequestParams, type DeclaredPageRouteMatch } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { directoryRegistry, placedDirectoryViews, stageOnlyDirectoryViews, type PluginDirectory } from "@molis-ai/molis-work-ui-host";
import { describePluginTablesRefusal } from "./home-stores.js";
import { hasPackage } from "./installed-release.js";
import { installedManifestMatches, installedStageIdentity, installedStagePath, runningInstallationMatches } from "./installed-stage-identity.js";
import type { PluginPlatform } from "./plugin-platform.js";
import type { LocalProjectDatabase } from "./project-database-schema.js";
import { projectPluginPlatform, projectPluginProblem, type ProjectPluginState } from "./project-plugin-state.js";
import { pluginDisplayName } from "./ui-text-provider.js";
import { lookingForArea, type MolisWorkWebView } from "./web-routing.js";

/**
 * A shown plugin's stage: the Manifest it runs with. Its page is framed from its package (`/plugins/<id>`, 129-6 ④a), preinstalled or
 * installed by the person alike.
 */
export interface StageEntry { readonly manifest: PluginManifest }

/**
 * What each shown plugin's stage is given of the request (T-116): the parameters its `stage_data.input` names, taken from the match of the
 * page route that plugin's own Manifest declares, by plugin UUID. Another plugin's route, an unmatched path and a match with a refused
 * parameter give nothing; a parameter the stage does not name, or the route does not declare, is never here. No plugin is named.
 */
export function declaredStageRequests(shown: readonly string[], match: (DeclaredPageRouteMatch & Pick<StageEntry, "manifest">) | null): Record<string, Readonly<Record<string, string>>> {
  if (!match || match.rejected || match.plugin_id !== match.manifest.plugin_uuid || !shown.includes(match.plugin_id)) return {};
  const input = stageDataInput(match.manifest);
  return input ? { [match.plugin_id]: stageRequestParams(input, match.params) } : {};
}

/** Locate the first declared main surface on this running contribution. */
export function projectHomeStageLocation(manifest: PluginManifest, contribution: UiPageContribution) {
  const view = stageOpeningView(manifest);
  if (!view) return undefined;
  const name = view.stage_surfaces?.[0] ?? "workbench";
  const main = contribution.descriptor.surfaces?.find(surface => surface.surface_id === name
    && surface.target_slot_id === "workbench.main" && surface.format === "declarative-html");
  return main && { view_id: view.view_id, surface: main.surface_id };
}

interface StagePlacementOptions {
  page_owner?: string;
  routePrefix?: string;
  /** Exact contribution/surface pairs another stage path has already drawn. */
  drawn: ReadonlyArray<Pick<UiRenderRequest, "contribution_id" | "surface">>;
  /** Prepared once before reads; each wrapper retains its actual running owner. */
  views?: Readonly<Record<string, PreparedStageView | null>>;
  stage_request?: MolisWorkWebView["stage_request"];
  stage_data?: MolisWorkWebView["stage_data"];
  /** The Home the library is in: with it, a plugin whose tables an upgrade left behind gets the upgrade card (U3 §2.4). */
  homeDirectory?: string;
  directory?: PluginDirectory;
}

/**
 * The one stage path of a project page, for every plugin (129-6 ④a): a running owner supplies its declared surfaces, each framed from its
 * package; a member that is not live keeps its place with the unavailable page that says why (W5-06). Missing or invalid surfaces get the
 * same unavailable page in every installation.
 */
export function renderPartitionPluginStages(state: ProjectPluginState, store: LocalProjectDatabase, entries: readonly StageEntry[], options: StagePlacementOptions) {
  const html: string[] = [];
  const surfaces: Array<Pick<UiRenderRequest, "contribution_id" | "surface">> = [];
  let page: RenderedStagePage | undefined;
  const unavailable: UnavailablePluginStage[] = [];
  for (const entry of entries) {
    const key = `project:${entry.manifest.plugin_uuid}`;
    const prepared = options.views ? options.views[key] : undefined;
    const stage = runtimeStage(state, store, entry, options, prepared);
    if ("html" in stage) {
      if (stage.page) page = stage.page;
      if (stage.html) html.push(stage.html);
      surfaces.push(...stage.surfaces);
    } else unavailable.push(stage);
  }
  return { html, surfaces, unavailable, ...(page ? { page } : {}) };
}

function runtimeStage(
  state: ProjectPluginState,
  store: LocalProjectDatabase,
  entry: StageEntry,
  options: StagePlacementOptions,
  prepared: PreparedStageView | null | undefined,
): ReturnType<typeof renderStagePage> | UnavailablePluginStage {
  const { homeDirectory, drawn } = options;
  const pluginId = entry.manifest.plugin_uuid;
  const stageLabel = options.directory?.find(item => item.plugin_id === pluginId)?.name ?? pluginDisplayName(entry.manifest, null);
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
    if (upgrade) return { ...unavailableStage(state, entry, homeDirectory, "", stageLabel), restart: null,
      upgrade: { title: stageLabel, reason: upgrade.reason, diagnostic_id: upgrade.diagnostic_id, reload_href: partitionCode && upgrade.reason === "structure_mismatch" ? objectLinkAt(options.routePrefix ?? ".", { surface: entry.manifest.plugin_uuid }) : null } };
    return unavailableStage(state, entry, homeDirectory, projectPluginProblem(state, pluginId)?.reason
      ?? uiText.text(active?.status === "starting" ? "workbench.project-plugin-stages.starting" : running
        ? "workbench.project-plugin-stages.plugin-running-but-has-not-provided-page" : "workbench.project-plugin-stages.plugin-not-running"), stageLabel);
  }
  const owner = options.views ? undefined : captureRuntimeStageOwner(platform, "project", entry);
  const view = prepared ?? (owner && preparedStageView(owner));
  if (!view) return unavailableStage(state, entry, homeDirectory, uiText.text("workbench.project-plugin-stages.plugin-page-not-registered"), stageLabel);
  try {
    return renderStagePage(owner?.entry.manifest ?? entry.manifest, view, {
      rendered: drawn, page_owner: options.page_owner, stage_request: options.stage_request, stage_data: options.stage_data,
      producer: view.producer, projection: view.projection,
      title: stageLabel,
    });
  } catch (error) {
    hostLog.warn("plugins", "project_stage_failed", error, { plugin_id: pluginId });
    return unavailableStage(state, entry, homeDirectory, uiText.text("workbench.project-plugin-stages.plugin-page-could-not-be-loaded"), stageLabel);
  }
}

/**
 * The placeholder says why (the supervisor's status, code and message) and, when the person can do something about it, offers it
 * (W5-06 余项 3, BL-430). The Host decides the offer from the instance, never from the page: the shell's button only names it.
 */
function unavailableStage(state: ProjectPluginState, entry: StageEntry, homeDirectory: string | undefined, reason: string, label = pluginDisplayName(entry.manifest, null)): UnavailablePluginStage {
  const pluginId = entry.manifest.plugin_uuid, platform = projectPluginPlatform(state, pluginId), active = platform?.supervisor.state(pluginId);
  return { surface: entry.manifest.plugin_uuid, label, reason, scope: "project", plugin_id: pluginId,
    ...(active && active.status !== "running" && active.code !== "plugin.revoked" ? { status: active.status, code: active.code } : {}), restart: restartOffer(platform, active), ...(active?.status === "starting" ? {} : wayBackFrom(homeDirectory, pluginId)) };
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
export function captureRuntimeStageOwner(
  platform: { runtime: PluginRuntime; supervisor: PluginSupervisor } | undefined | null,
  scope: RuntimeStageOwner["scope"],
  entry: StageEntry,
  contributionId = stageContributionId(entry.manifest),
): RuntimeStageOwner | undefined {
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
  const descriptor = JSON.stringify(view.descriptor), declaration = frozen ? "" : JSON.stringify(manifest), grants = [...record.grants].sort().join("\0");
  const assertCurrent = () => {
    const now = platform.supervisor.state(pluginId), installed = platform.runtime.get(record.install_id);
    const currentSource = platform.supervisor.activeInstance(pluginId)?.source?.();
    if (!currentSource || !runningInstallationMatches(installed, currentSource) || installed.plugin_id !== pluginId || now?.status !== "running" || now.install_id !== identity.install_id
      || installed.installation_generation !== identity.installation_generation || installed.manifest_digest !== identity.manifest_digest
      || [...installed.grants].sort().join("\0") !== grants || platform.supervisor.manifest(pluginId) !== manifest
      || !(frozen && isFrozenRegisteredManifest(manifest)) && JSON.stringify(manifest) !== declaration
      || platform.supervisor.contribution(pluginId) !== contribution || !contribution.views?.includes(view)
      || JSON.stringify(view.descriptor) !== descriptor) throw new ActionError("actions.provider_changed", "Stage instance, declaration or grant changed", { text_key: "workbench.project.error.plugin-changed" });
  };
  assertCurrent();
  return { scope, entry: { manifest }, install_id: record.install_id, installation_generation: record.installation_generation,
    installation: identity, packaged: hasPackage(record), producer: JSON.stringify([scope, identity.install_id, identity.installation_generation, identity.manifest_digest, grants]), view, assertCurrent };
}

/** The places beside the main stage a plugin may draw in: the side panel, its settings page, and the person's home. */
export type PanelSlot = "side" | "settings" | "home";

/** Auxiliary views bind their own live contribution, including plugins without a main stage. */
export function runtimePanelView(platform: Parameters<typeof captureRuntimeStageOwner>[0], entry: StageEntry, slot: PanelSlot, viewId: string) {
  const declaration = entry.manifest.ui.views?.find(view => view.view_id === viewId && view.slot === slot);
  if (!declaration) return;
  const contribution = viewContributionId(entry.manifest, declaration);
  const owner = captureRuntimeStageOwner(platform, "project", entry, contribution);
  if (!owner || slot === "settings" && owner.view.descriptor.kind !== "settings-page") return;
  const target_slot_id = `workbench.${slot}` as const;
  const panels = owner.view.descriptor.surfaces?.filter(item => item.target_slot_id === target_slot_id && item.format === "declarative-html") ?? [];
  const surface = panels.find(item => item.surface_id === viewId) ?? (panels.length === 1 ? panels[0] : undefined);
  if (surface) return { owner, mount: { contribution_id: contribution, surface: surface.surface_id, target_slot_id } };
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
export async function pinOwnerRead(
  owner: RuntimeStageOwner,
  action: ActionDefinition,
  bind: (action: ActionDefinition, owner: RuntimeStageOwner) => BoundActionClient,
): Promise<{ client: BoundActionClient; pinned: ActionDefinition }> {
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
export async function readRuntimeStageOwner(
  owner: RuntimeStageOwner,
  bind: (action: ActionDefinition, owner: RuntimeStageOwner) => BoundActionClient,
  input: Readonly<Record<string, string>>,
  object = false,
): Promise<unknown> {
  owner.assertCurrent();
  const manifest = owner.entry.manifest, action = object ? stageObjectAction(manifest) : stageDataAction(manifest);
  if (!action) { if (object) throw new ActionError("actions.missing", "Plugin did not declare an object reader", { text_key: "common.error.not-found" }); return undefined; }
  const { client, pinned } = await pinOwnerRead(owner, action, bind);
  const result = await lookingForArea(() => client.invoke(pinned, input));
  owner.assertCurrent();
  return result;
}

/** Resolve a stage by the running partition's UUID: the Manifest its instance runs with, whatever installed it. */
export function stageEntryFor(state: ProjectPluginState, pluginId: string): StageEntry | undefined {
  const platform = projectPluginPlatform(state, pluginId);
  const manifest = platform?.supervisor.manifest(pluginId);
  if (!platform || !manifest || manifest.plugin_uuid !== pluginId) return undefined;
  return { manifest };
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
  return {
    producer: owner.producer,
    projection: owner.packaged ? installedStagePath(prefix, owner.entry.manifest.plugin_uuid, owner.installation) : undefined,
    get descriptor() { owner.assertCurrent(); return owner.view.descriptor; },
  };
}

/**
 * Bind the available frames but only read the declared route owner for its shell presentation. `entries` are the stages the page places:
 * every live one, and every member this partition runs that is not live, which keeps its place with the page that says why (W5-06).
 */
export async function readRuntimeStageData(
  state: ProjectPluginState,
  shown: readonly string[],
  bind: (action: ActionDefinition, owner: RuntimeStageOwner) => BoundActionClient,
  requests: Readonly<Record<string, Readonly<Record<string, string>>>> = {},
  pageOwner?: RuntimeStageOwner,
  prefix = "",
) {
  const showing = new Set(shown), data: Record<string, unknown> = {}, views: Record<string, PreparedStageView | null> = {}, errors: Record<string, ActionError> = {};
  const entries: StageEntry[] = [], runs = new Set(state.plugins);
  for (const entry of shownStageEntries(state, showing)) {
    if (!stageContributionId(entry.manifest)) continue;
    const selected = pageOwner?.entry.manifest.plugin_uuid === entry.manifest.plugin_uuid ? { scope: pageOwner.scope, owner: pageOwner } : runtimeStageOwner(state, entry);
    const key = `${selected.scope}:${entry.manifest.plugin_uuid}`, owner = selected.owner;
    views[key] = null;
    if (!owner) {
      if (runs.has(entry.manifest.plugin_uuid)) entries.push(entry);
      continue;
    }
    entries.push(entry);
    try { stageSurfaceDescriptors(owner.entry.manifest, owner.view); }
    catch (error) { hostLog.warn("plugins", "stage_surface_invalid", error, { plugin_id: entry.manifest.plugin_uuid }); continue; }
    if (owner === pageOwner) {
      const id = entry.manifest.plugin_uuid;
      try {
        const result = await readRuntimeStageOwner(owner, bind, requests[id] ?? {});
        owner.assertCurrent();
        if (result === undefined && stageDataAction(owner.entry.manifest)) continue;
        if (result !== undefined) data[id] = result;
      } catch (error) {
        if (!(error instanceof ActionError)) throw error;
        errors[id] = error;
        continue;
      }
    }
    views[key] = preparedStageView(owner, prefix);
  }
  return { data, views, errors, entries };
}

/** Rank the project home cards by the shell's rail (ui-host's one placement rule), with one directory entry per shell key. */
export function projectHomeRailOrder(entries: PluginDirectory): ReadonlyMap<string, number> {
  const directory = [...new Map(entries.map(entry => [entry.plugin_id, entry])).values()];
  const registry = directoryRegistry(directory, directory.map(entry => entry.plugin_id));
  return new Map([...placedDirectoryViews(registry, "navigator"), ...stageOnlyDirectoryViews(registry)].map(({ id }, index) => [id, index]));
}
