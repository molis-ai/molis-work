import { randomUUID } from "node:crypto";
import { createPrologueError, type EffectOrigin, type ToolRunner } from "@prologue/sdk";
import { ActionError, actionReasonForModel, actionSchemaForModel, actionViewFor, exactBoundActionView, isIrreversible, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { pageSize, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { AgentActionClient, AgentFrozenRole, AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { pageByKey, actionReferenceOf, errorCode, redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { feedbackFor, GATEWAY_TOOLS, type GatewayFeedback } from "../gateway-prompts.js";
import { accountPostQuery, actionClientFailure, actionReads, capabilityInput, gatewayInput, identityKey, mayRunDirect, modelActionFailure, offeredKey, parseCapability, runActionTool, takesSkillHandle, toolFeedback, UnknownSkillHandle, type ActionToolExecution, type CapabilityArgs, type RoundReadResults } from "./prologue-action-invocation.js";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";
import type { ToolFailureRecords } from "./prologue-stream-helpers.js";
import { keptStart } from "./whole-keys.js";

export const isGatewayChange = (name: string) => name === GATEWAY_TOOLS.change || name === GATEWAY_TOOLS.direct;

export type Gateway = NonNullable<AgentFrozenRole["action_gateway"]> & { /** A look-up of memories answered with the words of these itself (`AgentMemoryRecallFact.answered`). */ answered?(memories: readonly { memory_id: string; version: number }[], callId: string | undefined): Promise<void>; /** The capability a call names was found: what people call it, and the object its input names, are kept for the step. */ note?(view: ActionView, callId: string | undefined, input: unknown): Promise<void>; meet?(view: ActionView): void; declare?(view: ActionView): void; drop?(reference: ExactActionReference): void; feedback?: GatewayFeedback; suggests?: boolean; /** The round can hand small pieces to helpers, under the same tool as its assignments (`dispatchAs`). */ helpers?: boolean };

/** The person's memory tools; each refuses when the round was not given memory, or not that tool. */
export type GatewayToolRun = (args: Record<string, unknown>, execution: ActionToolExecution, operationId: string) => Promise<string>;

/** Records what the Host refused a call with (`refusalOf`), by SDK call id, before the refusal crosses the runtime as words. */
export type GatewayRefusalRecorder = (callId: string | undefined, refusal: ToolFailureRecords[string]) => Promise<void>;

export function lookupPage(args: Record<string, unknown>): PageRequest {
  if (args.cursor != null && typeof args.cursor !== "string") throw new ActionError("actions.input_invalid", "Invalid capability cursor", { text_key: "common.error.invalid" });
  return { cursor: args.cursor, ...(args.page_size !== undefined ? { page_size: pageSize(args.page_size, 1) } : {}) };
}

export function requireText(feedback: GatewayFeedback, value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("text", { field }), { text_key: "common.error.invalid" }));
  return value.trim();
}

/**
 * What the owner of an entry says to have before making one (`IntakeNeed`, 119-2), so what is missing can be asked for in one go. The
 * need's own words are for a person's page; the model has the field's name and its schema.
 */
const needsOf = ({ intake, input_schema }: ActionView["action"]) => intake && "needs" in intake ? intake.needs?.map(({ field, item_kind }) => ({ field,
  required: Array.isArray(input_schema.required) && input_schema.required.includes(field), ...(item_kind === undefined ? {} : { item_kind }) })) : undefined;

const describe = (view: ActionView, direct = false) => {
  const identity = {
    capability_id: view.capability_id,
    provider_id: view.provider.provider_id,
    ...(view.provider.plugin_id ? { plugin_uuid: view.provider.plugin_id } : {}),
    ...(view.provider.kind !== "system" && view.provider.summary ? { summary: view.provider.summary } : {}),
  };
  // There but not usable now: its owner's reason, and nothing to call it with (the call would be refused).
  if (!view.availability.available) return { ...identity, available: false, reason: actionReasonForModel(view.provider, view.availability) };
  const effect = view.action.effect;
  const scenario = view.action.agent_scenario, needs = needsOf(view.action);
  return { ...identity,
    effect: actionReads(view) ? "read" : isIrreversible(effect) ? "irreversible-change" : effect === "exec" ? (direct ? "runs-program-reversible" : "runs-program") : direct ? "reversible-change" : "change",
    use: actionReads(view) ? GATEWAY_TOOLS.read : direct ? GATEWAY_TOOLS.direct : GATEWAY_TOOLS.change, description: view.action.description,
    ...(scenario ? { scenario: { title: scenario.title, instructions: scenario.instructions } } : {}),
    ...(needs?.length ? { needs } : {}),
    input_schema: actionSchemaForModel(view.action.input_schema) };
};

/**
 * What a Skill read takes in a round that names Skills by handle, as the round can give it: the contract with a handle where it asks for a whole
 * reference. Shown the contract itself, a model that looked the read up put a reference together from what it had, and was refused. A whole
 * reference still passes, as the round lists one for a role's own Skills, so its fields are not spelled out.
 */
function handleInput(schema: ActionView["action"]["input_schema"], handle: string): ActionView["action"]["input_schema"] {
  const { refs, ref, ...rest } = (schema.properties ?? {}) as Record<string, Record<string, unknown>>, given = { type: ["string", "object"], description: handle };
  return { ...schema, properties: { ...(refs ? { refs: { ...refs, items: given } } : {}), ...(ref ? { ref: given } : {}), ...rest } } as ActionView["action"]["input_schema"];
}

function capabilityDirectory(items: readonly ActionView[], total: number, next_cursor: string | null, gateway: Gateway, feedback: GatewayFeedback, provider_id?: string) {
  const capabilities: ReturnType<typeof describe>[] = [];
  const candidates = new Map<string, {
    plugin_uuid?: string;
    provider_id: string;
    name: string;
    summary?: string;
    capabilities: Array<{ capability_id: string; available: boolean }>;
  }>();
  for (const found of items) {
    const view = gateway.client.skillHandles && takesSkillHandle(actionReferenceOf(found))
      ? { ...found, action: { ...found.action, input_schema: handleInput(found.action.input_schema, feedback("handleField")) } } : found;
    const item = describe(view, mayRunDirect(view, gateway.client.direct?.(view)));
    capabilities.push(item);
    let group = candidates.get(view.provider.provider_id);
    if (!group) {
      group = {
        ...(view.provider.plugin_id ? { plugin_uuid: view.provider.plugin_id } : {}),
        provider_id: view.provider.provider_id,
        // Keep authors' Manifest names for same-name plugin discovery. System labels are for display only.
        name: view.provider.kind === "system" ? view.provider.provider_id : view.provider.title,
        ...(view.provider.kind !== "system" && view.provider.summary ? { summary: view.provider.summary } : {}),
        capabilities: [],
      };
      candidates.set(view.provider.provider_id, group);
    }
    group.capabilities.push({
      capability_id: view.capability_id,
      available: view.availability.available,
    });
  }
  return JSON.stringify({
    found: total,
    shown: items.length,
    next_cursor,
    candidates: [...candidates.values()],
    capabilities,
    ...(total === 0 ? { note: feedback(provider_id === undefined ? "empty" : "emptyProvider") } : {}),
  });
}

/** How much of the catalog one page puts into the conversation, whatever page size was asked for: some twenty entries with their schemas. One entry may be larger. */
const CAPABILITY_PAGE_BYTES = 24 * 1024;

/** Stay inside this round's actual SDK observation limit. A cursor continues the same ordered catalog.
 * Do not note an entry as met while sizing a page: the model has not received it yet. */
export function findCapabilityPage(views: readonly ActionView[], args: Record<string, unknown>, reader: string,
  gateway: Gateway, feedback: GatewayFeedback, results?: RoundReadResults) {
  const provider_id = args.provider_id == null ? undefined : requireText(feedback, args.provider_id, "provider_id");
  const catalog = views.filter(view => view.action.audiences.includes("agent") && (provider_id === undefined || view.provider.provider_id === provider_id));
  const request = lookupPage(args);
  const maxBytes = results?.maxBytes ?? DEFAULT_ASSISTANT_BUDGETS.observationBytes, fits = Math.min(maxBytes, CAPABILITY_PAGE_BYTES);
  const key = (view: ActionView) => JSON.stringify([view.availability.available ? 0 : 1, view.provider.provider_id, view.capability_id]);
  let page_size = request.page_size ?? Math.max(1, catalog.length);
  for (;;) {
    const { items, next_cursor } = pageByKey(catalog, { cursor: request.cursor }, page_size, key, reader, ["capabilities", provider_id ?? null]);
    const text = capabilityDirectory(items, catalog.length, next_cursor, gateway, feedback, provider_id);
    const bytes = Buffer.byteLength(text);
    if (bytes <= fits || !items.length) return { items, text };
    if (items.length === 1) {
      if (bytes <= maxBytes) return { items, text };
      if (!results) throw new Error(feedback("pointerBudget"));
      const original = items[0]!, total = catalog.length;
      return { items, text: results.holdDirectoryEntry(text, async () => {
        const current = await exactBoundActionView(gateway.client, { provider_id: original.provider.provider_id, capability_id: original.capability_id });
        if (!current || !current.action.audiences.includes("agent") || key(current) !== key(original) || current.provider.plugin_install_id !== original.provider.plugin_install_id ||
          capabilityDirectory([current], total, next_cursor, gateway, feedback) !== text) {
          throw toolFeedback(new ActionError("actions.definition_changed", feedback("changed"), { text_key: "common.error.conflict" }));
        }
      }) };
    }
    // A large schema can dominate a page. Recheck the encoded size including the cursor and provider groups.
    page_size = Math.max(1, Math.min(items.length - 1, Math.floor(items.length * fits / bytes)));
  }
}

/**
 * Why a named capability cannot run now, and what the round may do about it. Upgraded: the same capability at another
 * version may be used, with a fresh confirmation. An identity this round saw offered and that is gone was switched off
 * or removed on purpose: no stand-in. One it never saw is a wrong identity: a provider or version that offers nothing
 * under that name is said as such, with where the capability is offered.
 */
export function notOffered(feedback: GatewayFeedback, views: readonly ActionView[], args: ExactActionReference, offered: ReadonlySet<string>): ActionError {
  const removed = offered.has(identityKey(args));
  return toolFeedback(new ActionError(removed ? "actions.unavailable" : "actions.missing", notOfferedReason(feedback, views, args, offered),
    { text_key: removed ? "common.error.unavailable" : "common.error.not-found" }));
}

/** The words of `notOffered`: taken away (`actions.unavailable`) or a wrong identity (`actions.missing`), with what the round may do. */
function notOfferedReason(feedback: GatewayFeedback, views: readonly ActionView[], args: ExactActionReference, offered: ReadonlySet<string>): string {
  const agents = views.filter(row => row.capability_id === args.capability_id && row.action.audiences.includes("agent"));
  const seen = offered.has(identityKey(args));
  if (seen) return feedback("removed");
  const providers = [...new Set(agents.map(row => row.provider.provider_id))];
  if (!providers.length) return `${feedback("missing")} ${feedback("lookup")}`;
  const identity = { provider_id: args.provider_id, offered_by: providers };
  return `${feedback("providerMismatch")} ${feedback("lookup")} ${JSON.stringify(identity)}`;
}

/** Whether the input as the gateway sends it passes the capability's own contract (the check dispatch does), running nothing. */
export function fitsContract(client: AgentActionClient, view: ActionView, input: () => unknown): () => Promise<boolean> {
  return async () => {
    if (!client.check) return false;
    try { await client.check(actionReferenceOf(view), input()); return true; }
    catch { return false; }
  };
}

/**
 * What the round is told when a capability refused its input, as the error to throw. Invalid arguments need the same
 * current contract for a suggestion as for a dispatched capability. An input the contract accepts was refused by its
 * owner (or an owner it calls) for a value in it: that owner's own reason goes on, bounded, since the contract would
 * only send the round back to reshaping an input that already fits it.
 */
export async function inputRefusal(feedback: GatewayFeedback, error: unknown, view: ActionView, fits: () => Promise<boolean>): Promise<unknown> {
  const code = errorCode(error);
  if (code !== "actions.input_invalid") return error;
  if (error instanceof UnknownSkillHandle) return toolFeedback(new ActionError(error.code, feedback("skillHandle"), { text_key: "common.error.invalid" }));
  if (error instanceof ActionError && await fits()) return error;
  // Unknown Host exceptions are clipped to 240 characters by the SDK. Use its declared argument error so the
  // current contract survives into the next model turn; carry no user values or arbitrary exception text.
  return createPrologueError("TOOL_ARGUMENTS_INVALID", contractWords(feedback, view, error));
}

/** What a capability takes, for a model whose input it did not. Where the Host's own check named the places, they come first: a long contract alone leaves it guessing. */
const contractWords = (feedback: GatewayFeedback, view: ActionView, error: unknown): string => {
  const fields = error instanceof ActionError ? refusedFields(error) : undefined, named = error instanceof ActionError ? error.text_args?.field : undefined;
  // A field that is missing is told by where it was to stand, and by its name only in the words.
  const places = fields?.map(({ path, rule }, at) => `${at === 0 && rule === "required" && typeof named === "string" ? `/${named.split(" › ").join("/")}` : path} (${rule})`);
  return `${places?.length ? `${feedback("unfit", { fields: places.join(", ") })} ` : ""}${feedback("schema")}: ${JSON.stringify(actionSchemaForModel(view.action.input_schema))}. ${feedback("objectFields")}`;
};

/** The same where a call is looked at before anybody is asked about it: the Host's own check named the fields, and the step keeps them. */
export function reviewRefusal(feedback: GatewayFeedback, error: unknown, view: ActionView): unknown {
  return error instanceof ActionError && refusedFields(error)?.length ? toolFeedback(new ActionError(error.code, contractWords(feedback, view, error), { text_key: "common.error.invalid", details: error.details })) : error;
}

/**
 * For an input the Host's own validator refused, the fields it recorded (`details.fields`, at most three). Read only where the Host
 * checked the input itself (the gateway's pre-check and the hook): an owner's own error with the same code describes something else.
 * The shape is bounded, since an owner can raise the same code with details of its own.
 */
export function refusedFields(error: ActionError): AgentToolActivity["error_fields"] {
  const fields = error.code === "actions.input_invalid" ? error.details?.fields : undefined;
  return Array.isArray(fields) ? fields.flatMap((field: unknown) => {
    const { path, rule } = (field ?? {}) as { path?: unknown; rule?: unknown };
    return typeof path === "string" && path.startsWith("/") && path.length <= 200 && typeof rule === "string" && /^[A-Za-z]{1,40}$/u.test(rule)
      ? [{ path, rule }] : [];
  }).slice(0, 3) : undefined;
}

/** What the Host records of an error it refused a call with: the code and its sort, and that it was the person's own no to hand the work over, which is no failure (decision 120). */
export function refusalOf(error: ActionError): ToolFailureRecords[string] {
  return { code: error.code, ...(error.kind ? { kind: error.kind } : {}), ...(error.code === "agent.handout_scope" && error.details?.person_declined === true ? { reason: "declined" as const } : {}) };
}

export function guardGatewayTool(run: GatewayToolRun, feedback: GatewayFeedback, runSignal?: AbortSignal, reviews?: PrologueActionReviews, refused?: GatewayRefusalRecorder): ToolRunner {
  return async call => {
    try { return await runActionTool(call, runSignal, execution => run(call.args as Record<string, unknown>, execution, randomUUID()), feedback, reviews); }
    catch (error) {
      if (error instanceof ActionError) {
        const missing = ["assistant.action_revoked", "actions.missing"].includes(error.code);
        // The runtime carries only its own code; the Host's is stored first so the step never has to be read back from these words.
        if (!missing) await refused?.(call.callId, refusalOf(error)).catch(() => undefined);
        // Only an unkeyed external owner supplies feedback for a valid input. Bound the model reply at the SDK exit.
        const reply = modelActionFailure(error);
        const why = error.code === "actions.input_invalid" && !error.text_key
          ? `${keptStart(reply, error.code.length + 2 + 600)} (${feedback("ownerRefused")})` : reply;
        throw createPrologueError(missing ? "HOST_CAPABILITY_MISSING" : "HOST_RESPONSE_INVALID", why);
      }
      throw error;
    } finally { reviews?.release(call.callId); }
  };
}

/** The beginning of what the model sent, as it reads it back. In JSON a line break is two letters, which would hide a key right after one from the copy's own reading (C-02). */
const quoted = (value: unknown, characters: number) => keptStart(redactSecrets(JSON.stringify(value) ?? "undefined"), characters);

/** A gateway refusal: its code as a field, the fields a refused input broke, and the words the model reads (code first). */
export interface GatewayRefusal { code: string; why: string; fields?: AgentToolActivity["error_fields"] }
const refusal = (code: string, message: string): GatewayRefusal => ({ code, why: modelActionFailure({ code, message }) });

/**
 * Why a gateway call cannot go ahead, checked before any review: the capability is gone, switched off, unavailable,
 * or asked for through the wrong tool. Null when it may proceed (a change is still subject to authorization). Each reason
 * starts with its platform code (`<code>: `), which the runtime carries in its refusal and the step records as its own.
 */
export async function gatewayProblem(gateway: Gateway, toolName: string, input: unknown, known?: Set<string>, offered?: Set<string>, review?: { calls: PrologueActionReviews; origin?: EffectOrigin }, report?: (reason: AgentToolActivity["failure_reason"] | null) => void): Promise<GatewayRefusal | null> {
  if (toolName !== GATEWAY_TOOLS.read && !isGatewayChange(toolName)) return null;
  const feedback = gateway.feedback ?? feedbackFor();
  if (isGatewayChange(toolName) && !gateway.operate) return refusal("actions.forbidden", feedback("readOnly"));
  let parsed: CapabilityArgs;
  try {
    parsed = parseCapability(feedback, (input ?? {}) as Record<string, unknown>);
  } catch (error) {
    if (!(error instanceof ActionError) || error.code !== "actions.reference_invalid") throw error;
    return refusal(error.code, `${feedback("invalidInput")} ${error.message}`);
  }
  const listed = gateway.client.discoverOne ? undefined : await gateway.client.discover();
  const view = listed ? actionViewFor(listed, parsed) : await exactBoundActionView(gateway.client, { capability_id: parsed.capability_id, provider_id: parsed.provider_id });
  if (!view || !view.action.audiences.includes("agent")) {
    report?.("unavailable");
    gateway.drop?.(parsed);
    const views = listed ?? (offered?.has(identityKey(parsed)) ? [] : await gateway.client.discover());
    const gone = notOffered(feedback, views, parsed, offered ?? new Set());
    return refusal(gone.code, gone.message);
  }
  known?.add(view.capability_id).add(view.provider.provider_id); offered?.add(offeredKey(view));
  gateway.meet?.(view);
  await gateway.note?.(view, review?.origin?.toolCall, parsed.input);
  if (!view.availability.available) { report?.("unavailable"); return refusal(view.availability.code, `${actionReasonForModel(view.provider, view.availability)}. ${feedback("unavailable")}`); }
  const reads = actionReads(view);
  if (isGatewayChange(toolName) && reads && !(toolName === GATEWAY_TOOLS.change && review && accountPostQuery(view))) return refusal("actions.gateway_mismatch", feedback("readRequired"));
  if (toolName === GATEWAY_TOOLS.direct && !mayRunDirect(view, gateway.client.direct?.(view))) return refusal("actions.gateway_mismatch", feedback("directDenied"));
  if (toolName === GATEWAY_TOOLS.read && !reads) return refusal("actions.gateway_mismatch", feedback("changeRequired"));
  // The same validation dispatch will do, before anyone is asked to approve an input that cannot run.
  const sent = capabilityInput(view, parsed.input);
  try {
    if (isGatewayChange(toolName) && review) await review.calls.prepare(review.origin, toolName, input, view, gatewayInput(view, parsed), gateway.client, toolName === GATEWAY_TOOLS.direct);
    else await gateway.client.check?.(actionReferenceOf(view), gatewayInput(view, parsed));
  }
  catch (cause) {
    if (cause instanceof ActionError && cause.code === "actions.gateway_mismatch" && accountPostQuery(view))
      return refusal(cause.code, feedback("accountReadFirst"));
    const error = actionClientFailure(view, cause);
    if (error instanceof ActionError && error.code !== "actions.input_invalid") {
      if (["assistant.action_revoked", "actions.missing"].includes(error.code)) report?.("unavailable");
      return { code: error.code, why: modelActionFailure(error) };
    }
    const kind = sent === null ? "null" : Array.isArray(sent) ? "array" : typeof sent;
    // What arrived, briefly, so the next attempt corrects the shape instead of repeating it.
    const excerpt = quoted(sent, 160);
    // Misplaced fields are not part of input. Reporting the substituted empty object here is misleading.
    const placement = parsed.beside.length ? `${parsed.beside.join(", ")} ${feedback("misplaced")}.` : undefined;
    // The value at the place the contract names: the excerpt alone may stop before it, and the model then blames the transport.
    const at = cause instanceof ActionError && cause.code === "actions.input_invalid" ? cause.details?.instance_path : undefined;
    const found = typeof at === "string" && at.startsWith("/") ? at.split("/").slice(1).reduce<unknown>((inner, segment) => {
      const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
      return inner && typeof inner === "object" && Object.hasOwn(inner, key) ? (inner as Record<string, unknown>)[key] : undefined;
    }, sent) : undefined;
    const named = at && found !== undefined ? ` ${JSON.stringify(at)} — ${feedback("sent", { kind: Array.isArray(found) ? "array" : typeof found })} ${quoted(found, 120)}.` : "";
    const received = placement ?? `(${feedback("sent", { kind })}: ${excerpt}).${named}`;
    const fields = cause instanceof ActionError ? refusedFields(cause) : undefined;
    // The contract asks for a whole Skill reference, which this round's list leaves out: shown it, the model would put one together itself.
    if (error instanceof UnknownSkillHandle || gateway.client.skillHandles && takesSkillHandle(parsed))
      return { ...refusal("actions.input_invalid", `${feedback("invalidInput")} ${received} ${feedback("skillHandle")}`), ...(fields?.length ? { fields } : {}) };
    // The lookup's text was not enough for this model: from the next request on the shape stands on the tool itself.
    // A check that failed for a reason of its own says nothing about the shape.
    if (error instanceof ActionError) gateway.declare?.(view);
    return { ...refusal("actions.input_invalid",
      `${feedback("invalidInput")} ${received} ${feedback("schema")}: ${JSON.stringify(actionSchemaForModel(view.action.input_schema))}`), ...(fields?.length ? { fields } : {}) };
  }
  return null;
}
