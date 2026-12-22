import { isDeepStrictEqual } from "node:util";
import {
  ActionError, actionAvailabilityForCaller, modelReadsAction, platformActionUnavailable as unavailable,
  SUBJECT_OFFERS_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_TYPE, requireSynchronous,
  type ActionAvailability, type ActionCallContext, type ActionClient, type ActionProvider, type ActionReference,
  type ActionSceneBinding, type ActionSceneConfigureOptions, type ActionSceneDefinition, type ActionSceneMismatch,
  type ActionSceneSelection, type ActionSceneTarget, type ActionSceneUsage, type ActionSceneView,
  type ActionView, type ExactActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostSceneDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { consumeScene, runSceneEffect, visibleAction } from "./action-execution-context.js";
import { actionDirectoryLookup, actionKey, inCheckPassAsync, inDirectoryPass, inDirectoryPassAsync } from "./action-resolution.js";
import { actionSchemaAccepts, validateActionValue, withoutUndeclared } from "./action-schema.js";
import { assertCurrentAuthority } from "./action-settlement.js";
import { tryNonBlockingCall } from "./call-scope.js";
import { registeredActionMetadata, registeredOneActionMetadata, type ActionSelection, type CapabilityRegistry, type ObserveActionRegistration } from "./capability-registry.js";
import { sceneMismatchUnavailable, subjectOfferMismatch } from "./subject-offer-choices.js";
import {
  actionDefinition, allScenes, assertAvailable, bindingBelongsTo, bindingDisabled, createActionServiceState,
  matchesStageMetadata, metadataVisible, ownerDeleted, requireScene, requireSceneAsync, sceneCurrent, sceneFor,
  sceneKey, sceneMatches, sceneOf, scenePermitted, scenesInScope, sceneVisible,
  type ActionServiceEffects, type ActionServiceState, type RegisteredScene, type SceneReference,
} from "./action-service-access.js";

export interface ActionSceneHost {
  directoryGeneration(): number;
  discover(context: ActionCallContext): ActionView[];
  discoverAsync(context: ActionCallContext, observe?: ObserveActionRegistration, select?: ActionSelection): Promise<ActionView[]>;
  discoverOneAsync(context: ActionCallContext, reference: ActionReference): Promise<ActionView | undefined>;
  discoverScenesAsync(context: ActionCallContext, judgment?: ActionReference, reference?: SceneReference): Promise<ActionSceneView[]>;
  discoverForProviderCheck(context: ActionCallContext, reference: ActionReference): ActionView | undefined;
  discoverForProviderCheckAsync(context: ActionCallContext, reference: ActionReference): Promise<ActionView | undefined>;
  invoke(context: ActionCallContext, reference: ActionReference, input: unknown): Promise<unknown>;
}

/** A saved binding that cannot serve its scene: `actions.judgment_deleted` when its rule was deleted, else `actions.binding_invalid`. */
function storedBindingUnavailable(mismatch: ActionSceneMismatch): ActionAvailability {
  return sceneMismatchUnavailable(mismatch.code === "judgment_deleted" ? "actions.judgment_deleted" : "actions.binding_invalid", mismatch);
}

/** Why `fn` cannot serve `scene`, as a code a page words through `t()` (`ActionSceneMismatch`); `undefined` when it can. */
export function actionSceneMismatch(
  scene: ActionSceneDefinition,
  fn?: ActionView,
  reference?: ActionReference,
  directory: readonly ActionView[] = [],
  provider?: Pick<ActionProvider, "provider_id">,
): ActionSceneMismatch | undefined {
  const mismatch = (code: ActionSceneMismatch["code"]): ActionSceneMismatch => ({ code });
  if (!fn) return mismatch("judgment_missing");
  if (reference?.provider_id && reference.provider_id !== fn.provider.provider_id) return mismatch("judgment_provider_changed");
  if (fn.action.kind !== "judgment") return mismatch("not_judgment");
  const intent = fn.action.result_scene;
  if (intent && (intent.scene_id !== scene.scene_id || intent.version !== scene.version || intent.provider_id !== provider?.provider_id)) return mismatch("other_scene");
  if (scene.subject_kinds.some(kind => !fn.action.subject_kinds.includes(kind))) return mismatch("subject_kinds");
  if (fn.action.input_type && fn.action.input_type !== scene.input_type) return mismatch("input_type");
  if (scene.result_type && scene.result_type !== fn.action.output_type) return mismatch("result_type");
  if (!actionSchemaAccepts(fn.action.input_schema, scene.input_schema)) return mismatch("input_schema");
  if (!fn.action.output_schema || !actionSchemaAccepts(scene.result_schema, fn.action.output_schema)) return mismatch("result_schema");
  if (scene.recommendation_source === "subject-offers") return subjectOfferMismatch(fn, directory);
  return undefined;
}

/**
 * Why a saved binding's judgment cannot serve its scene now. A judgment that no longer resolves is `judgment_deleted` only when its own
 * provider says its store has no such fact (`ActionProviderRegistration.deleted`); hidden from the caller, its plugin stopped, or not
 * registered now (a rule still being filled in) stays `judgment_missing`.
 */
function storedBindingMismatch(
  state: ActionServiceState,
  context: ActionCallContext,
  scene: RegisteredScene,
  fn: ActionView | undefined,
  reference: ActionReference,
  directory?: readonly ActionView[],
): ActionSceneMismatch | undefined {
  if (!reference.provider_id) return { code: "judgment_provider_changed" };
  if (!fn && ownerDeleted(state, context, reference)) return { code: "judgment_deleted" };
  return actionSceneMismatch(scene.definition, fn, reference, directory, scene.provider);
}

function sceneDeclarations(
  state: ActionServiceState,
  context: ActionCallContext,
  selection?: ActionSceneSelection,
  reference?: SceneReference,
) {
  const rows = reference && !selection ? scenesInScope(state, context, reference) : allScenes(state);
  const declared = selection ? new Set(selection.scenes.map(sceneKey)) : undefined;
  return rows.filter(scene => (!selection || scene.provider.plugin_id === selection.plugin_id && declared!.has(sceneKey(scene.definition)))
    && (!reference || sceneMatches(scene, reference)) && sceneVisible(state.effects, scene, context)).map(scene => ({ scene, metadata: { definition: scene.definition, provider: scene.provider } }));
}

function projectScenes(
  context: ActionCallContext,
  declared: readonly { scene: RegisteredScene; metadata: Pick<ActionSceneView, "definition" | "provider"> }[],
  directory: readonly ActionView[] = [],
) {
  const rows = declared.map(({ scene, metadata }) => ({ scene,
    view: { ...metadata, configuration_availability: scene.configurationAvailability(context), availability: scene.availability(context) } }));
  return (judgment?: ActionReference, fn?: ActionView): ActionSceneView[] => rows.map(({ scene, view }) => {
    const mismatch = judgment ? actionSceneMismatch(scene.definition, fn, judgment, directory, scene.provider) : undefined;
    return { ...view, compatible: !mismatch, ...(mismatch ? { mismatch } : {}) };
  });
}

async function projectScenesAsync(
  context: ActionCallContext,
  declared: readonly { scene: RegisteredScene; metadata: Pick<ActionSceneView, "definition" | "provider"> }[],
  directory: readonly ActionView[] = [],
) {
  const settled = await Promise.allSettled(declared.map(async ({ scene, metadata }) => {
    const configPending = tryNonBlockingCall(scene.configurationAvailability, [context], { requireSynchronous: true });
    let configResult: PromiseSettledResult<ActionAvailability>;
    let ownResult: PromiseSettledResult<ActionAvailability>;
    try {
      const ownPending = tryNonBlockingCall(scene.availability, [context], { requireSynchronous: true });
      [configResult, ownResult] = await Promise.allSettled([
        configPending ?? Promise.resolve().then(() => scene.configurationAvailability(context)),
        ownPending ?? Promise.resolve().then(() => scene.availability(context)),
      ]);
    } catch (error) {
      if (configPending) await Promise.allSettled([configPending]);
      throw error;
    }
    if (configResult.status === "rejected") throw configResult.reason;
    if (ownResult.status === "rejected") throw ownResult.reason;
    return { scene, view: { ...metadata, configuration_availability: configResult.value, availability: ownResult.value } };
  }));
  const rows: Array<{ scene: RegisteredScene; view: Omit<ActionSceneView, "compatible" | "mismatch"> }> = [];
  for (const entry of settled) {
    if (entry.status === "rejected") throw entry.reason;
    rows.push(entry.value);
  }
  return (judgment?: ActionReference, fn?: ActionView): ActionSceneView[] => rows.map(({ scene, view }) => {
    const mismatch = judgment ? actionSceneMismatch(scene.definition, fn, judgment, directory, scene.provider) : undefined;
    return { ...view, compatible: !mismatch, ...(mismatch ? { mismatch } : {}) };
  });
}

/** Projects only the target judgment, subject-offer sources, and their declared target actions via `discoverAsync`. */
function subjectOfferDirectoryAsync(host: ActionSceneHost, state: ActionServiceState, context: ActionCallContext, ref: ActionReference): Promise<ActionView[]> {
  const refKey = actionKey(ref);
  const offerTargets = new Set<string>();
  const visible = registeredActionMetadata(state.registry, context, (definition, provider) => visibleAction(definition, provider, context));
  for (const row of visible) {
    if (row.action.input_type === SUBJECT_OFFERS_INPUT_TYPE && row.action.output_type === SUBJECT_OFFERS_OUTPUT_TYPE) {
      for (const choice of row.action.subject_offer_choices ?? []) {
        offerTargets.add(JSON.stringify([row.provider.provider_id, choice.action.capability_id]));
      }
    }
  }
  return host.discoverAsync(context, undefined, (definition, provider) =>
    actionKey(definition) === refKey
    || (definition.action.input_type === SUBJECT_OFFERS_INPUT_TYPE && definition.action.output_type === SUBJECT_OFFERS_OUTPUT_TYPE)
    || offerTargets.has(JSON.stringify([provider.provider_id, definition.capability_id])));
}

/**
 * Non-blocking counterpart to `requireCompatible`: evaluates inside an isolated `inCheckPassAsync` (never reuses a listing’s answers,
 * C-09) and projects only the target judgment, subject-offer sources, and their declared offer target actions via `discoverAsync` so
 * `subject-offers` scenes never trigger synchronous `Atomics.wait` `discover()` storms.
 */
function requireCompatibleAsync(
  host: ActionSceneHost,
  state: ActionServiceState,
  context: ActionCallContext,
  scene: RegisteredScene,
  ref: ActionReference,
  stored = false,
): Promise<ActionView> {
  return inCheckPassAsync(async () => {
    const directory = scene.definition.recommendation_source === "subject-offers"
      ? await subjectOfferDirectoryAsync(host, state, context, ref) : undefined;
    const fn = directory ? actionDirectoryLookup(directory)(ref) : await host.discoverForProviderCheckAsync(context, ref);
    const mismatch = stored ? storedBindingMismatch(state, context, scene, fn, ref, directory) : actionSceneMismatch(scene.definition, fn, ref, directory, scene.provider);
    if (mismatch) assertAvailable(stored ? storedBindingUnavailable(mismatch) : sceneMismatchUnavailable("actions.scene_incompatible", mismatch));
    assertAvailable(fn!.availability);
    return fn!;
  });
}

function sceneViewOneOp(host: ActionSceneHost, state: ActionServiceState, context: ActionCallContext, reference: SceneReference, judgment?: ActionReference): ActionSceneView | undefined {
  const scene = sceneFor(state, context, reference);
  if (!scene || !sceneVisible(state.effects, scene, context)) return undefined;
  const directory = judgment && scene.definition.recommendation_source === "subject-offers" ? host.discover(context) : undefined;
  const fn = judgment ? (directory ? actionDirectoryLookup(directory)(judgment) : host.discoverForProviderCheck(context, judgment)) : undefined;
  const mismatch = judgment ? actionSceneMismatch(scene.definition, fn, judgment, directory, scene.provider) : undefined;
  return {
    definition: scene.definition,
    provider: scene.provider,
    configuration_availability: scene.configurationAvailability(context),
    availability: scene.availability(context),
    compatible: !mismatch,
    ...(mismatch ? { mismatch } : {}),
  };
}

async function sceneViewOneAsyncOp(
  host: ActionSceneHost,
  state: ActionServiceState,
  context: ActionCallContext,
  reference: SceneReference,
  judgment?: ActionReference,
): Promise<ActionSceneView | undefined> {
  const scene = sceneFor(state, context, reference);
  if (!scene || !sceneVisible(state.effects, scene, context)) return undefined;
  const directory = judgment && scene.definition.recommendation_source === "subject-offers"
    ? await subjectOfferDirectoryAsync(host, state, context, judgment) : undefined;
  const fn = judgment ? (directory ? actionDirectoryLookup(directory)(judgment) : await host.discoverForProviderCheckAsync(context, judgment)) : undefined;
  const mismatch = judgment ? actionSceneMismatch(scene.definition, fn, judgment, directory, scene.provider) : undefined;
  const configPending = tryNonBlockingCall(scene.configurationAvailability, [context], { requireSynchronous: true });
  let configuration_availability: ActionAvailability;
  let availability: ActionAvailability;
  try {
    const ownPending = tryNonBlockingCall(scene.availability, [context], { requireSynchronous: true });
    const results = await Promise.allSettled([
      configPending ?? Promise.resolve().then(() => scene.configurationAvailability(context)),
      ownPending ?? Promise.resolve().then(() => scene.availability(context)),
    ]);
    if (results[0].status === "rejected") throw results[0].reason;
    if (results[1].status === "rejected") throw results[1].reason;
    configuration_availability = results[0].value;
    availability = results[1].value;
  } catch (error) {
    if (configPending) await Promise.allSettled([configPending]);
    throw error;
  }
  return {
    definition: scene.definition,
    provider: scene.provider,
    configuration_availability,
    availability,
    compatible: !mismatch,
    ...(mismatch ? { mismatch } : {}),
  };
}

async function sceneBindingFunctionOp(
  state: ActionServiceState,
  context: ActionCallContext,
  reference: SceneReference,
  bindingId: string,
): Promise<ActionReference | undefined> {
  const scene = sceneFor(state, context, reference);
  if (!scene || !sceneVisible(state.effects, scene, context)) return undefined;
  const bindings = await (tryNonBlockingCall(scene.handler.bindings, [context]) ?? scene.handler.bindings(context));
  return bindings.find(b => b.binding_id === bindingId && bindingBelongsTo(b, scene, context))?.function;
}

async function sceneBindingMatchesOp(
  state: ActionServiceState,
  context: ActionCallContext,
  reference: SceneReference,
  bindingId: string,
  revision: string | undefined,
  fn: ExactActionReference,
): Promise<boolean> {
  const scene = sceneFor(state, context, reference);
  if (!scene || !sceneVisible(state.effects, scene, context)) return false;
  const bindings = await (tryNonBlockingCall(scene.handler.bindings, [context]) ?? scene.handler.bindings(context));
  const current = bindings.find(b => b.binding_id === bindingId && bindingBelongsTo(b, scene, context));
  return !!current?.enabled
    && current.revision === revision
    && current.function.capability_id === fn.capability_id
    && current.function.provider_id === fn.provider_id;
}

function holdRequiredSceneOp(state: ActionServiceState, context: ActionCallContext, required: SceneReference) {
  const reference = { scene_id: required.scene_id, scene_version: required.version, provider_id: required.provider_id };
  const original = requireScene(state, context, reference);
  const bindings = () => {
    if (requireScene(state, context, reference) !== original) throw new ActionError("actions.provider_changed", "Required scene changed", { text_key: "workbench.kernel.error.scene-changed" });
    const rows = requireSynchronous(original.handler.bindings(context), "Scene bindings must be readable synchronously when saving");
    return rows.filter(row => row.enabled && bindingBelongsTo(row, original, context));
  };
  const seen = structuredClone(bindings());
  if (!seen.length) throw new ActionError("actions.binding_required", "Scene requires an enabled judgment binding", { text_key: "workbench.kernel.error.rule-required" });
  return { definition: original.definition, provider: original.provider, bindings: seen, assertCurrent: () => {
    if (!isDeepStrictEqual(bindings(), seen)) throw new ActionError("actions.conflict", "Scene bindings changed during authorization", { text_key: "workbench.kernel.error.grant-changed" });
  } };
}

/** One own binding's metadata snapshot; no wider caller enters a provider or scene callback. */
async function stageMetadataUsage(state: ActionServiceState, context: ActionCallContext, scene: RegisteredScene, original: ActionSceneBinding): Promise<ActionSceneUsage> {
  const binding = structuredClone(original), authority = context.stage_scene_metadata!;
  const entry = actionDefinition(state.registry, context, authority.entry);
  const target = actionDefinition(state.registry, context, binding.function);
  const entryToken = state.registry.registrationToken(entry), targetToken = state.registry.registrationToken(target);
  const reference = { ...binding.function, provider_id: target.action_provider!.provider_id };
  const check = () => {
    context.signal?.throwIfAborted();
    if (!sceneCurrent(state, scene)
      || !entryToken || state.registry.registrationToken(entry) !== entryToken
      || !targetToken || state.registry.registrationToken(target) !== targetToken) throw new ActionError("actions.provider_changed", "Entry, scene or judgment registration changed", { text_key: "workbench.kernel.error.scene-changed" });
    requireSynchronous(context.assert_authority_current?.(authority.entry, entry.action?.permissions), "Entry authority check must be synchronous");
    requireSynchronous(context.assert_authority_current?.(reference), "Action authority check must be synchronous");
    context.signal?.throwIfAborted();
  };
  check();
  await context.validate_authority?.(reference); check();
  await context.validate_permissions?.(target.action?.permissions ?? []); check();
  const bindings = await (tryNonBlockingCall(scene.handler.bindings, [context]) ?? scene.handler.bindings(context)); check();
  const current = bindings.find(value => value.binding_id === binding.binding_id && bindingBelongsTo(value, scene, context));
  if (!current || current.revision !== binding.revision || current.enabled !== binding.enabled
    || current.function.capability_id !== binding.function.capability_id
    || current.function.provider_id !== binding.function.provider_id) throw new ActionError("actions.provider_changed", "Scene binding changed", { text_key: "workbench.kernel.error.binding-changed" });
  const directory = scene.definition.recommendation_source === "subject-offers"
    ? await inDirectoryPassAsync(() => Promise.all(registeredActionMetadata(state.registry, context, (definition, provider) => metadataVisible(definition, provider, context))
        .map(async metadata => ({ ...metadata, availability: await state.registry.metadataAvailabilityAsync(context, { ...metadata, action_provider: metadata.provider }) }))))
    : undefined;
  const metadata = directory ? undefined : registeredOneActionMetadata(state.registry, context, reference,
    (definition, provider) => metadataVisible(definition, provider, context));
  const fn = metadata ? { ...metadata, availability: await state.registry.metadataAvailabilityAsync(context, target) }
    : directory?.find(value => value.capability_id === reference.capability_id && value.provider.provider_id === reference.provider_id);
  const mismatch = binding.enabled ? storedBindingMismatch(state, context, scene, fn, reference, directory) : undefined;
  const status = await (tryNonBlockingCall(scene.availability, [context], { requireSynchronous: true }) ?? scene.availability(context));
  const availability = !binding.enabled ? bindingDisabled()
    : !status.available ? status : mismatch ? storedBindingUnavailable(mismatch) : fn!.availability;
  check();
  return { ...binding, scene_provider_id: scene.provider.provider_id, ...(fn ? { function_title: fn.action.title } : {}), availability };
}

async function usagesOp(
  host: ActionSceneHost,
  state: ActionServiceState,
  context: ActionCallContext,
  judgment?: ActionReference,
  reference?: SceneReference,
  directorySnapshot?: { readonly views: readonly ActionView[]; readonly generation: number },
): Promise<ActionSceneUsage[]> {
  const result: ActionSceneUsage[] = []; let known: readonly ActionView[] | undefined, first: ReturnType<typeof actionDirectoryLookup> | undefined;
  for (const scene of allScenes(state)) {
    if ((reference && !sceneMatches(scene, reference)) || !sceneVisible(state.effects, scene, context)) continue;
    for (const binding of await (tryNonBlockingCall(scene.handler.bindings, [context]) ?? scene.handler.bindings(context))) {
      if (!bindingBelongsTo(binding, scene, context)) continue;
      if (judgment && (actionKey(binding.function) !== actionKey(judgment)
        || judgment.provider_id !== undefined && binding.function.provider_id !== judgment.provider_id)) continue;
      if (matchesStageMetadata(context, scene, binding)) { result.push(await stageMetadataUsage(state, context, scene, binding)); continue; }
      // Read only after the first ordinary binding callback, using the original caller's current authority; reuse the caller's
      // same-pass snapshot only while the directory generation has not moved.
      const directory = scene.definition.recommendation_source === "subject-offers"
        ? (known ??= directorySnapshot && host.directoryGeneration() === directorySnapshot.generation
          ? directorySnapshot.views
          : await host.discoverAsync(context))
        : undefined;
      const fn = directory ? (first ??= actionDirectoryLookup(directory))(binding.function) : await host.discoverForProviderCheckAsync(context, binding.function);
      // A switched-off binding says only that; its judgment is judged again when it is switched back on.
      const mismatch = binding.enabled ? storedBindingMismatch(state, context, scene, fn, binding.function, directory) : undefined;
      const status = await (tryNonBlockingCall(scene.availability, [context], { requireSynchronous: true }) ?? scene.availability(context));
      const availability = !binding.enabled ? bindingDisabled()
        : !status.available ? status : mismatch ? storedBindingUnavailable(mismatch) : fn!.availability;
      result.push({ ...structuredClone(binding), scene_provider_id: scene.provider.provider_id,
        availability: actionAvailabilityForCaller(context, availability, fn && availability === fn.availability ? fn.provider : scene.provider) });
    }
  }
  return result;
}

async function targetsOp(
  host: ActionSceneHost,
  state: ActionServiceState,
  context: ActionCallContext,
  judgment?: ActionReference,
  selection?: Pick<ActionSceneTarget, "scene_id" | "scene_version" | "provider_id">,
): Promise<ActionSceneTarget[]> {
  const result: ActionSceneTarget[] = []; let fnLoaded = false, knownFn: ActionView | undefined;
  for (const view of await host.discoverScenesAsync(context, judgment)) {
    if (selection && (view.definition.scene_id !== selection.scene_id || view.definition.version !== selection.scene_version || view.provider.provider_id !== selection.provider_id)) continue;
    const scene = sceneOf(state, view);
    if (!scene) throw new ActionError("actions.provider_changed", "Scene reloaded while reading targets", { text_key: "workbench.kernel.error.scene-changed" });
    if (!scene.handler.targets) continue;
    const targets = await scene.handler.targets(context);
    const bindings = await (tryNonBlockingCall(scene.handler.bindings, [context]) ?? scene.handler.bindings(context));
    if (!sceneCurrent(state, scene)) throw new ActionError("actions.provider_changed", "Scene reloaded while reading targets", { text_key: "workbench.kernel.error.scene-changed" });
    const fn = judgment ? (fnLoaded ? knownFn : await (async () => {
      fnLoaded = true;
      const matched = await host.discoverOneAsync(context, judgment);
      return knownFn = matched && (!judgment.provider_id || matched.provider.provider_id === judgment.provider_id) ? matched : undefined;
    })()) : undefined;
    const ids = new Set<string>();
    for (const target of targets) {
      if (!target.binding_id || !target.title || (target.revision !== null && (typeof target.revision !== "string" || !target.revision)) || ids.has(target.binding_id)) {
        throw new ActionError("actions.target_invalid", "Scene returned an incomplete or duplicate target", { text_key: "common.error.invalid" });
      }
      ids.add(target.binding_id);
      const configurationAvailability = !view.configuration_availability.available ? view.configuration_availability
        : target.availability && !target.availability.available ? target.availability
          : !scenePermitted(state.effects, context, view.definition, view.provider, view.definition.configuration_permissions!, "local_write")
            ? unavailable("actions.forbidden", "Scene configuration permission required") : { available: true as const };
      const availability: ActionAvailability = !configurationAvailability.available ? configurationAvailability : !view.availability.available ? view.availability
        : target.activation_availability && !target.activation_availability.available ? target.activation_availability
          : !scenePermitted(state.effects, context, view.definition, view.provider, target.activation_permissions ?? [], "local_write") ? unavailable("actions.forbidden", "Target activation permission required")
          : view.mismatch ? sceneMismatchUnavailable("actions.scene_incompatible", view.mismatch)
          : fn && !fn.availability.available ? fn.availability : { available: true };
      const binding = bindings.find(b => b.binding_id === target.binding_id && bindingBelongsTo(b, scene, context));
      // A binding saved from another surface can contain its display label. The owner supplies the current target title.
      result.push({ ...structuredClone(target), scene_id: view.definition.scene_id, scene_version: view.definition.version,
        provider_id: view.provider.provider_id, project_id: view.definition.scope === "home" ? null : context.project_id,
        binding: binding ? { ...structuredClone(binding), scene_provider_id: scene.provider.provider_id, title: modelReadsAction(context) ? target.title : binding.title } : null,
        configuration_availability: actionAvailabilityForCaller(context, configurationAvailability, view.provider),
        ...(target.activation_availability && { activation_availability: actionAvailabilityForCaller(context, target.activation_availability, view.provider) }),
        availability: actionAvailabilityForCaller(context, availability, fn && availability === fn.availability ? fn.provider : view.provider),
      });
    }
  }
  return result;
}

async function bindSceneOp(
  host: ActionSceneHost,
  state: ActionServiceState,
  context: ActionCallContext,
  binding: ActionSceneBinding,
  options?: ActionSceneConfigureOptions,
): Promise<void> {
  const purpose = options && !binding.enabled ? "configure" : "execute";
  // The scene this binding is for, named once: the binding read back from its owner below names no provider.
  const named = { scene_id: binding.scene_id, scene_version: binding.scene_version, provider_id: binding.scene_provider_id ?? options?.provider_id };
  const scene = await requireSceneAsync(state, context, named, purpose);
  if (!bindingBelongsTo(binding, scene, context)) throw new ActionError("actions.scope_mismatch", "Binding does not belong to this scene", { text_key: "common.error.forbidden" });
  const requiredPermissions = [...(purpose === "execute" ? scene.definition.permissions : []), ...(options ? scene.definition.configuration_permissions ?? [] : [])];
  let targetRevision: string | null | undefined;
  if (options) {
    assertAvailable(await (tryNonBlockingCall(scene.configurationAvailability, [context], { requireSynchronous: true }) ?? scene.configurationAvailability(context)));
    if (scene.provider.provider_id !== options.provider_id) throw new ActionError("actions.provider_changed", "Scene provider changed", { text_key: "workbench.kernel.error.provider-changed" });
    if (!scene.handler.targets) throw new ActionError("actions.configuration_unavailable", "Scene has no configuration targets", { text_key: "workbench.scene.undeclared" });
    if (!scenePermitted(state.effects, context, scene.definition, scene.provider, scene.definition.configuration_permissions!, "local_write")) throw new ActionError("actions.forbidden", "Scene configuration permission required", { text_key: "common.error.forbidden" });
    const target = (await scene.handler.targets(context)).find(target => target.binding_id === binding.binding_id);
    if (!target) throw new ActionError("actions.binding_missing", "Scene configuration target no longer exists", { text_key: "workbench.kernel.error.target-missing" });
    if (target.availability) assertAvailable(target.availability);
    if (binding.enabled && target.activation_availability) assertAvailable(target.activation_availability);
    if (binding.enabled) {
      requiredPermissions.push(...target.activation_permissions ?? []);
      if (!scenePermitted(state.effects, context, scene.definition, scene.provider, requiredPermissions, "local_write")) throw new ActionError("actions.forbidden", "Target activation permission required", { text_key: "common.error.forbidden" });
    }
    // D6: local scene-binding saves use last-write-wins instead of rejecting a stale caller expected_revision;
    // pass the live target revision into the owner write so edits racing across awaits inside this request are still caught.
    targetRevision = target.revision;
    if (await requireSceneAsync(state, context, named, purpose) !== scene) throw new ActionError("actions.provider_changed", "Scene reloaded", { text_key: "workbench.kernel.error.scene-changed" });
    binding = { ...binding, title: target.title, ...(target.href ? { href: target.href } : { href: undefined }) };
  }
  if (options && !binding.enabled) {
    const current = (await (tryNonBlockingCall(scene.handler.bindings, [context]) ?? scene.handler.bindings(context))).find(value => value.binding_id === binding.binding_id && bindingBelongsTo(value, scene, context));
    if (!current) throw new ActionError("actions.binding_missing", "Target has no judgment binding", { text_key: "workbench.kernel.error.rule-missing" });
    if (actionKey(current.function) !== actionKey(binding.function) || current.function.provider_id !== binding.function.provider_id) throw new ActionError("actions.binding_changed", "Binding changed before deactivation", { text_key: "workbench.kernel.error.binding-changed" });
    binding = { ...current, enabled: false };
  }
  // The owner keeps its own bindings: which provider's scene one is for is the owner itself, never stored in its record.
  const { scene_provider_id: _named, ...kept } = binding;
  const saved: ActionSceneBinding = binding.enabled ? { ...kept, function: { capability_id: binding.function.capability_id,
    provider_id: (await requireCompatibleAsync(host, state, context, scene, binding.function)).provider.provider_id } } : kept;
  const judgment = binding.enabled ? actionDefinition(state.registry, context, saved.function) : undefined, judgmentRegistration = judgment && state.registry.registrationToken(judgment);
  if (options && binding.enabled) {
    const definition = actionDefinition(state.registry, context, saved.function);
    const registration = state.registry.registrationToken(definition);
    await options.before_write?.();
    await context.validate_authority?.(saved.function);
    await context.validate_permissions?.(requiredPermissions);
    if (registration !== state.registry.registrationToken(definition) || await requireSceneAsync(state, context, named, purpose) !== scene) throw new ActionError("actions.provider_changed", "Provider changed during configuration", { text_key: "workbench.kernel.error.scene-changed" });
    await requireCompatibleAsync(host, state, context, scene, saved.function);
  }
  if (options && !binding.enabled) {
    await options.before_write?.();
    await context.validate_permissions?.(requiredPermissions);
  }
  if (await requireSceneAsync(state, context, named, purpose) !== scene) throw new ActionError("actions.provider_changed", "Scene reloaded during configuration", { text_key: "workbench.kernel.error.scene-changed" });
  context.signal?.throwIfAborted();
  assertCurrentAuthority(context, binding.enabled ? saved.function : undefined, requiredPermissions);
  await runSceneEffect(context, { reference: binding.enabled ? saved.function : undefined, permissions: requiredPermissions,
    assertCurrent: () => {
      if (requireScene(state, context, named, purpose) !== scene || (judgment && state.registry.registrationToken(judgment) !== judgmentRegistration)) throw new ActionError("actions.provider_changed", "Scene or judgment reloaded during configuration", { text_key: "workbench.kernel.error.scene-changed" });
    },
    recheck: async () => {
      await options?.before_write?.();
      if (binding.enabled) await context.validate_authority?.(saved.function);
      await context.validate_permissions?.(requiredPermissions);
      if (binding.enabled) await requireCompatibleAsync(host, state, context, scene, saved.function);
    } }, async caller => {
      await scene.handler.bind(caller, structuredClone(saved), options ? { provider_id: options.provider_id,
        expected_revision: targetRevision, required_permissions: [...new Set(requiredPermissions)] } : undefined);
      state.sceneGeneration += 1;
    });
}

async function runSceneOp(
  host: ActionSceneHost,
  state: ActionServiceState,
  context: ActionCallContext,
  reference: SceneReference,
  bindingId: string,
  event: unknown,
  execution: { invoke?: ActionClient["invoke"]; beforeConsume?(judgment: ActionReference): Promise<void> } = {},
): Promise<unknown> {
  const named = { scene_id: reference.scene_id, scene_version: reference.version, provider_id: reference.provider_id };
  const scene = await requireSceneAsync(state, context, named);
  const storedBinding = (await (tryNonBlockingCall(scene.handler.bindings, [context]) ?? scene.handler.bindings(context))).find(b => b.binding_id === bindingId && bindingBelongsTo(b, scene, context));
  if (!storedBinding || !storedBinding.enabled) throw new ActionError("actions.binding_missing", "No enabled scene binding found", { text_key: "workbench.kernel.error.rule-required" });
  const binding = structuredClone(storedBinding);
  await requireCompatibleAsync(host, state, context, scene, binding.function, true);
  const functionDefinition = actionDefinition(state.registry, context, binding.function);
  const functionRegistration = state.registry.registrationToken(functionDefinition);
  if (scene.definition.event_schema) event = withoutUndeclared(scene.definition.event_schema, event);
  if (scene.validateEvent) validateActionValue(scene.validateEvent, event, "input");
  const prepared = scene.handler.prepare ? await scene.handler.prepare(context, event) : { input: event };
  const assertSceneCurrent = () => {
    if (requireScene(state, context, named) !== scene || state.registry.registrationToken(functionDefinition) !== functionRegistration) {
      throw new ActionError("actions.provider_changed", "Action or scene reloaded during judgment", { text_key: "workbench.kernel.error.scene-changed" });
    }
    context.signal?.throwIfAborted();
  };
  const recheck = async () => {
    await context.validate_permissions?.(scene.definition.permissions);
    assertSceneCurrent();
    const current = (await (tryNonBlockingCall(scene.handler.bindings, [context]) ?? scene.handler.bindings(context))).find(b => b.binding_id === bindingId && bindingBelongsTo(b, scene, context));
    // Unbound, turned off or pointed at another judgment: the answer is no longer this binding's to consume (C-09). An edit that keeps
    // the binding on and its judgment the same leaves it the binding's answer, paid for, consumed with the binding it was made under
    // (decision 70, D-34).
    if (!current?.enabled || actionKey(current.function) !== actionKey(binding.function) || current.function.provider_id !== binding.function.provider_id) {
      throw new ActionError("actions.binding_changed", "Binding disabled or redirected during judgment", { text_key: "workbench.kernel.error.binding-changed" });
    }
    await requireCompatibleAsync(host, state, context, scene, current.function, true);
    assertSceneCurrent();
  };
  const effect = { reference: binding.function, permissions: scene.definition.permissions, assertCurrent: assertSceneCurrent,
    recheck: async () => { await execution.beforeConsume?.(binding.function); await context.validate_authority?.(binding.function); await recheck(); } };
  await recheck();
  return consumeScene(context, scene, binding, prepared, effect, () => (execution.invoke ?? host.invoke.bind(host))(
    { ...context, scene_binding: { scene_id: reference.scene_id, binding_id: bindingId } }, binding.function, prepared.input));
}

/** Consumption-scene query, compatibility, binding and execution surface inherited by `ActionService`. */
export abstract class ActionSceneService {
  readonly registry: CapabilityRegistry<ActionCallContext>;
  protected readonly state: ActionServiceState;
  protected abstract readonly actionHost: ActionSceneHost;

  protected constructor(registry: CapabilityRegistry<ActionCallContext>, effects: ActionServiceEffects) {
    this.registry = registry;
    this.state = createActionServiceState(registry, effects);
  }

  /** Project one visible scene without projecting the other registered scenes. */
  sceneViewOne(context: ActionCallContext, reference: SceneReference, judgment?: ActionReference): ActionSceneView | undefined {
    return sceneViewOneOp(this.actionHost, this.state, context, reference, judgment);
  }

  /** Non-blocking counterpart to `sceneViewOne`. */
  sceneViewOneAsync(context: ActionCallContext, reference: SceneReference, judgment?: ActionReference): Promise<ActionSceneView | undefined> {
    return sceneViewOneAsyncOp(this.actionHost, this.state, context, reference, judgment);
  }

  /** Read one visible scene's stored binding function without computing full usages or action directory projections. */
  sceneBindingFunction(context: ActionCallContext, reference: SceneReference, bindingId: string): Promise<ActionReference | undefined> {
    return sceneBindingFunctionOp(this.state, context, reference, bindingId);
  }

  /** Live check that a visible scene still holds the exact enabled binding and revision previously verified. */
  sceneBindingMatches(
    context: ActionCallContext,
    reference: SceneReference,
    bindingId: string,
    revision: string | undefined,
    fn: ExactActionReference,
  ): Promise<boolean> {
    return sceneBindingMatchesOp(this.state, context, reference, bindingId, revision, fn);
  }

  /** Every registered scene with its provider, for the Host's diagnostic status; not filtered by any caller. */
  sceneDescriptors(): HostSceneDescriptor[] {
    return allScenes(this.state).map(scene => ({ scene_id: scene.definition.scene_id, version: scene.definition.version, provider: scene.provider }));
  }

  private sceneDeclarations(context: ActionCallContext, selection?: ActionSceneSelection, reference?: SceneReference) {
    return sceneDeclarations(this.state, context, selection, reference);
  }

  /** Composition-only declarations. No handler, availability evaluation or execution authority is returned. */
  inspectSceneMetadata(context: ActionCallContext): Array<Pick<ActionSceneView, "definition" | "provider">> {
    return this.sceneDeclarations(context).map(({ metadata }) => metadata);
  }

  /** Pin the consuming owner's enabled bindings before an external action grant is written. */
  holdRequiredScene(context: ActionCallContext, required: SceneReference) {
    return holdRequiredSceneOp(this.state, context, required);
  }

  discoverScenes(context: ActionCallContext, judgment?: ActionReference, reference?: SceneReference): ActionSceneView[] {
    const declared = this.sceneDeclarations(context, undefined, reference);
    const directory = judgment && declared.some(({ scene }) => scene.definition.recommendation_source === "subject-offers") ? this.actionHost.discover(context) : undefined;
    const fn = judgment ? (directory ? actionDirectoryLookup(directory)(judgment) : this.actionHost.discoverForProviderCheck(context, judgment)) : undefined;
    return projectScenes(context, declared, directory)(judgment, fn);
  }

  async discoverScenesAsync(context: ActionCallContext, judgment?: ActionReference, reference?: SceneReference): Promise<ActionSceneView[]> {
    const declared = this.sceneDeclarations(context, undefined, reference);
    const directory = judgment && declared.some(({ scene }) => scene.definition.recommendation_source === "subject-offers") ? await this.actionHost.discoverAsync(context) : undefined;
    const fn = judgment ? (directory ? actionDirectoryLookup(directory)(judgment) : await this.actionHost.discoverForProviderCheckAsync(context, judgment)) : undefined;
    return (await projectScenesAsync(context, declared, directory))(judgment, fn);
  }

  discoverScenesFor(context: ActionCallContext, judgments: readonly ExactActionReference[], selection?: ActionSceneSelection): ActionSceneView[][] {
    if (!judgments.length) return [];
    return inDirectoryPass(() => {
      const declared = this.sceneDeclarations(context, selection);
      const directory = declared.some(({ scene }) => scene.definition.recommendation_source === "subject-offers") ? this.actionHost.discover(context) : undefined;
      const first = directory ? actionDirectoryLookup(directory) : (reference: ActionReference) => this.actionHost.discoverForProviderCheck(context, reference);
      const project = projectScenes(context, declared, directory);
      return judgments.map(judgment => project(judgment, first(judgment)));
    });
  }

  async discoverScenesForAsync(context: ActionCallContext, judgments: readonly ExactActionReference[], selection?: ActionSceneSelection): Promise<ActionSceneView[][]> {
    if (!judgments.length) return [];
    return inDirectoryPassAsync(async () => {
      const declared = this.sceneDeclarations(context, selection);
      const directory = declared.some(({ scene }) => scene.definition.recommendation_source === "subject-offers") ? await this.actionHost.discoverAsync(context) : undefined;
      const project = await projectScenesAsync(context, declared, directory);
      if (directory) {
        const lookup = actionDirectoryLookup(directory);
        return judgments.map(judgment => project(judgment, lookup(judgment)));
      }
      const fns = await Promise.all(judgments.map(judgment => this.actionHost.discoverForProviderCheckAsync(context, judgment)));
      return judgments.map((judgment, index) => project(judgment, fns[index]));
    });
  }

  usages(
    context: ActionCallContext,
    judgment?: ActionReference,
    reference?: SceneReference,
    directorySnapshot?: { readonly views: readonly ActionView[]; readonly generation: number },
  ): Promise<ActionSceneUsage[]> {
    return usagesOp(this.actionHost, this.state, context, judgment, reference, directorySnapshot);
  }

  targets(context: ActionCallContext, judgment?: ActionReference, selection?: Pick<ActionSceneTarget, "scene_id" | "scene_version" | "provider_id">): Promise<ActionSceneTarget[]> {
    return targetsOp(this.actionHost, this.state, context, judgment, selection);
  }

  bind(context: ActionCallContext, binding: ActionSceneBinding, options?: ActionSceneConfigureOptions): Promise<void> {
    return bindSceneOp(this.actionHost, this.state, context, binding, options);
  }

  /** Trigger owners supply events; prepared private state is never accepted from callers. */
  runScene(
    context: ActionCallContext,
    reference: SceneReference,
    bindingId: string,
    event: unknown,
    execution: { invoke?: ActionClient["invoke"]; beforeConsume?(judgment: ActionReference): Promise<void> } = {},
  ): Promise<unknown> {
    return runSceneOp(this.actionHost, this.state, context, reference, bindingId, event, execution);
  }

  /**
   * What an action's `required_scene` names: the requiring provider's own scene when that provider registers one of this identity in the
   * caller's scope (a plugin requiring the scene it declares), else the identity alone, resolved as any reference.
   */
  requiredScene(context: ActionCallContext, providerId: string | undefined, required: Pick<ActionSceneDefinition, "scene_id" | "version">): SceneReference {
    const own = providerId !== undefined && scenesInScope(this.state, context, required).some(scene => scene.provider.provider_id === providerId);
    return own ? { scene_id: required.scene_id, version: required.version, provider_id: providerId } : { scene_id: required.scene_id, version: required.version };
  }
}
