import type { ActionCallContext, ActionDefinition, ActionProvider, ActionReference, JudgmentUse } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { callerSees, type ActionExecutionEffects } from "./action-execution-context.js";
import { referenceError, rememberInDirectoryPass, resolveAction, type ActionResolution } from "./action-resolution.js";
import type { CallContext, CallReports } from "./action-settlement.js";
import type { CapabilityRegistry } from "./capability-registry.js";

/** Why a plugin is refused a use id: a platform use's id is the platform's alone. */
export const SYSTEM_JUDGMENT_USE_REASON = "The platform reserves this judgment use";

/** The judgment uses one registered provider declares: words and options only, nothing here is called. */
export interface RegisteredJudgmentUses {
  readonly provider: ActionProvider;
  readonly uses: readonly JudgmentUse[];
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
  readonly judgmentUses: Set<RegisteredJudgmentUses>;
  /** Use ids the platform holds (`reserveJudgmentUses`), kept while its provider is not registered: no plugin takes one. */
  readonly systemJudgmentUses: Set<string>;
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
    judgmentUses: new Set<RegisteredJudgmentUses>(),
    systemJudgmentUses: new Set<string>(),
    checkingDependencies: new WeakMap<ActionCallContext, Set<string>>(),
  };
}

export const projectRequired = () => ({ available: false, code: "actions.project_required", reason: "Project scope required", text_key: "workbench.project-navigation.choose-molis-work-project-first" } as const);
export function pluginPermits(effects: ActionServiceEffects, context: ActionCallContext, definition: ActionDefinition, provider: ActionProvider): boolean {
  try { return effects.pluginPermits?.(context, definition, provider) === true; } catch { return false; }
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
