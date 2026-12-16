import { ActionError, actionReachesAudience, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionProvider, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { CapabilityRegistry } from "./capability-registry.js";
import { callerSees } from "./action-execution-context.js";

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
      && actionReachesAudience(d.action, context.audience) && (!also || also(d as ActionDefinition, provider));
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
    || !actionReachesAudience(descriptor.action, context.audience)
    || (also && !also(descriptor as ActionDefinition, provider))) return undefined;
  return { capability_id: descriptor.capability_id, 
    operation: descriptor.operation as ActionView["operation"], action: descriptor.action, provider };
}

/** Bind original tokens before any availability callback can change the directory. Ordinary discovery carries no tokens or guards. */
export function discoveredActionViews(registry: CapabilityRegistry<ActionCallContext>, caller: ActionCallContext, metadata: readonly RegisteredActionMetadata[],
  observe?: ObserveActionRegistration): ActionView[] {
  const tokens = observe && metadata.map(row => registry.registrationToken({ ...row, action_provider: row.provider }));
  return metadata.map((row, index) => {
    const ref = { ...row, action_provider: row.provider };
    const view = { ...row, availability: registry.availability(caller, ref) };
    if (observe) {
      const token = tokens?.[index];
      observe(view, () => {
        if (!token || registry.registrationToken(ref) !== token) {
          throw new ActionError("actions.provider_changed", "Directory action was stopped or reloaded", { text_key: "workbench.kernel.error.action-reloaded" });
        }
      });
    }
    return view;
  });
}

/** Non-blocking counterpart to `discoveredActionViews`: binds tokens upfront, then evaluates plugin availability stubs concurrently without `Atomics.wait`. */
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

/** The directory producer invokes the observer synchronously as it constructs its original rows. */
export function sampleRetainedActionDirectory(discover: (observe: ObserveActionRegistration) => ActionView[],
  retain: NonNullable<ActionExecutionContext["retainAuthority"]>): RetainedActionDirectory {
  type Check = { assertAuthority(): void; assertRegistration(): void };
  const guards = new Map<ActionView, Check>();
  const active = new Set<Check>();
  const views = discover((view, assertRegistration) => {
    if (!view.availability.available) return;
    const exact = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    try {
      assertRegistration();
      const authority = retain([exact]);
      assertRegistration();
      guards.set(view, { assertAuthority: authority.assertCurrent, assertRegistration });
    } catch (error) {
      // A synchronous provider change during sampling matters only if this row is used.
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

/** Non-blocking counterpart to `sampleRetainedActionDirectory` for async discovery passes. */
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
      guards.set(view, { assertAuthority: () => { throw error; }, assertRegistration });
    }
  });
  const assertCurrent = (checks: Iterable<Check>) => {
    for (const check of checks) check.assertAuthority();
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
