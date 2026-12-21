import { hostErrors } from "@molis-ai/molis-work-host-base";
import { withSceneConfigurationActions } from "./scene-configuration-actions.js";
import { HomeLine } from "./home-line.js";
import { randomUUID } from "node:crypto";
import type {
  HostCapabilityDescriptor,
  HostSceneDescriptor,
  LocalHostProjectClient,
  LocalHostProjectReference,
  LocalHostStatus,
} from "@molis-ai/molis-work-contracts/platform/app-host";
import { ActionService, CapabilityRegistry, callerSees, inDirectoryPass, refuseCall, providerReplaced, referenceError, registeredActionMetadata, registeredOneActionMetadata, resolutionAvailability, resolveAction, type CallReports, type RetainedActionDirectory } from "@molis-ai/molis-work-kernel";
import type { ActionSelection } from "@molis-ai/molis-work-kernel";
import { ActionError, bindActionHandler, requireSynchronous, SUBJECT_OFFERS_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_TYPE, type SyncActionClient, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionReference,
  type ActionProviderRegistration, type ActionView, type ActionSceneDefinition, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostBoundSession } from "@molis-ai/molis-work-plugin-sdk";
import { dependencyCaller, verifiedCaller } from "./plugin-callers.js";
import { HostAvailability } from "./local-host-availability.js";
import { callSignal, hostAuthorityContext, snapshotCaller } from "./local-host-caller.js";
import { ProjectLine, normalizeReference, runsBesideLine } from "./local-host-project-line.js";
import { createSceneClient, type SceneHost } from "./local-host-scenes.js";
import { admitSyncCall, createSyncActionClient, type SyncClientHost } from "./local-host-sync-client.js";
import type { HostActionClient, HostCapabilityHandler, HostSceneClient, LocalHostOptions } from "./local-host-types.js";
import { isMcpToolCapability } from "./connectors/outbound-mcp.js";
import { HOST_PROVIDER_ID } from "./local-provider-permissions.js";
import type { SurfaceInstallRegistry } from "./surface-installation.js";

export type { ActionAvailabilityPolicy, HostCapabilityHandler, LocalHostOptions, LocalHostRuntimeFactory } from "./local-host-types.js";

interface ProjectActionClient extends HostActionClient {
  discoverRetained(caller: ActionExecutionContext): Promise<RetainedActionDirectory>;
}

/**
 * One process-local composition owner. Each project's runtime is opened once and its queued action calls are serialized through
 * it (`ProjectLine`); the Home's calls wait in `HomeLine`. What the Host adds is the action registry and the clients built on it:
 * availability is `HostAvailability`'s, scenes are `createSceneClient`'s, the synchronous client for plugins `createSyncActionClient`'s.
 */
export class LocalHost<Runtime> {
  readonly instanceId: string;
  readonly capabilities = new CapabilityRegistry<ActionCallContext>();
  private readonly reports: CallReports = { settled: (caller, action, outcome) => this.options.actionSettled?.(caller, action, outcome),
    observed: (caller, action, observation) => this.options.actionObserved?.(caller, action, observation) };
  private readonly actionService = new ActionService(this.capabilities, { assertCurrent: () => {
    if (this.state !== "running" || this.line.scopeClosing()) throw new ActionError("actions.host_closed", "Action host closed", { text_key: "common.error.unavailable" });
  }, beforeEffect: (caller, reference) => this.availability.check(caller, reference),
    admit: (caller, reference) => this.availability.check(caller, reference),
    admitSync: (caller, reference) => admitSyncCall(this.syncHost, caller, reference),
    inputAuthority: (caller, definition, provider, input) => this.options.inputAuthority?.(caller, definition, provider, input),
    pluginPermits: (caller, definition, provider) => this.options.pluginPermits?.(caller, definition, provider) === true, ...this.reports });
  private readonly line: ProjectLine<Runtime>;
  private readonly availability: HostAvailability;
  private readonly sceneHost: SceneHost;
  private readonly syncHost: SyncClientHost<Runtime>;
  private readonly homeLine = new HomeLine();
  private readonly globalActionDisposers = new Set<() => void>();
  private readonly catalogProjectActions = new WeakSet<HostCapabilityDescriptor>();
  private state: "running" | "closing" | "closed" = "running";

  constructor(private readonly options: LocalHostOptions<Runtime>) {
    this.instanceId = options.instanceId?.trim() || `local-host-${randomUUID()}`;
    this.capabilities.reserve(options.reservedSystemActions ?? []);
    this.actionService.reserveScenes(options.reservedSystemScenes ?? []);
    this.line = new ProjectLine(options.runtimeFactory, {
      assertRunning: () => this.assertRunning(),
      assertProjectAvailable: projectId => options.assertProjectAvailable?.(projectId),
      running: () => this.state === "running",
      concurrent: capability => runsBesideLine(this.capabilities.descriptor(capability, capability.action_provider?.project_id)),
    });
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

  /** An action of the Host's own (the workspace reads, a model draft), called as every action is; its runtime is the Host's active project scope, never the caller's. */
  registerAction<Input, Output>(definition: ActionDefinition<Input, Output>, handler: HostCapabilityHandler<Runtime, Input, Output>): () => void {
    this.assertRunning(); return this.actionService.registerProvider({
      provider: definition.action_provider ?? { provider_id: HOST_PROVIDER_ID, title: "Molis Work", title_text: { owner: "workbench", key: "workbench.provider.host" }, kind: "system" }, definitions: [definition],
      handlers: [bindActionHandler(definition, (input, caller) => {
        const scope = this.line.currentScope();
        if (!scope?.active || scope.entry.reference.project_id !== caller.project_id) throw new ActionError("actions.host_context_missing", "Missing project host context", { text_key: "common.error.unavailable" });
        return handler(scope.runtime, input, { ...(caller.signal ? { signal: caller.signal } : {}), ...(caller.host_plugin ? { plugin: caller.host_plugin, consumer: "plugin" as const } : {}),
          ...(hostBoundSession(caller) ? { runtime_session_id: hostBoundSession(caller) } : {}), call_id: caller.call_id, beforeEffect: caller.beforeEffect,
          assertAuthorityCurrent: () => { requireSynchronous(caller.assert_authority_current?.(), "Final authority check must be synchronous"); } });
      })],
    });
  }

  /** Composition-only registration. Project authority comes from the owner, never the Plugin; project Catalog actions keep project scope while the Home owns their lifetime. */
  actionRegistry(reference?: LocalHostProjectReference, routing?: "project-catalog"): SurfaceInstallRegistry {
    const project = reference ? normalizeReference(reference) : undefined;
    if (project && routing) throw new ActionError("actions.scope_mismatch", "Project catalog actions must be registered by Home", { text_key: "common.error.forbidden" });
    const entry = project ? this.line.ensureEntry(project) : undefined;
    const registerProvider = (registration: ActionProviderRegistration) => {
      this.assertRunning();
      if (entry && !this.line.isLive(entry)) {
        throw hostErrors.project_closing("Action provider project closed", { key: "workbench.local.error.project-closed" });
      }
      if (registration.provider.project_id && registration.provider.project_id !== project?.project_id) {
        throw new ActionError("actions.scope_mismatch", "Cannot register provider in another project", { text_key: "common.error.forbidden" });
      }
      if (routing && (registration.provider.kind !== "system" || registration.provider.plugin_id !== undefined
        || registration.provider.plugin_install_id !== undefined || registration.provider.project_id !== undefined || registration.scenes?.length
        || registration.definitions.some(definition => definition.action.scope !== "project"))) {
        throw new ActionError("actions.scope_mismatch", "Catalog registration requires system project actions", { text_key: "common.error.forbidden" });
      }
      const bound = { ...registration.provider, ...(project ? { project_id: project.project_id } : {}) };
      this.options.admitActionProvider?.(bound, registration.scenes);
      const answered = this.options.recordedAnswer, handlers = answered && bound.kind === "system" ? registration.handlers.map(handler => {
        const definition = registration.definitions.find(item => item.capability_id === handler.capability_id), answer = definition && answered(bound, definition);
        return answer ? { ...handler, handle: (caller: ActionExecutionContext, input: unknown) => answer(input, caller) } : handler;
      }) : registration.handlers;
      const remove = this.actionService.registerProvider({ ...withSceneConfigurationActions({ ...registration, handlers }, this.sceneClient(project)),
        provider: bound,
        availability: caller => this.state !== "running" || entry?.state === "closing"
          ? { available: false, code: "actions.host_closed", reason: "Action host closed", text_key: "common.error.unavailable" }
          : registration.availability?.(caller) ?? { available: true },
      });
      if (routing) {
        for (const definition of registration.definitions) this.catalogProjectActions.add(this.capabilities.descriptor({ ...definition, provider_id: bound.provider_id })!);
      }
      const owner = entry?.actionDisposers ?? this.globalActionDisposers;
      const offersChanged = registration.definitions.some(({ action }) =>
        action.input_type === SUBJECT_OFFERS_INPUT_TYPE && action.output_type === SUBJECT_OFFERS_OUTPUT_TYPE);
      const announce = (scenes?: readonly ActionSceneDefinition[]) => { try { this.options.actionProvidersChanged?.(bound, scenes, offersChanged); } catch { /* An observer never changes registration. */ } };
      const dispose = () => { remove(); owner.delete(dispose); announce(); };
      owner.add(dispose); announce(registration.scenes);
      return dispose;
    };
    return { registerProvider, presentationSystemActions: () => this.capabilities.descriptors(descriptor => descriptor.action?.scope === (project ? "project" : "home")
      && descriptor.action_provider?.kind === "system" && (!descriptor.action_provider.project_id || descriptor.action_provider.project_id === project?.project_id)
      && !isMcpToolCapability(descriptor.capability_id)).map(({ capability_id }) => ({ capability_id })) };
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

  projectClosingSignal(reference: LocalHostProjectReference): AbortSignal | undefined {
    this.assertProjectOpenForCatalog(reference);
    return this.line.existingObservation(reference)?.observing.signal;
  }

  observeProjectActivity(reference: LocalHostProjectReference, lifetime: AbortSignal): AbortSignal {
    return this.line.observeActivity(reference, lifetime);
  }

  assertProjectOpenForCatalog(reference: LocalHostProjectReference): void {
    this.assertRunning();
    this.line.assertCompatibleReference(reference);
    this.options.assertProjectAvailable?.(reference.project_id);
    if (this.line.isClosing(reference.storage_key)) throw new ActionError("actions.host_closed", "Project runtime closing", { text_key: "workbench.local.error.project-closing" });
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
    if (reference) {
      await this.withRuntime(normalizeReference(reference), () => undefined);
      caller.signal?.throwIfAborted();
    }
    return registeredOneActionMetadata(this.capabilities, bound, action);
  }

  /** Declarations of all registered actions after ensuring a project Runtime is open; never evaluates availability. */
  async inspectPreparedActionMetadata(caller: ActionCallContext, reference?: LocalHostProjectReference) {
    const bound = this.metadataCaller(caller, reference);
    if (reference) {
      await this.withRuntime(normalizeReference(reference), () => undefined);
      caller.signal?.throwIfAborted();
    }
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
    this.assertRunning();
    caller.signal?.throwIfAborted();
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
  homeActionClient(step = false): HostActionClient {
    const contextFor = (caller: ActionCallContext) => {
      this.assertRunning();
      if (caller.project_id) throw new ActionError("actions.scope_mismatch", "System entry cannot supply a project context", { text_key: "common.error.forbidden" });
      return verifiedCaller(snapshotCaller(caller));
    };
    return {
      discover: async caller => this.availability.discover(contextFor(caller)),
      discoverMatching: async (caller, select) => this.availability.discover(contextFor(caller), select),
      discoverOne: async (caller, reference) => this.availability.lookupOne(contextFor(caller), reference, "offered"),
      resolveForCall: async (caller, reference) => this.availability.lookupOne(contextFor(caller), reference, "call"),
      invoke: async (caller, capability, input) => {
        let context: ActionCallContext;
        try { context = contextFor(caller); }
        catch (error) { return refuseCall(this.reports, caller, capability, error); }
        // Which line only; the dispatcher itself refuses a reference that names no single registration.
        const resolution = resolveAction(this.capabilities, context, capability);
        const descriptor = resolution.kind === "found" ? resolution.descriptor : undefined;
        return this.homeLine.run(() => this.actionService.invoke(context, capability, input), runsBesideLine(descriptor) ? "concurrent" : step ? "step" : "serial");
      },
    };
  }

  sceneClient(reference?: LocalHostProjectReference): HostSceneClient {
    return createSceneClient(this.sceneHost, reference);
  }

  /** Transaction-bound Plugin SDK calls only; public actions retain queued asynchronous dispatch. */
  syncActionClient(reference: LocalHostProjectReference): SyncActionClient {
    return createSyncActionClient(this.syncHost, reference);
  }

  /** A transport passes its authenticated caller on each request; arguments carry no authority. `step` as for `homeActionClient`. */
  actionClient(reference: LocalHostProjectReference, step = false, routing?: "project-catalog"): ProjectActionClient {
    const project = normalizeReference(reference);
    const callerFor = (caller: ActionCallContext) => {
      this.line.assertCompatibleReference(project);
      caller.signal?.throwIfAborted();
      if (caller.project_id !== project.project_id) throw new ActionError("actions.scope_mismatch", "Caller project mismatch", { text_key: "common.error.forbidden" });
      return verifiedCaller(snapshotCaller(caller));
    };
    const ready = async (caller: ActionCallContext, checkRouting = true) => {
      if (checkRouting && routing) throw new ActionError("actions.forbidden", "Exact directory action required", { text_key: "common.error.forbidden" });
      const bound = callerFor(caller);
      await this.withRuntime(project, () => undefined);
      caller.signal?.throwIfAborted();
      return bound;
    };
    const discover = async (caller: ActionCallContext, select?: ActionSelection) => this.availability.discover(await ready(caller), select);
    return {
      discover: caller => discover(caller),
      discoverMatching: discover,
      discoverOne: async (caller, ref) => this.availability.lookupOne(await ready(caller), ref, "offered"),
      resolveForCall: async (caller, ref) => this.availability.lookupOne(await ready(caller), ref, "call"),
      discoverRetained: async caller => {
        if (!caller.retainAuthority) throw new ActionError("actions.host_context_missing", "Original caller authority required for composition", { text_key: "common.error.unavailable" });
        return this.availability.discoverRetained(await ready(caller, false), caller.retainAuthority);
      },
      invoke: async (caller, capability, input) => {
        let bound = caller, dispatched = false;
        try {
          bound = callerFor(caller);
          const catalog = this.projectCatalogActionDescriptor(capability);
          if (routing && (!catalog || capability.provider_id !== catalog.action_provider?.provider_id)) {
            throw new ActionError("actions.forbidden", "Exact directory action required", { text_key: "common.error.forbidden" });
          }
          if (catalog) {
            const signal = callSignal(catalog, () => this.line.existingObservation(project), bound.signal);
            const context = hostAuthorityContext({ ...bound, ...signal }, () => {
              if (this.capabilities.descriptor(capability) !== catalog) throw new ActionError("actions.provider_changed", "Action reloaded before effect", { text_key: "workbench.local.error.provider-changed" });
              return this.state === "running" && !this.line.isClosing(project.storage_key);
            });
            return this.homeLine.run(() => this.actionService.invoke(context, capability, input), runsBesideLine(catalog) ? "concurrent" : step ? "step" : "serial");
          }
          await this.withRuntime(project, () => undefined);
          caller.signal?.throwIfAborted();
          this.assertRunning();
        } catch (error) { return refuseCall(this.reports, bound, capability, error); }
        const resolution = resolveAction(this.capabilities, bound, capability, callerSees(bound));
        if (resolution.kind !== "found") return refuseCall(this.reports, bound, capability, referenceError(this.capabilities, bound, capability, resolution));
        const descriptor = resolution.descriptor;
        return this.line.enqueue(project, descriptor, () => {
          bound = { ...bound, ...callSignal(descriptor, () => this.line.currentScope()?.entry, bound.signal) };
          dispatched = true;
          return this.actionService.invoke(bound, capability, input);
        }, step)
          .catch(error => { if (dispatched) throw error; return refuseCall(this.reports, bound, capability, error); });
      },
    };
  }

  client(reference: LocalHostProjectReference): LocalHostProjectClient {
    const project = normalizeReference(reference);
    this.line.assertCompatibleReference(project);
    const client: LocalHostProjectClient = {
      host_instance_id: this.instanceId,
      project,
      availability: (capability, options) => {
        if (this.state !== "running" || this.line.isClosing(project.storage_key)) return { available: false, code: "actions.host_closed", reason: "Action host closed", text_key: "common.error.unavailable" };
        const resolution = resolveAction(this.capabilities, { project_id: project.project_id }, capability);
        if (resolution.kind !== "found") {
          if (providerReplaced(this.capabilities, { project_id: project.project_id }, capability, resolution)) {
            return { available: false, code: "actions.provider_changed", reason: "Required action provider changed", text_key: "workbench.local.error.provider-changed" };
          }
          return resolution.kind === "refused" && resolution.code === "actions.missing"
            ? { available: false, code: "actions.dependency_missing", reason: `Host dependency not registered: ${capability.capability_id}`, text_key: "common.error.unavailable" }
            : resolutionAvailability(resolution);
        }
        const definition = resolution.descriptor;
        return this.capabilities.availability(dependencyCaller(project.project_id, definition, options?.consumer), definition);
      },
      withScope: <Result>(operation: (client: LocalHostProjectClient) => Result | Promise<Result>) =>
        this.withRuntime(project, () => operation(client)),
    };
    return client;
  }

  /** Direct composition port for Host code that works inside one project's runtime. */
  withRuntime<Result>(reference: LocalHostProjectReference, operation: (runtime: Runtime) => Result | Promise<Result>): Promise<Result> {
    return this.line.withRuntime(reference, operation);
  }

  /** Whether the Host still takes work, without copying every registered capability as status() does. */
  lifecycle(): LocalHostStatus["state"] {
    return this.state;
  }

  /** Current project states, owned by the caller; listing projects never copies the capability directory. */
  projects(): LocalHostStatus["projects"] {
    return this.line.projects();
  }

  status(): LocalHostStatus {
    return snapshotStatus(this, this.actionService.sceneDescriptors());
  }

  closeProject(referenceOrStorageKey: LocalHostProjectReference | string): Promise<boolean> {
    return this.line.closeProject(referenceOrStorageKey);
  }

  withExistingRuntime<Result>(reference: LocalHostProjectReference, operation: (runtime: Runtime) => Result | Promise<Result>): Promise<Result | null> {
    return this.line.withExistingRuntime(reference, operation);
  }

  isProjectBusy(storageKey: string): boolean {
    return this.line.isBusy(storageKey);
  }

  /** Settled once no call is under way in the project or waiting for it (`ProjectLine.unused`). */
  projectUnused(storageKey: string): Promise<void> {
    return this.line.unused(storageKey.trim());
  }

  /** Synchronously lists currently opened project runtimes without opening asleep or closed projects. */
  openRuntimes(): Runtime[] {
    return this.line.openRuntimes();
  }

  /** Runs `work` without it counting as use of the projects it reads (`ProjectLine.quietly`). */
  quietly<T>(work: () => T): T {
    return this.line.quietly(work);
  }

  /** Whether the project is open, asleep, closed on purpose or not opened yet, and when it was last used (`ProjectLine.rest`). */
  projectRest(storageKey: string): ReturnType<ProjectLine<Runtime>["rest"]> {
    return this.line.rest(storageKey);
  }

  /** Closes the project if it has been idle for `idleMs` and nothing of it is running (`ProjectLine.sleepIfIdle`). */
  sleepIfIdle(storageKey: string, idleMs: number, hasLiveWork: () => Promise<boolean>): Promise<boolean> {
    return this.line.sleepIfIdle(storageKey, idleMs, hasLiveWork);
  }

  async close(): Promise<void> {
    if (this.state === "closed") return;
    this.state = "closing";
    await Promise.all([this.homeLine.settled(), this.line.closeAll(), this.line.quietSettled()]);
    for (const dispose of this.globalActionDisposers) dispose();
    this.state = "closed";
  }

  private assertRunning(): void {
    if (this.state !== "running") throw hostErrors.closed("Local Host closed", { key: "common.error.invalid" });
  }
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
