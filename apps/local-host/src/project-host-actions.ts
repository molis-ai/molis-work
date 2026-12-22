import { ActionError, actionErrorFromAvailability, type ActionCallContext, type ActionDefinition, type ActionReference, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectClient, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { refuseCall, type ActionSelection, type CallReports } from "@molis-ai/molis-work-kernel";
import { inLanguagePreview, repeatingFailure } from "@molis-ai/molis-work-host-base";
import type { HostCapabilityHandler, LocalHost } from "./local-host.js";
import type { HostActionClient, HostSceneClient } from "./local-host-project-line.js";
import type { SurfaceInstallRegistry } from "./surface-installation.js";
import { prepareProjectActionDirectory, type ProjectPluginHost } from "./project-plugin-ports.js";
import { withPreparedActions } from "./plugin-actions-client.js";
import type { ShelfPart } from "./shelf-part.js";
import type { SystemFunctionsActions } from "./judgment-rules-actions.js";

/** What the Host's action entry reads of the Host it belongs to. */
export interface HostActionAccessPorts<Runtime> {
  readonly host: () => LocalHost<Runtime>;
  readonly reports: CallReports;
  readonly plugins: () => ProjectPluginHost;
  /** The project is used now: a partition a due entry woke without starting its platform stops counting as only woken. */
  wake(projectId: string): void;
  /** Throws once the Host is closing or closed. */
  assertRunning(): void;
  readonly shelf: () => ShelfPart | undefined;
  readonly systemFunctions: () => SystemFunctionsActions | undefined;
}

/**
 * The Host's action entry: the clients a caller acts through, the metadata it reads, and the preparation every call and every inspection
 * waits for first (the Home's own actions, then the project's plugins). A refused call is reported where a settled one is.
 */
export class HostActionAccess<Runtime> {
  /** Shelf's start, as each action call sees it: written when it starts failing and again once it has worked since. */
  private readonly shelfStart = repeatingFailure("shelf", "start_failed");

  constructor(private readonly ports: HostActionAccessPorts<Runtime>) {}

  /**
   * The seam a composition root wires in services this package must not depend on (the Agent Host above all, which drags a
   * vendored SDK behind it); a service nobody wired is simply not registered, which is what a Plugin then sees. A Host
   * capability is always an action (PG-035).
   */
  registerAction<Input, Output>(definition: ActionDefinition<Input, Output>, handler: HostCapabilityHandler<Runtime, Input, Output>): () => void {
    return this.ports.host().registerAction(definition, handler);
  }

  client(reference: LocalHostProjectReference): LocalHostProjectClient {
    return this.ports.host().client(reference);
  }

  /** `preparePlugins: false` skips project Runtime preparation and external MCP restoration; project Runtime actions may not be registered. Home actions are still prepared. */
  actionClient(reference: LocalHostProjectReference, preparePlugins = true): HostActionClient {
    return withPreparedActions(this.ports.host().actionClient(reference), async caller => {
      if (preparePlugins) await this.prepareProjectPlugins(reference, caller);
      caller.signal?.throwIfAborted();
      await this.prepareHomeActions();
    }, (caller, action, error) => refuseCall(this.ports.reports, caller, action, error));
  }

  syncActionClient(reference: LocalHostProjectReference) { return this.ports.host().syncActionClient(reference); }

  homeActionClient(): HostActionClient {
    return withPreparedActions(this.ports.host().homeActionClient(), () => this.prepareHomeActions(),
      (caller, action, error) => refuseCall(this.ports.reports, caller, action, error));
  }

  /** Registered declarations only: no Runtime preparation, availability policy or execution authority. */
  inspectActionMetadata(caller: ActionCallContext, reference?: LocalHostProjectReference, select?: ActionSelection) {
    return this.ports.host().inspectActionMetadata(caller, reference, select);
  }

  inspectOneActionMetadata(caller: ActionCallContext, action: ActionReference, reference?: LocalHostProjectReference) {
    return this.ports.host().inspectOneActionMetadata(caller, action, reference);
  }

  prepareActionReview(caller: ActionCallContext, view: ActionView, input: unknown, project?: LocalHostProjectReference, related?: ExactActionReference) { return this.ports.host().prepareActionReview(caller, view, input, project, related); }

  inspectSceneMetadata(caller: ActionCallContext, reference?: LocalHostProjectReference) { return this.ports.host().inspectSceneMetadata(caller, reference); }

  holdRequiredScene(caller: ActionCallContext, scene: { scene_id: string; version: number }, providerId: string, reference?: LocalHostProjectReference) {
    return this.ports.host().holdRequiredScene(caller, scene, providerId, reference);
  }

  /** Local caller construction needs the prepared providers' declarations, not an availability result it would discard. */
  async inspectPreparedActionMetadata(caller: ActionCallContext, reference?: LocalHostProjectReference) {
    await this.prepareInspection(caller, reference);
    return this.ports.host().inspectActionMetadata(caller, reference);
  }

  /** Settle a named call to a withdrawn offer after the transport has matched its name and checked its caller. */
  async refuseUnlistedAction(caller: ActionCallContext, project: LocalHostProjectReference | undefined,
    match: ActionSelection): Promise<void> {
    await this.prepareInspection(caller, project);
    const rows = this.ports.host().refusedActionViews(caller, project, match);
    const target = rows.length === 1 ? rows[0] : undefined;
    if (target) {
      const reference = { capability_id: target.capability_id, provider_id: target.provider.provider_id };
      await refuseCall(this.ports.reports, caller, reference, actionErrorFromAvailability(target.availability));
    }
  }

  /** O(1) metadata lookup for one action after preparing providers, without evaluating availability. */
  async inspectPreparedOneActionMetadata(caller: ActionCallContext, action: ActionReference, reference?: LocalHostProjectReference) {
    await this.prepareInspection(caller, reference);
    return this.ports.host().inspectOneActionMetadata(caller, action, reference);
  }

  async inspectActions(caller: ActionCallContext, reference?: LocalHostProjectReference) {
    await this.prepareInspection(caller, reference);
    return this.ports.host().inspectActions(caller, reference);
  }

  /**
   * The directory as the project's providers are registered now, none prepared first: for the ports a project's own start runs on (its installed
   * packages' catalog), where preparing the providers would wait on that same start (RAC-2621.1).
   */
  inspectRegisteredActions(caller: ActionCallContext, reference?: LocalHostProjectReference) {
    return this.ports.host().inspectActions(caller, reference);
  }

  private async prepareInspection(caller: ActionCallContext, reference?: LocalHostProjectReference): Promise<void> {
    caller.signal?.throwIfAborted();
    await this.prepareHomeActions();
    caller.signal?.throwIfAborted();
    if (reference) await this.prepareProjectPlugins(reference, caller);
    caller.signal?.throwIfAborted();
  }

  private async prepareProjectPlugins(reference: LocalHostProjectReference, caller: ActionCallContext): Promise<void> {
    caller.signal?.throwIfAborted();
    if (caller.project_id !== reference.project_id.trim()) throw new ActionError("actions.scope_mismatch", "Call context does not match the project", { text_key: "common.error.forbidden" });
    this.ports.wake(reference.project_id.trim());
    return prepareProjectActionDirectory(this.ports.plugins(), reference, caller.signal);
  }

  async prepareHomeActions(): Promise<void> {
    this.ports.assertRunning();
    if (inLanguagePreview()) return;
    // An action of another owner still runs when Shelf failed to start; the failure is written once (and again after a
    // start that worked), so a call refused as 「能力未注册」 has its cause in the Host log, not only on Shelf's page.
    await this.ports.shelf()?.ready().then(() => this.shelfStart.worked("shelf"), error => this.shelfStart.failed("shelf", error));
    this.ports.assertRunning();
    this.ports.systemFunctions()?.refresh();
  }

  sceneClient(reference?: LocalHostProjectReference): HostSceneClient {
    const client = this.ports.host().sceneClient(reference);
    const refresh = () => this.prepareHomeActions();
    return {
      discoverScenes: async (caller, judgment, sceneRef) => { await refresh(); return client.discoverScenes(caller, judgment, sceneRef); },
      discoverScenesFor: async (caller, judgments, selection) => { await refresh(); return client.discoverScenesFor(caller, judgments, selection); },
      usages: async (caller, judgment) => { await refresh(); return client.usages(caller, judgment); },
      targets: async (caller, judgment, selection) => { await refresh(); return client.targets(caller, judgment, selection); },
      bind: async (caller, binding, options) => { await refresh(); return client.bind(caller, binding, options); },
      runScene: async (caller, scene, id, event) => { await refresh(); return client.runScene(caller, scene, id, event); },
    };
  }

  actionRegistry(reference?: LocalHostProjectReference): SurfaceInstallRegistry {
    return this.ports.host().actionRegistry(reference);
  }
}
