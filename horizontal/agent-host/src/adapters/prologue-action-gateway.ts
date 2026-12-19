import { feedbackFor, isDelegationRefusal, type GatewayFeedback } from "../gateway-feedback.js";
import { GATEWAY_TOOLS, DELEGATION_TOOLS, DELIVERY_TOOLS, MEMORY_TOOLS, GATEWAY_GUIDES } from "../gateway-prompts.js";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { pageSize, PAGE_REQUEST_PROPERTIES, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { cutCharacters, cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { listArg, textArgs, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageByKey } from "@molis-ai/molis-work-plugin-sdk";
import { randomUUID } from "node:crypto";
import { createPrologueError, type EffectOrigin, type ToolRunner } from "@prologue/sdk";
import type { RoundTool } from "./prologue-action-tools.js";
import { ACTION_ERROR_TEXT_KEYS, actionReasonForModel, actionSchemaForModel, actionViewFor, isIrreversible, ActionError, type ServiceSelection, type COMMON_ACTION_FIELD_KEYS, actionFieldLabelSource, actionFieldValue, exactBoundActionView, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { agentErrors } from "../errors.js";
import { reviewField, reviewText } from "../review-presentation.js";
import type { AgentActionClient, AgentActionOffer, AgentDelegatedWork, AgentFrozenRole, AgentReviewWords, AgentToolActivity, AgentToolOperationReviewDocument, AgentToolReviewField } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ToolFailureRecords } from "./prologue-stream.js";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";
import { actionClientFailure, modelActionFailure, runActionTool, toolFeedback, unavailableAction, UnknownSkillHandle, type ActionToolExecution, type RoundReadResults } from "./prologue-action-invocation.js";
import { accountPostQuery, actionDescription, actionReads, identityKey, offeredKey, mayRunDirect, ROUND_REPORT_TOOL, CAPABILITY_PARAMETERS, declaredCapabilities, SUGGEST_PARAMETERS } from "./prologue-gateway-declared.js";
import { STEP_PROGRESS_TOOL } from "../execution-plan.js";

/** A child of a gateway round gets the ordinary capability tools under its own execution, never Work/delegation/memory closures. */
export function childGatewayTools(parentNames: readonly string[], execution: string): string[] {
  const allowed: readonly string[] = execution === "operate" ? Object.values(GATEWAY_TOOLS) : [GATEWAY_TOOLS.find, GATEWAY_TOOLS.read];
  const tools = parentNames.filter(name => allowed.includes(name));
  if (tools.includes(GATEWAY_TOOLS.read)) tools.push(ROUND_TEXT_READER);
  return tools;
}
const MAX_DELEGATE_WAIT_SECONDS = 50;
/**
 * Tools that record something (a suggestion, a work, a memory) under the Host's own rules and limits, so the person is
 * not asked again for each call. They are not reads: the runtime may start a read before the model has finished
 * speaking and may later fold its old output into "call it again", and neither is right for something that happened.
 * The Runtime lets exactly these run with an allow rule (prologue-node.ts); capability changes still pass the current permission checks.
 */
export const HOST_GOVERNED_TOOLS: readonly string[] = [GATEWAY_TOOLS.suggest, DELEGATION_TOOLS.start, DELEGATION_TOOLS.follow, DELEGATION_TOOLS.stop, DELIVERY_TOOLS.report, ROUND_REPORT_TOOL, STEP_PROGRESS_TOOL,
  MEMORY_TOOLS.remember, MEMORY_TOOLS.forget, MEMORY_TOOLS.erase, MEMORY_TOOLS.propose];
function lookupPage(args: Record<string, unknown>): PageRequest {
  if (args.cursor != null && typeof args.cursor !== "string") throw new ActionError("actions.input_invalid", "Invalid capability cursor", { text_key: "common.error.invalid" });
  return { cursor: args.cursor, ...(args.page_size !== undefined ? { page_size: pageSize(args.page_size, 1) } : {}) };
}

export const isGatewayChange = (name: string) => name === GATEWAY_TOOLS.change || name === GATEWAY_TOOLS.direct;

type Gateway = NonNullable<AgentFrozenRole["action_gateway"]> & { declare?(view: ActionView): void; feedback?: GatewayFeedback };
/** `beside`: any other fields written next to the identity, which are not the capability's input. */
interface CapabilityArgs { capability_id: string; provider_id: string; input?: unknown; beside: string[] }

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
  const scenario = view.action.agent_scenario;
  return { ...identity,
    effect: actionReads(view) ? "read" : isIrreversible(effect) ? "irreversible-change" : effect === "exec" ? (direct ? "runs-program-reversible" : "runs-program") : direct ? "reversible-change" : "change",
    use: actionReads(view) ? GATEWAY_TOOLS.read : direct ? GATEWAY_TOOLS.direct : GATEWAY_TOOLS.change, description: view.action.description,
    ...(scenario ? { scenario: { title: scenario.title, instructions: scenario.instructions } } : {}),
    input_schema: actionSchemaForModel(view.action.input_schema) };
};

/** A memory tool is offered where the round was given memory, and remember, forget, erase and suggest-memory only where it was given that one. */
const memoryToolOffered = (name: string, memory: AgentActionClient["memory"]): boolean => !(Object.values(MEMORY_TOOLS) as string[]).includes(name)
  || (!!memory && (name !== MEMORY_TOOLS.remember || !!memory.remember) && (name !== MEMORY_TOOLS.forget || !!memory.forget)
    && (name !== MEMORY_TOOLS.erase || !!memory.erase) && (name !== MEMORY_TOOLS.propose || !!memory.propose));
/** Whether a round of this gateway may call the tool: each is offered only where the caller gave what it calls into. */
const toolOffered = (name: string, gateway: Gateway): boolean => Boolean((name !== GATEWAY_TOOLS.suggest || gateway.client.offer) && (name !== GATEWAY_TOOLS.direct || (gateway.operate && gateway.client.direct))
  && (name !== GATEWAY_TOOLS.change || gateway.operate)
  && (!(Object.values(DELEGATION_TOOLS) as string[]).includes(name) || gateway.client.delegate) && (name !== DELIVERY_TOOLS.report || gateway.client.deliver) && memoryToolOffered(name, gateway.client.memory));

/** The person's memory tools; each refuses when the round was not given memory, or not that tool. */
type GatewayToolRun = (args: Record<string, unknown>, execution: ActionToolExecution, operationId: string) => Promise<string>;
function memoryRefusal(error: ActionError, feedback: GatewayFeedback) {
  switch (error.details?.reason) {
    case "no-character": return feedback("memoryNoCharacter");
    case "already-suggested": return feedback("memoryAlreadySuggested");
    case "already-kept": return feedback("memoryAlreadyKept");
    case "pending-full": return feedback("memoryPendingFull");
    case "formation-off": return feedback("memoryOff");
    case "suggestion-off": return feedback(error.details.scope === "project" ? "memoryProjectSuggestionsOff" : "memoryPersonalSuggestionsOff");
    default: return feedback(error.code === "memory.off" ? "memoryOff" : "memoryDenied");
  }
}

function memoryExecutors(reader: string, given: AgentActionClient["memory"], guarded: (run: GatewayToolRun) => ToolRunner, feedback: GatewayFeedback): Record<string, ToolRunner> {
  const available = () => { if (!given) throw toolFeedback(new ActionError("actions.forbidden", feedback("memoryOff"), { text_key: "common.error.forbidden" })); return given; };
  const without = (tool: string): never => { throw toolFeedback(new ActionError("actions.forbidden", feedback("memoryUnavailable", { tool }), { text_key: "common.error.forbidden" })); };
  const text = (value: unknown, field: string) => requireText(feedback, value, field);
  const receipt = <T extends { note?: Parameters<GatewayFeedback>[0] }>(result: T) =>
    result.note ? { ...result, note: feedback(result.note) } : result;
  // Only the authority's structured refusal reaches the next send. Keep the original code and cancellation semantics.
  const memoryTool = (run: GatewayToolRun) => guarded(async (...args) => {
    try { return await run(...args); }
    catch (error) {
      if (!(error instanceof ActionError) || !(error.code.startsWith("memory.") || error.code.startsWith("assistant."))) throw error;
      throw toolFeedback(new ActionError(error.code, memoryRefusal(error, feedback), {
        kind: error.kind, text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[error.kind ?? "invalid"], text_args: error.text_args,
      }));
    }
  });
  return {
    [MEMORY_TOOLS.remember]: memoryTool(async (args, { signal, dispatchWrite }, operation_id) => {
      const scope = args.scope === "project" ? "project" : args.scope === "personal" ? "personal" : args.scope === "character" ? "character" : null;
      if (!scope) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("memoryScope"), { text_key: "common.error.invalid" }));
      const kind = args.kind === undefined ? undefined : ["preference", "convention", "fact", "experience"].includes(String(args.kind)) ? args.kind as "preference" | "convention" | "fact" | "experience" : null;
      if (kind === null) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("memoryKind"), { text_key: "common.error.invalid" }));
      const expires = args.expires_at === undefined ? undefined : typeof args.expires_at === "string" ? Date.parse(args.expires_at) : Number.NaN;
      if (expires !== undefined && (!Number.isFinite(expires) || expires <= Date.now()))
        throw toolFeedback(new ActionError("actions.reference_invalid", feedback("memoryExpires"), { text_key: "common.error.invalid" }));
      const remember = available().remember ?? without(MEMORY_TOOLS.remember);
      const result = await dispatchWrite(MEMORY_TOOLS.remember, () => remember({ text: text(args.text, "text"), scope, said: text(args.said, "said"),
        ...(kind ? { kind } : {}), ...(args.replaces !== undefined ? { replaces: text(args.replaces, "replaces") } : {}),
        ...(expires === undefined ? {} : { expires_at: new Date(expires).toISOString() }) }, { signal, operation_id }));
      const applies = feedback(result.scope === "personal" ? "memoryPersonal" : result.scope === "project" ? "memoryProject" : "memoryCharacter");
      return JSON.stringify({ ...receipt(result), applies });
    }),
    // What is kept comes back as this tool's output only: it is not put into the Run's memory Context, so listing never counts as using them.
    [MEMORY_TOOLS.list]: memoryTool(async (args, { signal }, operation_id) => {
      const request = lookupPage(args);
      const memories = await available().list({ signal, operation_id });
      return JSON.stringify(pageByKey(memories, request, 40, memory => JSON.stringify([memory.scope, memory.memory_id]), reader, ["memories"]));
    }),
    [MEMORY_TOOLS.forget]: memoryTool(async (args, { signal, dispatchWrite }, operation_id) => {
      const forget = available().forget ?? without(MEMORY_TOOLS.forget);
      const result = await dispatchWrite(MEMORY_TOOLS.forget, () => forget(text(args.memory_id, "memory_id"), { signal, operation_id }));
      return JSON.stringify(receipt(result));
    }),
    // The person asking is the consent (user decision 61, their answer of 2026-12-05): it runs at once, as the person's own memory tools do.
    [MEMORY_TOOLS.erase]: memoryTool(async (args, { signal, dispatchWrite }, operation_id) => {
      const erase = available().erase ?? without(MEMORY_TOOLS.erase);
      const result = await dispatchWrite(MEMORY_TOOLS.erase, () => erase({ memory_id: text(args.memory_id, "memory_id"), passage: text(args.passage, "passage") }, { signal, operation_id }));
      return JSON.stringify(receipt(result));
    }),
    [MEMORY_TOOLS.propose]: memoryTool(async (args, { signal, dispatchWrite }, operation_id) => {
      const scope = args.scope === "project" ? "project" : args.scope === "personal" ? "personal" : null;
      if (!scope) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("suggestScope"), { text_key: "common.error.invalid" }));
      const propose = available().propose;
      if (!propose) throw toolFeedback(new ActionError("actions.forbidden", feedback("noProposal"), { text_key: "common.error.forbidden" }));
      const result = await dispatchWrite(MEMORY_TOOLS.propose, () => propose({ text: text(args.text, "text"), scope, why: text(args.why, "why"), applies: text(args.applies, "applies") }, { signal, operation_id }));
      return JSON.stringify(receipt(result));
    }),
  };
}

function capabilityDirectory(items: readonly ActionView[], total: number, next_cursor: string | null, gateway: Gateway, feedback: GatewayFeedback) {
  const capabilities: ReturnType<typeof describe>[] = [];
  const candidates = new Map<string, {
    plugin_uuid?: string;
    provider_id: string;
    name: string;
    summary?: string;
    capabilities: Array<{ capability_id: string; available: boolean }>;
  }>();
  for (const view of items) {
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
    ...(total === 0 ? { note: feedback("empty") } : {}),
  });
}

/** Stay inside this round's actual SDK observation limit. A cursor continues the same ordered catalog.
 * Do not declare tools while sizing a page: the model has not received those entries yet. */
function findCapabilityPage(views: readonly ActionView[], args: Record<string, unknown>, reader: string,
  gateway: Gateway, feedback: GatewayFeedback, results?: RoundReadResults) {
  const catalog = views.filter(view => view.action.audiences.includes("agent"));
  const request = lookupPage(args);
  const maxBytes = results?.maxBytes ?? DEFAULT_ASSISTANT_BUDGETS.observationBytes;
  const key = (view: ActionView) => JSON.stringify([view.availability.available ? 0 : 1, view.provider.provider_id, view.capability_id]);
  let page_size = request.page_size ?? Math.max(1, catalog.length);
  for (;;) {
    const { items, next_cursor } = pageByKey(catalog, { cursor: request.cursor }, page_size, key, reader, ["capabilities"]);
    const text = capabilityDirectory(items, catalog.length, next_cursor, gateway, feedback);
    const bytes = Buffer.byteLength(text);
    if (bytes <= maxBytes || !items.length) return { items, text };
    if (items.length === 1) {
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
    page_size = Math.max(1, Math.min(Math.ceil(items.length / 2), Math.floor(items.length * maxBytes / bytes)));
  }
}

/**
 * Why a named capability cannot run now, and what the round may do about it. Upgraded: the same capability at another
 * version may be used, with a fresh confirmation. An identity this round saw offered and that is gone was switched off
 * or removed on purpose: no stand-in. One it never saw is a wrong identity: a provider or version that offers nothing
 * under that name is said as such, with where the capability is offered.
 */
function notOffered(feedback: GatewayFeedback, views: readonly ActionView[], args: ExactActionReference, offered: ReadonlySet<string>): ActionError {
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

function parseCapability(feedback: GatewayFeedback, args: Record<string, unknown>): CapabilityArgs {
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
function gatewayInput(view: ActionView, args: CapabilityArgs): unknown {
  if (args.beside.length) throw new ActionError("actions.input_invalid", "Fields outside capability input", { text_key: "common.error.invalid" });
  return capabilityInput(view, args.input);
}

/** Whether the input as the gateway sends it passes the capability's own contract (the check dispatch does), running nothing. */
function fitsContract(client: AgentActionClient, view: ActionView, args: CapabilityArgs): () => Promise<boolean> {
  return async () => {
    if (!client.check) return false;
    try { await client.check({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, gatewayInput(view, args)); return true; }
    catch { return false; }
  };
}

/**
 * What the round is told when a capability refused its input, as the error to throw. Invalid arguments need the same
 * current contract for a suggestion as for a dispatched capability. An input the contract accepts was refused by its
 * owner (or an owner it calls) for a value in it: that owner's own reason goes on, bounded, since the contract would
 * only send the round back to reshaping an input that already fits it.
 */
async function inputRefusal(feedback: GatewayFeedback, error: unknown, view: ActionView, fits: () => Promise<boolean>): Promise<unknown> {
  const code = (error as { code?: string })?.code;
  if (code !== "actions.input_invalid") return error;
  if (error instanceof UnknownSkillHandle) return toolFeedback(new ActionError(error.code, feedback("skillHandle"), { text_key: "common.error.invalid" }));
  if (error instanceof ActionError && await fits()) return error;
  // Unknown Host exceptions are clipped to 240 characters by the SDK. Use its declared argument error so the
  // current contract survives into the next model turn; carry no user values or arbitrary exception text.
  return createPrologueError("TOOL_ARGUMENTS_INVALID", `${feedback("schema")}: ${JSON.stringify(actionSchemaForModel(view.action.input_schema))}. ${feedback("objectFields")}`);
}

/** Records what the Host refused a call with (`refusalOf`), by SDK call id, before the refusal crosses the runtime as words. */
export type GatewayRefusalRecorder = (callId: string | undefined, refusal: ToolFailureRecords[string]) => Promise<void>;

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

/** What the Host records of an error it refused a call with: the code and its sort. */
export function refusalOf(error: ActionError): ToolFailureRecords[string] {
  return { code: error.code, ...(error.kind ? { kind: error.kind } : {}) };
}

function guardGatewayTool(run: GatewayToolRun, feedback: GatewayFeedback, runSignal?: AbortSignal, reviews?: PrologueActionReviews, refused?: GatewayRefusalRecorder): ToolRunner {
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
          ? `${cutCharacters(reply, error.code.length + 2 + 600)} (${feedback("ownerRefused")})` : reply;
        throw createPrologueError(missing ? "HOST_CAPABILITY_MISSING" : "HOST_RESPONSE_INVALID", why);
      }
      throw error;
    } finally { reviews?.release(call.callId); }
  };
}

async function invokeGatewayAction(feedback: GatewayFeedback, client: AgentActionClient, args: CapabilityArgs, view: ActionView, execution: ActionToolExecution,
  review?: ReturnType<PrologueActionReviews["forCall"]>, pinnedRevisions?: ReadonlyMap<string, string>, results?: RoundReadResults): Promise<string> {
  try {
    const reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    const input = withPinnedKnowledgeRevision(reference, gatewayInput(view, args), pinnedRevisions, feedback);
    const { value: result, assertReadCurrent } = await execution.invoke(client, view, input, review);
    assertPinnedMaterialResult(reference, input, result, pinnedRevisions, feedback);
    return results ? results.encode(result, client, view, input, { callId: execution.callId, signal: execution.signal, assertReadCurrent }) : JSON.stringify(result) ?? "null";
  } catch (error) {
    throw await inputRefusal(feedback, error, view, fitsContract(client, view, args));
  }
}

/**
 * The Host's action gateway as one SDK pack: three tools instead of one per action.
 *
 * Every call reads the directory again, so what a round may use is what is offered now: an action switched off,
 * uninstalled or changed since the round began is refused, and one installed since is found. Reads run at once;
 * changes pass the Host's current permissions and any required review of their exact arguments.
 */
export function withPinnedKnowledgeRevision(
  reference: ExactActionReference,
  input: unknown,
  pinned: ReadonlyMap<string, string> | undefined,
  feedback: GatewayFeedback = feedbackFor(),
): unknown {
  if (!pinned?.size || !input || typeof input !== "object" || Array.isArray(input)) return input;
  const record = input as Record<string, unknown>;
  if (reference.capability_id === materialsActions.read.capability_id) {
    const rawRef = record.ref;
    if (!rawRef || typeof rawRef !== "object" || Array.isArray(rawRef)) return input;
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
  } else if (rawSubject && typeof rawSubject === "object" && !Array.isArray(rawSubject)) {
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
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const sub = ((input as { ref?: { subject?: { kind?: unknown; id?: unknown } } }).ref?.subject);
  if (!sub || typeof sub.kind !== "string" || typeof sub.id !== "string") return;
  const expected = pinned.get(`subject:${sub.kind}\u0000${sub.id}`);
  if (expected === undefined || !result || typeof result !== "object") return;
  const out = result as { state?: unknown; read_revision?: unknown };
  if (out.state === "changed" || (typeof out.read_revision === "string" && out.read_revision !== expected)) {
    throw toolFeedback(agentErrors.pinned_revision_mismatch(feedback("mixedRevision"), { key: "common.error.conflict" }));
  }
}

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
  if (!handles?.size || reference.provider_id !== SKILLS_PROVIDER_ID || !input || typeof input !== "object" || Array.isArray(input)) return input;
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

/**
 * Wrap an `AgentActionClient` with round-scoped skill handle translation on `check` and `invoke` ONLY
 * (never `offer`, so ephemeral per-round `sN` handles cannot persist into suggestion cards).
 */
export function withRoundSkillHandles(client: AgentActionClient, handles: ReadonlyMap<string, SkillSelection>): AgentActionClient {
  if (!handles.size) return client;
  const frozen = new Map<string, SkillSelection>([...handles].map(([handle, ref]) => [handle, structuredClone(ref)]));
  return {
    ...client,
    ...(client.check ? { check: (reference, input) => client.check!(reference, resolveSkillHandleInput(reference, input, frozen)) } : {}),
    invoke: (reference, input, ...args) => client.invoke(reference, resolveSkillHandleInput(reference, input, frozen), ...args),
  };
}

export function changeTool(timeoutMs: number) {
  const name = GATEWAY_TOOLS.change;
  return { executor: name, registration: { name, timeoutMs, effectKind: "external_send" as const, parameters: CAPABILITY_PARAMETERS,
    description: GATEWAY_GUIDES[name].description.body } };
}

function gatewayToolDefinitions(timeoutMs: number, concurrentRead: ReturnType<typeof declaredCapabilities>["concurrentRead"]) {
  // Even concurrent reads need fresh answers. Declaring them idempotent would replay an earlier result for the same arguments.
  const tool = (name: keyof typeof GATEWAY_GUIDES, parameters: Record<string, unknown>, effectKind: "read" | "external_send"): RoundTool => ({
    executor: name,
    registration: { name, description: GATEWAY_GUIDES[name].description.body, parameters, effectKind, timeoutMs,
      ...(name === GATEWAY_TOOLS.read ? { concurrentRead } : {}) },
  });
  return [
    tool(GATEWAY_TOOLS.find,
      { type: "object", properties: PAGE_REQUEST_PROPERTIES }, "read"),
    tool(GATEWAY_TOOLS.read, CAPABILITY_PARAMETERS, "read"),
    changeTool(timeoutMs),
    tool(GATEWAY_TOOLS.direct, CAPABILITY_PARAMETERS, "external_send"),
    tool(GATEWAY_TOOLS.suggest, SUGGEST_PARAMETERS, "external_send"),
    tool(DELEGATION_TOOLS.start,
      { type: "object", required: ["title", "brief", "acceptance"], properties: {
        title: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].title.body },
        brief: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].brief.body },
        acceptance: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].acceptance.body },
        materials: { type: "array", items: { type: "object", properties: { title: { type: "string" }, text: { type: "string" } }, required: ["title", "text"] }, description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].materials.body },
        character: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].character.body }, ...DELEGATE_REQUIREMENTS, ...DELEGATE_PLACEMENT,
      } }, "external_send"),
    tool(DELEGATION_TOOLS.check,
      { type: "object", properties: { report: { type: "object", description: GATEWAY_GUIDES[DELEGATION_TOOLS.check].report.body,
        required: ["work_id", "request_id", "run_id", "offset"], properties: { work_id: { type: "string" }, request_id: { type: "string" }, run_id: { type: "string" }, offset: { type: "integer", minimum: 0 }, length: { type: "integer", minimum: 1 } } }, work_ids: { type: "array", items: { type: "string" } }, wait_seconds: { type: "integer", minimum: 0, maximum: MAX_DELEGATE_WAIT_SECONDS } } }, "read"),
    tool(DELEGATION_TOOLS.follow,
      { type: "object", required: ["work_id", "text"], properties: { work_id: { type: "string" }, text: { type: "string" } } }, "external_send"),
    tool(DELEGATION_TOOLS.stop,
      { type: "object", required: ["work_id"], properties: { work_id: { type: "string" } } }, "external_send"),
    tool(DELIVERY_TOOLS.report, DELIVERY_REPORT, "external_send"),
    tool(MEMORY_TOOLS.remember,
      { type: "object", required: ["text", "scope", "said"], properties: {
        text: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.remember].text.body },
        scope: { type: "string", enum: ["personal", "project", "character"], description: GATEWAY_GUIDES[MEMORY_TOOLS.remember].scope.body },
        said: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.remember].said.body },
        kind: { type: "string", enum: ["preference", "convention", "fact", "experience"], description: GATEWAY_GUIDES[MEMORY_TOOLS.remember].kind.body },
        replaces: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.remember].replaces.body },
        expires_at: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.remember].expires.body },
      } }, "external_send"),
    tool(MEMORY_TOOLS.list,
      { type: "object", properties: PAGE_REQUEST_PROPERTIES }, "read"),
    tool(MEMORY_TOOLS.forget,
      { type: "object", required: ["memory_id"], properties: { memory_id: { type: "string" } } }, "external_send"),
    tool(MEMORY_TOOLS.erase,
      { type: "object", required: ["memory_id", "passage"], properties: { memory_id: { type: "string" },
        passage: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.erase].passage.body } } }, "external_send"),
    tool(MEMORY_TOOLS.propose,
      { type: "object", required: ["text", "scope", "why", "applies"], properties: {
        text: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.propose].text.body },
        scope: { type: "string", enum: ["personal", "project"], description: GATEWAY_GUIDES[MEMORY_TOOLS.propose].scope.body },
        why: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.propose].why.body },
        applies: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.propose].applies.body },
      } }, "external_send"),
  ];
}

export function changeExecutor(gateway: Gateway, feedback: GatewayFeedback, runSignal: AbortSignal | undefined,
  authority: PrologueActionReviews | ((args: CapabilityArgs) => Promise<ActionView>), refused?: GatewayRefusalRecorder, results?: RoundReadResults): ToolRunner {
  return guardGatewayTool(async (args, execution) => {
    if (!gateway.operate) throw toolFeedback(new ActionError("actions.forbidden", feedback("readOnly"), { text_key: "common.error.forbidden" }));
    const parsed = parseCapability(feedback, args);
    if (typeof authority === "function") return invokeGatewayAction(feedback, gateway.client, parsed, await authority(parsed), execution);
    const held = authority.forCall(execution.callId, GATEWAY_TOOLS.change, args);
    await held.control.beforeEffect(); held.control.assertCurrent();
    return invokeGatewayAction(feedback, gateway.client, parsed, held.view, execution, held, undefined, actionReads(held.view) ? results : undefined);
  }, feedback, runSignal, typeof authority === "function" ? undefined : authority, refused);
}

/** One pack for the Host capability directory, re-read for each operation. Every change keeps its exact review. */
export function prologueActionGateway(
  gateway: Gateway,
  timeoutMs = Number.MAX_SAFE_INTEGER,
  runSignal?: AbortSignal,
  reviews?: PrologueActionReviews,
  pinnedRevisions?: ReadonlyMap<string, string>,
  refused?: GatewayRefusalRecorder,
  results?: RoundReadResults,
) {
  // Capability ids this round has seen offered (found or used), which the round's replies do not show the person.
  const reader = globalThis.crypto.randomUUID(); // The gateway and its authenticated client belong to this round.
  const known = new Set<string>();
  // Exact identities this round has seen offered: one missing later was taken away, not guessed.
  const offered = new Set<string>();
  const declared = declaredCapabilities(gateway);
  const feedback = gateway.feedback ?? feedbackFor();
  const guarded = (run: GatewayToolRun) => guardGatewayTool(run, feedback, runSignal, reviews, refused);
  const current = async (args: CapabilityArgs, write: boolean): Promise<ActionView> => {
    const view = await exactBoundActionView(gateway.client, { capability_id: args.capability_id, provider_id: args.provider_id });
    if (!view || !view.action.audiences.includes("agent")) {
      const views = await gateway.client.discover();
      throw notOffered(feedback, views, args, offered);
    }
    known.add(view.capability_id); offered.add(offeredKey(view)); declared.note(view);
    if (!view.availability.available) throw unavailableAction(view, view.availability);
    const reads = actionReads(view);
    if (write && reads) throw toolFeedback(new ActionError("actions.gateway_mismatch", feedback("readRequired"), { text_key: "common.error.invalid" }));
    if (!write && !reads) throw toolFeedback(new ActionError("actions.gateway_mismatch", feedback("changeRequired"), { text_key: "common.error.invalid" }));
    return view;
  };
  const executors: Record<string, ToolRunner> = {
    [GATEWAY_TOOLS.find]: guarded(async args => {
      const page = findCapabilityPage(await gateway.client.discover(), args, reader, gateway, feedback, results);
      for (const view of page.items) {
        known.add(view.capability_id); offered.add(offeredKey(view)); declared.note(view);
      }
      return page.text;
    }),
    [GATEWAY_TOOLS.read]: guarded(async (args, execution) => {
      const parsed = parseCapability(feedback, args);
      return invokeGatewayAction(feedback, gateway.client, parsed, await current(parsed, false), execution, undefined, pinnedRevisions, results);
    }),
    // A proposal for the person: recorded by the caller, checked against the capability as it is now; runs nothing.
    [GATEWAY_TOOLS.suggest]: guarded(async (args, { signal, dispatchWrite }) => {
      if (!gateway.client.offer) throw toolFeedback(new ActionError("actions.forbidden", feedback("noOffer"), { text_key: "common.error.forbidden" }));
      // The button's own words sit beside the identity; anything else there is refused with the capability's contract.
      const { title: _title, summary: _summary, editable: _editable, missing: _missing, ...call } = args;
      const parsed = parseCapability(feedback, call);
      const candidate = await exactBoundActionView(gateway.client, { capability_id: parsed.capability_id, provider_id: parsed.provider_id });
      const view = candidate?.action.audiences.includes("agent") ? candidate : undefined;
      const blocked = view && !view.availability.available ? view.availability : undefined;
      if (!view || blocked) {
        if (view && blocked?.code === "actions.model_required") throw unavailableAction(view, blocked);
        throw toolFeedback(new ActionError("actions.unavailable", feedback("offerGone"), { text_key: "common.error.unavailable" }));
      }
      try {
        const offer = { ...offerWords(args, feedback),
          reference: { capability_id: view.capability_id, provider_id: view.provider.provider_id }, input: gatewayInput(view, parsed) };
        const recorded = await dispatchWrite(GATEWAY_TOOLS.suggest, () => gateway.client.offer!(offer, signal))
          .catch(error => { throw actionClientFailure(view, error); });
        return JSON.stringify({ offered: recorded.offer_id, note: feedback("offered") });
      } catch (error) { throw await inputRefusal(feedback, error, view, fitsContract(gateway.client, view, parsed)); }
    }),
    ...delegationExecutors(gateway.client.delegate, guarded, feedback),
    ...deliveryExecutors(gateway.client.deliver, guarded, feedback),
    ...memoryExecutors(reader, gateway.client.memory, guarded, feedback),
    [GATEWAY_TOOLS.change]: changeExecutor(gateway, feedback, runSignal, reviews ?? (args => current(args, true)), refused, results),
    // A change that says how it is undone, which the person lets run without asking: it runs now and can be taken back.
    [GATEWAY_TOOLS.direct]: guarded(async (args, execution) => {
      if (!gateway.operate) throw toolFeedback(new ActionError("actions.forbidden", feedback("readOnly"), { text_key: "common.error.forbidden" }));
      const parsed = parseCapability(feedback, args);
      const held = reviews?.forCall(execution.callId, GATEWAY_TOOLS.direct, args);
      const view = held?.view ?? await current(parsed, true);
      if (!mayRunDirect(view, gateway.client.direct?.(view))) throw toolFeedback(new ActionError("actions.gateway_mismatch", feedback("directDenied"), { text_key: "common.error.invalid" }));
      await held?.control.beforeEffect();
      held?.control.assertCurrent();
      const output = await invokeGatewayAction(feedback, gateway.client, parsed, view, execution, held);
      return JSON.stringify({ result: JSON.parse(output), note: feedback("undo") });
    }),
  };
  const tools: RoundTool[] = [...gatewayToolDefinitions(timeoutMs, declared.concurrentRead)];
  const report = gateway.report;
  if (report) {
    const { input_schema, execution } = report.view.action;
    const parameters = actionSchemaForModel(input_schema);
    const wrapped = parameters.type !== "object";
    tools.push({ executor: ROUND_REPORT_TOOL, registration: { name: ROUND_REPORT_TOOL, description: actionDescription(report.view),
      parameters: wrapped ? { type: "object", properties: { input: parameters }, required: ["input"] } : parameters,
      effectKind: "external_send", timeoutMs: Math.min(timeoutMs, execution?.timeout_ms ?? timeoutMs) } });
    executors[ROUND_REPORT_TOOL] = guarded(async (args, { signal, dispatchWrite }) =>
      JSON.stringify(await dispatchWrite(ROUND_REPORT_TOOL, () => report.submit(wrapped ? args.input : args, signal))) ?? "null");
  }
  // Dynamic tools belong to this session and every bound one reaches the model, so only the offered ones are bound.
  // Each executor still enforces its own role restrictions.
  const roundTools: readonly RoundTool[] = tools.filter(one => toolOffered(one.registration.name, gateway));
  const names = roundTools.map(one => one.registration.name);
  return { tools: roundTools, executors, names, known, offered, effects: declared.effects, declare: declared.note, parameterBranches: declared.parameterBranches };
}

/** What a sub-task's result must satisfy, item by item (specs/proactive-assistant §7.3.1): hung on the sub-task's own object where the work has a project. */
const DELEGATE_REQUIREMENTS = {
  requirements: { type: "array", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].requirements.body,
    items: { type: "object", required: ["statement"], properties: { statement: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].statement.body }, expected: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].expected.body }, requires_person: { type: "boolean" } } } },
} as const;

/** The delivery report's declaration: no field names the object, the version or the round (S-assistant-delivery-own-object). */
const DELIVERY_REPORT = { type: "object", required: ["summary", "checks"], properties: {
    summary: { type: "string", description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].summary.body },
    touched: { type: "array", items: { type: "string" }, description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].touched.body },
    checks: { type: "array", minItems: 1, items: { type: "object", required: ["requirement_id", "verdict", "method", "observed"], properties: {
      requirement_id: { type: "string" }, verdict: { enum: ["supports", "contradicts"] }, method: { type: "string", description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].method.body }, observed: { type: "string", description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].observed.body },
      hands_on: { type: "boolean", description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].hands.body },
      artifacts: { type: "array", items: ARTIFACT_REFERENCE_SCHEMA, description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].artifacts.body },
      command_call_ids: { type: "array", items: { type: "string" }, description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].commands.body } } } },
  },
};

/** Where a sub-task belongs on the work line (specs/work-line §5): an event there, an event of its own, or neither. */
const DELEGATE_PLACEMENT = {
  for_event: { type: "object", required: ["kind", "id"], properties: { kind: { type: "string" }, id: { type: "string" } }, description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].event.body },
  track: { type: "boolean", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].track.body },
} as const;

function requireText(feedback: GatewayFeedback, value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("text", { field }), { text_key: "common.error.invalid" }));
  return value.trim();
}

// Only host-owned delegation tools can select these refusal prompts. Keep the original code
// for the action receipt. Display titles and diagnostics cannot select instructions.
function delegationTool<Port>(given: Port | undefined, guarded: (run: GatewayToolRun) => ToolRunner,
  feedback: GatewayFeedback, unavailable: "noDelivery" | "noDelegate") {
  return (run: (port: NonNullable<Port>, ...args: Parameters<GatewayToolRun>) => Promise<string>) =>
    guarded(async (...args) => {
      if (!given) throw toolFeedback(new ActionError("actions.forbidden", feedback(unavailable), { text_key: "common.error.forbidden" }));
      try { return await run(given, ...args); }
      catch (error) {
        if (!(error instanceof ActionError) || !isDelegationRefusal(error.details?.reason)) throw error;
        const limit = error.details.limit;
        const message = feedback(error.details.reason, typeof limit === "number" ? { limit } : undefined);
        throw toolFeedback(new ActionError(error.code, message, {
          kind: error.kind, text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[error.kind ?? "invalid"], text_args: error.text_args,
        }));
      }
    });
}

/** The delivery owner identifies the object, version and round. */
function deliveryExecutors(given: Gateway["client"]["deliver"], guarded: (run: GatewayToolRun) => ToolRunner, feedback: GatewayFeedback): Record<string, ToolRunner> {
  const ids = (value: unknown, field: string) => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("idList", { field }), { text_key: "common.error.invalid" }));
    return value.map((item, index) => requireText(feedback, item, `${field}[${index}]`));
  };
  const tool = delegationTool(given, guarded, feedback, "noDelivery");
  return {
    [DELIVERY_TOOLS.report]: tool(async (delivery, args, { signal, dispatchWrite }) => {
      // The object, the version and the round are the Host's to name (S-assistant-delivery-own-object): the tool's declared input has no
      // field for any of them, the runtime refuses a call that carries one, and nothing below reads one.
      if (!Array.isArray(args.checks) || !args.checks.length) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("checks"), { text_key: "common.error.invalid" }));
      const checks = args.checks.map((raw, index) => {
        const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>, at = `checks[${index}]`;
        if (item.verdict !== "supports" && item.verdict !== "contradicts") throw toolFeedback(new ActionError("actions.reference_invalid", feedback("verdict", { at }), { text_key: "common.error.invalid" }));
        const artifacts = item.artifacts === undefined ? undefined : Array.isArray(item.artifacts) ? item.artifacts.map((one, place) => {
          const artifact = (one && typeof one === "object" ? one : {}) as Record<string, unknown>;
          if (!isUuid(artifact.version_uuid)) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("version", { at, place }), { text_key: "common.error.invalid" }));
          return { version_uuid: artifact.version_uuid };
        }) : (() => { throw toolFeedback(new ActionError("actions.reference_invalid", feedback("artifacts", { at }), { text_key: "common.error.invalid" })); })();
        const calls = ids(item.command_call_ids, `${at}.command_call_ids`);
        return { requirement_id: requireText(feedback, item.requirement_id, `${at}.requirement_id`), verdict: item.verdict as "supports" | "contradicts", method: requireText(feedback, item.method, `${at}.method`), observed: requireText(feedback, item.observed, `${at}.observed`),
          ...(item.hands_on === true ? { hands_on: true } : {}), ...(artifacts?.length ? { artifacts } : {}), ...(calls?.length ? { command_call_ids: calls } : {}) };
      });
      const touched = ids(args.touched, "touched");
      const [standing, recorded] = await dispatchWrite(DELIVERY_TOOLS.report, () => delivery.report({
        summary: requireText(feedback, args.summary, "summary"), ...(touched ? { touched } : {}), checks,
      }, signal));
      const note = feedback("deliveryRecorded", { recorded, skipped: checks.length - recorded });
      return JSON.stringify({ delivery: { ...standing, note } });
    }),
  };
}

/** The delegation tools, each a thin call into the caller's delegation (which owns limits and the works themselves). */
function delegationExecutors(given: Gateway["client"]["delegate"], guarded: (run: GatewayToolRun) => ToolRunner, feedback: GatewayFeedback): Record<string, ToolRunner> {
  const tool = delegationTool(given, guarded, feedback, "noDelegate");
  const receipt = (work: AgentDelegatedWork) => work.taken_back ? { ...work, note: feedback("delegateTakenBack") } : work;
  return {
    [DELEGATION_TOOLS.start]: tool(async (delegate, args, { signal, dispatchWrite }) => {
      // Passed whole: the delegation says when there are too many, and each text keeps the rule for brought text where it lands.
      const materials = Array.isArray(args.materials) ? args.materials.flatMap(item => item && typeof item === "object" && typeof (item as { title?: unknown }).title === "string" && typeof (item as { text?: unknown }).text === "string"
        ? [{ title: (item as { title: string }).title, text: (item as { text: string }).text }] : []) : [];
      const character = typeof args.character === "string" && args.character.trim() ? args.character.trim() : undefined;
      const event = args.for_event as { kind?: unknown; id?: unknown } | undefined;
      const for_event = event && typeof event === "object" ? { kind: requireText(feedback, event.kind, "for_event.kind"), id: requireText(feedback, event.id, "for_event.id") } : undefined;
      if (for_event && args.track === true) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("event"), { text_key: "common.error.invalid" }));
      if (args.requirements !== undefined && !Array.isArray(args.requirements)) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("requirements"), { text_key: "common.error.invalid" }));
      const requirements = ((args.requirements as unknown[] | undefined) ?? []).map((raw, index) => {
        const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        return { statement: requireText(feedback, item.statement, `requirements[${index}].statement`), ...(item.expected === undefined ? {} : { expected: requireText(feedback, item.expected, `requirements[${index}].expected`) }), ...(item.requires_person === true ? { requires_person: true } : {}) };
      });
      const started = await dispatchWrite(DELEGATION_TOOLS.start, () => delegate.start({ title: requireText(feedback, args.title, "title"), brief: requireText(feedback, args.brief, "brief"), acceptance: requireText(feedback, args.acceptance, "acceptance"), ...(materials.length ? { materials } : {}), ...(character ? { character } : {}),
        ...(for_event ? { for_event } : {}), ...(args.track === true ? { track: true } : {}), ...(requirements.length ? { requirements } : {}) }, signal));
      return JSON.stringify({ delegated: receipt(started), ...(started.taken_back ? {} : { note: feedback("delegated") }) });
    }),
    [DELEGATION_TOOLS.check]: tool(async (delegate, args, { signal }) => {
      if (args.report !== undefined) {
        const report = args.report as { work_id?: unknown; request_id?: unknown; run_id?: unknown; offset?: unknown; length?: unknown } | null;
        if (!report || typeof report.work_id !== "string" || typeof report.request_id !== "string" || typeof report.run_id !== "string" || typeof report.offset !== "number" || report.length !== undefined && typeof report.length !== "number") throw toolFeedback(new ActionError("actions.input_invalid", feedback("reportRange"), { text_key: "common.error.invalid" }));
        if (!delegate.readReport) throw toolFeedback(new ActionError("actions.unavailable", feedback("noReport"), { text_key: "common.error.unavailable" }));
        return JSON.stringify(await delegate.readReport({ work_id: report.work_id, request_id: report.request_id, run_id: report.run_id, offset: report.offset, ...(report.length === undefined ? {} : { length: report.length }) }, signal));
      }
      const ids = Array.isArray(args.work_ids) ? args.work_ids.filter((id): id is string => typeof id === "string") : undefined;
      const wait = typeof args.wait_seconds === "number" ? Math.max(0, Math.min(MAX_DELEGATE_WAIT_SECONDS, Math.floor(args.wait_seconds))) * 1000 : 0;
      const works = await delegate.status({ ...(ids ? { work_ids: ids } : {}), wait_ms: wait }, signal);
      return JSON.stringify({ works: works.map(receipt) });
    }),
    [DELEGATION_TOOLS.follow]: tool(async (delegate, args, { signal, dispatchWrite }) => JSON.stringify({ work: receipt(await dispatchWrite(DELEGATION_TOOLS.follow,
      () => delegate.follow_up(requireText(feedback, args.work_id, "work_id"), requireText(feedback, args.text, "text"), signal))) })),
    [DELEGATION_TOOLS.stop]: tool(async (delegate, args, { signal, dispatchWrite }) => JSON.stringify({ work: receipt(await dispatchWrite(DELEGATION_TOOLS.stop,
      () => delegate.stop(requireText(feedback, args.work_id, "work_id"), signal))) })),
  };
}

/** A suggestion's own words beside its action: the button, what clicking does, what the person may adjust and what is still missing. */
export function offerWords(args: Record<string, unknown>, feedback: GatewayFeedback): Pick<AgentActionOffer, "title" | "summary" | "editable" | "missing"> {
  const text = (value: unknown, field: string, max: number) => { if (typeof value !== "string" || !value.trim() || value.length > max) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("offerLength", { field, max }), { text_key: "common.error.invalid" })); return value.trim(); };
  const editable = Array.isArray(args.editable) ? args.editable.filter((item): item is string => typeof item === "string").slice(0, 20) : undefined;
  const missing = Array.isArray(args.missing) ? args.missing.flatMap(item => item && typeof item === "object" && typeof (item as { field?: unknown }).field === "string" && typeof (item as { question?: unknown }).question === "string"
    ? [{ field: (item as { field: string }).field, question: (item as { question: string }).question.slice(0, 300) }] : []).slice(0, 10) : undefined;
  return { title: text(args.title, "title", 40), summary: text(args.summary, "summary", 600), ...(editable?.length ? { editable } : {}), ...(missing?.length ? { missing } : {}) };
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
    const views = listed ?? (offered?.has(identityKey(parsed)) ? [] : await gateway.client.discover());
    const gone = notOffered(feedback, views, parsed, offered ?? new Set());
    return refusal(gone.code, gone.message);
  }
  known?.add(view.capability_id); offered?.add(offeredKey(view));
  gateway.declare?.(view);
  if (!view.availability.available) { report?.("unavailable"); return refusal(view.availability.code, `${actionReasonForModel(view.provider, view.availability)}. ${feedback("unavailable")}`); }
  const reads = actionReads(view);
  if (isGatewayChange(toolName) && reads && !(toolName === GATEWAY_TOOLS.change && review && accountPostQuery(view))) return refusal("actions.gateway_mismatch", feedback("readRequired"));
  if (toolName === GATEWAY_TOOLS.direct && !mayRunDirect(view, gateway.client.direct?.(view))) return refusal("actions.gateway_mismatch", feedback("directDenied"));
  if (toolName === GATEWAY_TOOLS.read && !reads) return refusal("actions.gateway_mismatch", feedback("changeRequired"));
  // The same validation dispatch will do, before anyone is asked to approve an input that cannot run.
  const sent = capabilityInput(view, parsed.input);
  try {
    if (isGatewayChange(toolName) && review) await review.calls.prepare(review.origin, toolName, input, view, gatewayInput(view, parsed), gateway.client, toolName === GATEWAY_TOOLS.direct);
    else await gateway.client.check?.({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, gatewayInput(view, parsed));
  }
  catch (cause) {
    if (cause instanceof ActionError && cause.code === "actions.gateway_mismatch" && accountPostQuery(view))
      return refusal(cause.code, feedback("accountReadFirst"));
    const error = actionClientFailure(view, cause);
    if (error instanceof ActionError && error.code !== "actions.input_invalid") {
      if (["assistant.action_revoked", "actions.missing"].includes(error.code)) report?.("unavailable");
      return { code: error.code, why: modelActionFailure(error) };
    }
    if (error instanceof UnknownSkillHandle) return refusal(error.code, feedback("skillHandle"));
    const kind = sent === null ? "null" : Array.isArray(sent) ? "array" : typeof sent;
    // What arrived, briefly, so the next attempt corrects the shape instead of repeating it.
    const excerpt = cutCharacters(JSON.stringify(sent) ?? "undefined", 160);
    // Misplaced fields are not part of input. Reporting the substituted empty object here is misleading.
    const placement = parsed.beside.length ? `${parsed.beside.join(", ")} ${feedback("misplaced")}.` : undefined;
    // The value at the place the contract names: the excerpt alone may stop before it, and the model then blames the transport.
    const at = cause instanceof ActionError && cause.code === "actions.input_invalid" ? cause.details?.instance_path : undefined;
    const found = typeof at === "string" && at.startsWith("/") ? at.split("/").slice(1).reduce<unknown>((inner, segment) => {
      const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
      return inner && typeof inner === "object" && Object.hasOwn(inner, key) ? (inner as Record<string, unknown>)[key] : undefined;
    }, sent) : undefined;
    const named = at && found !== undefined ? ` ${JSON.stringify(at)} — ${feedback("sent", { kind: Array.isArray(found) ? "array" : typeof found })} ${cutCharacters(JSON.stringify(found), 120)}.` : "";
    const received = placement ?? `(${feedback("sent", { kind })}: ${excerpt}).${named}`;
    const fields = cause instanceof ActionError ? refusedFields(cause) : undefined;
    return { ...refusal("actions.input_invalid",
      `${feedback("invalidInput")} ${received} ${feedback("schema")}: ${JSON.stringify(actionSchemaForModel(view.action.input_schema))}`), ...(fields?.length ? { fields } : {}) };
  }
  return null;
}

interface ReadableProperty { title?: string; description?: string; properties?: Record<string, ReadableProperty> }

/** A yes/no or a list of names reads in words; any other value is shown as the data it is. */
function valueWords(value: unknown): AgentReviewWords | undefined {
  if (typeof value === "boolean") return [{ owner: "workbench", key: value ? "common.generated.yes" : "common.generated.no" }];
  if (Array.isArray(value) && value.every(item => typeof item === "string")) {
    return [{ owner: "workbench", key: "common.generated.formatted", args: textArgs({ value: listArg(value) }) }];
  }
  return undefined;
}
const reviewValue = (key: string, value: unknown, declared?: ReadableProperty) =>
  actionFieldValue(key, value, declared, tryUiText) || JSON.stringify(value) || "";

const INPUT_KEYS = {
  title: "workbench.assistant-review.field.title",
  name: "workbench.assistant-review.field.name",
  text: "workbench.assistant-review.field.text",
  body: "workbench.assistant-review.field.body",
  content: "workbench.assistant-review.field.content",
  notes: "workbench.assistant-review.field.notes",
  note: "workbench.assistant-review.field.note",
  description: "workbench.assistant-review.field.description",
  summary: "workbench.assistant-review.field.summary",
  kind: "workbench.assistant-review.field.kind",
  type: "workbench.assistant-review.field.type",
  status: "workbench.assistant-review.field.status",
  priority: "workbench.assistant-review.field.priority",
  category_id: "workbench.assistant-review.field.category_id",
  tags: "workbench.assistant-review.field.tags",
  url: "workbench.assistant-review.field.url",
  date: "workbench.assistant-review.field.date",
  start_date: "workbench.assistant-review.field.start_date",
  end_date: "workbench.assistant-review.field.end_date",
  due_date: "workbench.assistant-review.field.due_date",
  start_time: "workbench.assistant-review.field.start_time",
  end_time: "workbench.assistant-review.field.end_time",
  time_zone: "workbench.assistant-review.field.time_zone",
  starts_at: "workbench.assistant-review.field.starts_at",
  ends_at: "workbench.assistant-review.field.ends_at",
  remind_at: "workbench.assistant-review.field.remind_at",
  expected_revision: "workbench.assistant-review.field.expected_revision",
  expected_version: "workbench.assistant-review.field.expected_version",
  id: "workbench.assistant-review.field.id",
  item: "workbench.assistant-review.field.item",
  markdown: "workbench.assistant-review.field.markdown",
  folder_id: "workbench.assistant-review.field.folder_id",
  project_id: "workbench.assistant-review.field.project_id",
  starred: "workbench.assistant-review.field.starred",
} as const satisfies Record<keyof typeof COMMON_ACTION_FIELD_KEYS, `workbench.assistant-review.field.${string}`>;

function inputField(key: string, value: unknown, declared?: ReadableProperty): AgentToolReviewField {
  const label = actionFieldLabelSource(key, declared), words = valueWords(value);
  return { key: label.defaultKey ?? key, label_text: [label.defaultKey ? reviewText(INPUT_KEYS[label.defaultKey]) : label.label],
    value: cutWithEllipsis(reviewValue(key, value, declared), 4000, { prefixLength: 4000 }),
    ...(words ? { value_text: words } : {}), ...(typeof value === "string" ? { subject: true } : {}) };
}

/** Bookkeeping a person does not decide: the card itself is the confirmation, and the retry key means nothing to them. */
const BOOKKEEPING_FIELDS = new Set(["idempotency_key", "user_confirmed"]);

/** The input as a person reads it: each field by its declared title, text as text; the exact JSON stays a field of its own. */
export function inputFields(schema: Record<string, unknown>, input: unknown): AgentToolReviewField[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    const words = valueWords(input);
    return [reviewField("content", { value: reviewValue("", input), ...(words ? { value_text: words } : {}) })];
  }
  const properties = (schema.properties && typeof schema.properties === "object" ? schema.properties : {}) as Record<string, ReadableProperty>;
  // Each supplied business value stays visible, except the two bookkeeping fields.
  return Object.entries(input as Record<string, unknown>).flatMap(([key, value]) => {
    if (value === undefined || BOOKKEEPING_FIELDS.has(key)) return [];
    // One level of nesting reads field by field, as the person would name them.
    if (value && typeof value === "object" && !Array.isArray(value) && (value as { type?: unknown }).type !== "doc") {
      const children = Object.entries(value);
      if (children.length) return children.flatMap(([child, inner]) => inner === undefined || BOOKKEEPING_FIELDS.has(child)
        ? [] : [inputField(child, inner, properties[key]?.properties?.[child])]);
    }
    return [inputField(key, value, properties[key])];
  });
}

/** The readable review for a requested change: which capability, from whom, what it does, with the exact input. */
export function gatewayReview(input: string, view: ActionView, tool: string = GATEWAY_TOOLS.change, accountSelection?: ServiceSelection) {
  const args = JSON.parse(input) as Record<string, unknown>;
  const parsed = parseCapability(feedbackFor(), args);
  return actionToolReview(view, tool, gatewayInput(view, parsed), accountSelection);
}

/** Both the round's fixed tools and its searchable gateway present the view held for the original proposal. */
export function actionToolReview(view: ActionView, tool: string, sent: unknown, accountSelection?: ServiceSelection) {
  const effect = view.action.effect;
  const review = view.action.agent_scenario?.review;
  const proposal = sent && typeof sent === 'object' && !Array.isArray(sent) ? sent as Record<string, unknown> : {};
  const pluginReview = review && { kind: review.kind, title: review.title, fields: review.fields.flatMap(({ field, label }) =>
    typeof proposal[field] === 'string' ? [{ label, value: proposal[field] }] : []) };
  const delivery = accountSelection?.delivery;
  const summary_text = [view.provider.title, view.action.title, accountSelection?.label].filter(Boolean).flatMap((part, index) => index ? [" · ", part!] : [part!]);
  return { kind: "tool-operation", tool, summary_text, ...(pluginReview ? { plugin_review: pluginReview } : {}), fields: [
    reviewField("effect", { value_text: [reviewText(effect === "read" ? "workbench.assistant-review.value.scoped-query"
      : isIrreversible(effect) ? "workbench.assistant-review.value.irreversible" : "workbench.assistant-review.value.reversible")] }),
    ...delivery ? [
      reviewField("site", { value: [delivery.method + " " + delivery.url, ...Object.entries(delivery.headers ?? {}).map(([key, value]) => key + ": " + value)].join("\n"), format: "exact" }),
      reviewField("content", { value: typeof delivery.content === "string" ? delivery.content : JSON.stringify(delivery.content, null, 2), format: "exact" }),
    ] : inputFields(view.action.input_schema, sent),
    reviewField("exact-arguments", { value: JSON.stringify(sent, null, 2), format: "exact" }),
    reviewField("capability", { value: `${view.action.description} (${view.capability_id}, ${view.provider.provider_id})`, format: "exact" }),
  ] } satisfies AgentToolOperationReviewDocument;
}

