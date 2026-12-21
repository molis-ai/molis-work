import { promptReadDelivery } from "../material-instructions.js";
import type { MaterialDispatch, SelectPrompt } from "../model-dispatch.js";
import { feedbackFor, GATEWAY_FEEDBACK, type GatewayFeedback } from "../gateway-feedback.js";
import type { SkillReadPages } from "./prologue-skill-reads.js";
import { SKILLS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/skills";
import { skillReadFacts } from "../round-skills.js";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { ROUND_TEXT_READER, readTextRange } from "@molis-ai/molis-work-contracts/text-range";
import { ACTION_ERROR_TEXT_KEYS, ActionError, actionErrorFromAvailability, platformErrorKind, exactBoundActionView, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk/execution";
import { createPrologueError, isPrologueError, type ToolRunner } from "@prologue/sdk";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";
import { accountPostQuery, actionReads } from "./prologue-gateway-declared.js";

type HeldReview = ReturnType<PrologueActionReviews["forCall"]>;
export interface ActionToolExecution {
  callId?: string;
  signal: AbortSignal;
  dispatchWrite<T>(name: string, send: () => Promise<T>, review?: HeldReview): Promise<T>;
  invoke(client: AgentActionClient, view: ActionView, input: unknown, review?: HeldReview): Promise<{ value: unknown; assertReadCurrent?: () => void }>;
}

// Only feedback written for the model can accompany a keyed refusal into a tool result.
// A provider cannot turn a private diagnostic into instructions by choosing a particular message or code.
const TOOL_FEEDBACK = Symbol("tool feedback");
export function toolFeedback(error: ActionError): ActionError {
  return Object.assign(error, { [TOOL_FEEDBACK]: true });
}

function codeForModel(error: ActionError): ActionError {
  return new ActionError(error.code, error.code, {
    kind: error.kind, text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[error.kind ?? platformErrorKind(error.code) ?? "invalid"],
    text_args: error.text_args, recovery: error.recovery,
  });
}

export function unavailableAction(view: Pick<ActionView, "provider">, blocked: Extract<ActionView["availability"], { available: false }>): ActionError {
  const error = actionErrorFromAvailability(blocked);
  return view.provider.kind === "system" || blocked.code === "actions.owner_mismatch" ? codeForModel(error) : error;
}

/** Recognised before a provider is called. Only the gateway can explain the local handle. */
export class UnknownSkillHandle extends ActionError {
  constructor() { super("actions.input_invalid", GATEWAY_FEEDBACK.skillHandle.body, { text_key: "common.error.invalid" }); }
}

/** A system handler's diagnostic is for the local service, just like a blocked directory entry.
 * Keep the exact refusal code. An outside provider can supply its own reason without a UI key.
 * Never turn an unclassified failure after sending a change into permission to retry it. */
export function actionClientFailure(view: ActionView, error: unknown, dispatched = false): unknown {
  if (view.provider.kind !== "system" || error instanceof UnknownSkillHandle || isPrologueError(error)) return error;
  if (error instanceof ActionError) return codeForModel(error);
  const code = dispatched && !actionReads(view) ? "actions.outcome_unknown" : "actions.execution_failed";
  return new ActionError(code, code, { text_key: code === "actions.outcome_unknown" ? "common.error.outcome-unknown" : "common.error.internal" });
}

/** Review failures are local diagnostics even when they have no display key. */
function codeOnly(error: Pick<ActionError, "code" | "text_key">): boolean {
  return error.code.startsWith("agent.review_") || error.code === "agent.pending_not_open" || (!!error.text_key && !(TOOL_FEEDBACK in error));
}

export function modelActionFailure(error: Pick<ActionError, "code" | "message" | "text_key">): string {
  return codeOnly(error) ? error.code : `${error.code}: ${error.message}`;
}

/** Stop waiting even during discovery or a provider that ignores abort. Only a dispatched write needs its original receipt. */
export async function runActionTool(call: Parameters<ToolRunner>[0], runSignal: AbortSignal | undefined,
  run: (execution: ActionToolExecution) => Promise<string>, feedback: GatewayFeedback, reviews?: PrologueActionReviews): Promise<string> {
  const controller = new AbortController();
  const stop = () => controller.abort(new ActionError("actions.cancelled", "Tool call cancelled", { text_key: "common.error.cancelled" }));
  const unsubscribe = call.abort?.subscribe(stop);
  if (call.abort?.requested()) stop();
  const signal = AbortSignal.any([controller.signal, ...call.signal ? [call.signal] : [], ...runSignal ? [runSignal] : []]);
  const lifetime = createExecutionLifetime({ signal });
  let write: { name: string; result?: Promise<unknown>; review?: HeldReview } | undefined;
  const dispatchWrite: ActionToolExecution["dispatchWrite"] = <T>(name: string, send: () => Promise<T>, review?: HeldReview) => {
    signal.throwIfAborted();
    write = { name, review };
    const result = send();
    write.result = result;
    return result;
  };
  const invoke: ActionToolExecution["invoke"] = async (client, view, input, review) => {
    signal.throwIfAborted();
    const reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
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
      const send = () => client.invoke(reference, input, signal, undefined, review?.control, holdRead);
      const result = actionReads(view) ? send() : dispatchWrite(`${view.provider.provider_id} / ${view.capability_id}`, send, review);
      // Both continuations stay attached to the original call, including when it aborts synchronously inside invoke.
      const value = await lifetime.wait(result);
      return { value, assertReadCurrent };
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof ActionError && error.code === "service.review_required" && !review && accountPostQuery(view)) {
        await reviews?.noteRefusedQuery(call.callId, reference, input, error);
        throw createPrologueError("HOST_RESPONSE_INVALID", feedback("accountReview", { reference: JSON.stringify(reference) }));
      }
      throw actionClientFailure(view, error, true);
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
    const value = await lifetime.wait(run({ signal, dispatchWrite, invoke, callId: call.callId }));
    signal.throwIfAborted();
    return value;
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (error instanceof ActionError && code === "actions.outcome_unknown") {
      throw createPrologueError("EFFECT_RECONCILE_REQUIRED", `${error.code}: ${feedback("unknown")}`);
    }
    if (write && (signal.aborted || code === "actions.timeout")) {
      if (write.result) write.review?.keepLateResult?.(write.result);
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
  const current = await exactBoundActionView(client, { capability_id: view.capability_id, provider_id: view.provider.provider_id });
  if (!current || !current.action.audiences.includes("agent")) throw toolFeedback(new ActionError("actions.missing", feedback("gone"), { text_key: "common.error.not-found" }));
  if (!current.availability.available) throw unavailableAction(current, current.availability);
  if (current.provider.plugin_install_id !== view.provider.plugin_install_id || !isDeepStrictEqual(current.action, view.action) || current.operation !== view.operation) throw toolFeedback(new ActionError("actions.definition_changed", feedback("changed"), { text_key: "common.error.conflict" }));
  return current;
}

/** The SDK clips oversized observations to their head and tail. Keep the entire read result in this
 * round only, without rerunning a read, repeating usage charges or persisting the source in telemetry. */
export function roundReadResults(signal: AbortSignal, maxBytes = DEFAULT_ASSISTANT_BUDGETS.observationBytes,
  savePage?: (id: string, page: SkillReadPages[string], check: () => void) => Promise<void>, feedback: GatewayFeedback = feedbackFor(),
  delivery?: { selectPrompt?: SelectPrompt; materialDispatch?: MaterialDispatch }) {
  const skill_read_pages: SkillReadPages = Object.create(null);
  const entries = new Map<string, { text: string; check(): Promise<void>; assertReadCurrent?: () => void; prompt?: ReturnType<typeof promptReadDelivery> }>();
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
      const text = JSON.stringify(value) ?? "null";
      if (Buffer.byteLength(text) <= maxBytes) {
        prompt?.include(0, text.length);
        return text;
      }
      const { id, pointer } = address(text);
      const reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
      const reads = reference.provider_id === SKILLS_PROVIDER_ID ? skillReadFacts(reference.capability_id, value) : [];
      if (reads.some(read => read !== null)) {
        if (!tool?.callId || !tool.assertReadCurrent) throw new Error(feedback("catalogAuthority"));
        const page = { call_id: tool.callId, reads };
        await savePage?.(id, page, current);
        current();
        skill_read_pages[id] = page;
      }
      // The original tool's signal ends with that tool. Later pages have their own signal and must retain the source check.
      entries.set(id, { text, prompt, assertReadCurrent, async check() {
        await currentAction(client, view, feedback);
        try { await client.check?.(reference, input); }
        catch (error) { throw actionClientFailure(view, error); }
      } });
      return pointer;
    },
    async read(id: string, offset: number, length?: number) {
      signal.throwIfAborted();
      const item = entries.get(id);
      if (!item) return;
      await item.check();
      signal.throwIfAborted();
      item.assertReadCurrent?.();
      checkPrompt(item.prompt);
      // A page the observation budget cannot carry whole is halved until it fits; the rest stays readable through `next`.
      let size = length ?? Math.max(1, item.text.length - offset);
      for (;;) {
        const page = { ...readTextRange(item.text, offset, size), source: "untrusted-action-result" };
        if (Buffer.byteLength(JSON.stringify(page)) <= maxBytes) {
          item.prompt?.include(offset, offset + page.text.length);
          return page;
        }
        if (size <= 1) throw new Error(feedback("rangeBudget"));
        size = Math.floor(size / 2);
      }
    },
  };
}
export type RoundReadResults = ReturnType<typeof roundReadResults>;
