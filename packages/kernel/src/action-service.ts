import { isDeepStrictEqual } from "node:util";
import { assertAllowedEffects, callerSees, captureActionRegistration, pluginPrincipalCall, visibleAction } from "./action-execution-context.js";
import { actionDirectoryLookup, actionKey } from "./action-directory-lookup.js";
import { assertSceneHandler, consumeScene, protectSceneReads, runSceneEffect } from "./action-scene-execution.js";
import { inCheckPassAsync, inDirectoryPass, inDirectoryPassAsync, outsideDirectoryPass, rememberInDirectoryPass } from "./directory-pass.js";
import { discoveredActionViews, discoveredActionViewsAsync, registeredActionMetadata, registeredOneActionMetadata, type ActionSelection, type ObserveActionRegistration } from "./action-metadata.js";
import { attachNonBlockingCall, hasNonBlockingCall, tryNonBlockingCall } from "./non-blocking.js";
import {
  ActionError, actionAvailabilityForCaller, actionErrorFromAvailability, modelReadsAction, platformActionUnavailable as unavailable, SUBJECT_OFFERS_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_TYPE, requireSynchronous,
  type ActionAvailability, type ActionCallContext, type ActionExecutionContext, type ActionClient, type ActionDefinition,
  type ActionProvider, type ActionProviderRegistration, type ActionReference, type ActionRegistryPort, type ActionSchema,
  type ActionSceneMismatch, type ActionSceneTarget, type ActionSceneConfigureOptions, type ActionSceneBinding, type ActionSceneDefinition, type ActionSceneHandlerBinding, type ActionSceneSelection, type ActionSceneUsage, type ActionView, type ActionSceneView, type EffectClass, type ExactActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityDescriptor, HostSceneDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { CapabilityRegistry } from "./capability-registry.js";
import { actionCandidate, ambiguityError, providerReplaced, referenceError, requireResolvedAction, resolutionAvailability, resolveAction, sortedCandidates, type ActionCandidate, type ActionResolution } from "./action-resolution.js";
import { assertCallerProvenance } from "./action-authorship.js";
import { assertCurrentAuthority, bindCall, describeCall, settleCall, settleCallSync, type CallContext, type CallInput, type CallReports } from "./action-settlement.js";
import { actionSchemaAccepts, isActionSnapshot, createActionSchemaCompiler, freezeActionDeclaration, snapshotActionDeclaration, undeclaredFields, validateActionValue, withoutUndeclared, type ActionValidator } from "./action-schema.js";
import { registerActionExecution, type ActionExecutionEffects } from "./action-registered-execution.js";
import { sceneMismatchUnavailable, subjectOfferMismatch } from "./subject-offer-choices.js";
import { inspectActionCrossReferences, inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk/execution";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/**
 * A scene as a caller names it: its id and version, and the provider whose scene it means (batch 113 W1-f (B), decision 94). Several
 * plugins may register the same scene id, each for itself; a reference that names its provider finds that one exactly, and one that
 * does not finds the only one in the caller's scope or gets every candidate the caller may see back (`actions.provider_ambiguous`).
 */
type SceneReference = Pick<ActionSceneDefinition, "scene_id" | "version"> & { readonly provider_id?: string };

/** Why a scene a caller named is gone, or a plugin is refused an id: a platform scene's id is the platform's alone. */
export const SYSTEM_SCENE_REASON = "The platform reserves this scene identity";
const UNRESERVED_SYSTEM_SCENE_REASON = "Platform scene was not reserved before plugin registration";

type SceneResolution =
  | { readonly kind: "found"; readonly scene: RegisteredScene }
  | { readonly kind: "ambiguous"; readonly candidates: readonly ActionCandidate[] }
  | { readonly kind: "missing"; readonly reason?: string };

interface RegisteredScene {
  definition: ActionSceneDefinition;
  provider: ActionProvider;
  handler: ActionSceneHandlerBinding;
  availability(context: ActionCallContext): ActionAvailability;
  configurationAvailability(context: ActionCallContext): ActionAvailability;
  validateEvent?: ActionValidator;
  validateInput: ActionValidator;
  validateResult: ActionValidator;
}

export type { ActionSceneView } from "@molis-ai/molis-work-contracts/platform/actions";

const checkedDefinitions = new WeakSet<object>();

/** A burst of registrations shares dialect metadata. No handler holds the compiler or its code generation scope. */
let compiler: WeakRef<ReturnType<typeof createActionSchemaCompiler>> | undefined;
function providerSchemaCompiler() {
  let check = compiler?.deref();
  if (!check) compiler = new WeakRef(check = createActionSchemaCompiler());
  const validators = new WeakMap<ActionSchema, ActionValidator>();
  return (original: ActionSchema, snapshot: ActionSchema) => {
    let validator = validators.get(original);
    if (!validator) { validator = check(snapshot); validators.set(original, validator); }
    return validator;
  };
}

/**
 * The descriptor as the registration is stored: a plugin's own `observation_source` declaration is stripped; only a `system`
 * provider's handler binding may classify its calls (a trial replay), so no plugin can hide its calls from reports.
 */
function definitionForRegistration<Input, Output>(definition: ActionDefinition<Input, Output>, provider: ActionProvider,
  observation: "trial" | undefined): ActionDefinition<Input, Output> & { action_provider: ActionProvider; observation_source?: "trial" } {
  const { observation_source: _ignored, ...base } = definition as typeof definition & { observation_source?: "trial" };
  const source = provider.kind === "system" ? observation : undefined;
  return { ...base, action_provider: provider, ...(source ? { observation_source: source } : {}) };
}

/** One execution registry, shared by UI, workflows, SDK and protocol adapters. */
/**
 * The one place an input loses the fields its action does not declare (batch 113 W1-b), before validation and the handler. The exits are
 * told the same kept input, so a dropped value reaches no record either, and the dropped names go to the diagnostic call log.
 */
function declaredOnly(definition: { readonly action?: { readonly input_schema?: unknown } }, given: CallInput): unknown {
  const kept = withoutUndeclared(definition.action?.input_schema, given.value);
  const dropped = undeclaredFields(given.value, kept);
  // The collection exit observes what was delivered, independent of any in-place changes by the handler.
  given.value = structuredClone(kept);
  if (dropped.length) given.undeclared_fields = notedFields(dropped);
  return kept;
}

/**
 * The dropped names as the call log keeps them: a name is the caller's own key, maybe text it wrote, so the log notes the first
 * `NOTED_FIELDS` of them, each cut to `NOTED_FIELD_CHARACTERS` characters, and how many more there were. A developer reads it to find a
 * misspelled field; nothing more is needed for that.
 */
const NOTED_FIELDS = 20, NOTED_FIELD_CHARACTERS = 100;
function notedFields(dropped: readonly string[]): string[] {
  const names = dropped.slice(0, NOTED_FIELDS).map(name => cutCharacters(name, NOTED_FIELD_CHARACTERS));
  return dropped.length > NOTED_FIELDS ? [...names, `…+${dropped.length - NOTED_FIELDS}`] : names;
}

/**
 * Whether a `workflow`-audience call is a direct person-initiated plugin delegation (`actions:delegate`, `delegated_audience === "user"`,
 * proven person entry, no scene binding): the Host's `pluginPermits` port (`apps/local-host/src/permission-host.ts`) runs first
 * and enforces `setOffByPluginPage` through `UnifiedPermissionService.check()` under `plugin:<P>` (`C-08`), so an untrusted plugin iframe
 * cannot silently invoke `destructive` / `external_send` actions on page load, while a direct trusted person action (`action_as_grant`) passes.
 * All non-human or bare `workflow` callers (`workflow`, `mcp_client`, `assistant`, `scheduled_task`, `plugin`, `system`, scene bindings,
 * bare `audience: "workflow"` without `delegated_by`, or non-user `delegated_audience`) remain blocked here (`C-08`, `S-irreversible-callers`).
 */
function humanInitiatedDelegatedCall(context: ActionCallContext): boolean {
  return context.principal?.kind === "human"
    && context.delegated_by !== undefined
    && context.delegated_audience === "user"
    && context.delegated_from_person === true
    && context.scene_binding === undefined;
}

/**
 * Why a workflow cannot run this action yet, or undefined when it can. Non-human and bare workflow-audience calls cannot invoke
 * `destructive` or `external_send` actions without explicit per-step approval (`C-08`, `S-irreversible-callers`).
 */
function workflowIrreversibleRefusal(effect: EffectClass): ActionAvailability | undefined {
  if (effect === "destructive") return { available: false, code: "actions.unavailable", reason: "Workflow cannot automate deletion", text_key: "workbench.kernel.error.workflow-delete" };
  if (effect === "external_send") return { available: false, code: "actions.unavailable", reason: "Workflow cannot automate an external send", text_key: "workbench.kernel.error.workflow-send" };
  return undefined;
}

const projectRequired = () => ({ available: false, code: "actions.project_required", reason: "Project scope required", text_key: "workbench.project-navigation.choose-molis-work-project-first" } as const);
const bindingDisabled = () => ({ available: false, code: "actions.binding_disabled", reason: "Scene binding disabled", text_key: "workbench.kernel.error.binding-disabled" } as const);

export class ActionService implements ActionClient, ActionRegistryPort {
  /** Every registered scene, by identity and scope (`scopedSceneKey`): one per provider, so plugins' same-named scenes coexist. */
  private readonly scenes = new Map<string, RegisteredScene[]>();
  /**
   * Scene identities a system provider registered or the Host reserved for one (`reserveScenes`), kept after it stops: a platform scene is
   * never shared with a plugin, so no plugin takes one before the platform registers it or while it reloads.
   */
  private readonly systemScenes = new Set<string>();
  /** Active providers that answer whether one of their capabilities was deleted (`ActionProviderRegistration.deleted`). */
  private readonly deletionOwners = new Set<{ readonly provider: ActionProvider; readonly deleted: NonNullable<ActionProviderRegistration["deleted"]> }>();
  private sceneGeneration = 0;
  /** Availability is synchronous; this stack exists only during a directory/execution check. */
  private readonly checkingDependencies = new WeakMap<ActionCallContext, Set<string>>(); // per context: a delegated caller's authority check reads its original's own, which is not a cycle

  constructor(readonly registry = new CapabilityRegistry<ActionCallContext>(),
    private readonly effects: CallReports & ActionExecutionEffects & {
      /** Host policy, before anything is resolved or dispatched. Asynchronous, so a synchronous call is never offered to it. */
      admit?(context: CallContext, reference: ActionReference): void | Promise<void>;
      /**
       * Whether the plugin calling as itself (`pluginPrincipalCall`), the plugin whose action directory handed this call on (`delegated_by`),
       * and the plugins whose calls this one is made inside (`enclosing_plugins`) may call this action now: the Host's one permission service, asked
       * synchronously on admission and again before every effect (C-09). Only `true` lets the call through; a Host that gives no answer
       * refuses every such call, and an answer that throws is a refusal (batch 113 P 0a).
       */
      pluginPermits?(context: ActionCallContext, definition: ActionDefinition, provider: ActionProvider): boolean;
    } = {}) {}

  private sceneVisible(s: RegisteredScene, c: ActionCallContext): boolean {
    return !!c.actor_id && (!s.provider.project_id || s.provider.project_id === c.project_id)
      && (this.scenePermitted(c, s.definition, s.provider, s.definition.permissions, "read")
        || Boolean(s.handler.targets && s.definition.configuration_permissions
          && this.scenePermitted(c, s.definition, s.provider, s.definition.configuration_permissions, "local_write")));
  }

  private scenePermitted(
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
    if (!this.effects.pluginPermits) return false;
    const permitted = this.pluginPermits(context, {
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

  private pluginPermits(context: ActionCallContext, definition: ActionDefinition, provider: ActionProvider): boolean {
    try { return this.effects.pluginPermits?.(context, definition, provider) === true; } catch { return false; }
  }

  /**
   * Scene identities the platform's own providers will register later, held as theirs from now (batch 113 W1-f (B)), as
   * `CapabilityRegistry.reserve` holds their actions: a plugin registering one is refused. The Host reserves them before any provider
   * registers, so a platform scene never finds a plugin's scene of its identity; if one is there, the platform's scene was not reserved
   * and its registration is refused (nothing is withdrawn from a plugin, no path rewrites what a plugin already holds).
   */
  reserveScenes(identities: Iterable<{ readonly scene_id: string; readonly version: number }>): void {
    for (const identity of identities) this.systemScenes.add(sceneKey(identity));
  }

  /** Monotonic stamp covering capability registrations, scene registrations, and scene binding writes. */
  directoryGeneration(): number {
    return this.registry.generation() + this.sceneGeneration;
  }

  registerProvider(registration: ActionProviderRegistration): () => void {
    if (registration.home_only && (registration.provider.kind !== "system" || registration.provider.project_id || registration.scenes?.length)) {
      throw new ActionError("actions.provider_invalid", "Only system actions outside a project can be Home-only", { text_key: "common.error.invalid" });
    }
    const { definitions, scenes } = registration;
    const checked = checkedDefinitions.has(definitions);
    const problems = inspectActionDeclarations(checked ? undefined : definitions, scenes);
    // A command may be replaced independently of its unchanged status or review query.
    // Only an actual registered query of this provider and scope supplies either reference.
    const readers = checked || problems.length ? [] : definitions.flatMap(definition => [
      definition.action.background_job?.status, definition.action.trusted_decision_request,
    ].flatMap(reference => {
      if (!reference || definitions.some(item => item.capability_id === reference.capability_id)) return [];
      const target = this.registry.descriptors(item => actionKey(item) === actionKey(reference) && item.operation === "query"
        && item.action?.scope === definition.action.scope && item.action_provider?.provider_id === registration.provider.provider_id
        && item.action_provider?.project_id === registration.provider.project_id)[0];
      return target?.action ? [{ ...target, action: target.action }] : [];
    }));
    if (!checked) problems.push(...inspectActionCrossReferences(readers.length ? [...definitions, ...readers] : definitions));
    if (problems.length) throw new ActionError("actions.definition_invalid", "Invalid action or scene declarations", { text_key: "common.error.invalid", cause: problems });
    // References resolved against other registrations have to be looked up again at each registration.
    if (!readers.length && isActionSnapshot(definitions)) checkedDefinitions.add(definitions);
    const { adopts, ...provider } = structuredClone(registration.provider);
    if (!provider.provider_id || !provider.title) throw new ActionError("actions.provider_invalid", "Action provider lacks an ID or title", { text_key: "common.error.invalid" });
    const handlers = exactBindings(registration.definitions, registration.handlers, actionKey, "Action");
    const sceneHandlers = exactBindings(registration.scenes ?? [], registration.scene_handlers ?? [], sceneKey, "Scene");
    const compile = providerSchemaCompiler();
    const disposers: Array<() => void> = [];
    let active = true;
    const providerLifetime = new AbortController();
    const sourceAvailability = (context: ActionCallContext): ActionAvailability => {
      if (!active) return { available: false, code: "actions.stopped", reason: "Action provider stopped", text_key: "workbench.scene.owner_disabled" };
      if (!context.actor_id) return unavailable("actions.unauthenticated", "Missing trusted caller identity");
      if ((registration.home_only && context.project_id) || (provider.project_id && context.project_id !== provider.project_id)) return unavailable("actions.scope_mismatch", "Action outside the current project scope");
      const source: ActionAvailability = rememberInDirectoryPass(context, registration, () => registration.availability?.(context) ?? { available: true });
      return source.available ? provider.call_refusal ?? source : source;
    };
    const dispose = () => {
      if (!active) return;
      active = false;
      providerLifetime.abort(new ActionError("actions.provider_changed", "Action provider stopped", { text_key: "workbench.kernel.error.action-reloaded" }));
      for (let i = disposers.length - 1; i >= 0; i--) disposers[i]!();
    };
    try {
      if (registration.deleted) {
        const owner = { provider: freezeActionDeclaration(structuredClone(provider)), deleted: registration.deleted.bind(registration) };
        this.deletionOwners.add(owner);
        disposers.push(() => { this.deletionOwners.delete(owner); });
      }
      const frozenProvider = freezeActionDeclaration(provider);
      for (const original of registration.definitions) {
        const { action, ...identity } = original;
        const definition = { ...identity, action: snapshotActionDeclaration(action) };
        const handler = handlers.get(actionKey(definition))!;
        if ("owner_only" in handler && !definition.action.owner_only)
          throw new ActionError("actions.unredeemed", `Action ${actionKey(definition)} must declare owner_only`, { text_key: "common.error.unavailable" });
        if (typeof handler.handle !== "function") throw new ActionError("actions.unredeemed", `Action ${actionKey(definition)} lacks a handler`, { text_key: "common.error.unavailable" });
        const validateInput = compile(original.action.input_schema, definition.action.input_schema);
        const validateOutput = definition.action.output_schema ? compile(original.action.output_schema!, definition.action.output_schema) : undefined;
        const accepts = provider.kind === "system" && adopts?.filter(({ adopt }) =>
          adopt.capability_id === definition.capability_id);
        const owner = accepts && accepts.length ? { ...provider, adopts: accepts } : provider;
        const registeredDefinition = definitionForRegistration(definition, owner, handler.observation_source);
        // A refused registration owns its name and its refusal, never an executable action.
        const refusal = provider.call_refusal;
        if (refusal?.available === false) {
          disposers.push(this.registry.register(registeredDefinition, () => { throw actionErrorFromAvailability(refusal); },
            { availability: sourceAvailability, homeOnly: registration.home_only, synchronous: handler.execution === "sync" }));
          continue;
        }
        const precheck = (context: ActionCallContext, metadata: boolean): ActionAvailability | null => {
          const source = sourceAvailability(context);
          if (!source.available) return source;
          if (!(metadata ? metadataVisible(definition, provider, context) : visibleAction(definition, provider, context))) return unavailable("actions.forbidden", "Action not visible to caller");
          // The originating plugin still answers for an Agent-audience call. The Host also checks every plugin in a delegated chain (C-11).
          const asks = context.principal?.kind === "plugin" || context.delegated_by !== undefined || (context.enclosing_plugins?.length ?? 0) > 0;
          if (!metadata && asks && !this.pluginPermits(context, definition, provider)) {
            // A kernel given no port at all (one built without a Host: tests, a bare dispatcher) cannot ask the plugins a person's, Agent's or
            // workflow's call passed through, so it refuses that call outright, as forbidden: no plugin's grant was asked (S-home-page-approval:
            // such a call is refused either way). Where the Host gave the port, every refusal is the port's answer, `actions.plugin_permission`,
            // a Host whose permission service is not there among them.
            if (!this.effects.pluginPermits && !pluginPrincipalCall(context)) return unavailable("actions.forbidden", "No permission service for the delegated action");
            return { available: false, code: "actions.plugin_permission", reason: "Plugin lacks an action grant", text_key: "workbench.kernel.error.plugin-permission" };
          }
          const waits = context.audience === "workflow" && !humanInitiatedDelegatedCall(context)
            ? workflowIrreversibleRefusal(definition.action.effect) : undefined;
          // The workflow editor needs the specific manual step, not the generic unavailable message.
          if (waits) return waits;
          if (definition.action.scope === "project" && !context.project_id) return projectRequired();
          return null;
        };
        const availability = (context: ActionCallContext, metadata = false): ActionAvailability => {
          const refused = precheck(context, metadata);
          if (refused) return refused;
          const own = handler.availability?.(context) ?? { available: true };
          return own.available ? this.dependencyAvailability(context, definition, metadata) : own;
        };
        const needsAsyncAvailability = hasNonBlockingCall(handler.availability)
          || (definition.action.required_actions?.length ?? 0) > 0
          || (definition.action.required_roles?.length ?? 0) > 0;
        const availabilityAsync = needsAsyncAvailability
          ? (context: ActionCallContext, metadata = false, ancestors?: ReadonlySet<string>): ActionAvailability | Promise<ActionAvailability> => {
            const refused = precheck(context, metadata);
            if (refused) return refused;
            const pending = handler.availability ? tryNonBlockingCall(handler.availability, [context], { requireSynchronous: true }) : undefined;
            if (pending) {
              return pending.then(own => own.available ? this.dependencyAvailabilityAsync(context, definition, metadata, ancestors) : own);
            }
            const own = handler.availability?.(context) ?? { available: true };
            return own.available ? this.dependencyAvailabilityAsync(context, definition, metadata, ancestors) : own;
          }
          : undefined;
        const execute = registerActionExecution({ registeredDefinition, providerSignal: providerLifetime.signal, handler, validateInput, validateOutput,
          registry: this.registry, resolve: (context, ref) => this.registry.descriptor(ref, context.project_id, callerSees(context)), availability, effects: this.effects });
        disposers.push(this.registry.register(registeredDefinition, execute, {
          availability,
          metadataAvailability: context => availability(context, true),
          ...(availabilityAsync ? {
            availabilityAsync: (context, ancestors) => availabilityAsync(context, false, ancestors),
            metadataAvailabilityAsync: (context, ancestors) => availabilityAsync(context, true, ancestors),
            recheckSync: context => outsideDirectoryPass(() => precheck(context, false)),
          } : {}),
          homeOnly: registration.home_only,
          synchronous: handler.execution === "sync",
        }));
      }
      for (const original of registration.scenes ?? []) {
        const definition = freezeActionDeclaration(structuredClone(original));
        const key = scopedSceneKey(definition, provider.project_id), identity = sceneKey(definition), system = provider.kind === "system";
        const handler = protectSceneReads(sceneHandlers.get(identity)!, () => {
          if (!this.sceneCurrent(scene)) throw new ActionError("actions.provider_changed", "Scene stopped or reloaded", { text_key: "workbench.kernel.error.scene-changed" });
        });
        // Plugins may register the same scene id, each under its own provider (decision 94). The same provider twice, or two system
        // providers, in scopes that meet are refused; a Home registration covers every project, so it meets each of them.
        const meeting = this.allScenes().filter(s => sceneKey(s.definition) === identity
          && (!s.provider.project_id || !provider.project_id || s.provider.project_id === provider.project_id));
        if (meeting.some(s => s.provider.provider_id === provider.provider_id || (system && s.provider.kind === "system"))) {
          throw new ActionError("actions.scene_duplicate", `Duplicate scene: ${identity}`, { text_key: "common.error.conflict" });
        }
        if (!system && this.systemScenes.has(identity)) throw new ActionError("actions.scene_duplicate", `${SYSTEM_SCENE_REASON}: ${identity}`, { text_key: "common.error.conflict" });
        // A platform scene the Host did not reserve, arriving after a plugin's of its identity: a Host fault, refused rather than taken over.
        if (system && meeting.length) throw new ActionError("actions.scene_duplicate", `${UNRESERVED_SYSTEM_SCENE_REASON}: ${identity}`, { text_key: "common.error.conflict" });
        assertSceneHandler(definition, sceneHandlers.get(identity)!);
        const sceneConfigPrecheck = (context: ActionCallContext): ActionAvailability | null => {
          const source = sourceAvailability(context);
          if (!source.available) return source;
          if (!handler.targets || !definition.configuration_permissions) return { available: false, code: "actions.configuration_unavailable", reason: "Scene configuration unavailable", text_key: "workbench.scene.undeclared" };
          if (!this.scenePermitted(context, definition, frozenProvider, definition.configuration_permissions, "local_write")) return unavailable("actions.forbidden", "Scene configuration permission required");
          if (definition.scope === "project" && !context.project_id) return projectRequired();
          return null;
        };
        const sceneAvailabilityPrecheck = (context: ActionCallContext): ActionAvailability | null => {
          const source = sourceAvailability(context);
          if (!source.available) return source;
          if (!this.scenePermitted(context, definition, frozenProvider, definition.permissions, "read")) return unavailable("actions.forbidden", "Scene read permission required");
          if (definition.scope === "project" && !context.project_id) return projectRequired();
          return null;
        };
        const configurationAvailability = (context: ActionCallContext): ActionAvailability =>
          sceneConfigPrecheck(context) ?? handler.configuration_availability?.(context) ?? { available: true };
        if (hasNonBlockingCall(handler.configuration_availability)) {
          attachNonBlockingCall(configurationAvailability, async ([context], options) => {
            const refused = sceneConfigPrecheck(context);
            if (refused) return refused;
            return await (tryNonBlockingCall(handler.configuration_availability!, [context], options) ?? handler.configuration_availability!(context));
          });
        }
        const sceneAvailability = (context: ActionCallContext): ActionAvailability =>
          sceneAvailabilityPrecheck(context) ?? handler.availability?.(context) ?? { available: true };
        if (hasNonBlockingCall(handler.availability)) {
          attachNonBlockingCall(sceneAvailability, async ([context], options) => {
            const refused = sceneAvailabilityPrecheck(context);
            if (refused) return refused;
            return await (tryNonBlockingCall(handler.availability!, [context], options) ?? handler.availability!(context));
          });
        }
        const scene: RegisteredScene = { definition, provider: frozenProvider, handler,
          ...(definition.event_schema ? { validateEvent: compile(original.event_schema!, definition.event_schema) } : {}),
          validateInput: compile(original.input_schema, definition.input_schema), validateResult: compile(original.result_schema, definition.result_schema),
          configurationAvailability,
          availability: sceneAvailability,
        };
        if (system) this.systemScenes.add(identity);
        this.scenes.set(key, [...this.scenes.get(key) ?? [], scene]);
        this.sceneGeneration += 1;
        disposers.push(() => { if (this.sceneCurrent(scene)) this.removeScene(scene); });
      }
    } catch (error) { dispose(); throw error; }
    return dispose;
  }

  discover(context: ActionCallContext, observe?: ObserveActionRegistration, select?: ActionSelection): ActionView[] {
    return this.directory(context, false, observe, select);
  }

  /** Non-blocking counterpart to `discover`: runs inside an isolated `AsyncLocalStorage` listing pass and evaluates plugin availability stubs in parallel without `Atomics.wait`. */
  discoverAsync(context: ActionCallContext, observe?: ObserveActionRegistration, select?: ActionSelection): Promise<ActionView[]> {
    return this.directoryAsync(context, false, observe, select);
  }

  /** Resolve one visible dependency without projecting unrelated registrations. */
  discoverOne(context: ActionCallContext, reference: ActionReference): ActionView | undefined {
    const descriptor = this.registry.descriptor(reference, context.project_id, callerSees(context), "offered"), provider = descriptor?.action_provider;
    if (!descriptor?.action || !provider || !visibleAction(descriptor as ActionDefinition, provider, context)) return undefined;
    return { capability_id: descriptor.capability_id, operation: descriptor.operation,
      provider, action: descriptor.action, availability: this.registry.availability(context, descriptor) };
  }

  /** Non-blocking counterpart to `discoverOne`. */
  discoverOneAsync(context: ActionCallContext, reference: ActionReference): Promise<ActionView | undefined> {
    return this.lookupOneAsync(context, reference, "offered");
  }

  /** A call must pin the same provider the dispatcher would select, including a registration kept solely to refuse it. */
  async lookupOneAsync(context: ActionCallContext, reference: ActionReference, purpose: "offered" | "call"): Promise<ActionView | undefined> {
    const resolution = resolveAction(this.registry, context, reference, callerSees(context), purpose === "offered" ? purpose : undefined);
    if (resolution.kind === "refused" && resolution.code === "actions.missing") return undefined;
    const descriptor = requireResolvedAction(resolution), provider = descriptor.action_provider;
    if (!descriptor.action || !provider || !visibleAction(descriptor as ActionDefinition, provider, context)) return undefined;
    return { capability_id: descriptor.capability_id, operation: descriptor.operation,
      provider, action: descriptor.action, availability: await this.registry.availabilityAsync(context, descriptor) };
  }

  /** Composition-only metadata inspection. Never grants execution or exposes handlers. */
  inspect(context: ActionCallContext): ActionView[] {
    return this.directory(context, true);
  }

  /** Non-blocking counterpart to `inspect`. */
  inspectAsync(context: ActionCallContext): Promise<ActionView[]> {
    return this.directoryAsync(context, true);
  }

  /** Host-only: pin one reviewed proposal without discovering the rest of the directory or invoking its handler. */
  prepareReview(context: ActionCallContext, offered: ActionView, input: unknown) {
    const saved = captureActionRegistration(this.registry, ref => this.registry.descriptor(ref, context.project_id, callerSees(context)),
      { capability_id: offered.capability_id, provider_id: offered.provider.provider_id }, context);
    if (saved.definition.operation !== offered.operation || !isDeepStrictEqual(saved.definition.action, offered.action)) throw new ActionError("actions.definition_changed", "Reviewed action definition changed", { text_key: "workbench.kernel.error.review-changed" });
    assertAllowedEffects(context, offered); assertCallerProvenance(offered.action, context);
    validateActionValue(createActionSchemaCompiler()(offered.action.input_schema), input, "input");
    const held = this.registrationReviewControl(context, saved);
    if (!offered.action.account) return { ...held, accountSelection: undefined, reviewedAccount: undefined };
    const account = this.effects.inputAuthority?.(context, saved.definition as ActionDefinition, saved.definition.action_provider!, input);
    if (!account?.selection) throw new ActionError("actions.unavailable", "No account is available", { text_key: "common.service.account-required" });
    const original = structuredClone(input), selected = account.selection;
    let used = false;
    const assertCurrent = () => { held.assertCurrent(); account.assertCurrent(); };
    return { accountSelection: structuredClone(selected), assertCurrent, beforeEffect: async () => { await held.beforeEffect(); assertCurrent(); },
      reviewedAccount(reference: ExactActionReference, proposed: unknown, actual: typeof selected) {
        assertCurrent();
        if (used || !isDeepStrictEqual(actual, selected) || !isDeepStrictEqual(reference, saved.reference) || !isDeepStrictEqual(original, proposed))
          throw new ActionError("actions.offer_changed", "The proposed send changed", { text_key: "common.error.conflict" });
        used = true;
      } };
  }

  /** Pin a related registration without constructing business input for it, e.g. the undo of a reversible action. */
  holdReviewRegistration(context: ActionCallContext, reference: ExactActionReference) {
    const saved = captureActionRegistration(this.registry, ref => this.registry.descriptor(ref, context.project_id, callerSees(context)), reference, context);
    return this.registrationReviewControl(context, saved);
  }

  private registrationReviewControl(context: ActionCallContext, saved: ReturnType<typeof captureActionRegistration>) {
    // Guards an effect, so it reads what is current (C-09), never a directory pass's answer.
    const assertCurrent = () => outsideDirectoryPass(() => {
      saved.assertCurrent(); this.effects.assertCurrent?.(context, saved.reference);
      assertCurrentAuthority(context, saved.reference, saved.permissions);
    });
    assertCurrent();
    return { assertCurrent, beforeEffect: async () => {
      assertCurrent(); await context.validate_authority?.(saved.reference); await context.validate_permissions?.(saved.permissions);
      await this.effects.beforeEffect?.(context, saved.reference); assertCurrent();
    } };
  }

  private directory(context: ActionCallContext, inspection: boolean, observe?: ObserveActionRegistration, select?: ActionSelection): ActionView[] {
    // Visibility is checked before any row is made. One pass: a provider is asked once for all its actions, the caller once for its authority.
    const visible = inspection ? undefined : (definition: ActionDefinition, provider: ActionProvider) =>
      (!select || select(definition, provider)) && visibleAction(definition, provider, context), caller = rowCaller(context);
    return inDirectoryPass(() => discoveredActionViews(this.registry, caller,
      registeredActionMetadata(this.registry, context, visible), observe));
  }

  private directoryAsync(context: ActionCallContext, inspection: boolean, observe?: ObserveActionRegistration, select?: ActionSelection): Promise<ActionView[]> {
    const visible = inspection ? undefined : (definition: ActionDefinition, provider: ActionProvider) =>
      (!select || select(definition, provider)) && visibleAction(definition, provider, context), caller = rowCaller(context);
    return inDirectoryPassAsync(() => discoveredActionViewsAsync(this.registry, caller,
      registeredActionMetadata(this.registry, context, visible), observe));
  }

  /** Every way in is settled once, whether the handler ran or the call was turned away: host policy, lookup, authority, contract, rate limit. */
  async invoke(context: ActionCallContext, reference: ActionReference, input: unknown): Promise<unknown> {
    let resolved: HostCapabilityDescriptor | undefined;
    const given: CallInput = { value: input };
    return settleCall(this.effects, bindCall(context), call => describeCall(this.registry, call, reference, resolved), async call => {
      // A call cancelled before it is admitted asks no host policy.
      call.signal?.throwIfAborted();
      await this.effects.admit?.(call, reference);
      const definition = resolved = this.actionDefinition(call, reference);
      // Stripped before the authority checks, so an authority refusal reports the kept input, not the raw one.
      const kept = declaredOnly(definition, given);
      if (call.validate_authority) {
        const registration = this.registry.registrationToken(definition);
        await call.validate_authority({ ...reference, provider_id: definition.action_provider?.provider_id });
        if (registration !== this.registry.registrationToken(definition)) throw new ActionError("actions.provider_changed", "Action reloaded during authorization", { text_key: "workbench.kernel.error.action-reloaded" });
      }
      const target = { ...reference, provider_id: definition.action_provider?.provider_id };
      assertCurrentAuthority(call, target, definition.action?.permissions);
      return this.registry.invoke(call, definition, kept, () => outsideDirectoryPass(() => {
        assertCurrentAuthority(call, target, definition.action?.permissions);
        requireSynchronous(this.effects.assertCurrent?.(call, target), "Execution environment check must be synchronous");
      }));
    }, given);
  }

  /** `entryCheck`: the caller's own synchronous checks, made inside the settled call so that what they refuse is settled too. */
  invokeSync(context: ActionCallContext, reference: ActionReference, input: unknown, entryCheck?: () => void): unknown {
    let resolved: HostCapabilityDescriptor | undefined;
    const given: CallInput = { value: input };
    return settleCallSync(this.effects, bindCall(context), call => describeCall(this.registry, call, reference, resolved), call => {
      entryCheck?.();
      const definition = resolved = this.actionDefinition(call, reference);
      const kept = declaredOnly(definition, given);
      const registration = this.registry.registrationToken(definition);
      requireSynchronous(call.validate_authority?.({ ...reference, provider_id: definition.action_provider?.provider_id }), "Authority check requires an asynchronous call");
      if (registration !== this.registry.registrationToken(definition)) throw new ActionError("actions.provider_changed", "Action reloaded during authorization", { text_key: "workbench.kernel.error.action-reloaded" });
      assertCurrentAuthority(call, { ...reference, provider_id: definition.action_provider?.provider_id }, definition.action?.permissions);
      return this.registry.invokeSync(call, definition, kept);
    }, given);
  }

  private sceneDeclarations(context: ActionCallContext, selection?: ActionSceneSelection, reference?: SceneReference) {
    const rows = reference && !selection ? this.scenesInScope(context, reference) : this.allScenes();
    const declared = selection ? new Set(selection.scenes.map(sceneKey)) : undefined;
    return rows.filter(scene => (!selection || scene.provider.plugin_id === selection.plugin_id && declared!.has(sceneKey(scene.definition)))
      && (!reference || sceneMatches(scene, reference)) && this.sceneVisible(scene, context)).map(scene => ({ scene, metadata: { definition: scene.definition, provider: scene.provider } }));
  }

  /** Project one visible scene without projecting the other registered scenes. */
  sceneViewOne(context: ActionCallContext, reference: SceneReference, judgment?: ActionReference): ActionSceneView | undefined {
    const scene = this.sceneFor(context, reference);
    if (!scene || !this.sceneVisible(scene, context)) return undefined;
    const directory = judgment && scene.definition.recommendation_source === "subject-offers" ? this.discover(context) : undefined;
    const fn = judgment ? (directory ? actionDirectoryLookup(directory)(judgment) : this.discoverForProviderCheck(context, judgment)) : undefined;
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

  /** Non-blocking counterpart to `sceneViewOne`. */
  async sceneViewOneAsync(context: ActionCallContext, reference: SceneReference, judgment?: ActionReference): Promise<ActionSceneView | undefined> {
    const scene = this.sceneFor(context, reference);
    if (!scene || !this.sceneVisible(scene, context)) return undefined;
    const directory = judgment && scene.definition.recommendation_source === "subject-offers"
      ? await this.subjectOfferDirectoryAsync(context, judgment) : undefined;
    const fn = judgment ? (directory ? actionDirectoryLookup(directory)(judgment) : await this.discoverForProviderCheckAsync(context, judgment)) : undefined;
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

  /** Read one visible scene's stored binding function without computing full usages or action directory projections. */
  async sceneBindingFunction(context: ActionCallContext, reference: SceneReference, bindingId: string): Promise<ActionReference | undefined> {
    const scene = this.sceneFor(context, reference);
    if (!scene || !this.sceneVisible(scene, context)) return undefined;
    const bindings = await (tryNonBlockingCall(scene.handler.bindings, [context]) ?? scene.handler.bindings(context));
    return bindings.find(b => b.binding_id === bindingId && bindingBelongsTo(b, scene, context))?.function;
  }

  /** Live check that a visible scene still holds the exact enabled binding and revision previously verified. */
  async sceneBindingMatches(
    context: ActionCallContext,
    reference: SceneReference,
    bindingId: string,
    revision: string | undefined,
    fn: ExactActionReference,
  ): Promise<boolean> {
    const scene = this.sceneFor(context, reference);
    if (!scene || !this.sceneVisible(scene, context)) return false;
    const bindings = await (tryNonBlockingCall(scene.handler.bindings, [context]) ?? scene.handler.bindings(context));
    const current = bindings.find(b => b.binding_id === bindingId && bindingBelongsTo(b, scene, context));
    return !!current?.enabled
      && current.revision === revision
      && current.function.capability_id === fn.capability_id
      && current.function.provider_id === fn.provider_id;
  }

  /** Every registered scene with its provider, for the Host's diagnostic status; not filtered by any caller. */
  sceneDescriptors(): HostSceneDescriptor[] {
    return this.allScenes().map(scene => ({ scene_id: scene.definition.scene_id, version: scene.definition.version, provider: scene.provider }));
  }

  /** Composition-only declarations. No handler, availability evaluation or execution authority is returned. */
  inspectSceneMetadata(context: ActionCallContext): Array<Pick<ActionSceneView, "definition" | "provider">> {
    return this.sceneDeclarations(context).map(({ metadata }) => metadata);
  }

  /** Pin the consuming owner's enabled bindings before an external action grant is written. */
  holdRequiredScene(context: ActionCallContext, required: SceneReference) {
    const reference = { scene_id: required.scene_id, scene_version: required.version, provider_id: required.provider_id };
    const original = this.requireScene(context, reference);
    const bindings = () => {
      if (this.requireScene(context, reference) !== original) throw new ActionError("actions.provider_changed", "Required scene changed", { text_key: "workbench.kernel.error.scene-changed" });
      const rows = requireSynchronous(original.handler.bindings(context), "Scene bindings must be readable synchronously when saving");
      return rows.filter(row => row.enabled && bindingBelongsTo(row, original, context));
    };
    const seen = structuredClone(bindings());
    if (!seen.length) throw new ActionError("actions.binding_required", "Scene requires an enabled judgment binding", { text_key: "workbench.kernel.error.rule-required" });
    return { definition: original.definition, provider: original.provider, bindings: seen, assertCurrent: () => {
      if (!isDeepStrictEqual(bindings(), seen)) throw new ActionError("actions.conflict", "Scene bindings changed during authorization", { text_key: "workbench.kernel.error.grant-changed" });
    } };
  }

  discoverScenes(context: ActionCallContext, judgment?: ActionReference, reference?: SceneReference): ActionSceneView[] {
    const declared = this.sceneDeclarations(context, undefined, reference);
    const directory = judgment && declared.some(({ scene }) => scene.definition.recommendation_source === "subject-offers") ? this.discover(context) : undefined;
    const fn = judgment ? (directory ? actionDirectoryLookup(directory)(judgment) : this.discoverForProviderCheck(context, judgment)) : undefined;
    return projectScenes(context, declared, directory)(judgment, fn);
  }

  async discoverScenesAsync(context: ActionCallContext, judgment?: ActionReference, reference?: SceneReference): Promise<ActionSceneView[]> {
    const declared = this.sceneDeclarations(context, undefined, reference);
    const directory = judgment && declared.some(({ scene }) => scene.definition.recommendation_source === "subject-offers") ? await this.discoverAsync(context) : undefined;
    const fn = judgment ? (directory ? actionDirectoryLookup(directory)(judgment) : await this.discoverForProviderCheckAsync(context, judgment)) : undefined;
    return (await projectScenesAsync(context, declared, directory))(judgment, fn);
  }

  discoverScenesFor(context: ActionCallContext, judgments: readonly ExactActionReference[], selection?: ActionSceneSelection): ActionSceneView[][] {
    if (!judgments.length) return [];
    return inDirectoryPass(() => {
      const declared = this.sceneDeclarations(context, selection);
      const directory = declared.some(({ scene }) => scene.definition.recommendation_source === "subject-offers") ? this.discover(context) : undefined;
      const first = directory ? actionDirectoryLookup(directory) : (reference: ActionReference) => this.discoverForProviderCheck(context, reference);
      const project = projectScenes(context, declared, directory);
      return judgments.map(judgment => project(judgment, first(judgment)));
    });
  }

  async discoverScenesForAsync(context: ActionCallContext, judgments: readonly ExactActionReference[], selection?: ActionSceneSelection): Promise<ActionSceneView[][]> {
    if (!judgments.length) return [];
    return inDirectoryPassAsync(async () => {
      const declared = this.sceneDeclarations(context, selection);
      const directory = declared.some(({ scene }) => scene.definition.recommendation_source === "subject-offers") ? await this.discoverAsync(context) : undefined;
      const project = await projectScenesAsync(context, declared, directory);
      if (directory) {
        const lookup = actionDirectoryLookup(directory);
        return judgments.map(judgment => project(judgment, lookup(judgment)));
      }
      const fns = await Promise.all(judgments.map(judgment => this.discoverForProviderCheckAsync(context, judgment)));
      return judgments.map((judgment, index) => project(judgment, fns[index]));
    });
  }

  async usages(
    context: ActionCallContext,
    judgment?: ActionReference,
    reference?: SceneReference,
    directorySnapshot?: { readonly views: readonly ActionView[]; readonly generation: number },
  ): Promise<ActionSceneUsage[]> {
    const result: ActionSceneUsage[] = []; let known: readonly ActionView[] | undefined, first: ReturnType<typeof actionDirectoryLookup> | undefined;
    for (const scene of this.allScenes()) {
      if ((reference && !sceneMatches(scene, reference)) || !this.sceneVisible(scene, context)) continue;
      for (const binding of await (tryNonBlockingCall(scene.handler.bindings, [context]) ?? scene.handler.bindings(context))) {
        if (!bindingBelongsTo(binding, scene, context)) continue;
        if (judgment && (actionKey(binding.function) !== actionKey(judgment)
          || judgment.provider_id !== undefined && binding.function.provider_id !== judgment.provider_id)) continue;
        if (matchesStageMetadata(context, scene, binding)) { result.push(await this.stageMetadataUsage(context, scene, binding)); continue; }
        // Read only after the first ordinary binding callback, using the original caller's current authority; reuse the caller's
        // same-pass snapshot only while the directory generation has not moved.
        const directory = scene.definition.recommendation_source === "subject-offers"
          ? (known ??= directorySnapshot && this.directoryGeneration() === directorySnapshot.generation
            ? directorySnapshot.views
            : await this.discoverAsync(context))
          : undefined;
        const fn = directory ? (first ??= actionDirectoryLookup(directory))(binding.function) : await this.discoverForProviderCheckAsync(context, binding.function);
        // A switched-off binding says only that; its judgment is judged again when it is switched back on.
        const mismatch = binding.enabled ? this.storedBindingMismatch(context, scene, fn, binding.function, directory) : undefined;
        const state = await (tryNonBlockingCall(scene.availability, [context], { requireSynchronous: true }) ?? scene.availability(context));
        const availability = !binding.enabled ? bindingDisabled()
          : !state.available ? state : mismatch ? storedBindingUnavailable(mismatch) : fn!.availability;
        result.push({ ...structuredClone(binding), scene_provider_id: scene.provider.provider_id,
          availability: actionAvailabilityForCaller(context, availability, fn && availability === fn.availability ? fn.provider : scene.provider) });
      }
    }
    return result;
  }

  /** One own binding's metadata snapshot; no wider caller enters a provider or scene callback. */
  private async stageMetadataUsage(context: ActionCallContext, scene: RegisteredScene, original: ActionSceneBinding): Promise<ActionSceneUsage> {
    const binding = structuredClone(original), authority = context.stage_scene_metadata!;
    const entry = this.actionDefinition(context, authority.entry);
    const target = this.actionDefinition(context, binding.function);
    const entryToken = this.registry.registrationToken(entry), targetToken = this.registry.registrationToken(target);
    const reference = { ...binding.function, provider_id: target.action_provider!.provider_id };
    const check = () => {
      context.signal?.throwIfAborted();
      if (!this.sceneCurrent(scene)
        || !entryToken || this.registry.registrationToken(entry) !== entryToken
        || !targetToken || this.registry.registrationToken(target) !== targetToken) throw new ActionError("actions.provider_changed", "Entry, scene or judgment registration changed", { text_key: "workbench.kernel.error.scene-changed" });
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
      ? await inDirectoryPassAsync(() => Promise.all(registeredActionMetadata(this.registry, context, (definition, provider) => metadataVisible(definition, provider, context))
          .map(async metadata => ({ ...metadata, availability: await this.registry.metadataAvailabilityAsync(context, { ...metadata, action_provider: metadata.provider }) }))))
      : undefined;
    const metadata = directory ? undefined : registeredOneActionMetadata(this.registry, context, reference,
      (definition, provider) => metadataVisible(definition, provider, context));
    const fn = metadata ? { ...metadata, availability: await this.registry.metadataAvailabilityAsync(context, target) }
      : directory?.find(value => value.capability_id === reference.capability_id && value.provider.provider_id === reference.provider_id);
    const mismatch = binding.enabled ? this.storedBindingMismatch(context, scene, fn, reference, directory) : undefined;
    const state = await (tryNonBlockingCall(scene.availability, [context], { requireSynchronous: true }) ?? scene.availability(context));
    const availability = !binding.enabled ? bindingDisabled()
      : !state.available ? state : mismatch ? storedBindingUnavailable(mismatch) : fn!.availability;
    check();
    return { ...binding, scene_provider_id: scene.provider.provider_id, ...(fn ? { function_title: fn.action.title } : {}), availability };
  }

  async targets(context: ActionCallContext, judgment?: ActionReference, selection?: Pick<ActionSceneTarget, "scene_id" | "scene_version" | "provider_id">): Promise<ActionSceneTarget[]> {
    const result: ActionSceneTarget[] = []; let fnLoaded = false, knownFn: ActionView | undefined;
    for (const view of await this.discoverScenesAsync(context, judgment)) {
      if (selection && (view.definition.scene_id !== selection.scene_id || view.definition.version !== selection.scene_version || view.provider.provider_id !== selection.provider_id)) continue;
      const scene = this.sceneOf(view);
      if (!scene) throw new ActionError("actions.provider_changed", "Scene reloaded while reading targets", { text_key: "workbench.kernel.error.scene-changed" });
      if (!scene.handler.targets) continue;
      const targets = await scene.handler.targets(context);
      const bindings = await (tryNonBlockingCall(scene.handler.bindings, [context]) ?? scene.handler.bindings(context));
      if (!this.sceneCurrent(scene)) throw new ActionError("actions.provider_changed", "Scene reloaded while reading targets", { text_key: "workbench.kernel.error.scene-changed" });
      const fn = judgment ? (fnLoaded ? knownFn : await (async () => {
        fnLoaded = true;
        const matched = await this.discoverOneAsync(context, judgment);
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
            : !this.scenePermitted(context, view.definition, view.provider, view.definition.configuration_permissions!, "local_write")
              ? unavailable("actions.forbidden", "Scene configuration permission required") : { available: true as const };
        const availability: ActionAvailability = !configurationAvailability.available ? configurationAvailability : !view.availability.available ? view.availability
          : target.activation_availability && !target.activation_availability.available ? target.activation_availability
            : !this.scenePermitted(context, view.definition, view.provider, target.activation_permissions ?? [], "local_write") ? unavailable("actions.forbidden", "Target activation permission required")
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

  async bind(context: ActionCallContext, binding: ActionSceneBinding, options?: ActionSceneConfigureOptions): Promise<void> {
    const purpose = options && !binding.enabled ? "configure" : "execute";
    // The scene this binding is for, named once: the binding read back from its owner below names no provider.
    const named = { scene_id: binding.scene_id, scene_version: binding.scene_version, provider_id: binding.scene_provider_id ?? options?.provider_id };
    const scene = await this.requireSceneAsync(context, named, purpose);
    if (!bindingBelongsTo(binding, scene, context)) throw new ActionError("actions.scope_mismatch", "Binding does not belong to this scene", { text_key: "common.error.forbidden" });
    const requiredPermissions = [...(purpose === "execute" ? scene.definition.permissions : []), ...(options ? scene.definition.configuration_permissions ?? [] : [])];
    let targetRevision: string | null | undefined;
    if (options) {
      assertAvailable(await (tryNonBlockingCall(scene.configurationAvailability, [context], { requireSynchronous: true }) ?? scene.configurationAvailability(context)));
      if (scene.provider.provider_id !== options.provider_id) throw new ActionError("actions.provider_changed", "Scene provider changed", { text_key: "workbench.kernel.error.provider-changed" });
      if (!scene.handler.targets) throw new ActionError("actions.configuration_unavailable", "Scene has no configuration targets", { text_key: "workbench.scene.undeclared" });
      if (!this.scenePermitted(context, scene.definition, scene.provider, scene.definition.configuration_permissions!, "local_write")) throw new ActionError("actions.forbidden", "Scene configuration permission required", { text_key: "common.error.forbidden" });
      const target = (await scene.handler.targets(context)).find(target => target.binding_id === binding.binding_id);
      if (!target) throw new ActionError("actions.binding_missing", "Scene configuration target no longer exists", { text_key: "workbench.kernel.error.target-missing" });
      if (target.availability) assertAvailable(target.availability);
      if (binding.enabled && target.activation_availability) assertAvailable(target.activation_availability);
      if (binding.enabled) {
        requiredPermissions.push(...target.activation_permissions ?? []);
        if (!this.scenePermitted(context, scene.definition, scene.provider, requiredPermissions, "local_write")) throw new ActionError("actions.forbidden", "Target activation permission required", { text_key: "common.error.forbidden" });
      }
      // D6: local scene-binding saves use last-write-wins instead of rejecting a stale caller expected_revision;
      // pass the live target revision into the owner write so edits racing across awaits inside this request are still caught.
      targetRevision = target.revision;
      if (await this.requireSceneAsync(context, named, purpose) !== scene) throw new ActionError("actions.provider_changed", "Scene reloaded", { text_key: "workbench.kernel.error.scene-changed" });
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
      provider_id: (await this.requireCompatibleAsync(context, scene, binding.function)).provider.provider_id } } : kept;
    const judgment = binding.enabled ? this.actionDefinition(context, saved.function) : undefined, judgmentRegistration = judgment && this.registry.registrationToken(judgment);
    if (options && binding.enabled) {
      const definition = this.actionDefinition(context, saved.function);
      const registration = this.registry.registrationToken(definition);
      await options.before_write?.();
      await context.validate_authority?.(saved.function);
      await context.validate_permissions?.(requiredPermissions);
      if (registration !== this.registry.registrationToken(definition) || await this.requireSceneAsync(context, named, purpose) !== scene) throw new ActionError("actions.provider_changed", "Provider changed during configuration", { text_key: "workbench.kernel.error.scene-changed" });
      await this.requireCompatibleAsync(context, scene, saved.function);
    }
    if (options && !binding.enabled) {
      await options.before_write?.();
      await context.validate_permissions?.(requiredPermissions);
    }
    if (await this.requireSceneAsync(context, named, purpose) !== scene) throw new ActionError("actions.provider_changed", "Scene reloaded during configuration", { text_key: "workbench.kernel.error.scene-changed" });
    context.signal?.throwIfAborted();
    assertCurrentAuthority(context, binding.enabled ? saved.function : undefined, requiredPermissions);
    await runSceneEffect(context, { reference: binding.enabled ? saved.function : undefined, permissions: requiredPermissions,
      assertCurrent: () => {
        if (this.requireScene(context, named, purpose) !== scene || (judgment && this.registry.registrationToken(judgment) !== judgmentRegistration)) throw new ActionError("actions.provider_changed", "Scene or judgment reloaded during configuration", { text_key: "workbench.kernel.error.scene-changed" });
      },
      recheck: async () => {
        await options?.before_write?.();
        if (binding.enabled) await context.validate_authority?.(saved.function);
        await context.validate_permissions?.(requiredPermissions);
        if (binding.enabled) await this.requireCompatibleAsync(context, scene, saved.function);
      } }, async caller => {
        await scene.handler.bind(caller, structuredClone(saved), options ? { provider_id: options.provider_id,
          expected_revision: targetRevision, required_permissions: [...new Set(requiredPermissions)] } : undefined);
        this.sceneGeneration += 1;
      });
  }

  /** Trigger owners supply events; prepared private state is never accepted from callers. */
  async runScene(context: ActionCallContext, reference: SceneReference, bindingId: string, event: unknown,
    execution: { invoke?: ActionClient["invoke"]; beforeConsume?(judgment: ActionReference): Promise<void> } = {}): Promise<unknown> {
    const named = { scene_id: reference.scene_id, scene_version: reference.version, provider_id: reference.provider_id };
    const scene = await this.requireSceneAsync(context, named);
    const storedBinding = (await (tryNonBlockingCall(scene.handler.bindings, [context]) ?? scene.handler.bindings(context))).find(b => b.binding_id === bindingId && bindingBelongsTo(b, scene, context));
    if (!storedBinding || !storedBinding.enabled) throw new ActionError("actions.binding_missing", "No enabled scene binding found", { text_key: "workbench.kernel.error.rule-required" });
    const binding = structuredClone(storedBinding);
    await this.requireCompatibleAsync(context, scene, binding.function, true);
    const functionDefinition = this.actionDefinition(context, binding.function);
    const functionRegistration = this.registry.registrationToken(functionDefinition);
    if (scene.definition.event_schema) event = withoutUndeclared(scene.definition.event_schema, event);
    if (scene.validateEvent) validateActionValue(scene.validateEvent, event, "input");
    const prepared = scene.handler.prepare ? await scene.handler.prepare(context, event) : { input: event };
    const assertSceneCurrent = () => {
      if (this.requireScene(context, named) !== scene || this.registry.registrationToken(functionDefinition) !== functionRegistration) {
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
      await this.requireCompatibleAsync(context, scene, current.function, true);
      assertSceneCurrent();
    };
    const effect = { reference: binding.function, permissions: scene.definition.permissions, assertCurrent: assertSceneCurrent,
      recheck: async () => { await execution.beforeConsume?.(binding.function); await context.validate_authority?.(binding.function); await recheck(); } };
    await recheck();
    return consumeScene(context, scene, binding, prepared, effect, () => (execution.invoke ?? this.invoke.bind(this))(
      { ...context, scene_binding: { scene_id: reference.scene_id, binding_id: bindingId } }, binding.function, prepared.input));
  }

  private resolveRequiredScene(context: ActionCallContext, reference: { scene_id: string; scene_version: number; provider_id?: string | undefined }): RegisteredScene {
    const ref = { scene_id: reference.scene_id, version: reference.scene_version, ...(reference.provider_id === undefined ? {} : { provider_id: reference.provider_id }) };
    const scene = this.sceneFor(context, ref);
    if (!scene || !this.sceneVisible(scene, context)) {
      // A named provider that is gone while another provider's scene of this identity is there: a different scene, never substituted, and said so.
      if (ref.provider_id !== undefined && this.scenesInScope(context, ref).some(value => this.sceneVisible(value, context))) {
        throw new ActionError("actions.provider_changed", "Scene provider changed", { text_key: "workbench.kernel.error.provider-changed" });
      }
      throw new ActionError("actions.scene_missing", "Scene missing or inaccessible", { text_key: "workbench.kernel.error.scene-missing" });
    }
    return scene;
  }

  private requireScene(context: ActionCallContext, reference: { scene_id: string; scene_version: number; provider_id?: string | undefined }, purpose: "execute" | "configure" = "execute"): RegisteredScene {
    const scene = this.resolveRequiredScene(context, reference);
    assertAvailable(purpose === "configure" ? scene.configurationAvailability(context) : scene.availability(context));
    return scene;
  }

  private async requireSceneAsync(context: ActionCallContext, reference: { scene_id: string; scene_version: number; provider_id?: string | undefined }, purpose: "execute" | "configure" = "execute"): Promise<RegisteredScene> {
    const scene = this.resolveRequiredScene(context, reference);
    const check = purpose === "configure" ? scene.configurationAvailability : scene.availability;
    assertAvailable(await (tryNonBlockingCall(check, [context], { requireSynchronous: true }) ?? check(context)));
    return scene;
  }

  /** The one scene a reference means in the caller's scope, or none; a reference several providers answer is refused, naming those the caller sees. */
  private sceneFor(context: ActionCallContext, reference: SceneReference): RegisteredScene | undefined {
    const resolution = this.resolveScene(context, reference);
    if (resolution.kind === "ambiguous") throw ambiguityError(resolution.candidates);
    return resolution.kind === "found" ? resolution.scene : undefined;
  }

  /**
   * Which registration a scene reference means, as `resolveAction` answers it for actions: the named provider's scene exactly, or the only
   * one of its identity in the caller's scope (its project and the Home). Whether a reference names one scene is decided on what is
   * registered, so a caller's permissions never re-route it; who the candidates are is told only of those the caller may see
   * (`sceneVisible`), and with none of them, to the caller there is nothing there.
   */
  private resolveScene(context: ActionCallContext, reference: SceneReference): SceneResolution {
    const inScope = this.scenesInScope(context, reference);
    const named = reference.provider_id === undefined ? inScope : inScope.filter(scene => scene.provider.provider_id === reference.provider_id);
    if (named.length === 1) return { kind: "found", scene: named[0]! };
    const shown = named.filter(scene => this.sceneVisible(scene, context));
    if (!shown.length) return { kind: "missing" };
    return { kind: "ambiguous", candidates: sortedCandidates(shown.map(scene => actionCandidate(scene.provider, scene.definition.description))) };
  }

  /**
   * What an action's `required_scene` names: the requiring provider's own scene when that provider registers one of this identity in the
   * caller's scope (a plugin requiring the scene it declares), else the identity alone, resolved as any reference.
   */
  requiredScene(context: ActionCallContext, providerId: string | undefined, required: Pick<ActionSceneDefinition, "scene_id" | "version">): SceneReference {
    const own = providerId !== undefined && this.scenesInScope(context, required).some(scene => scene.provider.provider_id === providerId);
    return own ? { scene_id: required.scene_id, version: required.version, provider_id: providerId } : { scene_id: required.scene_id, version: required.version };
  }

  /** Every scene of this identity the caller's scope reaches: its project's registrations and the Home's. */
  private scenesInScope(context: ActionCallContext, reference: Pick<ActionSceneDefinition, "scene_id" | "version">): RegisteredScene[] {
    return [...(context.project_id ? this.scenes.get(scopedSceneKey(reference, context.project_id)) ?? [] : []), ...this.scenes.get(scopedSceneKey(reference)) ?? []];
  }

  private allScenes(): RegisteredScene[] {
    return [...this.scenes.values()].flat();
  }

  /** The registered scene a view describes, if it is still the one registered. */
  private sceneOf(view: Pick<ActionSceneView, "definition" | "provider">): RegisteredScene | undefined {
    return this.scenes.get(scopedSceneKey(view.definition, view.provider.project_id))?.find(scene => scene.provider.provider_id === view.provider.provider_id);
  }

  private sceneCurrent(scene: RegisteredScene): boolean {
    return this.scenes.get(scopedSceneKey(scene.definition, scene.provider.project_id))?.includes(scene) ?? false;
  }

  private removeScene(scene: RegisteredScene): void {
    const key = scopedSceneKey(scene.definition, scene.provider.project_id);
    const rest = (this.scenes.get(key) ?? []).filter(value => value !== scene);
    if (rest.length) this.scenes.set(key, rest); else this.scenes.delete(key);
    this.sceneGeneration += 1;
  }

  /**
   * A reference as a provider check sees it, as `actionDirectoryLookup` gives it (a dependency, a judgment): its own provider's row,
   * or, when that provider is gone, a row that now has its identity (the first by provider id), so the check says the provider changed
   * instead of "not found". The row is for comparing only, never run in the reference's place.
   */
  discoverForProviderCheck(context: ActionCallContext, reference: ActionReference): ActionView | undefined {
    const exact = this.discoverOne(context, reference);
    if (exact || reference.provider_id === undefined) return exact;
    const resolution = this.resolve(context, { capability_id: reference.capability_id });
    const other = resolution.kind === "found" ? resolution.descriptor.action_provider?.provider_id
      : resolution.kind === "ambiguous" ? resolution.candidates[0]?.provider_id : undefined;
    return other === undefined ? undefined : this.discoverOne(context, { ...reference, provider_id: other });
  }

  /** Non-blocking counterpart to `discoverForProviderCheck`. */
  async discoverForProviderCheckAsync(context: ActionCallContext, reference: ActionReference): Promise<ActionView | undefined> {
    const exact = await this.discoverOneAsync(context, reference);
    if (exact || reference.provider_id === undefined) return exact;
    const resolution = this.resolve(context, { capability_id: reference.capability_id });
    const other = resolution.kind === "found" ? resolution.descriptor.action_provider?.provider_id
      : resolution.kind === "ambiguous" ? resolution.candidates[0]?.provider_id : undefined;
    return other === undefined ? undefined : this.discoverOneAsync(context, { ...reference, provider_id: other });
  }

  /** The registration a reference names, through the one resolver (`resolveAction`), or the visible reason it names none. */
  private actionDefinition(context: ActionCallContext, reference: ActionReference): HostCapabilityDescriptor {
    const resolution = this.resolve(context, reference);
    if (resolution.kind === "found") return resolution.descriptor;
    throw referenceError(this.registry, context, reference, resolution);
  }

  private resolve(context: ActionCallContext, reference: ActionReference): ActionResolution {
    return resolveAction(this.registry, context, reference, callerSees(context));
  }


  private dependencyAvailability(context: ActionCallContext, definition: ActionDefinition, metadata = false): ActionAvailability {
    const key = JSON.stringify([context.project_id, (definition as HostCapabilityDescriptor).action_provider?.provider_id ?? null, definition.capability_id]);
    const checking = this.checkingDependencies.get(context) ?? this.checkingDependencies.set(context, new Set<string>()).get(context)!;
    if (checking.has(key)) return unavailable("actions.dependency_cycle", "Action dependency cycle"); checking.add(key);
    try {
      for (const reference of definition.action.required_actions ?? []) {
        const resolution = this.resolve(context, reference);
        if (resolution.kind !== "found") {
          if (resolution.kind === "ambiguous") return resolutionAvailability(resolution);
          if (providerReplaced(this.registry, context, reference, resolution)) return { available: false, code: "actions.provider_changed", reason: "Required action provider changed", text_key: "workbench.kernel.error.provider-changed" };
          return resolution.code === "actions.missing" ? unavailable("actions.dependency_missing", "Required action not registered") : resolutionAvailability(resolution);
        }
        const dependency = resolution.descriptor;
        const state = metadata ? this.registry.metadataAvailability(context, dependency) : this.registry.availability(context, dependency);
        if (!state.available) return state;
      }
      return definition.action.required_roles?.length ? roleDependencyAvailability(this.registry, context, definition.action.required_roles, metadata) : { available: true };
    } finally { checking.delete(key); }
  }

  private async dependencyAvailabilityAsync(
    context: ActionCallContext,
    definition: ActionDefinition,
    metadata = false,
    ancestors: ReadonlySet<string> = new Set(),
  ): Promise<ActionAvailability> {
    if (!definition.action.required_actions?.length && !definition.action.required_roles?.length) return { available: true };
    const key = JSON.stringify([context.project_id, (definition as HostCapabilityDescriptor).action_provider?.provider_id ?? null, definition.capability_id]);
    if (ancestors.has(key)) return unavailable("actions.dependency_cycle", "Action dependency cycle");
    const nextAncestors = new Set(ancestors).add(key);
    for (const reference of definition.action.required_actions ?? []) {
      const resolution = this.resolve(context, reference);
      if (resolution.kind !== "found") {
        if (resolution.kind === "ambiguous") return resolutionAvailability(resolution);
        if (providerReplaced(this.registry, context, reference, resolution)) return { available: false, code: "actions.provider_changed", reason: "Required action provider changed", text_key: "workbench.kernel.error.provider-changed" };
        return resolution.code === "actions.missing" ? unavailable("actions.dependency_missing", "Required action not registered") : resolutionAvailability(resolution);
      }
      const dependency = resolution.descriptor;
      const state = await (metadata
        ? this.registry.metadataAvailabilityAsync(context, dependency, nextAncestors)
        : this.registry.availabilityAsync(context, dependency, nextAncestors));
      if (!state.available) return state;
    }
    return definition.action.required_roles?.length
      ? roleDependencyAvailabilityAsync(this.registry, context, definition.action.required_roles, metadata, nextAncestors)
      : { available: true };
  }

  /**
   * Why a saved binding's judgment cannot serve its scene now. A judgment that no longer resolves is `judgment_deleted` only when its own
   * provider says its store has no such fact (`ActionProviderRegistration.deleted`); hidden from the caller, its plugin stopped, or not
   * registered now (a rule still being filled in) stays `judgment_missing`.
   */
  private storedBindingMismatch(context: ActionCallContext, scene: RegisteredScene, fn: ActionView | undefined, reference: ActionReference,
    directory?: readonly ActionView[]): ActionSceneMismatch | undefined {
    if (!reference.provider_id) return { code: "judgment_provider_changed" };
    if (!fn && this.ownerDeleted(context, reference)) return { code: "judgment_deleted" };
    return actionSceneMismatch(scene.definition, fn, reference, directory, scene.provider);
  }

  private ownerDeleted(context: ActionCallContext, reference: ActionReference): boolean {
    for (const { provider, deleted } of this.deletionOwners) {
      if (provider.provider_id !== reference.provider_id || (provider.project_id && provider.project_id !== context.project_id)) continue;
      // A read-only question about one binding: an owner that throws or answers late counts as not deleted, so the binding stays
      // `judgment_missing` and the other bindings in the same list or run are unaffected.
      try { if (requireSynchronous(deleted(structuredClone(reference), context), "Deletion lookup must be synchronous") === true) return true; } catch { /* not deleted */ }
    }
    return false;
  }

  /** Projects only the target judgment, subject-offer sources, and their declared target actions via `discoverAsync`. */
  private subjectOfferDirectoryAsync(context: ActionCallContext, ref: ActionReference): Promise<ActionView[]> {
    const refKey = actionKey(ref);
    const offerTargets = new Set<string>();
    const visible = registeredActionMetadata(this.registry, context, (definition, provider) => visibleAction(definition, provider, context));
    for (const row of visible) {
      if (row.action.input_type === SUBJECT_OFFERS_INPUT_TYPE && row.action.output_type === SUBJECT_OFFERS_OUTPUT_TYPE) {
        for (const choice of row.action.subject_offer_choices ?? []) {
          offerTargets.add(JSON.stringify([row.provider.provider_id, choice.action.capability_id]));
        }
      }
    }
    return this.discoverAsync(context, undefined, (definition, provider) =>
      actionKey(definition) === refKey
      || (definition.action.input_type === SUBJECT_OFFERS_INPUT_TYPE && definition.action.output_type === SUBJECT_OFFERS_OUTPUT_TYPE)
      || offerTargets.has(JSON.stringify([provider.provider_id, definition.capability_id])));
  }

  /**
   * Non-blocking counterpart to `requireCompatible`: evaluates inside an isolated `inCheckPassAsync` (never reuses a listing’s answers,
   * C-09) and projects only the target judgment, subject-offer sources, and their declared offer target actions via `discoverAsync` so
   * `subject-offers` scenes never trigger synchronous `Atomics.wait` `discover()` storms.
   */
  private requireCompatibleAsync(context: ActionCallContext, scene: RegisteredScene, ref: ActionReference, stored = false): Promise<ActionView> {
    return inCheckPassAsync(async () => {
      const directory = scene.definition.recommendation_source === "subject-offers"
        ? await this.subjectOfferDirectoryAsync(context, ref) : undefined;
      const fn = directory ? actionDirectoryLookup(directory)(ref) : await this.discoverForProviderCheckAsync(context, ref);
      const mismatch = stored ? this.storedBindingMismatch(context, scene, fn, ref, directory) : actionSceneMismatch(scene.definition, fn, ref, directory, scene.provider);
      if (mismatch) assertAvailable(stored ? storedBindingUnavailable(mismatch) : sceneMismatchUnavailable("actions.scene_incompatible", mismatch));
      assertAvailable(fn!.availability);
      return fn!;
    });
  }
}

/** Project the selected declarations once; only offer-based compatibility consumes a wider action directory. */
function roleDependencyAvailability(
  registry: CapabilityRegistry<ActionCallContext>,
  context: ActionCallContext,
  roles: readonly { readonly input_type: string; readonly output_type: string }[],
  metadata: boolean,
): ActionAvailability {
  // A provider fills a role when any of its actions of that shape is available; it may offer several.
  const byProvider = new Map<string, Map<number, ReturnType<typeof registry.descriptors>>>();
  for (const descriptor of registry.descriptors(d => !!d.action && (!d.action_provider?.project_id || d.action_provider.project_id === context.project_id), "offered", context.project_id)) {
    const providerId = descriptor.action_provider?.provider_id;
    if (!providerId) continue;
    roles.forEach((role, index) => {
      if (descriptor.action?.input_type === role.input_type && descriptor.action?.output_type === role.output_type) {
        const group = byProvider.get(providerId) ?? new Map();
        group.set(index, [...(group.get(index) ?? []), descriptor]);
        byProvider.set(providerId, group);
      }
    });
  }
  let firstFailure: ActionAvailability | null = null;
  for (const group of byProvider.values()) {
    if (group.size < roles.length) continue;
    let providerFailure: ActionAvailability | null = null;
    for (const candidates of group.values()) {
      let roleFailure: ActionAvailability | null = null;
      const filled = candidates.some(dep => {
        const state = metadata ? registry.metadataAvailability(context, dep) : registry.availability(context, dep);
        roleFailure ??= state.available ? null : state;
        return state.available;
      });
      if (!filled) { providerFailure = roleFailure; break; }
    }
    if (!providerFailure) return { available: true };
    firstFailure ??= providerFailure;
  }
  return firstFailure ?? unavailable("actions.dependency_missing", "Required action protocol not registered");
}

async function roleDependencyAvailabilityAsync(
  registry: CapabilityRegistry<ActionCallContext>,
  context: ActionCallContext,
  roles: readonly { readonly input_type: string; readonly output_type: string }[],
  metadata: boolean,
  ancestors: ReadonlySet<string>,
): Promise<ActionAvailability> {
  const byProvider = new Map<string, Map<number, ReturnType<typeof registry.descriptors>>>();
  for (const descriptor of registry.descriptors(d => !!d.action && (!d.action_provider?.project_id || d.action_provider.project_id === context.project_id), "offered", context.project_id)) {
    const providerId = descriptor.action_provider?.provider_id;
    if (!providerId) continue;
    roles.forEach((role, index) => {
      if (descriptor.action?.input_type === role.input_type && descriptor.action?.output_type === role.output_type) {
        const group = byProvider.get(providerId) ?? new Map();
        group.set(index, [...(group.get(index) ?? []), descriptor]);
        byProvider.set(providerId, group);
      }
    });
  }
  let firstFailure: ActionAvailability | null = null;
  for (const group of byProvider.values()) {
    if (group.size < roles.length) continue;
    let providerFailure: ActionAvailability | null = null;
    for (const candidates of group.values()) {
      let roleFailure: ActionAvailability | null = null;
      let filled = false;
      for (const dep of candidates) {
        const state = await (metadata
          ? registry.metadataAvailabilityAsync(context, dep, ancestors)
          : registry.availabilityAsync(context, dep, ancestors));
        if (state.available) { filled = true; break; }
        roleFailure ??= state;
      }
      if (!filled) { providerFailure = roleFailure; break; }
    }
    if (!providerFailure) return { available: true };
    firstFailure ??= providerFailure;
  }
  return firstFailure ?? unavailable("actions.dependency_missing", "Required action protocol not registered");
}

function projectScenes(context: ActionCallContext, declared: readonly { scene: RegisteredScene; metadata: Pick<ActionSceneView, "definition" | "provider"> }[], directory: readonly ActionView[] = []) {
  const rows = declared.map(({ scene, metadata }) => ({ scene,
    view: { ...metadata, configuration_availability: scene.configurationAvailability(context), availability: scene.availability(context) } }));
  return (judgment?: ActionReference, fn?: ActionView): ActionSceneView[] => rows.map(({ scene, view }) => {
    const mismatch = judgment ? actionSceneMismatch(scene.definition, fn, judgment, directory, scene.provider) : undefined;
    return { ...view, compatible: !mismatch, ...(mismatch ? { mismatch } : {}) };
  });
}

async function projectScenesAsync(context: ActionCallContext, declared: readonly { scene: RegisteredScene; metadata: Pick<ActionSceneView, "definition" | "provider"> }[], directory: readonly ActionView[] = []) {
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

/** A binding of this scene: its id, version and scope, and, when the binding names the scene's provider, that provider. */
function bindingBelongsTo(b: ActionSceneBinding, scene: RegisteredScene, c: ActionCallContext): boolean {
  const s = scene.definition;
  return b.scene_id === s.scene_id && b.scene_version === s.version && b.project_id === (s.scope === "home" ? null : c.project_id)
    && (b.scene_provider_id === undefined || b.scene_provider_id === scene.provider.provider_id);
}
function sceneMatches(scene: RegisteredScene, reference: SceneReference): boolean {
  return sceneKey(scene.definition) === sceneKey(reference) && (reference.provider_id === undefined || scene.provider.provider_id === reference.provider_id);
}

function metadataVisible(definition: ActionDefinition, provider: ActionProvider, caller: ActionCallContext): boolean {
  const metadata = caller.stage_scene_metadata;
  return !!metadata && metadata.actions.some(ref => ref.capability_id === definition.capability_id && ref.provider_id === provider.provider_id)
    && visibleAction(definition, provider, { ...caller, permissions: definition.action.permissions, allowed_actions: metadata.actions, query_only: undefined });
}

function matchesStageMetadata(caller: ActionCallContext, scene: RegisteredScene, binding: ActionSceneBinding): boolean {
  const metadata = caller.stage_scene_metadata, entry = (caller as ActionExecutionContext).current_action;
  return !!metadata && !!entry && metadata.actor_id === caller.actor_id && metadata.audience === caller.audience && metadata.project_id === caller.project_id
    && metadata.entry.capability_id === entry.capability_id && metadata.entry.provider_id === entry.provider_id
    && metadata.owner.plugin_id === scene.provider.plugin_id && metadata.owner.install_id === scene.provider.plugin_install_id
    && (metadata.owner.scope === "home" ? !scene.provider.project_id : scene.provider.project_id === caller.project_id)
    && metadata.scenes.some(value => value.scene_id === scene.definition.scene_id && value.version === scene.definition.version)
    && !!binding.function.provider_id && metadata.actions.some(ref => ref.capability_id === binding.function.capability_id && ref.provider_id === binding.function.provider_id);
}
/** A saved binding that cannot serve its scene: `actions.judgment_deleted` when its rule was deleted, else `actions.binding_invalid`. */
function storedBindingUnavailable(mismatch: ActionSceneMismatch): ActionAvailability {
  return sceneMismatchUnavailable(mismatch.code === "judgment_deleted" ? "actions.judgment_deleted" : "actions.binding_invalid", mismatch);
}

/** Why `fn` cannot serve `scene`, as a code a page words through `t()` (`ActionSceneMismatch`); `undefined` when it can. */
export function actionSceneMismatch(scene: ActionSceneDefinition, fn?: ActionView, reference?: ActionReference, directory: readonly ActionView[] = [], provider?: Pick<ActionProvider, "provider_id">): ActionSceneMismatch | undefined {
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
 * The caller as the rows of one directory see it. Every plugin action's availability asks the caller's own authority check, and a delegated
 * caller's check walks its whole chain of original callers; within this directory it is asked once, with no reference, and kept only when it
 * passed (`rememberInDirectoryPass`, on this directory's own caller: a directory nested in it asks again), so a refusal is thrown again on
 * every row. A check naming a reference asks the caller itself, and so does everything outside the pass: a call, its `beforeEffect` and last
 * check, the next directory.
 */
function rowCaller(context: ActionCallContext): ActionCallContext {
  const assert = context.assert_authority_current;
  if (!assert) return context;
  const rows: ActionCallContext = { ...context, assert_authority_current: (reference, required) => reference || required ? assert(reference, required)
    : rememberInDirectoryPass(rows, rowCaller, () => assert()) };
  return rows;
}
function assertAvailable(value: ActionAvailability): void {
  if (!value.available) throw actionErrorFromAvailability(value);
}
function sceneKey(v: { scene_id: string; version: number }): string { return `${v.scene_id}@${v.version}`; }
function scopedSceneKey(v: { scene_id: string; version: number }, projectId?: string): string { return JSON.stringify([v.scene_id, v.version, projectId ?? null]); }
function exactBindings<D, H>(definitions: readonly D[], handlers: readonly H[], key: (v: D | H) => string, label: string): Map<string, H> {
  const expected = new Set(definitions.map(key)), result = new Map<string, H>();
  for (const handler of handlers) {
    const id = key(handler);
    if (!expected.has(id) || result.has(id)) throw new ActionError("actions.unredeemed", `${label} handler undeclared or duplicated: ${id}`, { text_key: "common.error.unavailable" });
    result.set(id, handler);
  }
  for (const id of expected) if (!result.has(id)) throw new ActionError("actions.unredeemed", `${label} handler missing: ${id}`, { text_key: "common.error.unavailable" });
  return result;
}
