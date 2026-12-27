import { isDeepStrictEqual } from "node:util";
import {
  ActionError, requireSynchronous,
  type ActionCallContext, type ActionDefinition, type ActionProvider, type ActionReference, type ActionView, type ExactActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { assertAllowedEffects, callerSees, captureActionRegistration, visibleAction } from "./action-execution-context.js";
import { inDirectoryPass, inDirectoryPassAsync, outsideDirectoryPass, requireResolvedAction, resolveAction } from "./action-resolution.js";
import { createActionSchemaCompiler, undeclaredFields, validateActionValue, withoutUndeclared } from "./action-schema.js";
import { assertCallerProvenance, assertCurrentAuthority, bindCall, describeCall, settleCall, settleCallSync, type CallContext, type CallInput } from "./action-settlement.js";
import { discoveredActionViews, discoveredActionViewsAsync, registeredActionMetadata, type ActionSelection, type ObserveActionRegistration } from "./capability-registry.js";
import { actionDefinition, resolveActionForCaller, rowCaller, type ActionServiceState } from "./action-service-access.js";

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

export function discoverDirectory(state: ActionServiceState, context: ActionCallContext, inspection: boolean): ActionView[] {
  // Visibility is checked before any row is made. One pass: a provider is asked once for all its actions, the caller once for its authority.
  const visible = inspection ? undefined : (definition: ActionDefinition, provider: ActionProvider) =>
    visibleAction(definition, provider, context), caller = rowCaller(context);
  return inDirectoryPass(() => discoveredActionViews(state.registry, caller, registeredActionMetadata(state.registry, context, visible)));
}

export function discoverDirectoryAsync(
  state: ActionServiceState,
  context: ActionCallContext,
  inspection: boolean,
  observe?: ObserveActionRegistration,
  select?: ActionSelection,
): Promise<ActionView[]> {
  const visible = inspection ? undefined : (definition: ActionDefinition, provider: ActionProvider) =>
    (!select || select(definition, provider)) && visibleAction(definition, provider, context), caller = rowCaller(context);
  return inDirectoryPassAsync(() => discoveredActionViewsAsync(state.registry, caller,
    registeredActionMetadata(state.registry, context, visible), observe));
}

export function discoverOneAction(state: ActionServiceState, context: ActionCallContext, reference: ActionReference): ActionView | undefined {
  const descriptor = state.registry.descriptor(reference, context.project_id, callerSees(context), "offered"), provider = descriptor?.action_provider;
  if (!descriptor?.action || !provider || !visibleAction(descriptor as ActionDefinition, provider, context)) return undefined;
  return { capability_id: descriptor.capability_id, operation: descriptor.operation,
    provider, action: descriptor.action, availability: state.registry.availability(context, descriptor) };
}

/** A call must pin the same provider the dispatcher would select, including a registration kept solely to refuse it. */
export async function lookupOneActionAsync(
  state: ActionServiceState,
  context: ActionCallContext,
  reference: ActionReference,
  purpose: "offered" | "call",
): Promise<ActionView | undefined> {
  const resolution = resolveAction(state.registry, context, reference, callerSees(context), purpose === "offered" ? purpose : undefined);
  if (resolution.kind === "refused" && resolution.code === "actions.missing") return undefined;
  const descriptor = requireResolvedAction(resolution), provider = descriptor.action_provider;
  if (!descriptor.action || !provider || !visibleAction(descriptor as ActionDefinition, provider, context)) return undefined;
  return { capability_id: descriptor.capability_id, operation: descriptor.operation,
    provider, action: descriptor.action, availability: await state.registry.availabilityAsync(context, descriptor) };
}

export function discoverActionForProviderCheck(
  discoverOne: (context: ActionCallContext, reference: ActionReference) => ActionView | undefined,
  state: ActionServiceState,
  context: ActionCallContext,
  reference: ActionReference,
): ActionView | undefined {
  const exact = discoverOne(context, reference);
  if (exact || reference.provider_id === undefined) return exact;
  const resolution = resolveActionForCaller(state.registry, context, { capability_id: reference.capability_id });
  const other = resolution.kind === "found" ? resolution.descriptor.action_provider?.provider_id
    : resolution.kind === "ambiguous" ? resolution.candidates[0]?.provider_id : undefined;
  return other === undefined ? undefined : discoverOne(context, { ...reference, provider_id: other });
}

export async function discoverActionForProviderCheckAsync(
  discoverOneAsync: (context: ActionCallContext, reference: ActionReference) => Promise<ActionView | undefined>,
  state: ActionServiceState,
  context: ActionCallContext,
  reference: ActionReference,
): Promise<ActionView | undefined> {
  const exact = await discoverOneAsync(context, reference);
  if (exact || reference.provider_id === undefined) return exact;
  const resolution = resolveActionForCaller(state.registry, context, { capability_id: reference.capability_id });
  const other = resolution.kind === "found" ? resolution.descriptor.action_provider?.provider_id
    : resolution.kind === "ambiguous" ? resolution.candidates[0]?.provider_id : undefined;
  return other === undefined ? undefined : discoverOneAsync(context, { ...reference, provider_id: other });
}

export function prepareActionReview(
  state: ActionServiceState,
  context: ActionCallContext,
  offered: ActionView,
  input: unknown,
  reviewControl: (context: ActionCallContext, saved: ReturnType<typeof captureActionRegistration>) => {
    assertCurrent: () => void;
    beforeEffect: () => Promise<void>;
  },
) {
  const saved = captureActionRegistration(state.registry, ref => state.registry.descriptor(ref, context.project_id, callerSees(context)),
    { capability_id: offered.capability_id, provider_id: offered.provider.provider_id }, context);
  if (saved.definition.operation !== offered.operation || !isDeepStrictEqual(saved.definition.action, offered.action)) throw new ActionError("actions.definition_changed", "Reviewed action definition changed", { text_key: "workbench.kernel.error.review-changed" });
  assertAllowedEffects(context, offered); assertCallerProvenance(offered.action, context);
  validateActionValue(createActionSchemaCompiler()(offered.action.input_schema), input, "input");
  const held = reviewControl(context, saved);
  if (!offered.action.account) return { ...held, accountSelection: undefined, reviewedAccount: undefined };
  const account = state.effects.inputAuthority?.(context, saved.definition as ActionDefinition, saved.definition.action_provider!, input);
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

/** A call cancelled before admission is still settled, without asking host policy or resolving a provider. */
function admitAction(state: ActionServiceState, policy: "admit" | "admitSync", call: CallContext, reference: ActionReference) {
  call.signal?.throwIfAborted();
  return state.effects[policy]?.(call, reference);
}

/** Every way in is settled once, whether the handler ran or the call was turned away: host policy, lookup, authority, contract, rate limit. */
export async function invokeAction(
  state: ActionServiceState,
  context: ActionCallContext,
  reference: ActionReference,
  input: unknown,
): Promise<unknown> {
  let resolved: HostCapabilityDescriptor | undefined;
  const given: CallInput = { value: input };
  return settleCall(state.effects, bindCall(context), call => describeCall(state.registry, call, reference, resolved), async call => {
    await admitAction(state, "admit", call, reference);
    const definition = resolved = actionDefinition(state.registry, call, reference);
    // Stripped before the authority checks, so an authority refusal reports the kept input, not the raw one.
    const kept = declaredOnly(definition, given);
    if (call.validate_authority) {
      const registration = state.registry.registrationToken(definition);
      await call.validate_authority({ ...reference, provider_id: definition.action_provider?.provider_id });
      if (registration !== state.registry.registrationToken(definition)) throw new ActionError("actions.provider_changed", "Action reloaded during authorization", { text_key: "workbench.kernel.error.action-reloaded" });
    }
    const target = { ...reference, provider_id: definition.action_provider?.provider_id };
    assertCurrentAuthority(call, target, definition.action?.permissions);
    return state.registry.invoke(call, definition, kept, () => outsideDirectoryPass(() => {
      assertCurrentAuthority(call, target, definition.action?.permissions);
      requireSynchronous(state.effects.assertCurrent?.(call, target), "Execution environment check must be synchronous");
    }));
  }, given);
}

/** As `invoke`, without waiting: what `admitSync` refuses is settled like any other refusal. */
export function invokeActionSync(
  state: ActionServiceState,
  context: ActionCallContext,
  reference: ActionReference,
  input: unknown,
): unknown {
  let resolved: HostCapabilityDescriptor | undefined;
  const given: CallInput = { value: input };
  return settleCallSync(state.effects, bindCall(context), call => describeCall(state.registry, call, reference, resolved), call => {
    admitAction(state, "admitSync", call, reference);
    const definition = resolved = actionDefinition(state.registry, call, reference);
    const kept = declaredOnly(definition, given);
    const registration = state.registry.registrationToken(definition);
    requireSynchronous(call.validate_authority?.({ ...reference, provider_id: definition.action_provider?.provider_id }), "Authority check requires an asynchronous call");
    if (registration !== state.registry.registrationToken(definition)) throw new ActionError("actions.provider_changed", "Action reloaded during authorization", { text_key: "workbench.kernel.error.action-reloaded" });
    assertCurrentAuthority(call, { ...reference, provider_id: definition.action_provider?.provider_id }, definition.action?.permissions);
    return state.registry.invokeSync(call, definition, kept);
  }, given);
}
