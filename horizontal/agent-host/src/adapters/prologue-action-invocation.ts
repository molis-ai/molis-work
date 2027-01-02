import { actionReferenceOf, isRecord, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { type ActionView, type ExactActionReference, ACTION_ERROR_TEXT_KEYS, ActionError, actionErrorFromAvailability, platformErrorKind, exactBoundActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions, knowledgeRefFromDigestHex, knowledgeSubjectHashInput } from "@molis-ai/molis-work-contracts/services/knowledge";
import { WEB_SEARCH_QUOTA_EXHAUSTED } from "@molis-ai/molis-work-contracts/services/web-search";
import { skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { ownRefusalWords } from "@molis-ai/molis-work-host-base";
import { agentErrors } from "../errors.js";
import { within } from "../within.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { ACTION_EFFECTS, CAPABILITY_FIELDS, SUGGEST_FIELDS, feedbackFor, GATEWAY_FEEDBACK, type GatewayFeedback } from "../gateway-prompts.js";
import type { RoundParameterBranches, SkillReadPages } from "./prologue-action-tools.js";
import { actionSchemaForModel, isIrreversible } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient, AgentActionReviewControl, AgentFrozenRole } from "@molis-ai/molis-work-contracts/services/agent-host";
import { promptReadDelivery } from "../material-instructions.js";
import type { MaterialDispatch, SelectPrompt } from "../model-dispatch.js";
import { SKILLS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/skills";
import { skillReadFacts } from "../start-materials.js";
import { keptStart, pageEnd } from "./whole-keys.js";
import { isDeepStrictEqual } from "node:util";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { createHash, randomUUID } from "node:crypto";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ReadFrom, RoundOpenings } from "./prologue-openings.js";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { ROUND_TEXT_READER, readTextRange, type TextRange } from "@molis-ai/molis-work-contracts/text-range";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk/execution";
import { createPrologueError, isPrologueError, type LateOutcome, type ToolRunner } from "@prologue/sdk";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";

type Gateway = NonNullable<AgentFrozenRole["action_gateway"]> & {
  /** The round's role may suggest (its `suggest-action`): with no caller keeping the suggestions, the run itself does (`AgentRunView.offers`). */
  suggests?: boolean };

/** Whether this round may suggest: into the caller's own record, or into the run's where its role may change things. */
export const maySuggest = (gateway: Pick<Gateway, "client" | "suggests" | "operate">): boolean => !!gateway.client.offer || !!gateway.suggests && gateway.operate;

/**
 * The person is asked about each call of it, on the Host's own card: a send out, a deletion, a program. A plugin's button is no proof of
 * their click (C-08), so a suggestion the run keeps never names one: clicking it would only be refused.
 */
export const asksEachTime = (view: ActionView): boolean => isIrreversible(view.action.effect) || view.action.effect === "exec";

/** One exact identity as the round saw it offered: capability and provider together. */
export const identityKey = (args: ExactActionReference) => JSON.stringify([args.provider_id, args.capability_id]);

export const offeredKey = (view: ActionView) => identityKey(actionReferenceOf(view));

/** This tool has exactly one target, fixed by the plugin that started the read-only round. */
export const ROUND_REPORT_TOOL = "report-round";

/** Carry the declared effect alongside its projection. A title or a tool result cannot select a label. */
export function actionEffect(view: ActionView): OwnedPrompt {
  return actionReads(view) ? ACTION_EFFECTS.read : isIrreversible(view.action.effect) ? ACTION_EFFECTS.irreversible : ACTION_EFFECTS.change;
}

/** Model labels never come from the localized provider, action, parameter or review titles. */
export function actionDescription(view: ActionView): string {
  const effect = actionEffect(view).body;
  const id = `${view.provider.provider_id} / ${view.capability_id}`;
  return [`${effect} [${id}]`, view.action.description, view.action.agent_scenario?.title, view.action.agent_scenario?.instructions].filter(Boolean).join("\n");
}

export function mayRunDirect(view: ActionView, permitted: boolean | undefined): boolean {
  return Boolean(permitted && !view.action.agent_scenario?.review);
}

export function actionReads(view: ActionView): boolean {
  return view.operation === "query" && view.action.effect === "read";
}

export function accountPostQuery(view: ActionView): boolean {
  const post = view.action.account?.post;
  return actionReads(view) && !!post && post.graphql === undefined;
}

/**
 * The `input` every capability tool declares, whichever action it ends up calling.
 *
 * It names objects and arrays only. Providers turn a model's call into JSON by the declared type: with `string` listed, MiniMax-M4 sends
 * nested input as one piece of text, and with no type at all MiniMax-M3 sends "" for an action without fields (measured 2026-12-24). The
 * types stay inside `anyOf`, because the runtime checks only a property's own `type`: text, a number or null still reaches the gateway,
 * which runs it where the action's schema takes it and otherwise says what arrived and declares that action's schema.
 */
export function capabilityInputSchema(description: string) {
  return { description, anyOf: [{ type: "object" }, { type: "array" }] };
}

/**
 * What read-capability, change-capability and change-reversible take: the exact identity find-capabilities returned, and the input.
 * Open on purpose: the runtime drops keys a closed schema does not list, so a field written beside the identity would vanish and the
 * capability would run on what is left. Open, it reaches the gateway, which refuses it with the contract (suggest-action likewise).
 */
export const CAPABILITY_PARAMETERS = { type: "object", properties: {
  capability_id: { type: "string", description: CAPABILITY_FIELDS.id.body },
  provider_id: { type: "string", description: CAPABILITY_FIELDS.provider.body },
  input: capabilityInputSchema(CAPABILITY_FIELDS.input.body),
}, required: ["capability_id", "provider_id"], additionalProperties: true };

/** An action's own input as a tool's parameters, open for the same reason: a field the action does not take reaches the Host, which says so. */
export const openParameters = (schema: ActionView["action"]["input_schema"]) => schema.type !== "object" ? { type: "object", properties: { input: schema }, required: ["input"] } : { ...schema, additionalProperties: true };

const CARD_ITEM = { type: "object", properties: {
  title: { type: "string", description: SUGGEST_FIELDS.title.body }, summary: { type: "string", description: SUGGEST_FIELDS.summary.body },
  capability_id: { type: "string" }, provider_id: { type: "string" }, input: { type: "object", description: SUGGEST_FIELDS.input.body, additionalProperties: true },
  subject_kind: { type: "string" }, subject_id: { type: "string" }, plugin_id: { type: "string" }, block_id: { type: "string" },
}, additionalProperties: true } as const;

/** What suggest-action takes: the button's words beside the same identity and input; where the caller keeps cards, several things at once in their place. */
export const suggestParameters = (acceptsMissing: boolean, takesCards = false) => ({ type: "object", properties: {
  title: { type: "string", description: SUGGEST_FIELDS.title.body },
  summary: { type: "string", description: SUGGEST_FIELDS.summary.body },
  capability_id: { type: "string", description: CAPABILITY_FIELDS.id.body },
  provider_id: { type: "string", description: CAPABILITY_FIELDS.provider.body },
  input: capabilityInputSchema(SUGGEST_FIELDS.input.body),
  editable: { type: "array", items: { type: "string" }, description: SUGGEST_FIELDS.editable.body },
  ...(acceptsMissing ? { missing: { type: "array", items: { type: "object", properties: { field: { type: "string" }, question: { type: "string" } }, required: ["field", "question"] }, description: SUGGEST_FIELDS.missing.body } } : {}),
  ...(takesCards ? { items: { type: "array", minItems: 2, items: CARD_ITEM, description: SUGGEST_FIELDS.items.body } } : {}),
}, required: takesCards ? ["title", "summary"] : ["title", "summary", "capability_id", "provider_id", "input"], additionalProperties: true });

/**
 * How much of what a round got wrong is declared. The tools stay the same few (the Assistant's main round is already past
 * the runtime's deferral limit, BL-145), so those capabilities ride on their `input`: at most this many per tool, a
 * schema up to this size, and this much for all of them in one request. Past that the oldest are left out;
 * they are still callable, and find-capabilities and the refusal still show their schema.
 */
const PER_TOOL = 12;

const PER_BRANCH = 8 * 1024;

const PER_REQUEST = 24 * 1024;

const KEPT = 48;

type Tool = "read-capability" | "change-capability" | "change-reversible" | "suggest-action";

/**
 * The capabilities this round called with an input of the wrong shape, declared on the tools that call them.
 *
 * What find-capabilities answers stays in the conversation, schema included, and the tools stay as they were: they go out ahead of the
 * conversation, so a provider that caches by prefix reads all of it again whenever one of them changes. Most models fill the input from that
 * answer. For one that does not, the text was not enough: from the next request on the capability it got wrong is one branch of the
 * tool's `input` (its identity as the title, the directory's own input_schema as the body), beside the generic value the tool was
 * registered with. Nothing else changes: the runtime still checks calls against the registration, and gatewayProblem still checks the
 * input against the capability's contract before any review. The branches belong to this round: a new round, or the Host after a restart,
 * starts with none.
 */
export function declaredCapabilities(gateway: Gateway) {
  const given = new Map<string, { view: ActionView; direct: boolean }>(), met = new Map<string, ActionView>();
  let answer: ReadonlyMap<Tool, readonly Record<string, unknown>[]> = new Map(), stale = false;
  const fits = (tool: Tool, row: { view: ActionView; direct: boolean }) => {
    const reads = actionReads(row.view);
    if (tool === "read-capability") return reads;
    if (tool === "suggest-action") return maySuggest(gateway) && (!!gateway.client.offer || !asksEachTime(row.view));
    return gateway.operate && !reads && (tool === "change-capability" || row.direct);
  };
  // One bounded projection at a time. Match the entire declared branch when the SDK hands back
  // the request. No text parsing, and no plugin schema can add a label to this table.
  // The report is bound before discovery. It keeps its effect when a refusal rebuilds the other tools.
  const report = gateway.report && actionEffect(gateway.report.view);
  const effects = new Map<string, OwnedPrompt>();
  if (report) effects.set(ROUND_REPORT_TOOL, report);
  const allocate = (): ReadonlyMap<Tool, readonly Record<string, unknown>[]> => {
    effects.clear();
    if (report) effects.set(ROUND_REPORT_TOOL, report);
    const tools: Tool[] = ["read-capability", "change-capability", "change-reversible", "suggest-action"];
    const per = new Map(tools.map(tool => [tool, [] as Record<string, unknown>[]] as const));
    // Keep the newest suffix that fits all declaring tools. Project a given schema only once,
    // including when a large catalog would previously have rebuilt it on every eviction.
    let remaining = PER_REQUEST;
    for (const row of [...given.values()].reverse()) {
      const destinations = tools.filter(tool => per.get(tool)!.length < PER_TOOL && fits(tool, row));
      if (!destinations.length) continue;
      const { view } = row;
      const description = actionDescription(view);
      const branch = { ...actionSchemaForModel(view.action.input_schema), title: view.capability_id, description };
      const size = Buffer.byteLength(JSON.stringify(branch), "utf8");
      if (size > PER_BRANCH) continue;
      const cost = size * destinations.length;
      if (cost > remaining) break;
      remaining -= cost;
      for (const tool of destinations) per.get(tool)!.unshift(branch);
      effects.set(description, actionEffect(view));
    }
    return per;
  };
  const keep = (rows: Map<string, unknown>) => { while (rows.size > KEPT) rows.delete(rows.keys().next().value!); };
  const put = (view: ActionView): boolean => {
    const key = offeredKey(view), before = given.get(key), usable = view.availability.available, direct = mayRunDirect(view, gateway.client.direct?.(view));
    // The newest last: one attempted again is current context, and must not stay evicted by an older one.
    for (const rows of [met, given]) rows.delete(key);
    if (usable) { met.set(key, view); given.set(key, { view, direct }); }
    keep(met); keep(given);
    return !before || !usable || before.direct !== direct || !isDeepStrictEqual(before.view.action, view.action);
  };
  /** Called with an input of the wrong shape, and usable now (one that cannot run has no schema to call it with). */
  const declare = (view: ActionView): void => { put(view); stale = true; };
  /** One this round found, or called as it should: known for scheduling, and the most recent. The tools change only when one of theirs was redefined. */
  const meet = (view: ActionView): void => {
    const key = offeredKey(view);
    if (given.has(key)) { if (put(view)) stale = true; return; }
    met.delete(key);
    if (view.availability.available) met.set(key, view);
    keep(met);
  };
  /** No longer offered here: a shape already on the tools leaves with the next request. */
  const drop = (reference: ExactActionReference): void => {
    const key = identityKey(reference);
    met.delete(key);
    if (given.delete(key)) stale = true;
  };
  const branches = (): ReadonlyMap<Tool, readonly Record<string, unknown>[]> => {
    if (!stale) return answer;
    stale = false;
    const next = allocate(), listed = (rows: readonly Record<string, unknown>[]) => rows.map(row => JSON.stringify(row)).sort(compareCodeUnits);
    // The same capabilities in another order say nothing new: what was sent before goes out again as it was.
    if (![...next].every(([tool, rows]) => isDeepStrictEqual(listed(rows), listed(answer.get(tool) ?? [])))) answer = next;
    return answer;
  };
  const parameterBranches: RoundParameterBranches = tool => {
    const list = branches().get(tool as Tool);
    return list?.length ? { input: list } : undefined;
  };
  // Scheduling precedes validation. Unknown or evicted targets wait their turn. Dispatch still rechecks the live action.
  const concurrentRead = ({ provider_id, capability_id }: Readonly<Record<string, unknown>>): boolean => {
    if (typeof provider_id !== "string" || typeof capability_id !== "string") return false;
    const view = met.get(identityKey({ provider_id, capability_id }));
    return view !== undefined && actionReads(view) && view.action.scheduling === "concurrent";
  };
  return { meet, declare, drop, parameterBranches, effects, concurrentRead };
}

type HeldReview = ReturnType<PrologueActionReviews["forCall"]>;

export interface ActionToolExecution {
  callId?: string;
  signal: AbortSignal;
  /** Something the platform records itself for this round: it goes nowhere else. */
  dispatchWrite<T>(name: string, send: () => Promise<T>): Promise<T>;
  invoke(client: AgentActionClient, view: ActionView, input: unknown, review?: HeldReview): Promise<{ value: unknown; assertReadCurrent?: () => void }>;
}

// A keyed refusal's message is for developers and never reaches the model. What does is the sentence the person and an MCP client read for it,
// and feedback written for the model. A provider cannot turn a private diagnostic into instructions by choosing a particular message or code.
const TOOL_FEEDBACK = Symbol("tool feedback");

export function toolFeedback(error: ActionError): ActionError {
  return Object.assign(error, { [TOOL_FEEDBACK]: true });
}

// Whose words a key names is known only of the refusal as it was raised, so they are read before it is rebuilt.
const PERSON_WORDS = Symbol("the person's words");

/** One refusal, one sentence: what the person reads for it, or null when it says nothing beyond its kind. */
function personWords(error: Pick<ActionError, "code">): string | null {
  return PERSON_WORDS in error ? error[PERSON_WORDS] as string | null : ownRefusalWords(error);
}

function codeForModel(error: ActionError): ActionError {
  return Object.assign(new ActionError(error.code, error.code, {
    kind: error.kind, text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[error.kind ?? platformErrorKind(error.code) ?? "invalid"],
    text_args: error.text_args, recovery: error.recovery,
  }), { [PERSON_WORDS]: personWords(error) });
}

export function unavailableAction(view: Pick<ActionView, "provider">, blocked: Extract<ActionView["availability"], { available: false }>): ActionError {
  const error = actionErrorFromAvailability(blocked);
  return view.provider.kind === "system" || blocked.code === "actions.owner_mismatch" ? codeForModel(error) : error;
}

/** Recognised before a provider is called. Only the gateway can explain the local handle. */
export class UnknownSkillHandle extends ActionError {
  constructor() { super("actions.input_invalid", GATEWAY_FEEDBACK.skillHandle.body, { text_key: "common.error.invalid" }); }
}

/** Refusals of the platform's own capabilities whose code alone leaves the model retrying: what it reads after the code. Never for a plugin's error. */
const SYSTEM_REFUSAL_FEEDBACK: Readonly<Record<string, keyof typeof GATEWAY_FEEDBACK>> = { [WEB_SEARCH_QUOTA_EXHAUSTED]: "searchQuota", "mainline.quote_missing": "relationQuote", "mainline.not_answered": "relationUnanswered" };

/** The Host stopped a change before anything was done, since another conversation of the person's is changing the same thing: what the model reads, and the code. */
export function subjectInUse(refused: ActionError, found: { readonly thing?: string; readonly other?: string; readonly relation?: string; readonly behind?: boolean } | undefined): ActionError {
  const say = feedbackFor(), named = (name: string | undefined, otherwise: string) => name === undefined ? otherwise : JSON.stringify(name);
  return toolFeedback(Object.assign(refused, { message: !found ? say("subjectInUseUnplaced")
    : say(found.behind ? "subjectInUseBehind" : "subjectInUse", { thing: named(found.thing, "the same thing"), other: named(found.other, "of theirs"), relation: found.relation ?? "" }) }));
}

/** A system handler's diagnostic is for the local service, just like a blocked directory entry.
 * Keep the exact refusal code. An outside provider can supply its own reason without a UI key.
 * Never turn an unclassified failure after sending a change into permission to retry it. */
export function actionClientFailure(view: ActionView, error: unknown, dispatched = false, say: GatewayFeedback = feedbackFor()): unknown {
  // A refused read supplies no content. Keep specific platform reasons, review instructions,
  // explicit recovery and an external owner's public explanation on their own paths.
  if (dispatched && error instanceof ActionError && actionReads(view) && !error.recovery && !(TOOL_FEEDBACK in error)
    && (error.text_key || view.provider.kind === "system") && error.code !== "service.review_required") {
    const ownerDenied = error.kind === "forbidden" && !platformErrorKind(error.code);
    if (ownerDenied || error.code === "actions.forbidden") {
      const words = refusalSentence(error);
      const message = (ownerDenied ? `${error.kind}. ` : "") + (words ? `${words} ` : "") + say("readDenied");
      return Object.assign(codeForModel(error), { message, [TOOL_FEEDBACK]: "readDenied" });
    }
  }
  if (view.provider.kind !== "system" || error instanceof UnknownSkillHandle || isPrologueError(error)) return error;
  if (error instanceof ActionError) {
    const feedback = Object.hasOwn(SYSTEM_REFUSAL_FEEDBACK, error.code) ? SYSTEM_REFUSAL_FEEDBACK[error.code] : undefined;
    const coded = codeForModel(error);
    // Where the input broke which rule is paths and keywords alone, never a value (`refusedFields`): with the whole contract and not that, a model sends the same again.
    if (error.code === "actions.input_invalid" && error.details?.fields) Object.assign(coded, { details: { fields: error.details.fields } });
    return feedback ? toolFeedback(Object.assign(coded, { message: say(feedback) })) : coded;
  }
  const code = dispatched && !actionReads(view) ? "actions.outcome_unknown" : "actions.execution_failed";
  return new ActionError(code, code, { text_key: code === "actions.outcome_unknown" ? "common.error.outcome-unknown" : "common.error.internal" });
}

/** Whose message stays with the developers. Review failures are local diagnostics even when they have no display key. */
function codeOnly(error: Pick<ActionError, "code" | "text_key">): boolean {
  return error.code.startsWith("agent.review_") || error.code === "agent.pending_not_open" || (!!error.text_key && !(TOOL_FEEDBACK in error));
}

/** The longest sentence the model is given: a value in it (a title) can be of any length. */
const REFUSAL_SENTENCE_CHARS = 600;

function refusalSentence(error: Pick<ActionError, "code">): string | null {
  const words = personWords(error);
  return words && keptStart(words, REFUSAL_SENTENCE_CHARS);
}

/**
 * What the model reads of a refusal: its code, the sort its owner declared (an owner's own code need not say whether it was refused or may be
 * tried later), and the sentence the person reads for it. Never the developer's message of a refusal that has words of its own.
 */
export function modelActionFailure(error: Pick<ActionError, "code" | "message" | "text_key" | "kind">): string {
  if (!codeOnly(error)) return `${error.code}: ${error.message}`;
  const words = refusalSentence(error), refused = error.kind && !platformErrorKind(error.code) ? `${error.code}: ${error.kind}` : error.code;
  if (!words) return refused;
  return refused === error.code ? `${refused}: ${words}` : `${refused}. ${words}`;
}

/** Fixed actions bypass the gateway. The SDK shortens ordinary errors and discards their host code.
 * A keyed refusal and the host-authored denial above are said as the gateway says them; both are safe as a complete SDK message. */
export function rethrowFixedFailure(error: unknown): never {
  if (error instanceof ActionError && (codeOnly(error) || TOOL_FEEDBACK in error && error[TOOL_FEEDBACK] === "readDenied")) {
    throw createPrologueError("HOST_RESPONSE_INVALID", modelActionFailure(error));
  }
  throw error;
}

const mayHaveHappened = (error: unknown): boolean => error instanceof ActionError && error.recovery === "check_result";

const unsentActions = new WeakMap<ActionError, AgentActionReviewControl>();

/** The original Host client can prove that it never called the ActionService. */
export function actionCancelledBeforeDispatch(_message: string, review?: AgentActionReviewControl): ActionError {
  const error = new ActionError("actions.cancelled", "Action cancelled before dispatch", { text_key: "common.error.cancelled" });
  if (review) unsentActions.set(error, review);
  return error;
}

/** How a change a round stopped waiting for ended: done, or never sent, by the word of the very client that was to send it. Anything else is for the person to check. */
const lateOutcome = (result: Promise<unknown>, review: AgentActionReviewControl): Promise<LateOutcome> => result.then(() => "happened",
  error => error instanceof ActionError && unsentActions.get(error) === review ? "not-happened" : "unknown");

/** How long a round that was stopped waits for what the platform itself was recording for it. */
const OWN_ANSWER_MS = 3_000;

/** Stop waiting even during discovery or a provider that ignores abort. Only a dispatched write needs its original receipt. */
export async function runActionTool(call: Parameters<ToolRunner>[0], runSignal: AbortSignal | undefined,
  run: (execution: ActionToolExecution) => Promise<string>, feedback: GatewayFeedback, reviews?: PrologueActionReviews): Promise<string> {
  const controller = new AbortController();
  const stop = () => controller.abort(new ActionError("actions.cancelled", "Tool call cancelled", { text_key: "common.error.cancelled" }));
  const unsubscribe = call.abort?.subscribe(stop);
  if (call.abort?.requested()) stop();
  const signal = AbortSignal.any([controller.signal, ...call.signal ? [call.signal] : [], ...runSignal ? [runSignal] : []]);
  const lifetime = createExecutionLifetime({ signal });
  let write: { name: string; result?: Promise<unknown>; review?: HeldReview; own?: true } | undefined, running: Promise<string> | undefined;
  const dispatch = <T>(name: string, send: () => Promise<T>, kind: Pick<NonNullable<typeof write>, "review" | "own">) => {
    signal.throwIfAborted();
    write = { name, ...kind };
    const result = send();
    write.result = result;
    return result;
  };
  const dispatchWrite: ActionToolExecution["dispatchWrite"] = (name, send) => dispatch(name, send, { own: true });
  const invoke: ActionToolExecution["invoke"] = async (client, view, input, review) => {
    signal.throwIfAborted();
    const reference = actionReferenceOf(view);
    const ms = view.action.execution?.timeout_ms;
    // Fixed tools already register the owner's deadline with the SDK. A gateway selects its owner only at invocation.
    const deadline = ms !== undefined && ms < (call.registration?.timeoutMs ?? Infinity)
      ? createExecutionLifetime({ timeout: { milliseconds: ms, reason: new ActionError("actions.timeout", "Action deadline elapsed", { text_key: "common.error.timeout" }) } })
      : undefined;
    const expire = () => controller.abort(deadline!.signal.reason);
    deadline?.signal.addEventListener("abort", expire, { once: true });
    try {
      // A reviewed query may outlive the tool call as a paged read. Keep the original account check,
      // without reusing the one-shot approval or repeating the request.
      let assertReadCurrent = actionReads(view) ? review?.control.assertCurrent : undefined;
      const holdRead = reference.provider_id === SKILLS_PROVIDER_ID ? (check: () => void) => { assertReadCurrent = check; } : undefined;
      const send = () => client.invoke(reference, input, signal, undefined, review?.control, holdRead, call.callId ? { call_id: call.callId } : undefined);
      const result = actionReads(view) ? send() : dispatch(`${view.provider.provider_id} / ${view.capability_id}`, send, { review });
      // Both continuations stay attached to the original call, including when it aborts synchronously inside invoke.
      const value = await lifetime.wait(result);
      return { value, assertReadCurrent };
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof ActionError && error.code === "service.review_required" && !review && accountPostQuery(view)) {
        await reviews?.noteRefusedQuery(call.callId, reference, input, error);
        throw createPrologueError("HOST_RESPONSE_INVALID", feedback("accountReview", { reference: JSON.stringify(reference) }));
      }
      throw actionClientFailure(view, error, true, feedback);
    } finally {
      // Disarming the timer must not abort a stream or BlobHandle returned by the owner.
      deadline?.signal.removeEventListener("abort", expire);
      deadline?.dispose();
    }
  };
  try {
    signal.throwIfAborted();
    const admission = reviews?.beforeExecution(call.callId);
    if (admission) { await lifetime.wait(admission); signal.throwIfAborted(); }
    const value = await lifetime.wait(running = run({ signal, dispatchWrite, invoke, callId: call.callId }));
    signal.throwIfAborted();
    return value;
  } catch (error) {
    const code = errorCode(error);
    if (error instanceof ActionError && code === "actions.outcome_unknown") {
      throw createPrologueError("EFFECT_RECONCILE_REQUIRED", `${error.code}: ${feedback("unknown")}`);
    }
    // The platform's own records answer for themselves: what a round was stopped in the middle of is waited for, so it is known whether it was done.
    if (write?.own && signal.aborted) {
      const answer = await within(OWN_ANSWER_MS, () => running!.then(value => ({ value }), (refused: unknown) => ({ known: !mayHaveHappened(refused) }))).catch(() => ({ known: false }));
      if ("value" in answer) return answer.value;
      if (answer.known) throw createPrologueError("CANCELLED", feedback("cancelled"));
    }
    // Nobody knows whether it was done, whoever says so: the round stops for it to be looked at, and does not do it again.
    const cut = signal.aborted || code === "actions.timeout";
    if (write && (cut || mayHaveHappened(error))) {
      if (cut && write.result && write.review) call.lateOutcome?.(lateOutcome(write.result, write.review.control));
      throw createPrologueError("EFFECT_RECONCILE_REQUIRED", `actions.outcome_unknown: ${write.name}. ${feedback("unknown")}`);
    }
    if (error instanceof ActionError && code === "actions.timeout") throw createPrologueError("TOOL_TIMEOUT", error.text_key ? error.code : feedback("timeout"));
    if (signal.aborted) throw createPrologueError("CANCELLED", feedback("cancelled"));
    if (error instanceof ActionError && codeOnly(error)) throw codeForModel(error);
    throw error;
  } finally {
    lifetime.dispose();
    unsubscribe?.();
  }
}

/** The current view of a frozen action, or why it may not be used now: gone, not for agents, switched off, or changed since the round froze it. */
export async function currentAction(client: AgentActionClient, view: ActionView, feedback: GatewayFeedback): Promise<ActionView> {
  const current = await exactBoundActionView(client, actionReferenceOf(view));
  if (!current || !current.action.audiences.includes("agent")) throw toolFeedback(new ActionError("actions.missing", feedback("gone"), { text_key: "common.error.not-found" }));
  if (!current.availability.available) throw unavailableAction(current, current.availability);
  if (current.provider.plugin_install_id !== view.provider.plugin_install_id || !isDeepStrictEqual(current.action, view.action) || current.operation !== view.operation) throw toolFeedback(new ActionError("actions.definition_changed", feedback("changed"), { text_key: "common.error.conflict" }));
  return current;
}

export function knowledgeSubjectHashRef(subject: ActionSubject): string {
  return knowledgeRefFromDigestHex(createHash("sha256").update(knowledgeSubjectHashInput(subject)).digest("hex"));
}

/** Whether a call named a source or its answer holds it: by its own id, wherever that stands, or as the knowledge names it. */
function namesSource(input: unknown, value: unknown): (subject: ActionSubject) => boolean {
  let said: Set<string> | undefined;
  const collect = (one: unknown): void => {
    if (typeof one === "string") said!.add(one.trim());
    else if (one && typeof one === "object") for (const part of Object.values(one)) collect(part);
  };
  return subject => {
    if (!said) { said = new Set(); collect(input); collect(value); }
    return said.has(subject.id) || said.has(knowledgeSubjectHashRef(subject));
  };
}

/** The SDK clips oversized observations to their head and tail. Keep the entire read result in this
 * round only, without rerunning a read, repeating usage charges or persisting the source in telemetry. */
export function roundReadResults(signal: AbortSignal, maxBytes = DEFAULT_ASSISTANT_BUDGETS.observationBytes,
  savePage?: (id: string, page: SkillReadPages[string], check: () => void) => Promise<void>, feedback: GatewayFeedback = feedbackFor(),
  delivery?: { selectPrompt?: SelectPrompt; materialDispatch?: MaterialDispatch }, told?: Pick<RoundOpenings, "of" | "stand">) {
  const skill_read_pages: SkillReadPages = Object.create(null);
  const answers = new Map<string, ReadFrom>();
  const entries = new Map<string, { text: string; from?: ReadFrom; check(): Promise<void>; assertReadCurrent?: () => void; prompt?: ReturnType<typeof promptReadDelivery> }>();
  const checkPrompt = (prompt: ReturnType<typeof promptReadDelivery>) => {
    try { prompt?.assertCurrent(); }
    catch { throw toolFeedback(new ActionError("actions.forbidden", feedback("roleUnavailable"), { text_key: "common.error.forbidden" })); }
  };
  signal.addEventListener("abort", () => entries.clear(), { once: true });
  function address(text: string) {
    const id = `result-${randomUUID()}`;
    const pointer = JSON.stringify({ source: "untrusted-action-result", tool: ROUND_TEXT_READER, id, offset: 0, units: text.length, format: "json" });
    if (Buffer.byteLength(pointer) > maxBytes) throw new Error(feedback("pointerBudget"));
    return { id, pointer };
  }
  return {
    skill_read_pages,
    maxBytes,
    /** What the round was told of the source that call read, or whose answer the text with this id is. */
    answerFrom: (callId: string): ReadFrom => answers.get(callId) ?? [],
    from: (id: string): ReadFrom => entries.get(id)?.from ?? [],
    holdDirectoryEntry(text: string, check: () => Promise<void>) {
      signal.throwIfAborted();
      const { id, pointer } = address(text);
      entries.set(id, { text, check });
      return pointer;
    },
    async encode(value: unknown, client: AgentActionClient, view: ActionView, input: unknown,
      tool?: { callId?: string; signal: AbortSignal; assertReadCurrent?: () => void }): Promise<string> {
      const guard = tool?.assertReadCurrent;
      const assertReadCurrent = guard && (() => {
        try { guard(); }
        catch (error) { throw actionClientFailure(view, error); }
      });
      const current = () => { signal.throwIfAborted(); tool?.signal.throwIfAborted(); assertReadCurrent?.(); };
      current();
      const prompt = promptReadDelivery(value, delivery?.selectPrompt, delivery?.materialDispatch);
      checkPrompt(prompt);
      const text = JSON.stringify(value) ?? "null", from = told?.of(namesSource(input, value)) ?? [];
      if (from.length && tool?.callId) answers.set(tool.callId, from);
      if (Buffer.byteLength(text) <= maxBytes) {
        prompt?.include(0, text.length);
        return text;
      }
      const { id, pointer } = address(text);
      const reference = actionReferenceOf(view);
      const reads = reference.provider_id === SKILLS_PROVIDER_ID ? skillReadFacts(reference.capability_id, value) : [];
      if (reads.some(read => read !== null)) {
        if (!tool?.callId || !tool.assertReadCurrent) throw new Error(feedback("catalogAuthority"));
        const page = { call_id: tool.callId, reads };
        await savePage?.(id, page, current);
        current();
        skill_read_pages[id] = page;
      }
      // The original tool's signal ends with that tool. Later pages have their own signal and must retain the source check.
      entries.set(id, { text, from, prompt, assertReadCurrent, async check() {
        await currentAction(client, view, feedback);
        try { await client.check?.(reference, input); }
        catch (error) { throw actionClientFailure(view, error); }
      } });
      return pointer;
    },
    async read(id: string, offset: number, length?: number) {
      signal.throwIfAborted();
      const item = entries.get(id);
      if (!item || item.from && told && !told.stand(item.from)) return;
      await item.check();
      signal.throwIfAborted();
      item.assertReadCurrent?.();
      checkPrompt(item.prompt);
      const page = this.page(item.text, offset, length, { source: "untrusted-action-result" });
      item.prompt?.include(offset, offset + page.text.length);
      return page;
    },
    /**
     * One range of a text this round may read. A page the observation budget cannot carry whole is made smaller until it fits, and the rest
     * stays readable through `next`: past the budget the SDK cuts the middle out of an answer, which leaves `next` skipping what was cut.
     */
    page<Extra extends object>(text: string, offset: number, length: number | undefined, extra: Extra): TextRange & Extra {
      const asked = length ?? Math.max(1, text.length - offset);
      let size = asked;
      for (;;) {
        const page = { ...readTextRange(text, offset, size), ...extra };
        const bytes = Buffer.byteLength(JSON.stringify(page));
        if (bytes <= maxBytes) {
          // Where this, and not the model, says how long the page is, no key is split: half of one reads as none in the copy another device gets (C-02).
          const end = offset + page.text.length, whole = size < asked ? pageEnd(text, offset, end) : end;
          return whole === end ? page : { ...readTextRange(text, offset, whole - offset), ...extra };
        }
        if (size <= 1) throw new Error(feedback("rangeBudget"));
        size = Math.max(1, Math.min(size - 1, Math.floor(page.text.length * maxBytes / bytes)));
      }
    },
  };
}

export type RoundReadResults = ReturnType<typeof roundReadResults>;

/** The input of a gateway call: what the model named, and the exact value its capability receives. */

/** `beside`: any other fields written next to the identity, which are not the capability's input. */
export interface CapabilityArgs { capability_id: string; provider_id: string; input?: unknown; beside: string[] }

export function parseCapability(feedback: GatewayFeedback, args: Record<string, unknown>): CapabilityArgs {
  for (const field of ["capability_id", "provider_id"] as const) {
    if (typeof args[field] !== "string" || !args[field]) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("missingId", { field }), { text_key: "common.error.invalid" }));
  }
  const { capability_id: _id, provider_id: _provider, input, ...beside } = args;
  return { capability_id: args.capability_id as string, provider_id: args.provider_id as string, input, beside: Object.keys(beside) };
}

/**
 * What a gateway call gives the capability: its `input` as written. Fields written beside the identity are not read
 * into it; the call is refused with the capability's contract instead, as any other input that does not match it.
 */
export function gatewayInput(view: ActionView, args: CapabilityArgs): unknown {
  if (args.beside.length) throw new ActionError("actions.input_invalid", "Fields outside capability input", { text_key: "common.error.invalid" });
  return capabilityInput(view, args.input);
}

/**
 * The input a capability receives: exactly the value the model wrote, which the capability's contract judges (a string
 * of JSON, a number written as text or plain text for an object is refused, with the contract, not read as what it might
 * mean). Only an input left out entirely is `{}` for an object contract: the tools declare `input` optional. The person
 * reviews exactly this input when review is required.
 */
export function capabilityInput(view: ActionView, input: unknown): unknown {
  const schema = view.action.input_schema;
  return input !== undefined ? input : schema.type === "object" ? {} : schema.type === "array" && schema.maxItems === 0 ? [] : input;
}

export function withPinnedKnowledgeRevision(
  reference: ExactActionReference,
  input: unknown,
  pinned: ReadonlyMap<string, string> | undefined,
  feedback: GatewayFeedback = feedbackFor(),
): unknown {
  if (!pinned?.size || !isRecord(input)) return input;
  const record = input as Record<string, unknown>;
  if (reference.capability_id === materialsActions.read.capability_id) {
    const rawRef = record.ref;
    if (!isRecord(rawRef)) return input;
    const refRec = rawRef as { subject?: unknown; pin?: unknown };
    const sub = refRec.subject as { kind?: unknown; id?: unknown } | undefined;
    if (!sub || typeof sub.kind !== "string" || typeof sub.id !== "string") return input;
    const expected = pinned.get(`subject:${sub.kind}\u0000${sub.id}`);
    if (expected === undefined) return input;
    const pin = refRec.pin as { mode?: unknown; read_revision?: unknown } | undefined;
    if (pin && typeof pin === "object" && pin.mode === "current") {
      if (pin.read_revision !== undefined && pin.read_revision !== expected) {
        throw toolFeedback(agentErrors.pinned_revision_mismatch(feedback("readRevision"), { key: "common.error.conflict" }));
      }
      return { ...record, ref: { ...rawRef, pin: { ...pin, read_revision: expected } } };
    }
    return input;
  }
  if (reference.provider_id !== KNOWLEDGE_PROVIDER_ID || reference.capability_id !== knowledgeActions.read.capability_id) return input;
  const rawSubject = record.subject;
  let expected: string | undefined;
  if (typeof rawSubject === "string") {
    expected = pinned.get(`ref:${rawSubject.trim().toLowerCase()}`);
  } else if (isRecord(rawSubject)) {
    const candidate = rawSubject as { kind?: unknown; id?: unknown };
    if (typeof candidate.kind === "string" && typeof candidate.id === "string") {
      expected = pinned.get(`subject:${candidate.kind}\u0000${candidate.id}`);
    }
  }
  if (expected === undefined) return input;
  if (record.expected_revision !== undefined && record.expected_revision !== expected) {
    throw toolFeedback(agentErrors.pinned_revision_mismatch(feedback("expectedRevision"), { key: "common.error.conflict" }));
  }
  return { ...record, expected_revision: expected };
}

export function assertPinnedMaterialResult(
  reference: ExactActionReference,
  input: unknown,
  result: unknown,
  pinned: ReadonlyMap<string, string> | undefined,
  feedback: GatewayFeedback = feedbackFor(),
): void {
  if (!pinned?.size || reference.capability_id !== materialsActions.read.capability_id) return;
  if (!isRecord(input)) return;
  const sub = ((input as { ref?: { subject?: { kind?: unknown; id?: unknown } } }).ref?.subject);
  if (!sub || typeof sub.kind !== "string" || typeof sub.id !== "string") return;
  const expected = pinned.get(`subject:${sub.kind}\u0000${sub.id}`);
  if (expected === undefined || !result || typeof result !== "object") return;
  const out = result as { state?: unknown; read_revision?: unknown };
  if (out.state === "changed" || (typeof out.read_revision === "string" && out.read_revision !== expected)) {
    throw toolFeedback(agentErrors.pinned_revision_mismatch(feedback("mixedRevision"), { key: "common.error.conflict" }));
  }
}

/** The two reads that take a Skill by the handle this round's list gives it. */
export const takesSkillHandle = (reference: ExactActionReference): boolean => reference.provider_id === SKILLS_PROVIDER_ID
  && (reference.capability_id === skillCatalogActions.readBodies.capability_id || reference.capability_id === skillCatalogActions.readResource.capability_id);

/**
 * Translate per-round compact skill handles (`s1`..`sN`) into their frozen `SkillSelection`s
 * ONLY at the Host/Gateway boundary for `system.skills` reads (`skills.body.read` and `skills.resource.read`).
 * Full `SkillSelection` objects pass through unchanged; unknown string handles are rejected immediately
 * so the closed `SkillSelection` contract schema is never weakened and unlisted/manual skills can never be guessed.
 */
export function resolveSkillHandleInput(
  reference: ExactActionReference,
  input: unknown,
  handles: ReadonlyMap<string, SkillSelection> | undefined,
): unknown {
  if (!handles?.size || reference.provider_id !== SKILLS_PROVIDER_ID || !isRecord(input)) return input;
  const record = input as Record<string, unknown>;
  const resolveOne = (value: unknown): unknown => {
    if (typeof value !== "string") return value;
    const found = handles.get(value);
    if (!found) {
      throw new UnknownSkillHandle();
    }
    return structuredClone(found);
  };
  if (reference.capability_id === skillCatalogActions.readBodies.capability_id
    && Array.isArray(record.refs)) {
    return { ...record, refs: record.refs.map(resolveOne) };
  }
  if (reference.capability_id === skillCatalogActions.readResource.capability_id
    && typeof record.ref === "string") {
    return { ...record, ref: resolveOne(record.ref) };
  }
  return input;
}
