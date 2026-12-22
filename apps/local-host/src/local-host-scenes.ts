import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { sceneMismatchUnavailable, subjectOfferMismatch, type ActionService, type ActionSelection } from "@molis-ai/molis-work-kernel";
import { sceneConfigurationActions, ActionError, actionErrorFromAvailability, requireSynchronous, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionReference, type ActionSceneView, type ActionView, type SyncActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostErrors } from "@molis-ai/molis-work-host-base";
import { snapshotHostUserAction } from "./installed-stage-identity.js";
import { normalizeReference, type HostSceneClient, type LocalHostOptions, type ProjectLine, type RuntimeEntry } from "./local-host-project-line.js";
import { verifiedCaller } from "./plugin-callers.js";

const immutableRefLists = new WeakSet<readonly unknown[]>();

function snapshotRefs<T extends object>(items: readonly T[]): readonly T[] {
  if (immutableRefLists.has(items)) return items;
  const frozen = Object.freeze(items.map(item => Object.freeze({ ...item })));
  immutableRefLists.add(frozen);
  return frozen;
}

export function snapshotCaller(caller: ActionCallContext): ActionCallContext {
  return { ...caller, permissions: Object.isFrozen(caller.permissions) ? caller.permissions : Object.freeze([...caller.permissions]),
    ...(caller.user_action ? { user_action: snapshotHostUserAction(caller.user_action) } : {}),
    ...(caller.allowed_actions ? { allowed_actions: snapshotRefs(caller.allowed_actions) } : {}),
  };
}

/** Long calls outside the project queue are cancelled before close waits for their cleanup. */
export function callSignal(definition: { action?: { scheduling?: string } }, entry: () => Pick<RuntimeEntry<unknown>, "observing"> | undefined, signal: AbortSignal | undefined): { signal?: AbortSignal } {
  const closing = definition.action?.scheduling === "concurrent" ? entry()?.observing.signal : undefined;
  if (!closing) return signal ? { signal } : {};
  return { signal: signal ? AbortSignal.any([signal, closing]) : closing };
}

/** A scene keeps the Host's real closing fence across its asynchronous owner checks. */
export function hostAuthorityContext(caller: ActionCallContext, current: () => boolean): ActionCallContext {
  const assertActive = () => {
    if (!current()) throw new ActionError("actions.host_closed", "Action host closed", { text_key: "common.error.unavailable" });
    caller.signal?.throwIfAborted();
  };
  return { ...caller, assert_authority_current: (reference, requiredPermissions) => {
    assertActive();
    requireSynchronous(caller.assert_authority_current?.(reference, requiredPermissions), "Final authority check must be synchronous");
    assertActive();
  } };
}

/** What a synchronous client asks of the Host that hands it out. */
export interface SyncClientHost<Runtime> {
  readonly actionService: ActionService;
  readonly line: ProjectLine<Runtime>;
  readonly options: Pick<LocalHostOptions<Runtime>, "actionAvailability">;
  assertRunning(): void;
}

/** What a synchronous call may reach (`ActionService` `admitSync`): an action only plugins call, ready now, with everything it requires ready too. */
export function admitSyncCall<Runtime>(host: SyncClientHost<Runtime>, caller: ActionCallContext, capability: ActionReference): void {
  const actions = host.actionService.discover(caller);
  const check = (reference: ActionReference, ancestors: ReadonlySet<string>): void => {
    const key = reference.capability_id, action = actions.find(item => item.capability_id === key);
    if (!action) throw new ActionError("actions.missing", "Action not registered or inaccessible", { text_key: "common.error.not-found" });
    if (action.action.audiences.length !== 1 || action.action.audiences[0] !== "plugin") {
      throw new ActionError("actions.async_required", "Public action requires async dispatch", { text_key: "common.error.internal" });
    }
    if (reference.provider_id && reference.provider_id !== action.provider.provider_id) throw new ActionError("actions.provider_changed", "Action provider changed", { text_key: "workbench.local.error.provider-changed" });
    if (!action.availability.available) throw actionErrorFromAvailability(action.availability);
    if (ancestors.has(key)) throw new ActionError("actions.dependency_cycle", "Cyclic action dependency", { text_key: "workbench.local.error.dependency-cycle" });
    const state = requireSynchronous(host.options.actionAvailability?.(caller, action), "Host availability requires async dispatch");
    if (state && !state.available) throw actionErrorFromAvailability(state);
    if (action.action.required_scene) throw new ActionError("actions.async_required", "Binding requires an async check", { text_key: "common.error.internal" });
    for (const dependency of action.action.required_actions ?? []) check(dependency, new Set(ancestors).add(key));
  };
  check(capability, new Set());
}

/** Transaction-bound Plugin SDK calls only; public actions retain queued asynchronous dispatch. */
export function createSyncActionClient<Runtime>(host: SyncClientHost<Runtime>, reference: LocalHostProjectReference): SyncActionClient {
  const project = normalizeReference(reference), entry = host.line.ensureEntry(project);
  return { invokeSync: (caller, capability, input) => {
    host.assertRunning();
    if (!host.line.isReady(entry)) {
      throw hostErrors.project_closing("Synchronous action requires an open project", { key: "workbench.local.error.project-closed" });
    }
    if (caller.project_id !== project.project_id) throw new ActionError("actions.scope_mismatch", "Caller project mismatch", { text_key: "common.error.forbidden" });
    if (caller.audience !== "plugin") throw new ActionError("actions.forbidden", "Sync entry requires a trusted SDK caller", { text_key: "common.error.forbidden" });
    return host.actionService.invokeSync(verifiedCaller(snapshotCaller(caller)), capability, input);
  } };
}

/** What the scene client asks of the Host that hands it out. */
export interface SceneHost {
  readonly actionService: ActionService;
  readonly options: Pick<LocalHostOptions<unknown>, "sceneAvailability">;
  assertRunning(): void;
  /** The Host runs, the project (when there is one) is not closing, and neither is the project the running call belongs to. */
  authorityCurrent(project: LocalHostProjectReference | undefined): boolean;
  withRuntime(project: LocalHostProjectReference, operation: () => undefined): Promise<undefined>;
  discoverActions(caller: ActionCallContext, select?: ActionSelection): Promise<ActionView[]>;
  checkActionAvailability(caller: ActionCallContext, capability: ActionReference): Promise<void>;
  /** A scene's work takes its place on the project's line (the Home's, with no project), as part of the call that triggered it. */
  queueScene<Result>(project: LocalHostProjectReference | undefined, id: string, version: number, operation: () => Promise<Result>): Promise<Result>;
  /** The client a scene run makes its calls through: part of that run, so it takes the run's place on the line. */
  stepClient(project: LocalHostProjectReference | undefined): ActionClient;
}

/** A scene by its identity and, when the caller names it, whose scene it is (scenes of one id from different plugins coexist). */
type SceneRef = { readonly scene_id: string; readonly version: number; readonly provider_id?: string };
const sceneReference = (scene_id: string, version: number, provider_id: string | undefined): SceneRef =>
  provider_id === undefined ? { scene_id, version } : { scene_id, version, provider_id };

export function createSceneClient(host: SceneHost, reference?: LocalHostProjectReference): HostSceneClient {
  const project = reference ? normalizeReference(reference) : undefined;
  const prepare = async (caller: ActionCallContext): Promise<ActionCallContext> => {
    host.assertRunning();
    caller.signal?.throwIfAborted();
    if (caller.project_id !== (project?.project_id ?? null)) throw new ActionError("actions.scope_mismatch", "Scene context project mismatch", { text_key: "common.error.forbidden" });
    const bound = hostAuthorityContext(verifiedCaller(snapshotCaller(caller)), () => host.authorityCurrent(project));
    if (project) await host.withRuntime(project, () => undefined);
    caller.signal?.throwIfAborted();
    return bound;
  };
  const needsOffers = (scene: ActionSceneView) => scene.compatible && scene.definition.recommendation_source === "subject-offers";
  const withPolicy = async (caller: ActionCallContext, rows: readonly ActionSceneView[], loadDirectory: () => Promise<ActionView[]>, judgment?: ActionReference) => {
    const directory = judgment && rows.some(needsOffers) ? await loadDirectory() : [];
    const fn = judgment ? directory.find(action => action.capability_id === judgment.capability_id) : undefined;
    return Promise.all(rows.map(async scene => {
      const mismatch = fn && needsOffers(scene)
        ? subjectOfferMismatch(fn, directory) : undefined;
      const policy = await host.options.sceneAvailability?.(caller, scene);
      return { ...scene, ...(mismatch ? { compatible: false, mismatch } : {}),
        configuration_availability: scene.configuration_availability.available ? policy ?? scene.configuration_availability : scene.configuration_availability,
        availability: scene.availability.available ? policy ?? scene.availability : scene.availability };
    }));
  };
  const scenes = async (caller: ActionCallContext, judgment?: ActionReference, loadDirectory = () => host.discoverActions(caller), sceneRef?: SceneRef) =>
    withPolicy(caller, await host.actionService.discoverScenesAsync(caller, judgment, sceneRef), loadDirectory, judgment);
  /**
   * `use: { run: binding_id }` checks a saved binding about to run and refuses it as the kernel's usages, describe and `runScene` do:
   * a missing judgment takes the binding's own usage answer (the one place that asks the rule's owner whether it was deleted,
   * `actions.judgment_deleted`); any other mismatch is `actions.binding_invalid`.
   */
  const check = async (
    caller: ActionCallContext,
    sceneRef: SceneRef,
    judgment?: ActionReference,
    use: "bind" | "configure" | { readonly run: string } = "bind",
  ) => {
    const raw = await host.actionService.sceneViewOneAsync(caller, sceneRef, judgment);
    const scene = raw ? (await withPolicy(caller, [raw], () => host.discoverActions(caller), judgment))[0] : undefined;
    if (!scene) throw new ActionError("actions.scene_missing", "Scene missing or inaccessible", { text_key: "workbench.scene.error.missing" });
    const availability = use === "configure" ? scene.configuration_availability : scene.availability;
    const stored = typeof use === "object" ? use.run : undefined, mismatch = scene.mismatch;
    const refused = !availability.available ? availability : !mismatch ? undefined
      : stored === undefined ? sceneMismatchUnavailable("actions.scene_incompatible", mismatch)
        : mismatch.code === "judgment_missing" ? (await host.actionService.usages(caller, judgment, sceneRef)).find(usage => usage.binding_id === stored)?.availability
          ?? sceneMismatchUnavailable("actions.binding_invalid", mismatch)
          : sceneMismatchUnavailable("actions.binding_invalid", mismatch);
    if (refused && !refused.available) throw actionErrorFromAvailability(refused);
  };
  const queue = <Result>(id: string, version: number, operation: () => Promise<Result>) => host.queueScene(project, id, version, operation);
  return {
    discoverScenes: async (caller, judgment, sceneRef) => scenes(await prepare(caller), judgment, undefined, sceneRef),
    discoverScenesFor: async (caller, judgments, selection) => {
      const bound = await prepare(caller);
      let directory: Promise<ActionView[]> | undefined;
      const loadDirectory = () => directory ??= host.discoverActions(bound);
      return Promise.all((await host.actionService.discoverScenesForAsync(bound, judgments, selection))
        .map((rows, index) => withPolicy(bound, rows, loadDirectory, judgments[index])));
    },
    usages: async (caller, judgment) => {
      const bound = await prepare(caller);
      const [uses, availableScenes] = await Promise.all([host.actionService.usages(bound, judgment), scenes(bound)]);
      const needsDirectory = uses.some(use => availableScenes.some(scene => scene.definition.scene_id === use.scene_id && scene.definition.version === use.scene_version && scene.definition.recommendation_source === "subject-offers"));
      const actions = await host.discoverActions(bound, needsDirectory ? undefined : action => uses.some(use => use.function.capability_id === action.capability_id));
      return uses.map(use => {
        const source = availableScenes.find(scene => scene.definition.scene_id === use.scene_id && scene.definition.version === use.scene_version
          && scene.provider.provider_id === use.scene_provider_id);
        const fn = actions.find(action => action.capability_id === use.function.capability_id);
        const mismatch = fn && source?.definition.recommendation_source === "subject-offers" ? subjectOfferMismatch(fn, actions) : undefined;
        return { ...use, availability: !use.availability.available ? use.availability
          : source && !source.availability.available ? source.availability
            : mismatch ? sceneMismatchUnavailable("actions.binding_invalid", mismatch) : fn?.availability ?? use.availability };
      });
    },
    targets: async (caller, judgment, selection) => {
      const bound = await prepare(caller);
      let directory: Promise<ActionView[]> | undefined;
      const loadDirectory = () => directory ??= host.discoverActions(bound);
      const [targets, availableScenes, actions] = await Promise.all([host.actionService.targets(bound, judgment, selection), scenes(bound, judgment, loadDirectory), loadDirectory()]);
      const fn = judgment ? actions.find(action => action.capability_id === judgment.capability_id && (!judgment.provider_id || judgment.provider_id === action.provider.provider_id)) : undefined;
      return targets.map(target => {
        const source = availableScenes.find(scene => scene.definition.scene_id === target.scene_id && scene.definition.version === target.scene_version && scene.provider.provider_id === target.provider_id);
        const management = source ? sceneConfigurationActions(source.definition) : undefined;
        const managed = (definition: ActionDefinition | undefined) => actions.find(action => action.capability_id === definition?.capability_id && action.provider.provider_id === target.provider_id)?.availability
          ?? { available: false as const, code: "actions.forbidden", reason: "Caller lacks scene permission", text_key: "common.error.forbidden" };
        const disable = managed(management?.disable), enable = managed(management?.enable);
        const configurationAvailability = !target.configuration_availability.available ? target.configuration_availability
          : !source ? { available: false as const, code: "actions.scene_missing", reason: "Scene no longer exists", text_key: "workbench.scene.error.missing" } : !source.configuration_availability.available ? source.configuration_availability : disable;
        return { ...target, configuration_availability: configurationAvailability, availability: !target.availability.available ? target.availability
          : !source ? { available: false as const, code: "actions.scene_missing", reason: "Scene no longer exists", text_key: "workbench.scene.error.missing" }
            : !source.availability.available ? source.availability : source.mismatch ? sceneMismatchUnavailable("actions.scene_incompatible", source.mismatch)
              : !enable.available ? enable : judgment ? fn?.availability ?? { available: false as const, code: "actions.forbidden", reason: "Judgment action inaccessible", text_key: "common.error.forbidden" } : target.availability };
      });
    },
    bind: async (caller, binding, options) => {
      const bound = await prepare(caller);
      const sceneRef = sceneReference(binding.scene_id, binding.scene_version, binding.scene_provider_id ?? options?.provider_id);
      await queue(binding.scene_id, binding.scene_version, async () => {
        await check(bound, sceneRef, binding.enabled ? binding.function : undefined, options && !binding.enabled ? "configure" : "bind");
        if (binding.enabled) await host.checkActionAvailability(bound, binding.function);
        await host.actionService.bind(bound, binding, options ? { ...options, before_write: async () => {
          await check(bound, sceneRef, binding.enabled ? binding.function : undefined, options && !binding.enabled ? "configure" : "bind");
          if (binding.enabled) await host.checkActionAvailability(bound, binding.function);
          await options.before_write?.();
        } } : undefined);
      });
    },
    runScene: async (caller, scene, bindingId, event) => {
      const original = await prepare(caller);
      return queue(scene.scene_id, scene.version, async () => {
        const bound = original;
        const boundFunction = await host.actionService.sceneBindingFunction(bound, scene, bindingId);
        await check(bound, scene, boundFunction, { run: bindingId });
        const client = host.stepClient(project);
        const result = await host.actionService.runScene(bound, scene, bindingId, event, {
          invoke: (context, fn, input) => client.invoke(context, fn, input),
          beforeConsume: async judgment => {
            await check(bound, scene, judgment, { run: bindingId });
            await host.checkActionAvailability(bound, judgment);
          },
        });
        return result;
      });
    },
  };
}
