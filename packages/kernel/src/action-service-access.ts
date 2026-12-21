import {
  ActionError, actionErrorFromAvailability, platformActionUnavailable as unavailable, requireSynchronous,
  type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext,
  type ActionProvider, type ActionProviderRegistration, type ActionReference, type ActionSceneBinding,
  type ActionSceneDefinition, type ActionSceneHandlerBinding, type ActionSceneView,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { callerSees, pluginPrincipalCall, visibleAction, type ActionExecutionEffects } from "./action-execution-context.js";
import { actionCandidate, ambiguityError, referenceError, rememberInDirectoryPass, resolveAction, sortedCandidates, type ActionCandidate, type ActionResolution } from "./action-resolution.js";
import type { ActionValidator } from "./action-schema.js";
import type { CallContext, CallReports } from "./action-settlement.js";
import { tryNonBlockingCall } from "./call-scope.js";
import type { CapabilityRegistry } from "./capability-registry.js";

/**
 * A scene as a caller names it: its id and version, and the provider whose scene it means (batch 113 W1-f (B), decision 94). Several
 * plugins may register the same scene id, each for itself; a reference that names its provider finds that one exactly, and one that
 * does not finds the only one in the caller's scope or gets every candidate the caller may see back (`actions.provider_ambiguous`).
 */
export type SceneReference = Pick<ActionSceneDefinition, "scene_id" | "version"> & { readonly provider_id?: string };

/** Why a scene a caller named is gone, or a plugin is refused an id: a platform scene's id is the platform's alone. */
export const SYSTEM_SCENE_REASON = "The platform reserves this scene identity";
export const UNRESERVED_SYSTEM_SCENE_REASON = "Platform scene was not reserved before plugin registration";

export type SceneResolution =
  | { readonly kind: "found"; readonly scene: RegisteredScene }
  | { readonly kind: "ambiguous"; readonly candidates: readonly ActionCandidate[] }
  | { readonly kind: "missing"; readonly reason?: string };

export interface RegisteredScene {
  definition: ActionSceneDefinition;
  provider: ActionProvider;
  handler: ActionSceneHandlerBinding;
  availability(context: ActionCallContext): ActionAvailability;
  configurationAvailability(context: ActionCallContext): ActionAvailability;
  validateEvent?: ActionValidator;
  validateInput: ActionValidator;
  validateResult: ActionValidator;
}

export interface DeletionOwner {
  readonly provider: ActionProvider;
  readonly deleted: NonNullable<ActionProviderRegistration["deleted"]>;
}

export type ActionServiceEffects = CallReports & ActionExecutionEffects & {
  /** Host policy, before anything is resolved or dispatched: for an ordinary call, and for a synchronous one, which cannot wait for the first. */
  admit?(context: CallContext, reference: ActionReference): void | Promise<void>;
  admitSync?(context: CallContext, reference: ActionReference): void;
  /**
   * Whether the plugin calling as itself (`pluginPrincipalCall`), the plugin whose action directory handed this call on (`delegated_by`),
   * and the plugins whose calls this one is made inside (`enclosing_plugins`) may call this action now: the Host's one permission service, asked
   * synchronously on admission and again before every effect (C-09). Only `true` lets the call through; a Host that gives no answer
   * refuses every such call, and an answer that throws is a refusal (batch 113 P 0a).
   */
  pluginPermits?(context: ActionCallContext, definition: ActionDefinition, provider: ActionProvider): boolean;
};

export interface ActionServiceState {
  readonly registry: CapabilityRegistry<ActionCallContext>;
  readonly effects: ActionServiceEffects;
  /** Every registered scene, by identity and scope (`scopedSceneKey`): one per provider, so plugins' same-named scenes coexist. */
  readonly scenes: Map<string, RegisteredScene[]>;
  /**
   * Scene identities a system provider registered or the Host reserved for one (`reserveScenes`), kept after it stops: a platform scene is
   * never shared with a plugin, so no plugin takes one before the platform registers it or while it reloads.
   */
  readonly systemScenes: Set<string>;
  /** Active providers that answer whether one of their capabilities was deleted (`ActionProviderRegistration.deleted`). */
  readonly deletionOwners: Set<DeletionOwner>;
  sceneGeneration: number;
  /** Availability is synchronous; this stack exists only during a directory/execution check. */
  readonly checkingDependencies: WeakMap<ActionCallContext, Set<string>>;
}

export function createActionServiceState(
  registry: CapabilityRegistry<ActionCallContext>,
  effects: ActionServiceEffects,
): ActionServiceState {
  return {
    registry,
    effects,
    scenes: new Map<string, RegisteredScene[]>(),
    systemScenes: new Set<string>(),
    deletionOwners: new Set<DeletionOwner>(),
    sceneGeneration: 0,
    checkingDependencies: new WeakMap<ActionCallContext, Set<string>>(),
  };
}

export const projectRequired = () => ({ available: false, code: "actions.project_required", reason: "Project scope required", text_key: "workbench.project-navigation.choose-molis-work-project-first" } as const);
export const bindingDisabled = () => ({ available: false, code: "actions.binding_disabled", reason: "Scene binding disabled", text_key: "workbench.kernel.error.binding-disabled" } as const);

export function assertAvailable(value: ActionAvailability): void {
  if (!value.available) throw actionErrorFromAvailability(value);
}

export function sceneKey(v: { scene_id: string; version: number }): string {
  return `${v.scene_id}@${v.version}`;
}

export function scopedSceneKey(v: { scene_id: string; version: number }, projectId?: string): string {
  return JSON.stringify([v.scene_id, v.version, projectId ?? null]);
}

/** A binding of this scene: its id, version and scope, and, when the binding names the scene's provider, that provider. */
export function bindingBelongsTo(b: ActionSceneBinding, scene: RegisteredScene, c: ActionCallContext): boolean {
  const s = scene.definition;
  return b.scene_id === s.scene_id && b.scene_version === s.version && b.project_id === (s.scope === "home" ? null : c.project_id)
    && (b.scene_provider_id === undefined || b.scene_provider_id === scene.provider.provider_id);
}

export function sceneMatches(scene: RegisteredScene, reference: SceneReference): boolean {
  return sceneKey(scene.definition) === sceneKey(reference) && (reference.provider_id === undefined || scene.provider.provider_id === reference.provider_id);
}

export function pluginPermits(effects: ActionServiceEffects, context: ActionCallContext, definition: ActionDefinition, provider: ActionProvider): boolean {
  try { return effects.pluginPermits?.(context, definition, provider) === true; } catch { return false; }
}

export function scenePermitted(
  effects: ActionServiceEffects,
  context: ActionCallContext,
  definition: ActionSceneDefinition,
  provider: ActionProvider,
  permissions: readonly string[],
  effect: "read" | "local_write",
): boolean {
  const asks = context.principal?.kind === "plugin"
    || context.delegated_by !== undefined
    || (context.enclosing_plugins?.length ?? 0) > 0;
  if (!asks) return permissions.every(permission => context.permissions.includes(permission));
  if (!effects.pluginPermits) return false;
  const permitted = pluginPermits(effects, context, {
    capability_id: `scene:${definition.scene_id}`,
    operation: effect === "read" ? "query" : "command",
    action: {
      title: definition.title,
      description: definition.description,
      kind: "operation",
      effect,
      scope: definition.scope,
      audiences: ["plugin"],
      permissions,
      subject_kinds: [],
      input_schema: definition.input_schema,
      output_schema: definition.result_schema,
    },
  }, provider);
  if (!permitted) return false;
  return pluginPrincipalCall(context) ? true : permissions.every(permission => context.permissions.includes(permission));
}

export function sceneVisible(effects: ActionServiceEffects, s: RegisteredScene, c: ActionCallContext): boolean {
  return !!c.actor_id && (!s.provider.project_id || s.provider.project_id === c.project_id)
    && (scenePermitted(effects, c, s.definition, s.provider, s.definition.permissions, "read")
      || Boolean(s.handler.targets && s.definition.configuration_permissions
        && scenePermitted(effects, c, s.definition, s.provider, s.definition.configuration_permissions, "local_write")));
}

export function metadataVisible(definition: ActionDefinition, provider: ActionProvider, caller: ActionCallContext): boolean {
  const metadata = caller.stage_scene_metadata;
  return !!metadata && metadata.actions.some(ref => ref.capability_id === definition.capability_id && ref.provider_id === provider.provider_id)
    && visibleAction(definition, provider, { ...caller, permissions: definition.action.permissions, allowed_actions: metadata.actions, query_only: undefined });
}

export function matchesStageMetadata(caller: ActionCallContext, scene: RegisteredScene, binding: ActionSceneBinding): boolean {
  const metadata = caller.stage_scene_metadata, entry = (caller as ActionExecutionContext).current_action;
  return !!metadata && !!entry && metadata.actor_id === caller.actor_id && metadata.audience === caller.audience && metadata.project_id === caller.project_id
    && metadata.entry.capability_id === entry.capability_id && metadata.entry.provider_id === entry.provider_id
    && metadata.owner.plugin_id === scene.provider.plugin_id && metadata.owner.install_id === scene.provider.plugin_install_id
    && (metadata.owner.scope === "home" ? !scene.provider.project_id : scene.provider.project_id === caller.project_id)
    && metadata.scenes.some(value => value.scene_id === scene.definition.scene_id && value.version === scene.definition.version)
    && !!binding.function.provider_id && metadata.actions.some(ref => ref.capability_id === binding.function.capability_id && ref.provider_id === binding.function.provider_id);
}

/**
 * The caller as the rows of one directory see it. Every plugin action's availability asks the caller's own authority check, and a delegated
 * caller's check walks its whole chain of original callers; within this directory it is asked once, with no reference, and kept only when it
 * passed (`rememberInDirectoryPass`, on this directory's own caller: a directory nested in it asks again), so a refusal is thrown again on
 * every row. A check naming a reference asks the caller itself, and so does everything outside the pass: a call, its `beforeEffect` and last
 * check, the next directory.
 */
export function rowCaller(context: ActionCallContext): ActionCallContext {
  const assert = context.assert_authority_current;
  if (!assert) return context;
  const rows: ActionCallContext = { ...context, assert_authority_current: (reference, required) => reference || required ? assert(reference, required)
    : rememberInDirectoryPass(rows, rowCaller, () => assert()) };
  return rows;
}

export function resolveActionForCaller(registry: CapabilityRegistry<ActionCallContext>, context: ActionCallContext, reference: ActionReference): ActionResolution {
  return resolveAction(registry, context, reference, callerSees(context));
}

/** The registration a reference names, through the one resolver (`resolveAction`), or the visible reason it names none. */
export function actionDefinition(registry: CapabilityRegistry<ActionCallContext>, context: ActionCallContext, reference: ActionReference): HostCapabilityDescriptor {
  const resolution = resolveActionForCaller(registry, context, reference);
  if (resolution.kind === "found") return resolution.descriptor;
  throw referenceError(registry, context, reference, resolution);
}

/** Every scene of this identity the caller's scope reaches: its project's registrations and the Home's. */
export function scenesInScope(state: ActionServiceState, context: ActionCallContext, reference: Pick<ActionSceneDefinition, "scene_id" | "version">): RegisteredScene[] {
  return [...(context.project_id ? state.scenes.get(scopedSceneKey(reference, context.project_id)) ?? [] : []), ...state.scenes.get(scopedSceneKey(reference)) ?? []];
}

export function allScenes(state: ActionServiceState): RegisteredScene[] {
  return [...state.scenes.values()].flat();
}

/** The registered scene a view describes, if it is still the one registered. */
export function sceneOf(state: ActionServiceState, view: Pick<ActionSceneView, "definition" | "provider">): RegisteredScene | undefined {
  return state.scenes.get(scopedSceneKey(view.definition, view.provider.project_id))?.find(scene => scene.provider.provider_id === view.provider.provider_id);
}

export function sceneCurrent(state: ActionServiceState, scene: RegisteredScene): boolean {
  return state.scenes.get(scopedSceneKey(scene.definition, scene.provider.project_id))?.includes(scene) ?? false;
}

export function removeScene(state: ActionServiceState, scene: RegisteredScene): void {
  const key = scopedSceneKey(scene.definition, scene.provider.project_id);
  const rest = (state.scenes.get(key) ?? []).filter(value => value !== scene);
  if (rest.length) state.scenes.set(key, rest); else state.scenes.delete(key);
  state.sceneGeneration += 1;
}

/**
 * Which registration a scene reference means, as `resolveAction` answers it for actions: the named provider's scene exactly, or the only
 * one of its identity in the caller's scope (its project and the Home). Whether a reference names one scene is decided on what is
 * registered, so a caller's permissions never re-route it; who the candidates are is told only of those the caller may see
 * (`sceneVisible`), and with none of them, to the caller there is nothing there.
 */
export function resolveScene(state: ActionServiceState, context: ActionCallContext, reference: SceneReference): SceneResolution {
  const inScope = scenesInScope(state, context, reference);
  const named = reference.provider_id === undefined ? inScope : inScope.filter(scene => scene.provider.provider_id === reference.provider_id);
  if (named.length === 1) return { kind: "found", scene: named[0]! };
  const shown = named.filter(scene => sceneVisible(state.effects, scene, context));
  if (!shown.length) return { kind: "missing" };
  return { kind: "ambiguous", candidates: sortedCandidates(shown.map(scene => actionCandidate(scene.provider, scene.definition.description))) };
}

/** The one scene a reference means in the caller's scope, or none; a reference several providers answer is refused, naming those the caller sees. */
export function sceneFor(state: ActionServiceState, context: ActionCallContext, reference: SceneReference): RegisteredScene | undefined {
  const resolution = resolveScene(state, context, reference);
  if (resolution.kind === "ambiguous") throw ambiguityError(resolution.candidates);
  return resolution.kind === "found" ? resolution.scene : undefined;
}

export function resolveRequiredScene(
  state: ActionServiceState,
  context: ActionCallContext,
  reference: { scene_id: string; scene_version: number; provider_id?: string | undefined },
): RegisteredScene {
  const ref = { scene_id: reference.scene_id, version: reference.scene_version, ...(reference.provider_id === undefined ? {} : { provider_id: reference.provider_id }) };
  const scene = sceneFor(state, context, ref);
  if (!scene || !sceneVisible(state.effects, scene, context)) {
    // A named provider that is gone while another provider's scene of this identity is there: a different scene, never substituted, and said so.
    if (ref.provider_id !== undefined && scenesInScope(state, context, ref).some(value => sceneVisible(state.effects, value, context))) {
      throw new ActionError("actions.provider_changed", "Scene provider changed", { text_key: "workbench.kernel.error.provider-changed" });
    }
    throw new ActionError("actions.scene_missing", "Scene missing or inaccessible", { text_key: "workbench.kernel.error.scene-missing" });
  }
  return scene;
}

export function requireScene(
  state: ActionServiceState,
  context: ActionCallContext,
  reference: { scene_id: string; scene_version: number; provider_id?: string | undefined },
  purpose: "execute" | "configure" = "execute",
): RegisteredScene {
  const scene = resolveRequiredScene(state, context, reference);
  assertAvailable(purpose === "configure" ? scene.configurationAvailability(context) : scene.availability(context));
  return scene;
}

export async function requireSceneAsync(
  state: ActionServiceState,
  context: ActionCallContext,
  reference: { scene_id: string; scene_version: number; provider_id?: string | undefined },
  purpose: "execute" | "configure" = "execute",
): Promise<RegisteredScene> {
  const scene = resolveRequiredScene(state, context, reference);
  const check = purpose === "configure" ? scene.configurationAvailability : scene.availability;
  assertAvailable(await (tryNonBlockingCall(check, [context], { requireSynchronous: true }) ?? check(context)));
  return scene;
}

export function ownerDeleted(state: ActionServiceState, context: ActionCallContext, reference: ActionReference): boolean {
  for (const { provider, deleted } of state.deletionOwners) {
    if (provider.provider_id !== reference.provider_id || (provider.project_id && provider.project_id !== context.project_id)) continue;
    // A read-only question about one binding: an owner that throws or answers late counts as not deleted, so the binding stays
    // `judgment_missing` and the other bindings in the same list or run are unaffected.
    try { if (requireSynchronous(deleted(structuredClone(reference), context), "Deletion lookup must be synchronous") === true) return true; } catch { /* not deleted */ }
  }
  return false;
}

export { unavailable };
