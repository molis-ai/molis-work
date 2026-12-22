import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ActionSelection, ActionService, CapabilityRegistry, RetainedActionDirectory } from "@molis-ai/molis-work-kernel";
import { actionDirectoryLookup, callerSees, inDirectoryPassAsync, judgmentRecommendationKeys, sampleRetainedActionDirectoryAsync, sceneMismatchUnavailable, subjectOfferChoices, type SubjectOfferChoiceView } from "@molis-ai/molis-work-kernel";
import { platformActionUnavailable, ActionError, actionErrorFromAvailability, type ActionAvailability, type ActionCallContext, type ActionExecutionContext, type ActionReference, type ActionSceneUsage, type ActionSceneView, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { currentReadCheckGeneration } from "@molis-ai/molis-work-plugin-runtime";
import { admitPluginCall } from "./plugin-callers.js";
import type { ActionAvailabilityPolicy, DiscoveryPass, LocalHostOptions } from "./local-host-project-line.js";

interface VerifiedActionNode {
  readonly descriptor: HostCapabilityDescriptor;
  readonly token: unknown;
  readonly view: ActionView;
}

interface VerifiedSceneNode {
  readonly reference: { readonly scene_id: string; readonly version: number; readonly provider_id: string };
  readonly bindingId: string;
  readonly revision: string | undefined;
  readonly fn: ExactActionReference;
}

interface VerifiedCheckCollector {
  untrackable?: boolean;
  readonly actions: Map<HostCapabilityDescriptor, VerifiedActionNode>;
  readonly scenes: VerifiedSceneNode[];
}

interface VerifiedCheckPlan {
  readonly directoryGen: number;
  readonly readCheckGen: number;
  readonly actions: readonly VerifiedActionNode[];
  readonly scenes: readonly VerifiedSceneNode[];
}

/**
 * Whether an action can be called by this caller now: the registry's own answer, the Host's policy, and what the action needs
 * (the actions it requires, the consumption scene and the judgment rules bound to it), followed through cycles.
 */
export class HostAvailability {
  private readonly verifiedChecks = new WeakMap<ActionCallContext, Map<string, VerifiedCheckPlan>>();

  constructor(
    private readonly actionService: ActionService,
    private readonly capabilities: CapabilityRegistry<ActionCallContext>,
    private readonly options: Pick<LocalHostOptions<unknown>, "actionAvailability" | "sceneAvailability" | "assertProjectAvailable">,
  ) {}

  async discover(caller: ActionCallContext, select?: ActionSelection): Promise<ActionView[]> {
    return inDirectoryPassAsync(async () => {
      const generation = this.actionService.directoryGeneration();
      const views = await this.actionService.discoverAsync(caller, undefined, select);
      return this.views(caller, views, !select && generation === this.actionService.directoryGeneration() ? views : undefined);
    });
  }

  async lookupOne(caller: ActionCallContext, reference: ActionReference, purpose: "offered" | "call"): Promise<ActionView | undefined> {
    const view = await this.actionService.lookupOneAsync(caller, reference, purpose);
    if (!view || (reference.provider_id && view.provider.provider_id !== reference.provider_id)) return undefined;
    const [resolved] = await this.views(caller, [view]);
    return resolved;
  }

  async discoverRetained(caller: ActionCallContext, retain: NonNullable<ActionExecutionContext["retainAuthority"]>): Promise<RetainedActionDirectory> {
    const sample = await sampleRetainedActionDirectoryAsync(observe => this.actionService.discoverAsync(caller, observe), retain);
    const views = await this.views(caller, sample.views, sample.views);
    const original = new Map(views.map((view, index) => [view, sample.views[index]!]));
    const select = (selected: readonly ActionView[]) => selected.map(view => {
      const row = original.get(view);
      if (!row || !view.availability.available) throw new ActionError("actions.forbidden", "Action was not available in this directory", { text_key: "common.error.forbidden" });
      return row;
    });
    return { views, retain: selected => sample.retain(select(selected)), pin: selected => sample.pin(select(selected)) };
  }

  async views(caller: ActionCallContext, views: readonly ActionView[], dependencySnapshot?: readonly ActionView[]): Promise<ActionView[]> {
    const policy = await this.options.actionAvailability?.snapshotForDiscovery?.(caller) ?? this.options.actionAvailability;
    const plannedRoles = dependencySnapshot ? undefined : collectRequiredRoles(views);
    const pass = dependencyDirectory(this.actionService, caller, dependencySnapshot, plannedRoles);
    return Promise.all(views.map(async view => ({ ...view, availability: await this.resolve(caller, view, new Set(), policy, pass) })));
  }

  async resolve(
    caller: ActionCallContext,
    view: ActionView,
    ancestors: ReadonlySet<string> = new Set(),
    policy: ActionAvailabilityPolicy | undefined = this.options.actionAvailability,
    pass?: DiscoveryPass,
    collector?: VerifiedCheckCollector,
  ): Promise<ActionAvailability> {
    if (!view.availability.available) return view.availability;
    const key = JSON.stringify([view.capability_id, view.provider.provider_id]);
    if (ancestors.has(key)) return { available: false, code: "actions.dependency_cycle", reason: "Cyclic action or scene dependency", text_key: "workbench.local.error.dependency-cycle" };
    const path = new Set(ancestors).add(key);
    const state = await policy?.(caller, view) ?? view.availability;
    if (!state.available) return state;
    if (collector) {
      const descriptor = this.capabilities.descriptor(
        { capability_id: view.capability_id, provider_id: view.provider.provider_id },
        caller.project_id,
      );
      const token = descriptor && this.capabilities.registrationToken(descriptor);
      if (!descriptor || !token) collector.untrackable = true;
      else if (!collector.actions.has(descriptor)) collector.actions.set(descriptor, { descriptor, token, view });
    }
    if (!view.action.required_actions?.length && !view.action.required_roles?.length && !view.action.required_scene) return state;
    const dependencies = pass ?? dependencyDirectory(this.actionService, caller);
    const firstAction = dependencies.actions();
    for (const reference of view.action.required_actions ?? []) {
      let dependency: ActionView | undefined;
      try {
        dependency = await firstAction(reference);
      } catch (error) {
        // Named without its provider where several hold it: this row is unavailable, the directory still answers (W1-f).
        if (error instanceof ActionError && error.code === "actions.provider_ambiguous") return { available: false, code: error.code, reason: "Multiple action providers", text_key: error.text_key ?? "common.error.same-name-choice", text_args: error.text_args };
        throw error;
      }
      if (!dependency) return platformActionUnavailable("actions.dependency_missing", "Required action missing or inaccessible");
      if (reference.provider_id && dependency.provider.provider_id !== reference.provider_id) {
        return { available: false, code: "actions.provider_changed", reason: "Required action provider changed", text_key: "workbench.local.error.provider-changed" };
      }
      const dependencyState = await this.resolve(caller, dependency, path, policy, dependencies, collector);
      if (!dependencyState.available) return dependencyState;
    }
    if (view.action.required_roles?.length) {
      const roles = view.action.required_roles;
      const byProvider = new Map<string, Map<number, ActionView>>();
      for (const candidate of await dependencies.withRoles(roles)) {
        roles.forEach((role, index) => {
          if (candidate.action.input_type === role.input_type && candidate.action.output_type === role.output_type) {
            const group = byProvider.get(candidate.provider.provider_id) ?? new Map();
            if (!group.has(index)) group.set(index, candidate);
            byProvider.set(candidate.provider.provider_id, group);
          }
        });
      }
      let firstFailure: ActionAvailability | null = null;
      let satisfied = false;
      for (const group of byProvider.values()) {
        if (group.size < roles.length) continue;
        let providerFailure: ActionAvailability | null = null;
        const roleCollector = collector ? { actions: new Map<HostCapabilityDescriptor, VerifiedActionNode>(), scenes: [] as VerifiedSceneNode[] } : undefined;
        for (const dep of group.values()) {
          const depState = await this.resolve(caller, dep, path, policy, dependencies, roleCollector);
          if (!depState.available) { providerFailure = depState; break; }
        }
        if (!providerFailure) {
          if (collector && roleCollector) mergeCollector(collector, roleCollector);
          satisfied = true;
          break;
        }
        firstFailure ??= providerFailure;
      }
      if (!satisfied) return firstFailure ?? platformActionUnavailable("actions.dependency_missing", "Required action protocol unavailable");
    }
    if (!view.action.required_scene) return state;
    // The requiring provider's own scene when it registers one of this identity; else the only one in scope, or an ambiguity said as one.
    const named = this.actionService.requiredScene(caller, view.provider.provider_id, view.action.required_scene);
    let scene: ActionSceneView | undefined;
    try { scene = await dependencies.scene(named); } catch (error) {
      if (error instanceof ActionError && error.code === "actions.provider_ambiguous") return { available: false, code: error.code, reason: "Multiple action providers", text_key: error.text_key ?? "common.error.same-name-choice", text_args: error.text_args };
      throw error;
    }
    if (!scene) return { available: false, code: "actions.scene_missing", reason: "Selected scene missing or inaccessible", text_key: "workbench.scene.error.missing" };
    const required = { scene_id: scene.definition.scene_id, version: scene.definition.version, provider_id: scene.provider.provider_id };
    const sceneState = scene.availability.available ? await this.options.sceneAvailability?.(caller, scene) ?? scene.availability : scene.availability;
    if (!sceneState.available) return sceneState;
    const bindings = await dependencies.bindings(required);
    if (!bindings.length) return { available: false, code: "actions.binding_required", reason: "Scene has no enabled judgment rule", text_key: "workbench.scene.error.rule-required" };
    const bindingCollectors = collector
      ? bindings.map(() => ({ actions: new Map<HostCapabilityDescriptor, VerifiedActionNode>(), scenes: [] as VerifiedSceneNode[] }))
      : undefined;
    const states = await Promise.all(bindings.map(async (binding, index) => {
      const subCollector = bindingCollectors?.[index];
      if (!binding.availability.available) return binding.availability;
      const fn = await firstAction(binding.function);
      // The binding's own availability already says when its rule was deleted (`usages`); reaching here, it is gone from this caller's view.
      if (!fn) return sceneMismatchUnavailable("actions.binding_invalid", { code: "judgment_missing" });
      const fnState = await this.resolve(caller, fn, path, policy, dependencies, subCollector);
      if (!fnState.available) return fnState;
      if (scene.definition.recommendation_source === "subject-offers") {
        const keys = judgmentRecommendationKeys(fn) ?? [];
        const choices = (await dependencies.choices()).filter(choice => keys.includes(choice.key));
        for (const choice of choices) for (const reference of [choice.source, choice.action]) {
          // The offer pins its exact provider, so this finds that provider's row or none.
          const dependency = await firstAction(reference);
          if (!dependency || dependency.provider.provider_id !== reference.provider_id) return { available: false, code: "actions.binding_invalid", reason: "Recommended action unavailable", text_key: "workbench.capabilities.capability-selection-unavailable" };
          const available = await this.resolve(caller, dependency, path, policy, dependencies, subCollector);
          if (!available.available) return available;
        }
      }
      subCollector?.scenes.push({
        reference: required,
        bindingId: binding.binding_id,
        revision: binding.revision,
        fn: { capability_id: fn.capability_id, provider_id: fn.provider.provider_id },
      });
      return fnState;
    }));
    const winningIndex = states.findIndex(item => item.available);
    if (winningIndex >= 0) {
      if (collector && bindingCollectors?.[winningIndex]) mergeCollector(collector, bindingCollectors[winningIndex]!);
      return states[winningIndex]!;
    }
    return states[0]!;
  }

  /** Throws the reason when the Host's policy, or what the action needs, says the call cannot go ahead now. */
  async check(caller: ActionCallContext, capability: ActionReference): Promise<void> {
    if (caller.project_id) this.options.assertProjectAvailable?.(caller.project_id);
    const definition = this.capabilities.descriptor(capability, caller.project_id, callerSees(caller));
    if (!definition?.action || !definition.action_provider) return;
    admitPluginCall(caller, definition.action);
    const availability = await this.capabilities.availabilityAsync(caller, definition);
    if (!availability.available) {
      // A disabled plugin has no directory entry. Its saved reference still gets the project's own refusal before dispatch (decision 92 ②).
      if (availability.code === "actions.plugin_disabled") throw actionErrorFromAvailability(availability);
      return;
    }
    const cacheKey = actionKey({ ...capability, provider_id: definition.action_provider.provider_id });
    const callerPlans = this.verifiedChecks.get(caller);
    const existing = callerPlans?.get(cacheKey);
    if (existing && await this.verifyPlan(caller, definition, existing)) return;
    callerPlans?.delete(cacheKey);

    const directoryGen = this.actionService.directoryGeneration();
    const readCheckGen = currentReadCheckGeneration();
    const collector: VerifiedCheckCollector | undefined = caller.stage_scene_metadata
      ? undefined
      : { actions: new Map(), scenes: [] };
    const state = await this.resolve(
      caller,
      { ...definition, operation: definition.operation, action: definition.action, provider: definition.action_provider, availability },
      new Set(),
      this.options.actionAvailability,
      undefined,
      collector,
    );
    if (!state.available) throw actionErrorFromAvailability(state);
    if (collector && !collector.untrackable
      && directoryGen === this.actionService.directoryGeneration()
      && readCheckGen === currentReadCheckGeneration()) {
      let map = this.verifiedChecks.get(caller);
      if (!map) {
        map = new Map();
        this.verifiedChecks.set(caller, map);
      }
      map.set(cacheKey, {
        directoryGen,
        readCheckGen,
        actions: [...collector.actions.values()],
        scenes: collector.scenes,
      });
    }
  }

  private async verifyPlan(caller: ActionCallContext, rootDefinition: HostCapabilityDescriptor, plan: VerifiedCheckPlan): Promise<boolean> {
    if (plan.directoryGen !== this.actionService.directoryGeneration()
      || plan.readCheckGen !== currentReadCheckGeneration()) return false;
    const root = plan.actions[0];
    if (!root || root.descriptor !== rootDefinition || this.capabilities.registrationToken(rootDefinition) !== root.token) return false;
    const rootPolicy = await this.options.actionAvailability?.(caller, root.view);
    if (rootPolicy && !rootPolicy.available) return false;
    for (let i = 1; i < plan.actions.length; i++) {
      const node = plan.actions[i]!;
      if (this.capabilities.descriptor(node.descriptor, caller.project_id) !== node.descriptor
        || this.capabilities.registrationToken(node.descriptor) !== node.token) return false;
      if (!(await this.capabilities.availabilityAsync(caller, node.descriptor)).available) return false;
      const policyState = await this.options.actionAvailability?.(caller, node.view);
      if (policyState && !policyState.available) return false;
    }
    for (const sceneNode of plan.scenes) {
      const sceneView = await this.actionService.sceneViewOneAsync(caller, sceneNode.reference);
      if (!sceneView?.availability.available) return false;
      const sceneState = await this.options.sceneAvailability?.(caller, sceneView) ?? sceneView.availability;
      if (!sceneState.available) return false;
      if (!await this.actionService.sceneBindingMatches(caller, sceneNode.reference, sceneNode.bindingId, sceneNode.revision, sceneNode.fn)) {
        return false;
      }
    }
    return plan.directoryGen === this.actionService.directoryGeneration()
      && plan.readCheckGen === currentReadCheckGeneration();
  }
}

function mergeCollector(target: VerifiedCheckCollector, source: VerifiedCheckCollector): void {
  if (source.untrackable) target.untrackable = true;
  for (const [descriptor, node] of source.actions) {
    if (!target.actions.has(descriptor)) target.actions.set(descriptor, node);
  }
  target.scenes.push(...source.scenes);
}

/** The identity a dependency names, with its provider when it names one: two providers' same-named actions are two keys. */
const actionKey = (reference: ActionReference) => JSON.stringify([reference.capability_id, reference.provider_id ?? null]);

type RequiredRole = NonNullable<ActionView["action"]["required_roles"]>[number];
const roleKey = (role: RequiredRole) => JSON.stringify([role.input_type, role.output_type]);

function collectRequiredRoles(views: readonly ActionView[]): RequiredRole[] {
  const seen = new Set<string>(), roles: RequiredRole[] = [];
  for (const view of views) {
    if (!view.availability.available || !view.action.required_roles?.length) continue;
    for (const role of view.action.required_roles) {
      const key = roleKey(role);
      if (seen.has(key)) continue;
      seen.add(key);
      roles.push(role);
    }
  }
  return roles;
}

/**
 * Share reference lookups only while projecting one caller's views, including the narrower dependency read for inspection. A reference
 * is resolved as the registry resolves it (`actionDirectoryLookup`, `discoverForProviderCheck`): by its provider, or as the only one of its
 * identity; a named provider that is gone gets the row that now has the identity, so the check says the provider changed.
 */
function dependencyDirectory(service: ActionService, caller: ActionCallContext, snapshot?: readonly ActionView[], plannedRoles?: readonly RequiredRole[]): DiscoveryPass {
  const snapshotGeneration = snapshot ? service.directoryGeneration() : undefined;
  const snapshotLookup = snapshot ? actionDirectoryLookup(snapshot) : undefined;
  const snapshotCurrent = () => snapshot !== undefined && service.directoryGeneration() === snapshotGeneration;
  let liveGeneration = service.directoryGeneration();
  let actions: Promise<readonly ActionView[]> | undefined;
  let choices: readonly SubjectOfferChoiceView[] | Promise<readonly SubjectOfferChoiceView[]> | undefined;
  let plannedRoleRows: Promise<readonly ActionView[]> | undefined;
  const actionMatches = new Map<string, Promise<ActionView | undefined>>();
  const bindings = new Map<string, Promise<ActionSceneUsage[]>>();
  const sceneMatches = new Map<string, Promise<ActionSceneView | undefined>>();
  const roleRows = new Map<string, Promise<readonly ActionView[]>>();
  const resetIfStale = () => {
    const current = service.directoryGeneration();
    if (current === liveGeneration) return;
    liveGeneration = current;
    actions = undefined;
    choices = undefined;
    plannedRoleRows = undefined;
    actionMatches.clear();
    bindings.clear();
    sceneMatches.clear();
    roleRows.clear();
  };
  const directory = () => {
    resetIfStale();
    return actions ??= service.discoverAsync(caller);
  };
  // A role is matched by its input and output types alone, so only rows of those types are projected (with their availability), never the
  // whole directory; the rows keep the directory's order. The full snapshot answers while its directory generation is still current;
  // otherwise one shared pass covers every distinct role needed by the top-level views instead of running a separate `discoverAsync` per role group.
  const plannedKeys = plannedRoles?.length ? new Set(plannedRoles.map(roleKey)) : undefined;
  const withRoles = (roles: readonly RequiredRole[]) => {
    const fits = (action: ActionView["action"]) => roles.some(role => action.input_type === role.input_type && action.output_type === role.output_type);
    if (snapshotCurrent()) return snapshot!.filter(view => fits(view.action));
    resetIfStale();
    if (actions) return actions.then(rows => rows.filter(view => fits(view.action)));
    if (plannedKeys && roles.every(role => plannedKeys.has(roleKey(role)))) {
      plannedRoleRows ??= service.discoverAsync(caller, undefined, definition =>
        plannedRoles!.some(role => definition.action.input_type === role.input_type && definition.action.output_type === role.output_type));
      return plannedRoleRows.then(rows => rows.filter(view => fits(view.action)));
    }
    const key = JSON.stringify(roles.map(role => [role.input_type, role.output_type]));
    let rows = roleRows.get(key);
    if (!rows) roleRows.set(key, rows = service.discoverAsync(caller, undefined, definition => fits(definition.action)));
    return rows;
  };
  const lookupAction = (reference: ActionReference): ActionView | undefined | Promise<ActionView | undefined> => {
    if (snapshotCurrent()) return snapshotLookup!(reference);
    resetIfStale();
    const key = actionKey(reference);
    let row = actionMatches.get(key);
    if (!row) actionMatches.set(key, row = service.discoverForProviderCheckAsync(caller, reference));
    return row;
  };
  return {
    actions: () => lookupAction,
    withRoles,
    scene: reference => {
      resetIfStale();
      const key = sceneKey(reference);
      let row = sceneMatches.get(key);
      if (!row) sceneMatches.set(key, row = service.sceneViewOneAsync(caller, reference));
      return row;
    },
    bindings: reference => {
      resetIfStale();
      const key = sceneKey(reference);
      let rows = bindings.get(key);
      if (!rows) {
        const snapshotArg = snapshotCurrent() ? { views: snapshot!, generation: snapshotGeneration! } : undefined;
        rows = service.usages(caller, undefined, reference, snapshotArg).then(usages => usages.filter(binding => binding.enabled));
        bindings.set(key, rows);
      }
      return rows;
    },
    choices: () => {
      if (snapshotCurrent()) return choices ??= subjectOfferChoices(snapshot!);
      resetIfStale();
      return choices ??= directory().then(subjectOfferChoices);
    },
  };
}

/** A scene reference's identity and the provider it names, if any: two plugins' scenes of one id are two keys. */
function sceneKey(reference: { readonly scene_id: string; readonly version: number; readonly provider_id?: string }): string {
  return JSON.stringify([reference.scene_id, reference.version, reference.provider_id ?? null]);
}
