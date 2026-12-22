import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { ActionError, actionErrorFromAvailability, actionReachesAudience, actionReachesSession, defineErrorCodes, platformActionUnavailable, requireSynchronous, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionProvider, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { inCheckPass, inCheckPassAsync, inDirectoryPass, inDirectoryPassAsync, requireResolvedAction, resolveAction, SYSTEM_IDENTITY_REASON, type ActionCandidateFilter, type ActionResolutionReference } from "./action-resolution.js";
import { freezeActionDeclaration, snapshotActionDeclaration } from "./action-schema.js";
import { callerSees } from "./action-execution-context.js";

export type CapabilityHandler<Context, Input, Output> = (
  context: Context,
  input: Input,
) => Output | Promise<Output>;

const kernelErrors = defineErrorCodes("kernel", {
  capability_invalid: "invalid",
  capability_duplicate: "invalid",
  capability_missing: "invalid",
});

interface RegisteredCapability<Context> {
  token: symbol;
  descriptor: HostCapabilityDescriptor;
  handler: CapabilityHandler<Context, unknown, unknown>;
  availability?: (context: Context) => ActionAvailability;
  availabilityAsync?: (context: Context, ancestors?: ReadonlySet<string>) => ActionAvailability | Promise<ActionAvailability>;
  recheckSync?: (context: Context) => ActionAvailability | null;
  metadataAvailability?: (context: Context) => ActionAvailability;
  metadataAvailabilityAsync?: (context: Context, ancestors?: ReadonlySet<string>) => ActionAvailability | Promise<ActionAvailability>;
  synchronous?: boolean;
}

function normalizedDescriptor(definition: HostCapabilityDescriptor): HostCapabilityDescriptor {
  const capabilityId = definition.capability_id.trim();
  if (!capabilityId) {
    throw kernelErrors.capability_invalid("Capability ID is empty", { key: "common.error.invalid" });
  }
  if (definition.operation !== "query" && definition.operation !== "command") {
    throw kernelErrors.capability_invalid("Capability operation must be query or command", { key: "common.error.invalid" });
  }
  return {
    capability_id: capabilityId,
    operation: definition.operation,
    ...(definition.action ? { action: snapshotActionDeclaration(definition.action) } : {}),
    ...(definition.action_provider ? { action_provider: snapshotActionDeclaration(definition.action_provider) } : {}),
    ...(definition.observation_source ? { observation_source: definition.observation_source } : {}),
  };
}

type RegistryReference = Pick<HostCapabilityDescriptor, "capability_id" | "action_provider">;
/** One registration is one provider's capability in one scope (batch 113 W1-f): same-named actions of two providers never meet. */
function capabilityKey(descriptor: RegistryReference): string {
  return JSON.stringify([descriptor.action_provider?.provider_id ?? null, descriptor.capability_id, descriptor.action_provider?.project_id ?? null]);
}
const identityKey = (reference: { readonly capability_id: string }) => reference.capability_id;
function compareOptionalCodeUnits(left: string | null | undefined, right: string | null | undefined): number {
  if (left == null && right == null) return 0;
  if (left == null) return -1;
  if (right == null) return 1;
  return compareCodeUnits(left, right);
}

/** Provider-neutral registry. It owns routing, never business facts. */
export class CapabilityRegistry<Context> {
  private readonly entries = new Map<string, RegisteredCapability<Context>>();
  /** The registrations of one identity and version, of every provider and scope: what `resolveAction` chooses among. */
  private readonly byIdentity = new Map<string, HostCapabilityDescriptor[]>();
  /**
   * Identities a system provider has registered or the Host reserved for one (`reserve`), kept after it stops: the platform's actions are
   * never shared with a plugin, so a plugin cannot take one over before the platform's provider first registers it or while it is briefly
   * gone (a reload), and receive the platform's calls.
   */
  private readonly systemIdentities = new Set<string>();
  /** Plugin registrations withdrawn when a system provider took their identity, until their own provider stops (`withdrawn`). */
  private readonly withdrawals = new Map<string, HostCapabilityDescriptor[]>();
  /** Registration order sorted once per change: every capability call looks something up here. */
  private ordered: HostCapabilityDescriptor[] | null = null;
  private registryGeneration = 0;
  private readonly homeOnly = new WeakSet<HostCapabilityDescriptor>();

  /**
   * Identities the platform's own providers will register later, held as theirs from now (batch 113 W1-f ①b). A project's platform
   * providers register only when the project opens; until then a plugin could take one of their identities and receive the calls that
   * name no provider. Reserved identities are refused to plugins (`SYSTEM_IDENTITY_REASON`), and until the platform registers one a
   * call to it is `actions.missing`, answered by nobody. The Host reserves them before any provider registers.
   */
  reserve(identities: Iterable<{ readonly capability_id: string }>): void {
    for (const identity of identities) this.systemIdentities.add(identityKey({ capability_id: identity.capability_id.trim() }));
  }

  /** Monotonic counter bumped whenever any capability is registered or withdrawn. */
  generation(): number {
    return this.registryGeneration;
  }

  register<Input, Output>(
    definition: ActionDefinition<Input, Output>,
    handler: CapabilityHandler<Context, Input, Output>,
    options: {
      availability?: (context: Context) => ActionAvailability;
      availabilityAsync?: (context: Context, ancestors?: ReadonlySet<string>) => ActionAvailability | Promise<ActionAvailability>;
      recheckSync?: (context: Context) => ActionAvailability | null;
      metadataAvailability?: (context: Context) => ActionAvailability;
      metadataAvailabilityAsync?: (context: Context, ancestors?: ReadonlySet<string>) => ActionAvailability | Promise<ActionAvailability>;
      synchronous?: boolean;
      homeOnly?: boolean;
    } = {},
  ): () => void {
    const descriptor = freezeActionDeclaration(normalizedDescriptor(definition));
    const key = capabilityKey(descriptor);
    // Plugins may share a name and version with one another, each under its own provider; an unscoped registration overlaps every
    // project, while a Home-only registration overlaps only callers outside projects and other unscoped registrations. A system provider's identity is the platform's alone, whichever registered first.
    const identity = identityKey(descriptor), system = descriptor.action_provider?.kind === "system";
    const providerId = descriptor.action_provider?.provider_id;
    let siblings = this.byIdentity.get(identity) ?? [];
    if (options.homeOnly) this.homeOnly.add(descriptor);
    const overlaps = (current: HostCapabilityDescriptor) => {
      if (this.homeOnly.has(current)) return !descriptor.action_provider?.project_id;
      if (options.homeOnly) return !current.action_provider?.project_id;
      return !current.action_provider?.project_id || !descriptor.action_provider?.project_id
        || current.action_provider.project_id === descriptor.action_provider.project_id;
    };
    // The same provider twice, or two system providers, in scopes that meet: refused, as before W1-f.
    if (siblings.some(current => overlaps(current) && (current.action_provider?.provider_id === providerId || (system && current.action_provider?.kind === "system")))) {
      throw kernelErrors.capability_duplicate(`Capability already registered: ${key}`, { key: "common.error.invalid" });
    }
    if (!system && this.systemIdentities.has(identity)) {
      throw kernelErrors.capability_duplicate(`${SYSTEM_IDENTITY_REASON}: ${descriptor.capability_id}`, { key: "common.error.invalid" });
    }
    if (system) {
      for (const taken of siblings) if (taken.action_provider?.kind !== "system") this.withdraw(taken);
      siblings = this.byIdentity.get(identity) ?? [];
      this.systemIdentities.add(identity);
    }
    const token = Symbol(key);
    this.ordered = null;
    this.registryGeneration += 1;
    this.entries.set(key, {
      token,
      descriptor,
      handler: handler as CapabilityHandler<Context, unknown, unknown>,
      ...options,
    });
    this.byIdentity.set(identity, [...siblings, descriptor]);
    return () => {
      const current = this.entries.get(key);
      if (current?.token === token) this.remove(key, descriptor);
      const withdrawn = this.withdrawals.get(identity)?.filter(registered => registered !== descriptor);
      if (withdrawn?.length) this.withdrawals.set(identity, withdrawn); else this.withdrawals.delete(identity);
    };
  }

  private remove(key: string, descriptor: HostCapabilityDescriptor): void {
    const identity = identityKey(descriptor);
    this.entries.delete(key);
    const rest = (this.byIdentity.get(identity) ?? []).filter(registered => registered !== descriptor);
    if (rest.length) this.byIdentity.set(identity, rest); else this.byIdentity.delete(identity);
    this.ordered = null;
    this.registryGeneration += 1;
  }

  /** A plugin's registration of an identity a system provider now holds: removed, and kept to tell a caller that names it why. */
  private withdraw(descriptor: HostCapabilityDescriptor): void {
    this.remove(capabilityKey(descriptor), descriptor);
    const identity = identityKey(descriptor);
    this.withdrawals.set(identity, [...(this.withdrawals.get(identity) ?? []), descriptor]);
  }

  /** Registrations of this identity withdrawn because a system provider holds it (`resolveAction`'s refusal reads it). */
  withdrawn(reference: { readonly capability_id: string }): readonly HostCapabilityDescriptor[] {
    return this.withdrawals.get(identityKey(reference)) ?? [];
  }

  /**
   * The offered descriptors (or the registrations kept only to refuse named calls), in capability order, in a new array. Each is the registration's own snapshot, deeply frozen, so
   * a reader shares it instead of copying it (the directory is read on every page and call, and Goals alone is about
   * 350 KB of schema) and no reader can change it: a write to it throws. A reader that needs to change one copies it.
   */
  descriptors(match?: (descriptor: Readonly<HostCapabilityDescriptor>) => boolean, registrations: "offered" | "refused" = "offered", projectId?: string | null): HostCapabilityDescriptor[] {
    // Capability first, then provider and scope, so one capability's providers sit together in the directory.
    this.ordered ??= [...this.entries.entries()]
      .sort(([, left], [, right]) =>
        compareCodeUnits(identityKey(left.descriptor), identityKey(right.descriptor))
        || compareOptionalCodeUnits(left.descriptor.action_provider?.provider_id, right.descriptor.action_provider?.provider_id)
        || compareOptionalCodeUnits(left.descriptor.action_provider?.project_id, right.descriptor.action_provider?.project_id))
      .map(([, entry]) => entry.descriptor);
    return this.ordered.filter(descriptor => (!projectId || !this.homeOnly.has(descriptor)) && (registrations === "refused") === !!descriptor.action_provider?.call_refusal && (!match || match(descriptor)));
  }

  /** Every registration of this identity and version, of any provider and scope (`resolveAction` reads it). */
  candidates(reference: { readonly capability_id: string }, projectId?: string | null): readonly HostCapabilityDescriptor[] {
    const registered = this.byIdentity.get(identityKey(reference)) ?? [];
    return projectId && registered.some(item => this.homeOnly.has(item)) ? registered.filter(item => !this.homeOnly.has(item)) : registered;
  }

  /**
   * The one registration a reference means where the caller can see it (`resolveAction`): its provider is the reference's
   * `provider_id`, or the `action_provider` of a descriptor passed back. Nothing visible is `undefined`; several providers and no
   * provider named is the visible `actions.provider_ambiguous`, never a first pick, naming only the candidates `seen` lets the caller
   * see (`callerSees`). The descriptor is frozen, as in `descriptors`.
   */
  descriptor(reference: ActionResolutionReference, projectId?: string | null, seen?: ActionCandidateFilter, registrations?: "offered"): HostCapabilityDescriptor | undefined {
    const resolution = resolveAction(this, { project_id: projectId ?? null }, reference, seen, registrations);
    return resolution.kind === "refused" ? undefined : requireResolvedAction(resolution);
  }

  /** One check is one directory pass (`inDirectoryPass`): what its parts read, an installation's record above all, is read once for the whole check. */
  availability(context: Context, reference: RegistryReference): ActionAvailability {
    const entry = this.entries.get(capabilityKey(reference));
    return entry ? inDirectoryPass(() => entry.availability?.(context) ?? { available: true })
      : platformActionUnavailable("actions.missing", "Action not registered");
  }

  /** Non-blocking counterpart to `availability`: returns synchronously for pure in-process entries and awaits non-blocking IPC stubs without blocking the event loop. */
  availabilityAsync(context: Context, reference: RegistryReference, ancestors?: ReadonlySet<string>): ActionAvailability | Promise<ActionAvailability> {
    const entry = this.entries.get(capabilityKey(reference));
    if (!entry) return platformActionUnavailable("actions.missing", "Action not registered");
    if (!entry.availabilityAsync) {
      return inDirectoryPass<ActionAvailability>(() => entry.availability?.(context) ?? { available: true });
    }
    return inDirectoryPassAsync(() => Promise.resolve(entry.availabilityAsync!(context, ancestors)));
  }

  /** Composition-only declaration eligibility; execution always uses the ordinary availability evaluator. */
  metadataAvailability(context: Context, reference: RegistryReference): ActionAvailability {
    const entry = this.entries.get(capabilityKey(reference));
    return entry ? inDirectoryPass(() => (entry.metadataAvailability ?? entry.availability)?.(context) ?? { available: true })
      : platformActionUnavailable("actions.missing", "Action not registered");
  }

  /** Non-blocking counterpart to `metadataAvailability`. */
  metadataAvailabilityAsync(context: Context, reference: RegistryReference, ancestors?: ReadonlySet<string>): ActionAvailability | Promise<ActionAvailability> {
    const entry = this.entries.get(capabilityKey(reference));
    if (!entry) return platformActionUnavailable("actions.missing", "Action not registered");
    const asyncFn = entry.metadataAvailabilityAsync ?? entry.availabilityAsync;
    if (!asyncFn) {
      return inDirectoryPass<ActionAvailability>(() => (entry.metadataAvailability ?? entry.availability)?.(context) ?? { available: true });
    }
    return inDirectoryPassAsync(() => Promise.resolve(asyncFn(context, ancestors)));
  }

  /** Ephemeral identity distinguishes a restarted provider with the same public contract. */
  registrationToken(reference: RegistryReference): symbol | undefined {
    return this.entries.get(capabilityKey(reference))?.token;
  }

  /** Settled by the action service, which is the only way to an entry (`ActionService.invoke` and `invokeSync`). */
  async invoke<Input, Output>(
    context: Context,
    definition: HostCapabilityDescriptor,
    input: Input,
    afterAvailability?: () => void,
  ): Promise<Output> {
    const key = capabilityKey({ capability_id: definition.capability_id.trim(), action_provider: definition.action_provider });
    const registered = this.entries.get(key);
    if (!registered || registered.descriptor.operation !== definition.operation) {
      throw kernelErrors.capability_missing(`Capability not registered: ${key}`, { key: "common.error.invalid" });
    }
    if (!registered.availabilityAsync) {
      const availability = requireSynchronous(inCheckPass(() => registered.availability?.(context)), "Action availability must be synchronous");
      if (availability && !availability.available) throw actionErrorFromAvailability(availability);
      return await registered.handler(context, input) as Output;
    }
    const availability = await inCheckPassAsync(() => Promise.resolve(registered.availabilityAsync!(context)));
    if (availability && !availability.available) throw actionErrorFromAvailability(availability);
    const signal = (context as { readonly signal?: AbortSignal } | null | undefined)?.signal;
    signal?.throwIfAborted();
    if (this.entries.get(key) !== registered) {
      throw new ActionError("actions.provider_changed", "Action reloaded during authorization", { text_key: "workbench.kernel.error.action-reloaded" });
    }
    const refused = registered.recheckSync?.(context);
    if (refused && !refused.available) throw actionErrorFromAvailability(refused);
    // Re-check caller/host authority synchronously right after async availability resolves and before entering handler (C-09).
    afterAvailability?.();
    return await registered.handler(context, input) as Output;
  }

  invokeSync<Input, Output>(context: Context, definition: HostCapabilityDescriptor, input: Input): Output {
    const registered = this.requireCapability(context, definition);
    if (!registered.synchronous) throw new ActionError("actions.async_required", "Action does not support synchronous execution", { text_key: "common.error.internal" });
    return requireSynchronous(registered.handler(context, input), "Synchronous handler returned a promise") as Output;
  }

  private requireCapability(context: Context, definition: HostCapabilityDescriptor): RegisteredCapability<Context> {
    // Only the key is needed: copying the whole definition (its schemas run to hundreds of KB) on every call is what the frozen
    // registration snapshot exists to avoid. The id is trimmed as at registration, so a caller's own definition still finds its entry.
    const key = capabilityKey({ capability_id: definition.capability_id.trim(), action_provider: definition.action_provider });
    const registered = this.entries.get(key);
    if (!registered || registered.descriptor.operation !== definition.operation) {
      throw kernelErrors.capability_missing(`Capability not registered: ${key}`, { key: "common.error.invalid" });
    }
    const availability = requireSynchronous(inCheckPass(() => registered.availability?.(context)), "Action availability must be synchronous");
    if (availability && !availability.available) throw actionErrorFromAvailability(availability);
    return registered;
  }
}

/** Registered declarations, without handler access, availability evaluation or execution authority. */
export type RegisteredActionMetadata = Omit<ActionView, "availability">;
export type ActionSelection = (definition: ActionDefinition, provider: ActionProvider) => boolean;
export type ObserveActionRegistration = (view: ActionView, assertRegistration: () => void) => void;

export interface RetainedActionDirectory {
  readonly views: readonly ActionView[];
  /** Activates only the actual rows of this sample and returns the same guard for all activated rows. */
  retain(views: readonly ActionView[]): () => void;
  /** An alternative not chosen yet can hold its own exact rows without invalidating other alternatives. */
  pin(views: readonly ActionView[]): () => void;
}

/**
 * Every check is made on the registry's own frozen descriptors before anything is returned; the rows share those declarations
 * (`action`, `provider`), which stay frozen. `also` narrows further, as the directory's visibility does.
 */
export function registeredActionMetadata(registry: Pick<CapabilityRegistry<ActionCallContext>, "descriptors">, context: ActionCallContext,
  also?: (definition: ActionDefinition, provider: ActionProvider) => boolean, registrations: "offered" | "refused" = "offered"): RegisteredActionMetadata[] {
  const listed = (d: Readonly<HostCapabilityDescriptor>) => {
    const provider = d.action_provider;
    return !!d.action && !!provider && !!context.actor_id && (!provider.project_id || provider.project_id === context.project_id)
      && actionReachesSession(d.action, context) && actionReachesAudience(d.action, context.audience) && (!also || also(d as ActionDefinition, provider));
  };
  return registry.descriptors(listed, registrations, context.project_id).map(definition => ({ capability_id: definition.capability_id,
    operation: definition.operation as ActionView["operation"], action: definition.action!, provider: definition.action_provider! }));
}

/** One registered action's metadata through the one resolver (`resolveAction`), under the same visibility rules as `registeredActionMetadata`. */
export function registeredOneActionMetadata(
  registry: Pick<CapabilityRegistry<ActionCallContext>, "descriptor">,
  context: ActionCallContext,
  reference: ActionReference,
  also?: (definition: ActionDefinition, provider: ActionProvider) => boolean,
): RegisteredActionMetadata | undefined {
  const descriptor = registry.descriptor(reference, context.project_id, callerSees(context), "offered"), provider = descriptor?.action_provider;
  if (!descriptor?.action || !provider || !context.actor_id || (provider.project_id && provider.project_id !== context.project_id)
    || !actionReachesSession(descriptor.action, context) || !actionReachesAudience(descriptor.action, context.audience)
    || (also && !also(descriptor as ActionDefinition, provider))) return undefined;
  return { capability_id: descriptor.capability_id,
    operation: descriptor.operation as ActionView["operation"], action: descriptor.action, provider };
}

/** One row per action with its availability now. Holding a row belongs to the asynchronous pass below. */
export function discoveredActionViews(registry: CapabilityRegistry<ActionCallContext>, caller: ActionCallContext, metadata: readonly RegisteredActionMetadata[]): ActionView[] {
  return metadata.map(row => ({ ...row, availability: registry.availability(caller, { ...row, action_provider: row.provider }) }));
}

/** Non-blocking counterpart to `discoveredActionViews`: binds the original tokens before any availability callback can change the directory, then evaluates plugin availability stubs concurrently without `Atomics.wait`. */
export async function discoveredActionViewsAsync(
  registry: CapabilityRegistry<ActionCallContext>,
  caller: ActionCallContext,
  metadata: readonly RegisteredActionMetadata[],
  observe?: ObserveActionRegistration,
): Promise<ActionView[]> {
  const tokens = observe && metadata.map(row => registry.registrationToken({ ...row, action_provider: row.provider }));
  const pending: Array<ActionView | Promise<ActionView>> = [];
  try {
    for (let index = 0; index < metadata.length; index++) {
      const row = metadata[index]!;
      const ref = { ...row, action_provider: row.provider };
      const availability = registry.availabilityAsync(caller, ref);
      const finalize = (state: ActionAvailability): ActionView => {
        const view = { ...row, availability: state };
        if (observe) {
          const token = tokens?.[index];
          observe(view, () => {
            if (!token || registry.registrationToken(ref) !== token) {
              throw new ActionError("actions.provider_changed", "Directory action was stopped or reloaded", { text_key: "workbench.kernel.error.action-reloaded" });
            }
          });
        }
        return view;
      };
      pending.push(
        typeof (availability as PromiseLike<ActionAvailability>).then === "function"
          ? (availability as Promise<ActionAvailability>).then(finalize)
          : finalize(availability as ActionAvailability),
      );
    }
  } catch (error) {
    await Promise.allSettled(pending);
    throw error;
  }
  const settled = await Promise.allSettled(pending);
  const views: ActionView[] = [];
  for (const entry of settled) {
    if (entry.status === "rejected") throw entry.reason;
    views.push(entry.value);
  }
  return views;
}

/** A directory whose rows can be held: the producer tells the observer of each original row as it makes it, before the pass ends. */
export async function sampleRetainedActionDirectoryAsync(
  discover: (observe: ObserveActionRegistration) => Promise<ActionView[]>,
  retain: NonNullable<ActionExecutionContext["retainAuthority"]>,
): Promise<RetainedActionDirectory> {
  type Check = { assertAuthority(): void; assertRegistration(): void };
  const guards = new Map<ActionView, Check>();
  const active = new Set<Check>();
  const views = await discover((view, assertRegistration) => {
    if (!view.availability.available) return;
    const exact = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    try {
      assertRegistration();
      const authority = retain([exact]);
      assertRegistration();
      guards.set(view, { assertAuthority: authority.assertCurrent, assertRegistration });
    } catch (error) {
      // A provider change during sampling matters only if this row is used.
      guards.set(view, { assertAuthority: () => { throw error; }, assertRegistration });
    }
  });
  const assertCurrent = (checks: Iterable<Check>) => {
    for (const check of checks) check.assertAuthority();
    // Availability and authority callbacks can replace a row already checked above.
    for (const check of checks) check.assertRegistration();
  };
  const select = (selected: readonly ActionView[]) => selected.map(view => {
    const guard = guards.get(view);
    if (!guard) throw new ActionError("actions.forbidden", "Cannot retain an action outside the current directory", { text_key: "common.error.forbidden" });
    return guard;
  });
  const assertActive = () => assertCurrent(active);
  return { views, retain: selected => {
    for (const check of select(selected)) active.add(check);
    return assertActive;
  }, pin: selected => {
    const checks = select(selected);
    return () => assertCurrent(checks);
  } };
}
