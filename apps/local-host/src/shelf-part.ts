import { ActionError, type ActionClient, type ActionRegistryPort, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginContribution, PluginDefinition, PluginInstanceRecord, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createShelfPart } from "@molis-ai/molis-work-module-shelf/surface";
import {
  assertContributionMatchesManifest, assertPluginActionCurrent, createActivationContext, currentPluginInvocation, offeredManifest, onPluginActivationRevoked, outsidePluginAction, pluginActivationOpen,
  pluginActionProvider, pluginLocaleReader, pluginManifestDigest, PluginRouteRouter, resolveActionProviderId, StoppedServiceCalls,
  type PluginActiveInstance, type PluginHostLifecycle, type PluginServicePermits,
} from "@molis-ai/molis-work-plugin-runtime";
import { homeKey } from "@molis-ai/molis-work-storage";
import { UiHost, createPluginUiClient } from "@molis-ai/molis-work-ui-host";
import { artifactProducerSources, copyOutTypes } from "./artifact-type-registry.js";
import { pluginCatalogFor, pluginHomeFor } from "./home-side.js";
import { projectWorkspaceContext } from "./mcp-authority.js";
import { SHELF_SURFACE } from "./platform-sync-catalog.js";
import { commandFromPluginPage, pluginHostActions } from "./plugin-actions-client.js";
import { heldPermissions, issuePluginCaller } from "./plugin-callers.js";
import { homePluginArtifactsFor, type HomeProjectArtifactStores } from "./home-plugin-artifacts.js";
import { pluginTextFor } from "./plugin-host-services.js";
import { registerPluginAgentDefinitions } from "./plugin-instructions.js";
import { pluginInteractionFor } from "./plugin-agent-service.js";
import { pluginMaterialsFor } from "./plugin-local-tools-service.js";
import { pluginModelFor } from "./plugin-model-service.js";
import { assertOwnerFilesEntries } from "./plugin-owner-files.js";
import { pluginPageActions } from "./plugin-actions-client.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { pluginPageFiles } from "./plugin-owner-files.js";
import { pluginProjectsFor } from "./plugin-local-tools-service.js";
import { refreshOnDelivery } from "./plugin-route-operations.js";
import { pluginOwnerFilesFor } from "./plugin-owner-files.js";
import { servicesUntilStopped } from "./plugin-database-client.js";
import { registeredPluginLocaleFiles } from "./preinstalled-packages.js";
import { syncActivation } from "./sync-activation.js";
import { inLanguagePreview, languagePreviewUnavailable, runWithPluginText } from "@molis-ai/molis-work-host-base";

/** Shelf's installation generation: a fixed identity, since nothing installs, upgrades or reinstalls it. */
export const SHELF_INSTALLATION_GENERATION = "platform-part";

/** What a started Shelf holds while it runs, released together when the Host closes or the start fails. */
interface ShelfRun {
  readonly context: PluginStartContext;
  readonly contribution: PluginContribution;
  readonly instance: PluginActiveInstance;
  release(): void;
}

/**
 * Shelf, the platform part the Host mounts itself (44B, decision 66; 113-4): started once, lazily, with a fixed platform identity and no
 * plugin lifecycle. Its record lives in memory only (install id = its `system.` id, a fixed generation, every permission its Manifest
 * declares, running): no install row, consent, supervisor, upgrade, switch-off, uninstall or retry. Its code is still a `PluginDefinition`
 * (`createShelfPart`), its module interface over the platform services it uses: its files, the model, materials, the open projects' 成果,
 * the action client, page refresh, sync, its words and its page's actions. Its actions are registered once with the Host's action registry
 * (`pluginActionProvider`) and withdrawn when the Host closes; its routes are served by `shelf-part-http.ts`.
 */
export class ShelfPart {
  readonly manifest: PluginManifest = SHELF_SURFACE.manifest;
  readonly record: PluginInstanceRecord;
  /** The Home this part runs in, for its page and the routes under a project's path. */
  readonly homeDirectory: string;
  private run?: ShelfRun;
  private opening?: Promise<ShelfRun>;
  private failure?: unknown;
  private closed = false;
  /** Service calls its code made after it stopped, each doing nothing (BL-411). */
  private readonly stoppedCalls = new StoppedServiceCalls();
  /**
   * What the route router, the sync and words readers and the permission service read: Shelf enabled and running, or nothing. `ensureStarted`
   * starts it; every other read is passive.
   */
  readonly lifecycle: PluginHostLifecycle & { grantsOf(pluginId: string): readonly string[] | undefined };

  constructor(private readonly options: { home: string; actorId: string; registry: ActionRegistryPort; client: ActionClient;
    ownerClosing?(): boolean; projectArtifacts?: HomeProjectArtifactStores;
    servicePermits?: PluginServicePermits; recordEnabledConsent?(manifest: PluginManifest): Promise<void> }) {
    this.homeDirectory = options.home;
    const at = new Date().toISOString(), manifest = this.manifest;
    this.record = Object.freeze({ install_id: manifest.plugin_uuid, installation_generation: SHELF_INSTALLATION_GENERATION, plugin_id: manifest.plugin_uuid,
      publisher_id: manifest.publisher?.publisher_id ?? "",
      manifest_digest: pluginManifestDigest(manifest), deployment: "local" as const, selected_entrypoint: manifest.entrypoints[0]?.entrypoint ?? "",
      grants: Object.freeze(manifest.permissions.map(item => item.permission)) as string[], execution: "host" as const,
      state: "running" as const, recovery_count: 0, last_error_code: null, installed_at: at, updated_at: at, uninstalled_at: null, retain_private_data: true });
    const own = (pluginId: string) => pluginId === manifest.plugin_uuid;
    // What it holds is the permission service's answer (`servicePermits`), the same its services read; a Host given none, what it declares.
    const holds = (permission: string) => this.options.servicePermits ? this.options.servicePermits(this.record, permission) : this.record.grants.includes(permission);
    this.lifecycle = {
      manifest: pluginId => own(pluginId) ? manifest : undefined,
      contract: () => undefined,
      generation: pluginId => own(pluginId) && this.live() ? 1 : undefined,
      installation: pluginId => own(pluginId) && this.live()
        ? { install_id: this.record.install_id, installation_generation: this.record.installation_generation, manifest_digest: this.record.manifest_digest, running: true, holds }
        : undefined,
      enabledPluginIds: () => this.active() ? [manifest.plugin_uuid] : [],
      activeInstance: pluginId => own(pluginId) && this.live() ? this.run?.instance : undefined,
      ensureStarted: async pluginId => own(pluginId) ? (await this.ready(), this.lifecycle.activeInstance!(pluginId)) : undefined,
      grantsOf: pluginId => own(pluginId) && this.active() ? this.record.grants : undefined,
    };
  }

  /** Starts Shelf once; concurrent callers share the start. A failed start is reported to its callers and tried again on the next call. */
  async ready(): Promise<void> {
    if (this.closed) throw new ActionError("actions.plugin_unavailable", "Shelf closed", { text_key: "common.error.unavailable" });
    if (this.run) return;
    if (inLanguagePreview() && !this.opening) throw languagePreviewUnavailable();
    this.opening ??= this.start().then(run => {
      this.run = run; this.failure = undefined;
      return run;
    }, error => {
      this.failure = error; this.opening = undefined;
      throw error;
    });
    await this.opening;
  }

  /** Why the last start failed, while it has not started since. */
  startFailure(): unknown { return this.run ? undefined : this.failure; }

  /** Shelf's record while it runs: an installation id it answers to is its own id. */
  installation(id: string): PluginInstanceRecord | null {
    return this.live() && id === this.record.install_id ? this.record : null;
  }

  /** Shelf's Manifest when the plugin id is its own. */
  manifestOf(pluginId: string): PluginManifest | undefined {
    return pluginId === this.manifest.plugin_uuid ? this.manifest : undefined;
  }

  /** Shelf's record as the one Home-level installation a caller's authority may name, while it runs. */
  records(): readonly PluginInstanceRecord[] { return this.live() ? [this.record] : []; }

  /** The running contribution: its views, actions and routes. */
  contribution(): PluginContribution | null { return this.live() ? this.run!.contribution : null; }

  /** The route router over Shelf's declared routes. */
  router(): PluginRouteRouter { return new PluginRouteRouter(this.lifecycle, [this.manifest]); }

  async close(): Promise<void> {
    this.closed = true;
    const opening = this.opening;
    this.opening = undefined;
    try { await opening; } catch { /* A failed start was reported to its callers and released there. */ }
    const run = this.run;
    this.run = undefined;
    run?.release();
  }

  private live(): boolean { return !!this.run && !this.closed && !this.options.ownerClosing?.(); }

  /** Live or currently starting (not closed/closing): lets the permission service authorize Shelf's own `start()`. */
  private active(): boolean { return (!!this.run || !!this.opening) && !this.closed && !this.options.ownerClosing?.(); }

  private async start(): Promise<ShelfRun> {
    const { home: homeDirectory, actorId } = this.options, home = pluginHomeFor(homeDirectory), record = this.record;
    const definition: PluginDefinition = createShelfPart(), manifest = definition.manifest;
    assertOwnerFilesEntries([{ definition }], home);
    await this.options.recordEnabledConsent?.(manifest);
    const activation = createActivationContext(record, definition, resolveActionProviderId(record), home.startedAt, this.options.servicePermits, homeKey(homeDirectory));
    const context = activation.context;
    let active = true, stopped = false;
    const releases: Array<() => void> = [];
    const release = () => {
      active = false; stopped = true;
      activation.revoke();
      const failures: unknown[] = [];
      for (const step of releases.reverse()) { try { step(); } catch (error) { failures.push(error); } }
      if (failures.length) throw new AggregateError(failures, "Shelf service cleanup failed");
    };
    try {
      const assertActive = () => { if (!active || this.closed || this.options.ownerClosing?.()) throw new ActionError("actions.forbidden", "Shelf stopped", { text_key: "common.error.forbidden" }); };
      const authorize = (permission: string) => {
        assertActive();
        try { context.requireGrant(permission); } catch (error) {
          throw errorCode(error) === "plugin.grant_denied" ? new ActionError("actions.forbidden", "Shelf grant revoked", { text_key: "workbench.mcp-access.access-revoked" }) : error;
        }
      };
      const authorized = { ...context, requireGrant: authorize };
      const localePacks = pluginLocaleReader(manifest, registeredPluginLocaleFiles(SHELF_SURFACE.package_name, manifest));
      const withdrawText = pluginTextFor({ localePacks: () => localePacks }, definition, context);
      if (withdrawText) releases.push(withdrawText);
      const ui = createPluginUiClient(new UiHost(), context, manifest, { invalidate: target => {
        assertPluginActionCurrent(context);
        if (!active) return;
        const pages = pluginPagesFor(homeDirectory), live = pages.refreshOwner(manifest.plugin_uuid, null);
        if (live) pages.events.invalidate(live.owner, target, commandFromPluginPage(currentPluginInvocation()?.caller ?? {}, context.plugin_id)?.origin_page);
      }, active: () => active && !this.closed });
      releases.push(() => ui.dispose());
      // Shelf's files are the Home's `plugin-files/system.shelf/` (S-64), its Manifest's `owner_files`.
      const ownerFiles = pluginOwnerFilesFor({ home: { directory: homeDirectory }, project_id: null }, definition, { install_id: record.install_id, installation_generation: record.installation_generation, requireGrant: authorize }, assertActive);
      const withdrawDefinitions = registerPluginAgentDefinitions(home, definition, record.install_id);
      if (withdrawDefinitions) releases.push(withdrawDefinitions);
      const caller = Object.freeze({ plugin_id: manifest.plugin_uuid, install_id: record.install_id, actor_id: actorId, project_id: null,
        declaration: structuredClone({ manifest, prompt_bodies: definition.prompt_bodies }), assertActive });
      releases.push(issuePluginCaller(caller, heldPermissions(manifest, context.grants), permission => {
        try { outsidePluginAction(() => context.requireGrant(permission)); return true; } catch { return false; }
      }));
      const model = pluginModelFor(home, definition, authorized, assertActive);
      const projects = pluginProjectsFor(authorized, homeDirectory, assertActive);
      const materials = pluginMaterialsFor(home, definition, authorized, assertActive, null);
      // Shelf takes text out of projects: it reads what producers mark `copy_out`, never a list of plugin types (44B review P-07).
      const artifacts = homePluginArtifactsFor(manifest, authorized, this.options.projectArtifacts, assertActive, () => copyOutTypes(artifactProducerSources(undefined, homeDirectory)));
      const actions = pluginHostActions(authorized, manifest, { client: this.options.client, actor_id: actorId, assertActive, pluginCaller: caller });
      const hosted: PluginStartContext = Object.freeze({ ...authorized, ...(home.startedAt ? { host_started_at: home.startedAt } : {}), actor_id: actorId,
        sync: syncActivation(homeDirectory, manifest, authorized, assertActive, SHELF_SURFACE.syncDocuments), services: Object.freeze({
          ui: ui.client, interaction: pluginInteractionFor(manifest), ...(ownerFiles ? { ownerFiles: ownerFiles.client } : {}), ...(model ? { model } : {}),
          ...(projects ? { projects } : {}), ...(materials ? { materials } : {}), ...(artifacts ? { artifacts } : {}), ...(actions ? { actions } : {}),
        }) });
      releases.push(pluginPagesFor(homeDirectory).connect({ manifest, provider_id: context.provider_id, install_id: record.install_id, instance: context, project_id: null, actor_id: actorId,
        resolveFiles: ownerFiles && manifest.owner_files ? pluginPageFiles(ownerFiles.base, manifest.owner_files, authorize) : undefined,
        invoke: pluginPageActions(manifest, authorized, { client: this.options.client, actions, caller, provider: context.provider_id,
          workspace: projectId => projectWorkspaceContext(pluginCatalogFor(homeDirectory), homeDirectory, projectId) }),
        assertCurrent: permission => permission ? authorize(permission) : assertActive() }));
      const given = servicesUntilStopped(hosted, () => stopped, this.stoppedCalls);
      const started = await runWithPluginText(context, () => definition.start(given));
      // What it starts with is exactly what its Manifest declares, as for any plugin's start (redemption).
      assertContributionMatchesManifest(manifest, started);
      const contribution = refreshOnDelivery(started, manifest, given, null, pluginPagesFor(homeDirectory));
      releases.push(this.options.registry.registerProvider(pluginActionProvider(offeredManifest(manifest, contribution), contribution, context, context.provider_id, undefined, {
        record: () => this.installation(record.install_id), live: () => active && this.live(), checkGrant: authorize, ownerActorId: actorId })));
      const source = Object.freeze({ manifest, activation: context });
      const instanceActive = () => active && this.live();
      // Stopping the Shelf (its own stop, its Home closing) ends this activation first: a watcher hears it then, with no timer.
      const watch = (stopped: () => void) => {
        let open = true;
        const end = onPluginActivationRevoked(context, () => {
          if (!open || instanceActive() && pluginActivationOpen(context)) return;
          open = false; end(); stopped();
        });
        return () => { if (open) { open = false; end(); } };
      };
      const instance: PluginActiveInstance = { install_id: record.install_id, active: instanceActive, watch, contribution, source: () => active ? source : undefined };
      return { context, contribution, instance, release };
    } catch (error) {
      try { release(); } catch (cleanup) { throw new AggregateError([error, cleanup], "Shelf startup and cleanup failed"); }
      throw error;
    }
  }
}
