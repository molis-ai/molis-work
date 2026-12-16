import { ActionError, actionErrorFromAvailability, requireSynchronous, type ActionCallContext, type ActionDefinition, type ActionExecutionContext,
  type ActionAvailability, type ActionHandlerBinding, type ActionInputAuthority, type ActionProvider, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk/execution";
import type { CapabilityRegistry } from "./capability-registry.js";
import { actionExecutionContext, assertAllowedEffects, prepareSubjectStateResult } from "./action-execution-context.js";
import { assertCallerProvenance } from "./action-authorship.js";
import { type ActionValidator, schemaMismatch, validateActionValue } from "./action-schema.js";
import { assertCurrentAuthority, noteOutputMismatch, runActionHandler } from "./action-settlement.js";
import { consumeTrustedDecision } from "./action-trusted-decision.js";
import { outsideDirectoryPass } from "./directory-pass.js";

export interface ActionExecutionEffects {
  /** Host-owned authorization over a schema-checked input, before execution and again before delivering its result. */
  inputAuthority?(context: ActionCallContext, definition: ActionDefinition, provider: ActionProvider, input: unknown): ActionInputAuthority | undefined;
  beforeEffect?(context: ActionCallContext, reference: ActionReference): void | Promise<void>;
  /** The Host's live runtime check, without yielding after the final authority check. */
  assertCurrent?(context: ActionCallContext, reference: ActionReference): void;
}

interface ExecutionRegistration {
  readonly providerSignal: AbortSignal;
  readonly registeredDefinition: ActionDefinition & { action_provider: ActionProvider };
  readonly handler: ActionHandlerBinding;
  readonly validateInput: ActionValidator;
  readonly validateOutput?: ActionValidator;
  readonly registry: CapabilityRegistry<ActionCallContext>;
  readonly resolve: (caller: ActionCallContext, reference: ActionReference) => HostCapabilityDescriptor | undefined;
  readonly availability: (caller: ActionCallContext) => ActionAvailability;
  readonly effects: ActionExecutionEffects;
}

/** A registered handler owns its call windows. Each invocation holds its own lifetime and exact authority. */
export function registerActionExecution({ registeredDefinition, providerSignal, handler, validateInput, validateOutput, registry, resolve,
  availability, effects }: ExecutionRegistration) {
  const definition = registeredDefinition;
  const provider = registeredDefinition.action_provider;
  const reference = { capability_id: definition.capability_id, provider_id: provider.provider_id };
  let callWindows: Map<string, number[]> | undefined;
  return (context: ActionCallContext, input: unknown) => {
    assertAllowedEffects(context, definition);
    context.signal?.throwIfAborted(); assertCallerProvenance(definition.action, context);
    validateActionValue(validateInput, input, "input");
    const checkInputAuthority = requireSynchronous(effects.inputAuthority?.(context, definition, provider, input), "Input authority lookup must be synchronous");
    requireSynchronous(checkInputAuthority?.assertCurrent(), "Input authority check must be synchronous");
    const checkDecision = definition.action.requires_trusted_decision ? consumeTrustedDecision(context, reference, input) : undefined;
    const policy = definition.action.execution;
    if (policy?.max_calls_per_minute) {
      callWindows ??= new Map();
      const now = Date.now();
      for (const [key, calls] of callWindows) {
        const recent = calls.filter(at => now - at < 60_000);
        if (recent.length) callWindows.set(key, recent); else callWindows.delete(key);
      }
      const key = JSON.stringify([context.actor_id, context.project_id ?? null, context.plugin_install_id ?? null]);
      const recent = callWindows.get(key) ?? [];
      if (recent.length >= policy.max_calls_per_minute) throw new ActionError("actions.rate_limited", "Action exceeded its per-minute call limit", { text_key: "common.error.rate-limited" });
      recent.push(now); callWindows.set(key, recent);
    }
    // The declared deadline ends only the caller's wait. The work goes on and what it commits after is kept: a result that arrives late is
    // still the work's, maybe paid for (decision 70, D-34). Cancelling, revoking and stopping still end it and fence its writes (C-09).
    const clock = policy?.timeout_ms === undefined ? undefined : createExecutionLifetime({ signal: context.signal,
      timeout: { milliseconds: policy.timeout_ms, reason: new ActionError("actions.timeout", "Action wait timed out while execution continued", { text_key: "workbench.kernel.error.wait-timeout", recovery: "check_result" }) } });
    // The work's own signal ends when the work settles or is cancelled, never on the clock.
    const run = clock ? createExecutionLifetime({ ...(context.signal ? { signal: context.signal } : {}) }) : undefined;
    const callerSignal = context.signal;
    const executionSignal = callerSignal ? AbortSignal.any([callerSignal, providerSignal]) : providerSignal;
    const registration = registry.registrationToken(registeredDefinition);
    let executing = true;
    const assertCurrent = () => outsideDirectoryPass(() => {
      if (!executing) throw new ActionError("actions.expired", "Action execution has ended", { text_key: "common.error.conflict" });
      context.signal?.throwIfAborted();
      checkDecision?.check();
      if (registry.registrationToken(registeredDefinition) !== registration) throw new ActionError("actions.provider_changed", "Action registration changed during execution", { text_key: "workbench.kernel.error.action-reloaded" });
      const available = availability(context);
      if (!available.available) throw actionErrorFromAvailability(available);
      requireSynchronous(effects.assertCurrent?.(context, reference), "Execution environment check must be synchronous");
      requireSynchronous(checkInputAuthority?.assertCurrent(), "Input authority check must be synchronous");
    });
    // Copy the context so a concurrent/nested invocation cannot replace this call's check.
    try {
      const execution: ActionExecutionContext = { ...actionExecutionContext(context, reference,
        definition.action.permissions, assertCurrent, checkDecision?.beforeEffect ? async (caller, target) => {
          await checkDecision.beforeEffect!(); await effects.beforeEffect?.(caller, target);
        } : (caller, target) => effects.beforeEffect?.(caller, target), registry, ref => resolve(context, ref), effects.assertCurrent, provider.plugin_id), ...(run ? { signal: run.signal } : {}), execution_signal: executionSignal };
      if (checkInputAuthority?.open) {
        Object.assign(execution, { account: checkInputAuthority.open(execution) });
      }
      checkDecision?.attach(execution);
      const checked = prepareSubjectStateResult(execution, definition, provider, input, registry, () => executing, value => checkedActionResult(context, validateOutput, value), () => outsideDirectoryPass(() => {
        assertCurrent();
        assertCurrentAuthority(context, reference, definition.action.permissions);
      }));
      // The call is settled by whoever dispatched it (ActionService.invoke / invokeSync), where refusals before this point are seen too.
      const result = runActionHandler(context, execution, () => executing, () => handler.handle(execution, checkDecision ? checkDecision.input : input));
      if (handler.execution === "sync") {
        try { return checked(requireSynchronous(result, "Synchronous action returned a promise")); }
        finally { executing = false; checkInputAuthority?.dispose?.(); run?.dispose(); clock?.dispose(); }
      }
      const pending = Promise.resolve(result);
      const deliver = async (value: unknown) => {
        if (definition.operation === "query" || definition.action.account) {
          assertCurrent();
          if (definition.action.scheduling === "concurrent" && !context.assert_authority_current) {
            await context.validate_authority?.(reference);
            await context.validate_permissions?.(definition.action.permissions);
          }
        }
        return checked(value);
      };
      // The call stays current until its work settles, whether or not the caller is still waiting for it.
      const settled = pending.then(deliver).finally(() => { executing = false; checkInputAuthority?.dispose?.(); run?.dispose(); });
      if (clock) void settled.catch(() => {});
      const answer = clock ? clock.wait(settled).finally(() => clock.dispose()) : settled;
      return checkInputAuthority?.rethrow ? answer.catch(checkInputAuthority.rethrow) : answer;
    } catch (error) { executing = false; checkInputAuthority?.dispose?.(); run?.dispose(); clock?.dispose(); throw error; }
  };
}

/**
 * An answer that does not fit its `output_schema` is handed over as it is — whether command or query, the work is already done and may
 * have paid for a model call (decision 70, D-34). Where it did not fit goes to the diagnostic call log (`output_mismatch`).
 */
function checkedActionResult(call: object, validateOutput: ActionValidator | undefined, value: unknown): unknown {
  if (!validateOutput || validateOutput(value)) return value;
  noteOutputMismatch(call, schemaMismatch(validateOutput));
  return value;
}
