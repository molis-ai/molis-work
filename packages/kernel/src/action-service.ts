import {
  asksNobody, wasSetOffByItself,
  type ActionAvailability, type ActionCallContext, type ActionClient, type ActionProviderRegistration, type ActionReference,
  type ActionRegistryPort, type ActionView, type ActionMetadata, type ExactActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { callerSees, captureActionRegistration } from "./action-execution-context.js";
import { outsideDirectoryPass } from "./action-resolution.js";
import { assertCurrentAuthority } from "./action-settlement.js";
import { CapabilityRegistry, type ActionSelection, type ObserveActionRegistration } from "./capability-registry.js";
import { createActionServiceState, type ActionServiceEffects, type ActionServiceState, type RegisteredJudgmentUses } from "./action-service-access.js";
import {
  discoverActionForProviderCheckAsync, discoverDirectory, discoverDirectoryAsync,
  discoverOneAction, invokeAction, invokeActionSync, lookupOneActionAsync, prepareActionReview,
} from "./action-service-execution.js";
import { registerActionProvider } from "./action-service-registry.js";

/**
 * Whether a `workflow`-audience call is a direct person-initiated plugin delegation (`actions:delegate`, `delegated_audience === "user"`,
 * proven person entry, no judgment call): the Host's `pluginPermits` port (`apps/local-host/src/permission-host.ts`) runs first
 * and enforces `setOffByPluginPage` through `UnifiedPermissionService.check()` under `plugin:<P>` (`C-08`), so an untrusted plugin iframe
 * cannot silently invoke `destructive` / `external_send` actions on page load, while a direct trusted person action (`action_as_grant`) passes.
 * All non-human or bare `workflow` callers (`workflow`, `mcp_client`, `assistant`, `scheduled_task`, `plugin`, `system`, judgment calls,
 * bare `audience: "workflow"` without `delegated_by`, or non-user `delegated_audience`) remain blocked here (`C-08`, `S-irreversible-callers`).
 */
function humanInitiatedDelegatedCall(context: ActionCallContext): boolean {
  return context.principal?.kind === "human"
    && context.delegated_by !== undefined
    && context.delegated_audience === "user"
    && context.delegated_from_person === true
    && context.judgment_use === undefined;
}

/**
 * Why a workflow cannot run this action yet, or undefined when it can. Non-human and bare workflow-audience calls cannot invoke
 * `destructive` or `external_send` actions without explicit per-step approval (`C-08`, `S-irreversible-callers`).
 */
function workflowIrreversibleRefusal(context: ActionCallContext, { effect, deletes }: Pick<ActionMetadata, "effect" | "deletes">): ActionAvailability | undefined {
  // One that can be got back is an ordinary change of an AI in the person's conversation, also where a plugin does it for that AI (decision 143).
  const got_back = deletes && context.delegated_by !== undefined && context.delegated_audience === "agent" && context.judgment_use === undefined
    && context.delegated_asks_person === true && !wasSetOffByItself(context.pieces_of_work) && !asksNobody(context.pieces_of_work);
  if (effect === "destructive" || deletes && !got_back) return { available: false, code: "actions.unavailable", reason: "Workflow cannot automate deletion", text_key: "workbench.kernel.error.workflow-delete" };
  if (effect === "external_send") return { available: false, code: "actions.person_required", reason: "A workflow does not send by itself", text_key: "workbench.kernel.error.workflow-send" };
  return undefined;
}

function registrationReviewControl(state: ActionServiceState, context: ActionCallContext, saved: ReturnType<typeof captureActionRegistration>) {
  // Guards an effect, so it reads what is current (C-09), never a directory pass's answer.
  const assertCurrent = () => outsideDirectoryPass(() => {
    saved.assertCurrent(); state.effects.assertCurrent?.(context, saved.reference);
    assertCurrentAuthority(context, saved.reference, saved.permissions);
  });
  assertCurrent();
  return { assertCurrent, beforeEffect: async () => {
    assertCurrent(); await context.validate_authority?.(saved.reference); await context.validate_permissions?.(saved.permissions);
    await state.effects.beforeEffect?.(context, saved.reference); assertCurrent();
  } };
}

/** One execution registry, shared by UI, workflows, SDK and protocol adapters. */
export class ActionService implements ActionClient, ActionRegistryPort {
  readonly registry: CapabilityRegistry<ActionCallContext>;
  private readonly state: ActionServiceState;

  constructor(registry = new CapabilityRegistry<ActionCallContext>(), effects: ActionServiceEffects = {}) {
    this.registry = registry;
    this.state = createActionServiceState(registry, effects);
  }

  /**
   * The use ids the platform's own providers will declare, held as theirs from now, as `CapabilityRegistry.reserve` holds their actions: a
   * plugin declaring one is refused (user decision 94). Plugins may declare the same id as each other, each its own.
   */
  reserveJudgmentUses(useIds: Iterable<string>): void {
    for (const useId of useIds) this.state.systemJudgmentUses.add(useId);
  }

  /** The judgment uses declared in a project and the Home, with whose they are; the Home's own alone without a project. */
  judgmentUses(projectId: string | null): RegisteredJudgmentUses[] {
    return [...this.state.judgmentUses].filter(({ provider }) => !provider.project_id || provider.project_id === projectId);
  }

  /** Monotonic stamp covering capability registrations. */
  directoryGeneration(): number {
    return this.registry.generation();
  }

  registerProvider(registration: ActionProviderRegistration): () => void {
    return registerActionProvider(this.state, registration, (context, action) =>
      context.audience === "workflow" && !humanInitiatedDelegatedCall(context)
        ? workflowIrreversibleRefusal(context, action) : undefined);
  }

  discover(context: ActionCallContext): ActionView[] {
    return discoverDirectory(this.state, context, false);
  }

  /** Non-blocking counterpart to `discover`: runs inside an isolated `AsyncLocalStorage` listing pass and evaluates plugin availability stubs in parallel without `Atomics.wait`. */
  discoverAsync(context: ActionCallContext, observe?: ObserveActionRegistration, select?: ActionSelection): Promise<ActionView[]> {
    return discoverDirectoryAsync(this.state, context, false, observe, select);
  }

  /** Resolve one visible dependency without projecting unrelated registrations. */
  discoverOne(context: ActionCallContext, reference: ActionReference): ActionView | undefined {
    return discoverOneAction(this.state, context, reference);
  }

  /** Non-blocking counterpart to `discoverOne`. */
  discoverOneAsync(context: ActionCallContext, reference: ActionReference): Promise<ActionView | undefined> {
    return this.lookupOneAsync(context, reference, "offered");
  }

  /** A call must pin the same provider the dispatcher would select, including a registration kept solely to refuse it. */
  lookupOneAsync(context: ActionCallContext, reference: ActionReference, purpose: "offered" | "call"): Promise<ActionView | undefined> {
    return lookupOneActionAsync(this.state, context, reference, purpose);
  }

  /** Composition-only metadata inspection. Never grants execution or exposes handlers. */
  inspect(context: ActionCallContext): ActionView[] {
    return discoverDirectory(this.state, context, true);
  }

  /** Non-blocking counterpart to `inspect`. */
  inspectAsync(context: ActionCallContext): Promise<ActionView[]> {
    return discoverDirectoryAsync(this.state, context, true);
  }

  /** Host-only: pin one reviewed proposal without discovering the rest of the directory or invoking its handler. */
  prepareReview(context: ActionCallContext, offered: ActionView, input: unknown) {
    return prepareActionReview(this.state, context, offered, input, (c, saved) => registrationReviewControl(this.state, c, saved));
  }

  /** Pin a related registration without constructing business input for it, e.g. the undo of a reversible action. */
  holdReviewRegistration(context: ActionCallContext, reference: ExactActionReference) {
    const saved = captureActionRegistration(this.registry, ref => this.registry.descriptor(ref, context.project_id, callerSees(context)), reference, context);
    return registrationReviewControl(this.state, context, saved);
  }

  /** Every way in is settled once, whether the handler ran or the call was turned away: host policy, lookup, authority, contract, rate limit. */
  invoke(context: ActionCallContext, reference: ActionReference, input: unknown): Promise<unknown> {
    return invokeAction(this.state, context, reference, input);
  }

  /** As `invoke`, without waiting: what `admitSync` refuses is settled like any other refusal. */
  invokeSync(context: ActionCallContext, reference: ActionReference, input: unknown): unknown {
    return invokeActionSync(this.state, context, reference, input);
  }

  /**
   * A reference as a provider check sees it, as `actionDirectoryLookup` gives it (a dependency, a judgment): its own provider's row,
   * or, when that provider is gone, a row that now has its identity (the first by provider id), so the check says the provider changed
   * instead of "not found". The row is for comparing only, never run in the reference's place.
   */
  discoverForProviderCheckAsync(context: ActionCallContext, reference: ActionReference): Promise<ActionView | undefined> {
    return discoverActionForProviderCheckAsync((c, r) => this.discoverOneAsync(c, r), this.state, context, reference);
  }
}
