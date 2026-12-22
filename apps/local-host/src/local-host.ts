import { hostErrors } from "@molis-ai/molis-work-host-base";
import { withSceneConfigurationActions } from "./judgment-rules-actions.js";
import { HomeLine } from "./home-storage-lifetime.js";
import type {
  HostCapabilityDescriptor,
  HostSceneDescriptor,
  LocalHostProjectClient,
  LocalHostProjectReference,
  LocalHostStatus,
} from "@molis-ai/molis-work-contracts/platform/app-host";
import { ActionService, callerSees, inDirectoryPass, refuseCall, providerReplaced, referenceError, registeredActionMetadata, registeredOneActionMetadata, resolutionAvailability, resolveAction, type ActionSelection, type CallReports, type CapabilityRegistry, type RetainedActionDirectory } from "@molis-ai/molis-work-kernel";
import { ActionError, bindActionHandler, requireSynchronous, SUBJECT_OFFERS_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_TYPE, type SyncActionClient, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionReference,
  type ActionProviderRegistration, type ActionView, type ActionSceneDefinition, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostBoundSession } from "@molis-ai/molis-work-plugin-sdk";
import { dependencyCaller, verifiedCaller } from "./plugin-callers.js";
import { HostAvailability } from "./local-host-availability.js";
import { LocalHostRuntimeBase, normalizeReference, runsBesideLine, type HostActionClient, type HostCapabilityHandler, type HostSceneClient, type LocalHostOptions, type ProjectLine } from "./local-host-project-line.js";
import { admitSyncCall, callSignal, createSceneClient, createSyncActionClient, hostAuthorityContext, snapshotCaller, type SceneHost, type SyncClientHost } from "./local-host-scenes.js";
import { isMcpToolCapability } from "@molis-ai/molis-work-service-connectors";
import { HOST_PROVIDER_ID } from "./local-provider-permissions.js";
import type { SurfaceInstallRegistry } from "./surface-installation.js";

export type { ActionAvailabilityPolicy, HostCapabilityHandler, LocalHostOptions, LocalHostRuntimeFactory } from "./local-host-project-line.js";

interface ProjectActionClient extends HostActionClient {
  discoverRetained(caller: ActionExecutionContext): Promise<RetainedActionDirectory>;
}

interface HostRegistryContext<Runtime> {
  readonly capabilities: CapabilityRegistry<ActionCallContext>;
  readonly actionService: ActionService;
  readonly line: ProjectLine<Runtime>;
  readonly options: LocalHostOptions<Runtime>;
  readonly globalActionDisposers: Set<() => void>;
  readonly catalogProjectActions: WeakSet<HostCapabilityDescriptor>;
  assertRunning(): void;
  running(): boolean;
  sceneClient(reference?: LocalHostProjectReference): HostSceneClient;
}

interface HostClientContext<Runtime> extends HostRegistryContext<Runtime> {
  readonly instanceId: string;
  readonly reports: CallReports;
  readonly availability: HostAvailability;
  readonly homeLine: HomeLine;
  withRuntime<Result>(reference: LocalHostProjectReference, operation: (runtime: Runtime) => Result | Promise<Result>): Promise<Result>;
  projectCatalogActionDescriptor(reference: ActionReference): HostCapabilityDescriptor | undefined;
}

/**
 * One process-local composition owner. Each project's runtime is opened once and its queued action calls are serialized through
 * it (`ProjectLine`); the Home's calls wait in `HomeLine`. What the Host adds is the action registry and the clients built on it:
 * availability is `HostAvailability`'s, scenes are `createSceneClient`'s, the synchronous client for plugins `createSyncActionClient`'s.
 */
export class LocalHost<Runtime> extends LocalHostRuntimeBase<Runtime> {
  private readonly reports: CallReports = {
    settled: (caller, action, outcome) => this.options.actionSettled?.(caller, action, outcome),
    observed: (caller, action, observation) => this.options.actionObserved?.(caller, action, observation),
  };
  private readonly actionService = new ActionService(this.capabilities, {
    assertCurrent: () => {
      if (this.state !== "running" || this.line.scopeClosing()) throw new ActionError("actions.host_closed", "Action host closed", { text_key: "common.error.unavailable" });
    },
    beforeEffect: (caller, reference) => this.availability.check(caller, reference),
    admit: (caller, reference) => this.availability.check(caller, reference),
    admitSync: (caller, reference) => admitSyncCall(this.syncHost, caller, reference),
    inputAuthority: (caller, definition, provider, input) => this.options.inputAuthority?.(caller, definition, provider, input),
    pluginPermits: (caller, definition, provider) => this.options.pluginPermits?.(caller, definition, provider) === true,
    ...this.reports,
  });
  private readonly availability: HostAvailability;
  private readonly sceneHost: SceneHost;
  private readonly syncHost: SyncClientHost<Runtime>;
  private readonly homeLine = new HomeLine();
  private readonly globalActionDisposers = new Set<() => void>();
  private readonly catalogProjectActions = new WeakSet<HostCapabilityDescriptor>();

  constructor(options: LocalHostOptions<Runtime>) {
    super(options);
    this.capabilities.reserve(options.reservedSystemActions ?? []);
    this.actionService.reserveScenes(options.reservedSystemScenes ?? []);
    this.availability = new HostAvailability(this.actionService, this.capabilities, options);
    this.sceneHost = {
      actionService: this.actionService, options,
      assertRunning: () => this.assertRunning(),
      authorityCurrent: project => this.state === "running" && (!project || !this.line.isClosing(project.storage_key)) && !this.line.scopeClosing(),
      withRuntime: (project, operation) => this.withRuntime(project, operation),
      discoverActions: (caller, select) => this.availability.discover(caller, select),
      checkActionAvailability: (caller, capability) => this.availability.check(caller, capability),
      queueScene: (project, id, _version, operation) => project
        ? this.line.enqueue(project, { capability_id: `scene.${id}` }, operation, true)
        : this.homeLine.run(operation, "step"),
      stepClient: project => project ? this.actionClient(project, true) : this.homeActionClient(true),
    };
    this.syncHost = { actionService: this.actionService, line: this.line, options, assertRunning: () => this.assertRunning() };
  }

  private clientContext(): HostClientContext<Runtime> {
    return {
      instanceId: this.instanceId, capabilities: this.capabilities, actionService: this.actionService,
      line: this.line, options: this.options, reports: this.reports, availability: this.availability,
      homeLine: this.homeLine, globalActionDisposers: this.globalActionDisposers,
      catalogProjectActions: this.catalogProjectActions,
      assertRunning: () => this.assertRunning(), running: () => this.state === "running",
      sceneClient: ref => this.sceneClient(ref), withRuntime: (ref, op) => this.withRuntime(ref, op),
      projectCatalogActionDescriptor: ref => this.projectCatalogActionDescriptor(ref),
    };
  }

  /** An action of the Host's own (the workspace reads, a model draft), called as every action is; its runtime is the Host's active project scope, never the caller's. */
  registerAction<Input, Output>(definition: ActionDefinition<Input, Output>, handler: HostCapabilityHandler<Runtime, Input, Output>): () => void {
    this.assertRunning();
    return this.actionService.registerProvider({
      provider: definition.action_provider ?? { provider_id: HOST_PROVIDER_ID, title: "Molis Work", title_text: { owner: "workbench", key: "workbench.provider.host" }, kind: "system" },
      definitions: [definition],
      handlers: [bindActionHandler(definition, (input, caller) => {
        const scope = this.line.currentScope();
        if (!scope?.active || scope.entry.reference.project_id !== caller.project_id) throw new ActionError("actions.host_context_missing", "Missing project host context", { text_key: "common.error.unavailable" });
        return handler(scope.runtime, input, {
          ...(caller.signal ? { signal: caller.signal } : {}), ...(caller.host_plugin ? { plugin: caller.host_plugin, consumer: "plugin" as const } : {}),
          ...(hostBoundSession(caller) ? { runtime_session_id: hostBoundSession(caller) } : {}), call_id: caller.call_id, beforeEffect: caller.beforeEffect,
          assertAuthorityCurrent: () => { requireSynchronous(caller.assert_authority_current?.(), "Final authority check must be synchronous"); },
        });
      })],
    });
  }

  /** Composition-only registration. Project authority comes from the owner, never the Plugin; project Catalog actions keep project scope while the Home owns their lifetime. */
  actionRegistry(reference?: LocalHostProjectReference, routing?: "project-catalog"): SurfaceInstallRegistry {
    return createHostActionRegistry(this.clientContext(), reference, routing);
  }

  /** The same registration instance that permits dispatch without a project runtime. */
  projectCatalogActionDescriptor(reference: ActionReference) {
    const descriptor = this.capabilities.descriptor(reference);
    return descriptor && this.catalogProjectActions.has(descriptor) ? descriptor : undefined;
  }

  private metadataCaller(caller: ActionCallContext, reference?: LocalHostProjectReference): ActionCallContext {
    this.assertRunning(); caller.signal?.throwIfAborted();
    const project = reference ? normalizeReference(reference) : undefined;
    if (caller.project_id !== (project?.project_id ?? null)) throw new ActionError("actions.scope_mismatch", "Directory context project mismatch", { text_key: "common.error.forbidden" });
    if (project) this.line.assertCompatibleReference(project);
    return snapshotCaller(caller);
  }

  /** System capabilities share the registry but do not create a fictitious project Runtime. */
  inspectActionMetadata(caller: ActionCallContext, reference?: LocalHostProjectReference, select?: ActionSelection) {
    return registeredActionMetadata(this.capabilities, this.metadataCaller(caller, reference), select);
  }

  /** Host-only refusal records for named dispatch and source status. The normal directory contains only offers. */
  refusedActionViews(caller: ActionCallContext, project: LocalHostProjectReference | undefined, select: ActionSelection) {
    return registeredActionMetadata(this.capabilities, this.metadataCaller(caller, project), select, "refused")
      .map(row => ({ ...row, availability: row.provider.call_refusal! }));
  }

  /** O(1) metadata lookup for one registered action; never grants execution or opens a Runtime. */
  inspectOneActionMetadata(caller: ActionCallContext, action: ActionReference, reference?: LocalHostProjectReference) {
    return registeredOneActionMetadata(this.capabilities, this.metadataCaller(caller, reference), action);
  }

  /** O(1) metadata lookup for one action after ensuring a project Runtime is open; never evaluates availability. */
  async inspectPreparedOneActionMetadata(caller: ActionCallContext, action: ActionReference, reference?: LocalHostProjectReference) {
    const bound = this.metadataCaller(caller, reference);
    if (reference) { await this.withRuntime(normalizeReference(reference), () => undefined); caller.signal?.throwIfAborted(); }
    return registeredOneActionMetadata(this.capabilities, bound, action);
  }

  /** Declarations of all registered actions after ensuring a project Runtime is open; never evaluates availability. */
  async inspectPreparedActionMetadata(caller: ActionCallContext, reference?: LocalHostProjectReference) {
    const bound = this.metadataCaller(caller, reference);
    if (reference) { await this.withRuntime(normalizeReference(reference), () => undefined); caller.signal?.throwIfAborted(); }
    return registeredActionMetadata(this.capabilities, bound);
  }

  /** A proposal keeps the original registration and caller, independently of a later approval request. */
  prepareActionReview(caller: ActionCallContext, view: ActionView, input: unknown, project?: LocalHostProjectReference, related?: ExactActionReference) {
    const bound = this.metadataCaller(caller, project), held = this.actionService.prepareReview(bound, view, input);
    const other = related && this.actionService.holdReviewRegistration(bound, related);
    const assertCurrent = () => {
      this.assertRunning();
      if (project) { this.line.assertCompatibleReference(project); if (this.line.isClosing(project.storage_key)) throw new ActionError("actions.host_closed", "Project runtime closing", { text_key: "workbench.local.error.project-closing" }); }
      held.assertCurrent();
      other?.assertCurrent();
    };
    return { ...held, assertCurrent, beforeEffect: async () => { assertCurrent(); await held.beforeEffect(); await other?.beforeEffect(); assertCurrent(); } };
  }

  /** The same registered scene declarations and visibility rules discovery uses; never an execution grant. */
  inspectSceneMetadata(caller: ActionCallContext, reference?: LocalHostProjectReference) {
    return this.actionService.inspectSceneMetadata(this.metadataCaller(caller, reference));
  }

  /** Pin the scene an action of `providerId` requires: that provider's own scene when it registers one of this identity, else the only one in scope. */
  holdRequiredScene(caller: ActionCallContext, scene: { scene_id: string; version: number }, providerId: string, reference?: LocalHostProjectReference) {
    const metadata = this.metadataCaller(caller, reference);
    return this.actionService.holdRequiredScene(metadata, this.actionService.requiredScene(metadata, providerId, scene));
  }

  async inspectActions(caller: ActionCallContext, reference?: LocalHostProjectReference, prepareRuntime = true): Promise<ActionView[]> {
    this.assertRunning(); caller.signal?.throwIfAborted();
    const project = reference ? normalizeReference(reference) : undefined;
    if (caller.project_id !== (project?.project_id ?? null)) throw new ActionError("actions.scope_mismatch", "Directory context project mismatch", { text_key: "common.error.forbidden" });
    const bound = snapshotCaller(caller);
    if (project && prepareRuntime) await this.withRuntime(project, () => undefined);
    caller.signal?.throwIfAborted();
    const generation = this.actionService.directoryGeneration();
    const rows = await this.actionService.inspectAsync(bound);
    const sees = callerSees(bound);
    const visible = inDirectoryPass(() => rows.filter(row => sees({ ...row, action_provider: row.provider })));
    return this.availability.views(bound, rows, generation === this.actionService.directoryGeneration() ? visible : undefined);
  }

  /** `step`: composition-only. The calls a scene run makes are part of that run and take its place on the line. */
  homeActionClient(step = false): HostActionClient { return buildHomeActionClient(this.clientContext(), step); }

  sceneClient(reference?: LocalHostProjectReference): HostSceneClient { return createSceneClient(this.sceneHost, reference); }

  /** Transaction-bound Plugin SDK calls only; public actions retain queued asynchronous dispatch. */
  syncActionClient(reference: LocalHostProjectReference): SyncActionClient { return createSyncActionClient(this.syncHost, reference); }

  /** A transport passes its authenticated caller on each request; arguments carry no authority. `step` as for `homeActionClient`. */
  actionClient(reference: LocalHostProjectReference, step = false, routing?: "project-catalog"): ProjectActionClient {
    return buildProjectActionClient(this.clientContext(), reference, step, routing);
  }

  client(reference: LocalHostProjectReference): LocalHostProjectClient {
    return buildLocalHostProjectClient(this.clientContext(), reference);
  }

  status(): LocalHostStatus { return snapshotStatus(this, this.actionService.sceneDescriptors()); }

  async close(): Promise<void> {
    if (this.state === "closed") return;
    this.state = "closing";
    await Promise.all([this.homeLine.settled(), this.line.closeAll(), this.line.quietSettled()]);
    for (const dispose of this.globalActionDisposers) dispose();
    this.state = "closed";
  }
}

function createHostActionRegistry<Runtime>(
  host: HostRegistryContext<Runtime>,
  reference?: LocalHostProjectReference,
  routing?: "project-catalog",
): SurfaceInstallRegistry {
  const project = reference ? normalizeReference(reference) : undefined;
  if (project && routing) throw new ActionError("actions.scope_mismatch", "Project catalog actions must be registered by Home", { text_key: "common.error.forbidden" });
  const entry = project ? host.line.ensureEntry(project) : undefined;
  const registerProvider = (registration: ActionProviderRegistration) => {
    host.assertRunning();
    if (entry && !host.line.isLive(entry)) throw hostErrors.project_closing("Action provider project closed", { key: "workbench.local.error.project-closed" });
    if (registration.provider.project_id && registration.provider.project_id !== project?.project_id) {
      throw new ActionError("actions.scope_mismatch", "Cannot register provider in another project", { text_key: "common.error.forbidden" });
    }
    if (routing && (registration.provider.kind !== "system" || registration.provider.plugin_id !== undefined
      || registration.provider.plugin_install_id !== undefined || registration.provider.project_id !== undefined || registration.scenes?.length
      || registration.definitions.some(definition => definition.action.scope !== "project"))) {
      throw new ActionError("actions.scope_mismatch", "Catalog registration requires system project actions", { text_key: "common.error.forbidden" });
    }
    const bound = { ...registration.provider, ...(project ? { project_id: project.project_id } : {}) };
    host.options.admitActionProvider?.(bound, registration.scenes);
    const answered = host.options.recordedAnswer;
    const handlers = answered && bound.kind === "system" ? registration.handlers.map(handler => {
      const definition = registration.definitions.find(item => item.capability_id === handler.capability_id), answer = definition && answered(bound, definition);
      return answer ? { ...handler, handle: (caller: ActionExecutionContext, input: unknown) => answer(input, caller) } : handler;
    }) : registration.handlers;
    const remove = host.actionService.registerProvider({
      ...withSceneConfigurationActions({ ...registration, handlers }, host.sceneClient(project)),
      provider: bound,
      availability: caller => !host.running() || entry?.state === "closing"
        ? { available: false, code: "actions.host_closed", reason: "Action host closed", text_key: "common.error.unavailable" }
        : registration.availability?.(caller) ?? { available: true },
    });
    if (routing) {
      for (const definition of registration.definitions) host.catalogProjectActions.add(host.capabilities.descriptor({ ...definition, provider_id: bound.provider_id })!);
    }
    const owner = entry?.actionDisposers ?? host.globalActionDisposers;
    const offersChanged = registration.definitions.some(({ action }) =>
      action.input_type === SUBJECT_OFFERS_INPUT_TYPE && action.output_type === SUBJECT_OFFERS_OUTPUT_TYPE);
    const announce = (scenes?: readonly ActionSceneDefinition[]) => { try { host.options.actionProvidersChanged?.(bound, scenes, offersChanged); } catch { /* An observer never changes registration. */ } };
    const dispose = () => { remove(); owner.delete(dispose); announce(); };
    owner.add(dispose); announce(registration.scenes);
    return dispose;
  };
  return {
    registerProvider,
    presentationSystemActions: () => host.capabilities.descriptors(descriptor => descriptor.action?.scope === (project ? "project" : "home")
      && descriptor.action_provider?.kind === "system" && (!descriptor.action_provider.project_id || descriptor.action_provider.project_id === project?.project_id)
      && !isMcpToolCapability(descriptor.capability_id)).map(({ capability_id }) => ({ capability_id })),
  };
}

function buildHomeActionClient<Runtime>(host: HostClientContext<Runtime>, step: boolean): HostActionClient {
  const contextFor = (caller: ActionCallContext) => {
    host.assertRunning();
    if (caller.project_id) throw new ActionError("actions.scope_mismatch", "System entry cannot supply a project context", { text_key: "common.error.forbidden" });
    return verifiedCaller(snapshotCaller(caller));
  };
  return {
    discover: async caller => host.availability.discover(contextFor(caller)),
    discoverMatching: async (caller, select) => host.availability.discover(contextFor(caller), select),
    discoverOne: async (caller, reference) => host.availability.lookupOne(contextFor(caller), reference, "offered"),
    resolveForCall: async (caller, reference) => host.availability.lookupOne(contextFor(caller), reference, "call"),
    invoke: async (caller, capability, input) => {
      let context: ActionCallContext;
      try { context = contextFor(caller); }
      catch (error) { return refuseCall(host.reports, caller, capability, error); }
      // Which line only; the dispatcher itself refuses a reference that names no single registration.
      const resolution = resolveAction(host.capabilities, context, capability);
      const descriptor = resolution.kind === "found" ? resolution.descriptor : undefined;
      return host.homeLine.run(() => host.actionService.invoke(context, capability, input), runsBesideLine(descriptor) ? "concurrent" : step ? "step" : "serial");
    },
  };
}

function buildProjectActionClient<Runtime>(
  host: HostClientContext<Runtime>,
  reference: LocalHostProjectReference,
  step: boolean,
  routing?: "project-catalog",
): ProjectActionClient {
  const project = normalizeReference(reference);
  const callerFor = (caller: ActionCallContext) => {
    host.line.assertCompatibleReference(project);
    caller.signal?.throwIfAborted();
    if (caller.project_id !== project.project_id) throw new ActionError("actions.scope_mismatch", "Caller project mismatch", { text_key: "common.error.forbidden" });
    return verifiedCaller(snapshotCaller(caller));
  };
  const ready = async (caller: ActionCallContext, checkRouting = true) => {
    if (checkRouting && routing) throw new ActionError("actions.forbidden", "Exact directory action required", { text_key: "common.error.forbidden" });
    const bound = callerFor(caller);
    await host.withRuntime(project, () => undefined);
    caller.signal?.throwIfAborted();
    return bound;
  };
  const discover = async (caller: ActionCallContext, select?: ActionSelection) => host.availability.discover(await ready(caller), select);
  return {
    discover: caller => discover(caller),
    discoverMatching: discover,
    discoverOne: async (caller, ref) => host.availability.lookupOne(await ready(caller), ref, "offered"),
    resolveForCall: async (caller, ref) => host.availability.lookupOne(await ready(caller), ref, "call"),
    discoverRetained: async caller => {
      if (!caller.retainAuthority) throw new ActionError("actions.host_context_missing", "Original caller authority required for composition", { text_key: "common.error.unavailable" });
      return host.availability.discoverRetained(await ready(caller, false), caller.retainAuthority);
    },
    invoke: async (caller, capability, input) => {
      let bound = caller, dispatched = false;
      try {
        bound = callerFor(caller);
        const catalog = host.projectCatalogActionDescriptor(capability);
        if (routing && (!catalog || capability.provider_id !== catalog.action_provider?.provider_id)) {
          throw new ActionError("actions.forbidden", "Exact directory action required", { text_key: "common.error.forbidden" });
        }
        if (catalog) {
          const signal = callSignal(catalog, () => host.line.existingObservation(project), bound.signal);
          const context = hostAuthorityContext({ ...bound, ...signal }, () => {
            if (host.capabilities.descriptor(capability) !== catalog) throw new ActionError("actions.provider_changed", "Action reloaded before effect", { text_key: "workbench.local.error.provider-changed" });
            return host.running() && !host.line.isClosing(project.storage_key);
          });
          return host.homeLine.run(() => host.actionService.invoke(context, capability, input), runsBesideLine(catalog) ? "concurrent" : step ? "step" : "serial");
        }
        await host.withRuntime(project, () => undefined);
        caller.signal?.throwIfAborted();
        host.assertRunning();
      } catch (error) { return refuseCall(host.reports, bound, capability, error); }
      const resolution = resolveAction(host.capabilities, bound, capability, callerSees(bound));
      if (resolution.kind !== "found") return refuseCall(host.reports, bound, capability, referenceError(host.capabilities, bound, capability, resolution));
      const descriptor = resolution.descriptor;
      return host.line.enqueue(project, descriptor, () => {
        bound = { ...bound, ...callSignal(descriptor, () => host.line.currentScope()?.entry, bound.signal) };
        dispatched = true;
        return host.actionService.invoke(bound, capability, input);
      }, step)
        .catch(error => { if (dispatched) throw error; return refuseCall(host.reports, bound, capability, error); });
    },
  };
}

function buildLocalHostProjectClient<Runtime>(host: HostClientContext<Runtime>, reference: LocalHostProjectReference): LocalHostProjectClient {
  const project = normalizeReference(reference);
  host.line.assertCompatibleReference(project);
  const client: LocalHostProjectClient = {
    host_instance_id: host.instanceId,
    project,
    availability: (capability, options) => {
      if (!host.running() || host.line.isClosing(project.storage_key)) return { available: false, code: "actions.host_closed", reason: "Action host closed", text_key: "common.error.unavailable" };
      const resolution = resolveAction(host.capabilities, { project_id: project.project_id }, capability);
      if (resolution.kind !== "found") {
        if (providerReplaced(host.capabilities, { project_id: project.project_id }, capability, resolution)) {
          return { available: false, code: "actions.provider_changed", reason: "Required action provider changed", text_key: "workbench.local.error.provider-changed" };
        }
        return resolution.kind === "refused" && resolution.code === "actions.missing"
          ? { available: false, code: "actions.dependency_missing", reason: `Host dependency not registered: ${capability.capability_id}`, text_key: "common.error.unavailable" }
          : resolutionAvailability(resolution);
      }
      const definition = resolution.descriptor;
      return host.capabilities.availability(dependencyCaller(project.project_id, definition, options?.consumer), definition);
    },
    withScope: <Result>(operation: (client: LocalHostProjectClient) => Result | Promise<Result>) =>
      host.withRuntime(project, () => operation(client)),
  };
  return client;
}

/** Full diagnostic snapshot; project-only readers use projects() so they do not pay for this copy. */
function snapshotStatus<Runtime>(host: LocalHost<Runtime>, scenes: HostSceneDescriptor[]): LocalHostStatus {
  return {
    instance_id: host.instanceId,
    state: host.lifecycle(),
    projects: host.projects(),
    capabilities: structuredClone(host.capabilities.descriptors()), // the registry's are frozen and shared; a status is the caller's own
    scenes: structuredClone(scenes),
  };
}
