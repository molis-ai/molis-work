import { AsyncLocalStorage } from "node:async_hooks";
import { actionSubjectKey, defineErrorCodes, requireSynchronous, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionProvider, type ActionReference, type ActionSubject, type ActionUserAction } from "@molis-ai/molis-work-contracts/platform/actions";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { currentCallId, currentInvocationId, insideHandler, newCallId, withCallId, withCallIdSync, withInvocation, withInvocationSync } from "./call-scope.js";
import { outsideDirectoryPass, resolveAction, type ActionResolutionSource } from "./action-resolution.js";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/** One call as the host sees it: the caller's context, plus the number of the operation it belongs to. */
export type CallContext = ActionCallContext & { readonly call_id: string };
/** What was called: the action's own names, or only the caller's reference when no action of the caller's project matches it. */
export interface CallDescription extends ActionReference {
  readonly operation: string;
  /** Actual plugin installation scope resolved by the action directory. */
  readonly plugin?: { readonly uuid: string; readonly partition: string | null };
  readonly title: string;
  readonly provider_title: string;
  /** The action's and its provider's display words as keys (decision 97): a record of the call reads them in its reader's language. */
  readonly words?: CallWords;
  /** The definition says its input is an unsent draft, whose words the exit does not keep. */
  readonly draft?: true;
  /** The Host's registration classifies this call as one (today only a trial), not as real work. */
  readonly source_class?: "trial";
  /** The definition it ran against, by which the exit reads what the call was about; absent when it ran against none. */
  readonly definition?: Pick<ActionDefinition, "operation" | "action">;
}
/** Whose words name a call, as keys: the action's `title_text` and its provider's, read by whoever shows the record. */
export interface CallWords {
  readonly title_text?: TextRef;
  readonly provider: Pick<ActionProvider, "kind" | "plugin_id" | "title_text" | "title_args">;
}
/** How a call ended. `refused`: it was turned away before its handler ran, so nothing was done. */
export type CallOutcome = ({ readonly ok: true } | { readonly ok: false; readonly code?: string; readonly message: string; readonly refused?: true; readonly uncertain?: true }) & {
  /** The input's fields the action does not declare, dropped before its handler (batch 113 W1-b): names only, for a developer's diagnostic. */
  readonly undeclared_fields?: readonly string[];
  /** A command's result did not fit its `output_schema` and was handed over as it is (decision 70): paths and constraints only, for a developer's diagnostic. */
  readonly output_mismatch?: readonly string[];
};
/** What the caller passed, as the exits are told it: once the action is known, its declared fields only, and the names of those dropped. */
export interface CallInput { value: unknown; undeclared_fields?: readonly string[] }
/** Told once per call, never the input or the result. A failing hook never changes the call. */
export type CallSettled = (context: CallContext, action: CallDescription, outcome: CallOutcome) => void;
/**
 * What the collection exit is told of one call (specs/observation-collection/contract-design.md §4, §7). Unlike `CallSettled`, which is
 * the diagnostic log's and never sees them, it is given the input and the result: it decides by `outcome` and `handler_started` what it may
 * keep (a refusal, and any failure once the handler began, keep no content: S-12, S-18). Absent `input`: turned away before any input reached it.
 */
export interface CallObservation {
  readonly invocation_id: string;
  readonly parent_invocation_id?: string;
  readonly started_at: number;
  readonly ended_at: number;
  readonly handler_started: boolean;
  readonly input?: unknown;
  readonly result?: unknown;
  readonly outcome: CallOutcome;
  readonly aborted: boolean;
  /** For a call that ended well: the objects its plugin said, where it wrote them, that it changed (`noteChangedObjects`), each once. */
  readonly noted_objects?: readonly ActionSubject[];
}
/** Told once per call, like `CallSettled`. A failing hook never changes the call. */
export type CallObserved = (context: CallContext, action: CallDescription, observation: CallObservation) => void;
/** Who is told how a call ended: the diagnostic log, and the collection exit. */
export interface CallReports {
  /** When a call is over, once, refusals included: which action, for whom, and how it ended. Never the input or result. */
  readonly settled?: CallSettled;
  /** The collection exit: the same once-per-call report, with the input, the result and the call's timing (observation-collection). */
  readonly observed?: CallObserved;
}

/** No asynchronous policy may run after this check and before the owner's synchronous effect. */
export function assertCurrentAuthority(context: ActionCallContext, reference?: ActionReference, requiredPermissions?: readonly string[]): void {
  requireSynchronous(context.assert_authority_current?.(reference, requiredPermissions), "Final authority check must be synchronous");
}

/** Preserve the dispatcher's own registration/lifetime when this context reaches a nested call. */
export function effectGuard(context: ActionCallContext, reference: ActionReference, permissions: readonly string[], assertCurrent: () => void,
  beforeEffect?: (context: ActionCallContext, reference: ActionReference) => void | Promise<void>): Pick<ActionExecutionContext, "beforeEffect" | "assert_authority_current"> {
  // The check before an effect reads what is current (C-09): it runs outside any directory pass, so the last `assertCurrent` sees a provider
  // stopped or a grant revoked by a caller's check between them.
  const assertAuthority = (target?: ActionReference, requiredPermissions?: readonly string[]) => outsideDirectoryPass(() => {
    assertCurrent();
    assertCurrentAuthority(context, reference, requiredPermissions ? [...new Set([...permissions, ...requiredPermissions])] : permissions);
    if (target && (target.capability_id !== reference.capability_id || target.provider_id !== reference.provider_id)) assertCurrentAuthority(context, target, requiredPermissions);
    assertCurrent();
  });
  return { assert_authority_current: assertAuthority, beforeEffect: async () => {
    outsideDirectoryPass(assertCurrent);
    await context.validate_authority?.(reference);
    await context.validate_permissions?.(permissions);
    await beforeEffect?.(context, reference);
    assertAuthority();
  } };
}

/** Calls whose handler has been entered; a failure of any other call is a refusal. Keyed by the call object, which is new for every call. */
const started = new WeakSet<object>();
/**
 * Called by the registered entry to enter the handler. From here the call has begun, so a failure is no longer a refusal; and what the handler
 * calls is its own, not covered by a refusal the caller was looking for (`expectingRefusal`).
 */
function startHandler<R>(call: object, enter: () => R): R { started.add(call); return insideHandler(enter); }

/** Commands whose result did not fit their `output_schema`, keyed like `started`: where it did not fit, for the diagnostic call log. */
const outputMismatches = new WeakMap<object, readonly string[]>();
/**
 * A command's result that does not fit its declared shape is still its result: its work is done and may have been paid for (decision 70),
 * so it is handed over as it is and only noted here, as paths and constraints, never values, for the developer who wrote it.
 */
export function noteOutputMismatch(call: object, where: readonly string[]): void { outputMismatches.set(call, where); }

/** The objects a running handler's plugin said it changed, keyed like `started`: the exit's record of the call names them. */
const noted = new WeakMap<object, Map<string, ActionSubject>>();

interface HandlerOrigin {
  /** The call it answers. */
  readonly call: object;
  readonly execution: ActionExecutionContext;
  readonly installation: string | undefined;
  /** The installation whose work it is. */
  readonly works_for: string | undefined;
  readonly active: () => boolean;
}
const handlers = new AsyncLocalStorage<HandlerOrigin>();

/** The execution context of the handler whose asynchronous work this is, finished or not; none outside every handler. */
export function runningHandlerContext(): ActionExecutionContext | undefined { return handlers.getStore()?.execution; }

/**
 * The call this asynchronous work is part of, with the installation whose work it is: the plugin whose handler runs or, in one of the platform's
 * own actions, the plugin that reached it, also when it asked as the person who called the plugin (a judgment, a read of another owner).
 */
export function runningHandlerWork(): ActionCallContext | undefined {
  const origin = handlers.getStore();
  return origin && { ...origin.execution, ...(origin.works_for ? { plugin_install_id: origin.works_for } : {}) };
}

/**
 * Objects the installation says it changed (`services.ui.invalidate`), for the record of the call its own handler is answering: a command over
 * several objects names them only here. Said outside a handler or after it ended, or by another plugin that this call reached (an event it heard), it belongs to
 * no call of that installation and is left out.
 */
export function noteChangedObjects(installation: string, subjects: readonly ActionSubject[]): void {
  const origin = handlers.getStore();
  if (origin?.installation !== installation || !origin.active()) return;
  let objects = noted.get(origin.call);
  if (!objects) noted.set(origin.call, objects = new Map());
  // A plugin writes these, so what is no object is left out rather than kept on record.
  for (const one of subjects) if (typeof one?.kind === "string" && typeof one.id === "string" && one.kind && one.id) objects.set(actionSubjectKey(one), { kind: one.kind, id: one.id });
}

/** `installation` is the plugin's that answers; none when the platform itself does. */
export function runActionHandler<R>(call: object, execution: ActionExecutionContext, installation: string | undefined, active: () => boolean, enter: () => R): R {
  // Asked in a plugin's name, it is that plugin's work, whoever called the plugin; a call in no one's name is its caller's own.
  const works_for = installation ?? (execution.delegated_by === undefined ? undefined : handlers.getStore()?.works_for) ?? execution.plugin_install_id;
  return startHandler(call, () => handlers.run({ call, execution, installation, works_for, active }, enter));
}

/** The caller's context as one call: a copy, so the caller's own object is untouched, carrying the number of its operation. */
export function bindCall(context: ActionCallContext): CallContext {
  // Every call carries the principal the Host signed (113 W1-e, C-05). One without it is the Host's own programming error on a path the types
  // did not reach (JavaScript, a cast), not a caller to guess a principal for.
  if (typeof (context as Partial<ActionCallContext>).principal?.kind !== "string") throw new TypeError("An action call must carry the principal the Host signed (ActionCallContext.principal)");
  return { ...context, call_id: context.call_id || currentCallId() || newCallId() };
}

const describeUnknown = (reference: ActionReference): CallDescription => ({ ...reference, operation: "unknown", title: reference.capability_id, provider_title: "" });

/**
 * Names a call after the definition it ran against, or, when it ran against none, after the caller's own reference.
 * Another project's definition is never used: a caller must not learn from its own record that the id exists there.
 */
export function describeCall(source: ActionResolutionSource,
  call: ActionCallContext, reference: ActionReference, resolved?: HostCapabilityDescriptor): CallDescription {
  // A reference that names no single provider is described as the caller wrote it: naming one of them would pick for it.
  const resolution = resolved ? undefined : resolveAction(source, call, reference);
  const found = resolved ?? (resolution?.kind === "found" ? resolution.descriptor : undefined);
  const provider = found?.action_provider;
  if (!found?.action || !provider || (provider.project_id && provider.project_id !== call.project_id)) return describeUnknown(reference);
  return { ...reference, provider_id: provider.provider_id, operation: found.operation,
    ...(provider.kind === "plugin" && provider.plugin_id ? { plugin: { uuid: provider.plugin_id, partition: provider.project_id ?? null } } : {}), title: found.action.title, provider_title: provider.title,
    words: { ...(found.action.title_text ? { title_text: found.action.title_text } : {}), provider: { kind: provider.kind, ...(provider.plugin_id ? { plugin_id: provider.plugin_id } : {}),
      ...(provider.title_text ? { title_text: provider.title_text } : {}), ...(provider.title_args ? { title_args: provider.title_args } : {}) } },
    ...(found.action.draft ? { draft: true as const } : {}), ...(found.observation_source ? { source_class: found.observation_source } : {}),
    definition: { operation: found.operation, action: found.action } };
}

/** How a call failed; `uncertain`: whether it was done is not known, as the failure says itself. Secrets are redacted before cutting to 200 UTF-16 units so a token crossing the boundary never leaks (C-02). */
function failure(error: unknown, call: object): CallOutcome {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  const said = redactSecrets(error instanceof Error ? error.message : String(error));
  return { ok: false, ...(code === undefined ? {} : { code: String(code) }), message: cutHead(said, 200),
    ...(started.has(call) ? {} : { refused: true as const }),
    ...((error as { recovery?: unknown } | null | undefined)?.recovery === "check_result" ? { uncertain: true as const } : {}) };
}

/** One call being settled: the reports it owes, and what the exit is told besides the outcome. */
interface Settling {
  readonly reports: CallReports | undefined;
  readonly call: CallContext;
  readonly describe: (call: CallContext) => CallDescription;
  readonly invocation_id: string;
  readonly parent_invocation_id: string | undefined;
  readonly started_at: number;
  readonly input?: CallInput;
}

function report(settling: Settling, told: CallOutcome, result?: unknown): void {
  const { reports, call } = settling;
  const dropped = settling.input?.undeclared_fields, mismatch = told.ok ? outputMismatches.get(call) : undefined;
  const outcome: CallOutcome = { ...told, ...(dropped?.length ? { undeclared_fields: dropped } : {}), ...(mismatch?.length ? { output_mismatch: mismatch } : {}) };
  if (!reports?.settled && !reports?.observed) return;
  let action: CallDescription;
  try { action = settling.describe(call); } catch { return; /* A failed record never changes the call. */ }
  try { reports.settled?.(call, action, outcome); } catch { /* A failed record never changes the call. */ }
  if (!reports.observed) return;
  const objects = told.ok ? noted.get(call) : undefined;
  try {
    reports.observed(call, action, { invocation_id: settling.invocation_id, started_at: settling.started_at, ended_at: Date.now(),
      handler_started: started.has(call), outcome, aborted: call.signal?.aborted === true,
      ...(settling.parent_invocation_id ? { parent_invocation_id: settling.parent_invocation_id } : {}),
      ...(settling.input ? { input: settling.input.value } : {}), ...(outcome.ok ? { result } : {}), ...(objects ? { noted_objects: [...objects.values()] } : {}) });
  } catch { /* The exit counts its own failures as lost records (contract-design §8); the call is not changed. */ }
}

/** Begin settling a call: read the running invocation before this call opens its own, which is its parent. */
function begin(reports: CallReports | undefined, call: CallContext, describe: (call: CallContext) => CallDescription,
  input: CallInput | undefined): (invocation_id: string) => Settling {
  const parent_invocation_id = currentInvocationId(), started_at = Date.now();
  return invocation_id => ({ reports, call, describe, invocation_id, parent_invocation_id, started_at, ...(input ? { input } : {}) });
}

/**
 * Run a call inside its operation's scope and tell the reports exactly once how it ended: a handler's result or failure,
 * and every refusal before one (missing, not allowed, invalid input, rate limit, host policy). The report is made inside
 * the scope, so what it records can be told to the operation that is waiting for the answer. `input` is what the caller passed,
 * for the collection exit alone.
 */
export async function settleCall<T>(reports: CallReports | undefined, call: CallContext, describe: (call: CallContext) => CallDescription,
  run: (call: CallContext) => Promise<T> | T, input?: CallInput): Promise<T> {
  const settling = begin(reports, call, describe, input);
  return withCallId(call.call_id, () => withInvocation(async id => {
    const current = settling(id);
    let value: T;
    try { value = await run(call); }
    catch (error) { report(current, failure(error, call)); throw error; }
    report(current, { ok: true }, value);
    return value;
  }));
}

/** The same for a call that must finish without yielding (a Plugin SDK transaction). */
export function settleCallSync<T>(reports: CallReports | undefined, call: CallContext, describe: (call: CallContext) => CallDescription, run: (call: CallContext) => T,
  input?: CallInput): T {
  const settling = begin(reports, call, describe, input);
  return withCallIdSync(call.call_id, () => withInvocationSync(id => {
    const current = settling(id);
    let value: T;
    try { value = run(call); }
    catch (error) { report(current, failure(error, call)); throw error; }
    report(current, { ok: true }, value);
    return value;
  }));
}

/** A call turned away on the spot, before any dispatch, is settled like any other; it is named by the caller's reference alone. */
export function refuseCall(reports: CallReports | undefined, context: ActionCallContext, reference: ActionReference, error: unknown): Promise<never> {
  return settleCall(reports, bindCall(context), () => describeUnknown(reference), () => Promise.reject(error));
}

const authorshipErrors = defineErrorCodes("kernel", { runtime_identity_missing: "invalid", user_action_untrusted: "forbidden" });

/** What every dispatch asks of the caller's own claims before anything runs: the Session authorship below, and the person's operation (PG-029). */
export function assertCallerProvenance(action: ActionDefinition["action"], context: ActionCallContext): void {
  assertSessionAuthorship(action, context);
  assertUserActionFromEntry(context);
}

/**
 * Only a protected entry gives `user_action`. A call dispatched inside a running handler (its own code, a plugin's, anything that handler
 * started) carries the one that handler was given, or none: one it wrote or changed is not the person's, and the call is refused before
 * its handler runs. This holds after the handler returned too, for work it left behind.
 */
function assertUserActionFromEntry(context: ActionCallContext): void {
  const handler = runningHandlerContext();
  if (!handler || !context.user_action || sameUserAction(context.user_action, handler.user_action)) return;
  throw authorshipErrors.user_action_untrusted("Only the host can establish user action provenance", { key: "common.error.forbidden" });
}

function sameUserAction(left: ActionUserAction, right: ActionUserAction | undefined): boolean {
  const fields = ["source", "conversation_ref", "message_ref", "whole_confirmation_prompted", "prompted_subject_id"];
  return !!right && Reflect.ownKeys(left).every(key => fields.some(field => field === key)) && left.source === right.source && left.conversation_ref === right.conversation_ref && left.message_ref === right.message_ref
    && left.whole_confirmation_prompted === right.whole_confirmation_prompted && left.prompted_subject_id === right.prompted_subject_id;
}

/**
 * The one place `authorship: "session"` is enforced. The trusted MCP adapter marks the call context of an external Runtime that
 * has no stable Session; every dispatch passes through here with its own context, so a call a wrapper action makes on that
 * client's behalf (an offer the Home runs, a workflow step) is refused like the client's own.
 */
function assertSessionAuthorship(action: ActionDefinition["action"], context: Pick<ActionCallContext, "runtime_session_missing">): void {
  if (action.authorship !== "session" || !context.runtime_session_missing) return;
  throw authorshipErrors.runtime_identity_missing(
    "MCP caller lacks a stable runtime session", { key: "workbench.kernel.error.session-required" });
}
