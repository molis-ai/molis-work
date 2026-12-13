import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { TEXT_READ_UNITS } from "@molis-ai/molis-work-contracts/text-range";
import { pageSize, PAGE_REQUEST_PROPERTIES, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { listArg, textArgs, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageByKey } from "@molis-ai/molis-work-plugin-sdk";
import { randomUUID } from "node:crypto";
import { createPrologueError, type EffectOrigin, type ScenarioPack, type ToolRunner } from "@prologue/sdk";
import { isIrreversible, ActionError, type ServiceSelection, type COMMON_ACTION_FIELD_KEYS, actionFieldLabelSource, actionFieldValue, exactBoundActionView, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { agentErrors } from "../errors.js";
import { presentToolReview, reviewField, reviewText, type ToolReviewField } from "../review-presentation.js";
import type { AgentActionClient, AgentActionOffer, AgentFrozenRole, AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";
import { runActionTool, type ActionToolExecution } from "./prologue-action-invocation.js";
import { accountPostQuery, actionReads, mayRunDirect, CAPABILITY_PARAMETERS, declaredCapabilities, SUGGEST_PARAMETERS } from "./prologue-gateway-declared.js";
import { STEP_PROGRESS_TOOL } from "../execution-plan.js";

export const GATEWAY_TOOLS = { find: "find-capabilities", read: "read-capability", change: "change-capability", suggest: "suggest-action", direct: "change-reversible" } as const;
/** SDK children get ordinary capabilities under their own execution, never Work/delegation/memory closures. */
export function businessChildTools(parentNames: readonly string[], execution: string): string[] {
  const allowed: readonly string[] = execution === "operate" ? Object.values(GATEWAY_TOOLS) : [GATEWAY_TOOLS.find, GATEWAY_TOOLS.read];
  return parentNames.filter(name => allowed.includes(name));
}
/** Tools for handing sub-tasks to separate works, present only where the caller offers delegation. */
export const DELEGATION_TOOLS = { start: "delegate-work", check: "check-delegated-work", follow: "follow-up-delegated-work", stop: "stop-delegated-work" } as const;
/** A delegated work's report of what it delivers against its requirements, present only where it was handed some. */
export const DELIVERY_TOOLS = { report: "report-delivery" } as const;
/** This tool has exactly one target, fixed by the plugin that started the read-only round. */
const ROUND_REPORT_TOOL = "report-round";
/** The person's memory, present only where the caller lets this round form memories. */
export const MEMORY_TOOLS = { remember: "remember", list: "list-memories", forget: "forget-memory", erase: "erase-from-memory", propose: "suggest-memory" } as const;
const PACK_ID = "molis-action-gateway";
/**
 * Tools that record something (a suggestion, a work, a memory) under the Host's own rules and limits, so the person is
 * not asked again for each call. They are not reads: the runtime may start a read before the model has finished
 * speaking and may later fold its old output into "call it again", and neither is right for something that happened.
 * The Runtime lets exactly these run with an allow rule (prologue-node.ts); every capability change still asks.
 */
export const HOST_GOVERNED_TOOLS: readonly string[] = [GATEWAY_TOOLS.suggest, DELEGATION_TOOLS.start, DELEGATION_TOOLS.follow, DELEGATION_TOOLS.stop, DELIVERY_TOOLS.report, ROUND_REPORT_TOOL, STEP_PROGRESS_TOOL,
  MEMORY_TOOLS.remember, MEMORY_TOOLS.forget, MEMORY_TOOLS.erase, MEMORY_TOOLS.propose];
function lookupPage(args: Record<string, unknown>): PageRequest {
  if (args.cursor != null && typeof args.cursor !== "string") throw new ActionError("actions.input_invalid", "cursor");
  return { cursor: args.cursor, ...(args.page_size !== undefined ? { page_size: pageSize(args.page_size, 1) } : {}) };
}

export const isGatewayChange = (name: string) => name === GATEWAY_TOOLS.change || name === GATEWAY_TOOLS.direct;

type Gateway = NonNullable<AgentFrozenRole["action_gateway"]> & { declare?(view: ActionView): void };
/** `beside`: any other fields written next to the identity, which are not the capability's input. */
interface CapabilityArgs { capability_id: string; provider_id: string; input?: unknown; beside: string[] }

const describe = (view: ActionView, direct = false) => {
  const identity = {
    capability_id: view.capability_id,
    provider_id: view.provider.provider_id,
    ...(view.provider.plugin_id ? { plugin_uuid: view.provider.plugin_id } : {}),
    provider: view.provider.title,
    ...(view.provider.summary ? { summary: view.provider.summary } : {}),
    title: view.action.title,
  };
  // There but not usable now: its owner's reason, and nothing to call it with (the call would be refused).
  if (!view.availability.available) return { ...identity, available: false, reason: view.availability.reason };
  const effect = view.action.effect;
  return { ...identity,
    effect: actionReads(view) ? "read" : isIrreversible(effect) ? "irreversible-change" : effect === "exec" ? (direct ? "runs-program-reversible" : "runs-program") : direct ? "reversible-change" : "change",
    use: actionReads(view) ? GATEWAY_TOOLS.read : direct ? GATEWAY_TOOLS.direct : GATEWAY_TOOLS.change, description: view.action.description, ...(view.action.agent_scenario ? { scenario: { title: view.action.agent_scenario.title, instructions: view.action.agent_scenario.instructions } } : {}), input_schema: view.action.input_schema };
};

/** A memory tool is offered where the round was given memory, and remember, forget, erase and suggest-memory only where it was given that one. */
const memoryToolOffered = (name: string, memory: AgentActionClient["memory"]): boolean => !(Object.values(MEMORY_TOOLS) as string[]).includes(name)
  || (!!memory && (name !== MEMORY_TOOLS.remember || !!memory.remember) && (name !== MEMORY_TOOLS.forget || !!memory.forget)
    && (name !== MEMORY_TOOLS.erase || !!memory.erase) && (name !== MEMORY_TOOLS.propose || !!memory.propose));
/** Whether a round of this gateway may call the tool: each is offered only where the caller gave what it calls into. */
const toolOffered = (name: string, gateway: Gateway): boolean => Boolean((name !== GATEWAY_TOOLS.suggest || gateway.client.offer) && (name !== GATEWAY_TOOLS.direct || (gateway.operate && gateway.client.direct))
  && (!(Object.values(DELEGATION_TOOLS) as string[]).includes(name) || gateway.client.delegate) && (name !== DELIVERY_TOOLS.report || gateway.client.deliver) && memoryToolOffered(name, gateway.client.memory));

/** The person's memory tools; each refuses when the round was not given memory, or not that tool. */
type GatewayToolRun = (args: Record<string, unknown>, execution: ActionToolExecution, operationId: string, callId?: string) => Promise<string>;
function memoryExecutors(reader: string, given: AgentActionClient["memory"], guarded: (run: GatewayToolRun) => ToolRunner): Record<string, ToolRunner> {
  const available = () => { if (!given) throw new ActionError("actions.forbidden", "Forming memories is switched off here; tell the person you did not keep it."); return given; };
  const without = (tool: string): never => { throw new ActionError("actions.forbidden", `This work has no ${tool} tool (a work handed to you by another work cannot keep or forget memories); tell the person or the work that handed it to you that nothing was kept or forgotten.`); };
  const text = (value: unknown, field: string) => {
    if (typeof value !== "string" || !value.trim()) throw new ActionError("actions.reference_invalid", `"${field}" needs non-empty text.`);
    return value.trim();
  };
  return {
    [MEMORY_TOOLS.remember]: guarded(async (args, { signal, dispatchWrite }, operation_id) => {
      const scope = args.scope === "project" ? "project" : args.scope === "personal" ? "personal" : args.scope === "character" ? "character" : null;
      if (!scope) throw new ActionError("actions.reference_invalid", "\"scope\" must be personal, project or character.");
      const kind = args.kind === undefined ? undefined : ["preference", "convention", "fact", "experience"].includes(String(args.kind)) ? args.kind as "preference" | "convention" | "fact" | "experience" : null;
      if (kind === null) throw new ActionError("actions.reference_invalid", "\"kind\" must be preference, convention, fact or experience.");
      const expires = args.expires_at === undefined ? undefined : typeof args.expires_at === "string" ? Date.parse(args.expires_at) : Number.NaN;
      if (expires !== undefined && (!Number.isFinite(expires) || expires <= Date.now()))
        throw new ActionError("actions.reference_invalid", "\"expires_at\" must be a future ISO 8601 time with its offset, e.g. the end of today in the person's time zone.");
      const remember = available().remember ?? without(MEMORY_TOOLS.remember);
      return JSON.stringify(await dispatchWrite(MEMORY_TOOLS.remember, () => remember({ text: text(args.text, "text"), scope, said: text(args.said, "said"),
        ...(kind ? { kind } : {}), ...(args.replaces !== undefined ? { replaces: text(args.replaces, "replaces") } : {}),
        ...(expires === undefined ? {} : { expires_at: new Date(expires).toISOString() }) }, { signal, operation_id })));
    }),
    // What is kept comes back as this tool's output only: it is not put into the Run's memory Context, so listing never counts as using them.
    [MEMORY_TOOLS.list]: guarded(async (args, { signal }, operation_id) => {
      const request = lookupPage(args);
      const memories = await available().list({ signal, operation_id });
      return JSON.stringify(pageByKey(memories, request, 40, memory => JSON.stringify([memory.scope, memory.memory_id]), reader, ["memories"]));
    }),
    [MEMORY_TOOLS.forget]: guarded(async (args, { signal, dispatchWrite }, operation_id) => {
      const forget = available().forget ?? without(MEMORY_TOOLS.forget);
      return JSON.stringify(await dispatchWrite(MEMORY_TOOLS.forget, () => forget(text(args.memory_id, "memory_id"), { signal, operation_id })));
    }),
    // The person asking is the consent (user decision 61, their answer of 2026-12-05): it runs at once, as the person's own memory tools do.
    [MEMORY_TOOLS.erase]: guarded(async (args, { signal, dispatchWrite }, operation_id) => {
      const erase = available().erase ?? without(MEMORY_TOOLS.erase);
      return JSON.stringify(await dispatchWrite(MEMORY_TOOLS.erase, () => erase({ memory_id: text(args.memory_id, "memory_id"), passage: text(args.passage, "passage") }, { signal, operation_id })));
    }),
    [MEMORY_TOOLS.propose]: guarded(async (args, { signal, dispatchWrite }, operation_id) => {
      const scope = args.scope === "project" ? "project" : args.scope === "personal" ? "personal" : null;
      if (!scope) throw new ActionError("actions.reference_invalid", "\"scope\" must be personal or project.");
      const propose = available().propose;
      if (!propose) throw new ActionError("actions.forbidden", "The person has not allowed suggestions to keep things; do not suggest, and do not say you kept anything.");
      return JSON.stringify(await dispatchWrite(MEMORY_TOOLS.propose, () => propose({ text: text(args.text, "text"), scope, why: text(args.why, "why"), applies: text(args.applies, "applies") }, { signal, operation_id })));
    }),
  };
}

type Identity = Pick<CapabilityArgs, "capability_id" | "provider_id">;
/** One exact identity as the round saw it offered: capability and provider together. */
const identityKey = (args: Identity) => JSON.stringify([args.provider_id, args.capability_id]);
const offeredKey = (view: ActionView) => identityKey({ capability_id: view.capability_id, provider_id: view.provider.provider_id });

function findCapabilityPage(views: readonly ActionView[], args: Record<string, unknown>, reader: string): Page<ActionView> {
  const catalog = views.filter(view => view.action.audiences.includes("agent"));
  const request = lookupPage(args);
  const page = pageByKey(catalog, request, Math.max(1, catalog.length), view => JSON.stringify([view.availability.available ? 0 : 1, view.provider.provider_id, view.capability_id]), reader, ["capabilities"]);
  return { ...page, total: catalog.length };
}

/**
 * Why a named capability cannot run now, and what the round may do about it. Upgraded: the same capability at another
 * version may be used, with a fresh confirmation. An identity this round saw offered and that is gone was switched off
 * or removed on purpose: no stand-in. One it never saw is a wrong identity: a provider or version that offers nothing
 * under that name is said as such, with where the capability is offered.
 */
function notOffered(views: readonly ActionView[], args: Identity, offered: ReadonlySet<string>): ActionError {
  return new ActionError(offered.has(identityKey(args)) ? "actions.unavailable" : "actions.missing", notOfferedReason(views, args, offered));
}

/** The words of `notOffered`: taken away (`actions.unavailable`) or a wrong identity (`actions.missing`), with what the round may do. */
function notOfferedReason(views: readonly ActionView[], args: Identity, offered: ReadonlySet<string>): string {
  const agents = views.filter(row => row.capability_id === args.capability_id && row.action.audiences.includes("agent"));
  const seen = offered.has(identityKey(args));
  if (seen) return "That capability is not offered here any more (switched off for you, removed, or no longer offered to agents); nothing ran. Do not use a different capability to do the same thing: tell the person it was not done and why, and let them decide.";
  const providers = [...new Set(agents.map(row => JSON.stringify(row.provider.provider_id)))];
  if (providers.length) return `Provider ${JSON.stringify(args.provider_id)} offers no capability with that id; nothing ran. It is offered here by provider ${providers.join(", ")}. Look it up with find-capabilities and use the exact identity (capability_id, provider_id) it returns.`;
  return "No capability with that exact identity is offered here (this round never found it; it may not exist under that name); nothing ran. Look it up with find-capabilities and use the identity it returns.";
}

function parseCapability(args: Record<string, unknown>): CapabilityArgs {
  for (const field of ["capability_id", "provider_id"] as const) {
    if (typeof args[field] !== "string" || !args[field]) throw new ActionError("actions.reference_invalid", `${field} must be a non-empty string from find-capabilities. Nothing ran.`);
  }
  const { capability_id: _id, provider_id: _provider, input, ...beside } = args;
  return { capability_id: args.capability_id as string, provider_id: args.provider_id as string, input, beside: Object.keys(beside) };
}

/**
 * What a gateway call gives the capability: its `input` as written. Fields written beside the identity are not read
 * into it; the call is refused with the capability's contract instead, as any other input that does not match it.
 */
function gatewayInput(view: ActionView, args: CapabilityArgs): unknown {
  if (args.beside.length) throw new ActionError("actions.input_invalid", `输入不符合能力合同：${args.beside.join(", ")} written beside the capability's identity, not inside input`,
    { text_key: "common.error.invalid" });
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
async function inputRefusal(error: unknown, schema: ActionView["action"]["input_schema"], fits: () => Promise<boolean>): Promise<unknown> {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: string })?.code;
  // 词表：必要兜底（决定 90）；只认第三方校验器只给文字的报错（如 MCP 或外装插件的 "input schema" / "does not match"）。
  // Molis 自己的拒绝都带 `actions.input_invalid` 码，从不按自家中文原句认。
  if (code !== "actions.input_invalid" && !/input schema|does not match/i.test(message)) return error;
  if (error instanceof ActionError && await fits()) {
    return new ActionError(error.code, `${message.slice(0, 600)} (The input matches this capability's contract; its owner refused it for this reason.)`);
  }
  // Unknown Host exceptions are clipped to 240 characters by the SDK. Use its declared argument error so the
  // current contract survives into the next model turn; carry no user values or arbitrary exception text.
  return createPrologueError("TOOL_ARGUMENTS_INVALID", `输入不符合能力合同。The input must be a JSON value matching this schema: ${JSON.stringify(schema).slice(0, 2000)}. For object schemas, put every required capability field inside input, not in the button title or summary. Correct the arguments before calling again; do not repeat the same invalid input.`);
}

/** Records the code the Host refused a call with, by SDK call id, before the refusal crosses the runtime as words. */
export type GatewayRefusalRecorder = (callId: string | undefined, code: string) => Promise<void>;

function guardGatewayTool(run: GatewayToolRun, runSignal?: AbortSignal, reviews?: PrologueActionReviews, refused?: GatewayRefusalRecorder): ToolRunner {
  return async call => {
    try { return await runActionTool(call, runSignal, execution => run(call.args as Record<string, unknown>, execution, randomUUID(), call.callId), reviews); }
    catch (error) {
      if (error instanceof ActionError) {
        const missing = ["assistant.action_revoked", "actions.missing"].includes(error.code);
        // The runtime carries only its own code; the Host's is stored first so the step never has to be read back from these words.
        if (!missing) await refused?.(call.callId, error.code).catch(() => undefined);
        throw createPrologueError(missing ? "HOST_CAPABILITY_MISSING" : "HOST_RESPONSE_INVALID", `${error.code}: ${error.message}`);
      }
      throw error;
    } finally { reviews?.release(call.callId); }
  };
}

async function invokeGatewayAction(client: AgentActionClient, args: CapabilityArgs, view: ActionView, execution: ActionToolExecution,
  review?: ReturnType<PrologueActionReviews["forCall"]>, pinnedRevisions?: ReadonlyMap<string, string>): Promise<string> {
  try {
    const reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    const input = withPinnedKnowledgeRevision(reference, gatewayInput(view, args), pinnedRevisions);
    const result = await execution.invoke(client, view, input, review);
    assertPinnedMaterialResult(reference, input, result, pinnedRevisions);
    return JSON.stringify(result) ?? "null";
  } catch (error) {
    throw await inputRefusal(error, view.action.input_schema, fitsContract(client, view, args));
  }
}

/**
 * The Host's action gateway as one SDK pack: three tools instead of one per action.
 *
 * Every call reads the directory again, so what a round may use is what is offered now: an action switched off,
 * uninstalled or changed since the round began is refused, and one installed since is found. Reads run at once;
 * a change is a separate tool whose every call is held for the person's review of its exact arguments.
 */
export function withPinnedKnowledgeRevision(
  reference: ExactActionReference,
  input: unknown,
  pinned: ReadonlyMap<string, string> | undefined,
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
        throw agentErrors.pinned_revision_mismatch("本轮材料已锁定在开始时的版本，不能在续读时改用其他 read_revision");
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
    throw agentErrors.pinned_revision_mismatch("本轮材料已锁定在开始时的版本，不能在续读时改用其他 expected_revision");
  }
  return { ...record, expected_revision: expected };
}

export function assertPinnedMaterialResult(
  reference: ExactActionReference,
  input: unknown,
  result: unknown,
  pinned: ReadonlyMap<string, string> | undefined,
): void {
  if (!pinned?.size || reference.capability_id !== materialsActions.read.capability_id) return;
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const sub = ((input as { ref?: { subject?: { kind?: unknown; id?: unknown } } }).ref?.subject);
  if (!sub || typeof sub.kind !== "string" || typeof sub.id !== "string") return;
  const expected = pinned.get(`subject:${sub.kind}\u0000${sub.id}`);
  if (expected === undefined || !result || typeof result !== "object") return;
  const out = result as { state?: unknown; read_revision?: unknown };
  if (out.state === "changed" || (typeof out.read_revision === "string" && out.read_revision !== expected)) {
    throw agentErrors.pinned_revision_mismatch("本轮材料在开始后已发生变更，不能静默混读新旧版本");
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
      throw new ActionError("actions.input_invalid", `Unknown skill handle "${value.slice(0, 40)}". Use a handle (s1..sN) from this round's methods catalog or a complete SkillSelection.`);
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
    invoke: (reference, input, signal, origin, control) => client.invoke(reference, resolveSkillHandleInput(reference, input, frozen), signal, origin, control),
  };
}

export function changeTool(timeoutMs: number) {
  const name = GATEWAY_TOOLS.change;
  return { executor: name, registration: { name, timeoutMs, effectKind: "external_send" as const, parameters: CAPABILITY_PARAMETERS,
    description: "Run a change or retry a query refused with service.review_required. The person reviews the exact capability and input before execution. Do not ask separately." } };
}

function gatewayToolDefinitions(timeoutMs: number) {
  // No tool here is declared idempotent: the runtime replays an idempotent call with the same arguments for the rest of the run,
  // and what a capability, the catalog or the memories answer can change between two calls in one run.
  const tool = (name: string, description: string, parameters: Record<string, unknown>, effectKind: "read" | "external_send") => ({
    executor: name,
    registration: { name, description, parameters, effectKind, timeoutMs },
  });
  return [
    tool(GATEWAY_TOOLS.find, "Browse the capability catalog in this scope. Choose by identity, description, effects and input schema. Pass next_cursor to continue.",
      { type: "object", properties: PAGE_REQUEST_PROPERTIES }, "read"),
    tool(GATEWAY_TOOLS.read, `Run a read-only capability with its exact identity from find-capabilities or a catalog. For auto skills listed in the methods catalog, call ${SKILLS_PROVIDER_ID} / ${skillCatalogActions.readBodies.capability_id} with {"refs":["s1"]} (or complete SkillSelection) and ${skillCatalogActions.readResource.capability_id} with {"ref":"s1","path":"..."}; weigh description, when_to_use, and when_not_to_use, read only what fits this task, most relevant first. The auto skills you pick share a text budget from this model's context window, with no fixed count; past it the rest are refused (over_limit) and the answer's cut says how many. User-named skills are already loaded and do not count.`, CAPABILITY_PARAMETERS, "read"),
    changeTool(timeoutMs),
    tool(GATEWAY_TOOLS.direct, "Run a change marked 可撤销 (use: change-reversible) directly without confirmation when the person asked for that exact effect; it can be undone from the work. Use change-capability for all other changes.", CAPABILITY_PARAMETERS, "external_send"),
    tool(GATEWAY_TOOLS.suggest, "Offer a ready-to-run action button with its exact capability and prepared input when suggesting work the person has not asked to run yet. Nothing runs until clicked.", SUGGEST_PARAMETERS, "external_send"),
    tool(DELEGATION_TOOLS.start, "Delegate one independent sub-task to a separate work (same person and scope, own session, cannot delegate further). Its changes still wait for confirmation; do small tasks yourself.",
      { type: "object", required: ["title", "brief", "acceptance"], properties: {
        title: { type: "string", description: "Short name of the sub-task, as the person would recognise it." },
        brief: { type: "string", description: "What to do, with the context it needs. It does not see this conversation." },
        acceptance: { type: "string", description: "How to tell it is done and right: what must exist and hold." },
        materials: { type: "array", items: { type: "object", properties: { title: { type: "string" }, text: { type: "string" } }, required: ["title", "text"] }, description: "Provide the text needed for this task. Long originals can be read by range." },
        character: { type: "string", description: "Optional: the id of one professional role from \"可委托的专业角色\" when this part needs that role; omit to run as the Assistant." }, ...DELEGATE_REQUIREMENTS, ...DELEGATE_PLACEMENT,
      } }, "external_send"),
    tool(DELEGATION_TOOLS.check, "Read the delegated works (all, or given work_ids): state, latest reply, objects they produced. With wait_seconds (≤50) it waits for them to finish or to need the person. A work's own report is not proof: check its results against the acceptance bar before relying on them.",
      { type: "object", properties: { report: { type: "object", description: "Read the referenced report by UTF-16 offset. Follow next until null.",
        required: ["work_id", "request_id", "run_id", "offset"], properties: { work_id: { type: "string" }, request_id: { type: "string" }, run_id: { type: "string" }, offset: { type: "integer", minimum: 0 }, length: { type: "integer", minimum: 1, maximum: TEXT_READ_UNITS } } }, work_ids: { type: "array", items: { type: "string" } }, wait_seconds: { type: "integer", minimum: 0, maximum: 50 } } }, "read"),
    tool(DELEGATION_TOOLS.follow, "Tell a delegated work exactly what to fix or add (its next round). Only a few follow-ups per work are allowed; if it still falls short, stop it and report to the person.",
      { type: "object", required: ["work_id", "text"], properties: { work_id: { type: "string" }, text: { type: "string" } } }, "external_send"),
    tool(DELEGATION_TOOLS.stop, "Stop a delegated work that is no longer needed or keeps falling short.",
      { type: "object", required: ["work_id"], properties: { work_id: { type: "string" } } }, "external_send"),
    tool(DELIVERY_TOOLS.report, DELIVERY_REPORT.description, DELIVERY_REPORT.input, "external_send"),
    tool(MEMORY_TOOLS.remember, "Store a preference, project background, fact summary, or experience the person explicitly asked to keep as reference data (not standing project rules, procedures, or one-off choices). What they ask to keep is kept, a password included; erase-from-memory takes a passage out again. Pass expires_at for time-limited items and replaces to supersede an existing memory id. Report what was actually saved, its scope, or that it stayed a pending suggestion.",
      { type: "object", required: ["text", "scope", "said"], properties: {
        text: { type: "string", description: "What to keep. When it appears verbatim (case, width, whitespace, quote style and one trailing period may differ) inside exactly one message the person sent in this work, that whole message is recorded directly as their own words, never a cut piece; a rewrite, or text found in none or in several of their messages, becomes a suggestion awaiting approval." },
        scope: { type: "string", enum: ["personal", "project", "character"], description: "personal: the person’s memory across all partitions. project: only this partition (the current project or the personal space). character: only work carried by the current Character." },
        said: { type: "string", description: "The person's exact message this rests on (pointer only; verified against the Host's saved copy)." },
        kind: { type: "string", enum: ["preference", "convention", "fact", "experience"], description: "preference | convention (reference practice, not a project rule) | fact | experience. Default: preference (personal) or convention (project)." },
        replaces: { type: "string", description: "Existing memory id to supersede, from list-memories or memory Context (Context scope user maps to personal)." },
        expires_at: { type: "string", description: "Future ISO 8601 timestamp with offset for time-limited items (today = 23:59:59 today, this week = Sunday 23:59:59, this month = month-end 23:59:59 in the situation's time zone). Omit for long-term." },
      } }, "external_send"),
    tool(MEMORY_TOOLS.list, "List a page of kept memories (personal, project, Character) with id, scope, and complete text. Pass next_cursor as cursor to continue. Reference data only; listing does not mean applying. Use before forgetting or replacing, or when asked what is remembered.",
      { type: "object", properties: PAGE_REQUEST_PROPERTIES }, "read"),
    tool(MEMORY_TOOLS.forget, "Switch off one memory by id (from list-memories) when asked or outdated. It stops being used but stays in memory settings (not deleted); report it as switched off. Use remember with replaces to correct an existing memory.",
      { type: "object", required: ["memory_id"], properties: { memory_id: { type: "string" } } }, "external_send"),
    tool(MEMORY_TOOLS.erase, "Erase a passage (a password, a key, anything the person wants gone) from one of their memories by id (from list-memories), when they ask. Their asking is the consent: do it, then tell them which memory it was. The passage becomes •••• in a new copy; the old one and its earlier versions are cleared, and it cannot be undone.",
      { type: "object", required: ["memory_id", "passage"], properties: { memory_id: { type: "string" },
        passage: { type: "string", description: "The exact text to erase, as it appears in the memory." } } }, "external_send"),
    tool(MEMORY_TOOLS.propose, "Suggest keeping reference data the person did not ask to store (recurring preference, project background, or experience). Never for one-off choices, secrets, standing rules, procedures, or items already kept, pending, or declined. At most one per round; report it as a suggestion awaiting approval, not saved.",
      { type: "object", required: ["text", "scope", "why", "applies"], properties: {
        text: { type: "string", description: "What would be kept, one short self-contained sentence in the person's language." },
        scope: { type: "string", enum: ["personal", "project"], description: "personal: the person’s memory across all partitions. project: only this partition (the current project or the personal space)." },
        why: { type: "string", description: "What in this work it rests on (e.g. they corrected the same thing twice)." },
        applies: { type: "string", description: "When it applies (situation, kind of work), so it is not used outside that." },
      } }, "external_send"),
  ];
}

export function changeExecutor(gateway: Gateway, runSignal: AbortSignal | undefined,
  authority: PrologueActionReviews | ((args: CapabilityArgs) => Promise<ActionView>), refused?: GatewayRefusalRecorder): ToolRunner {
  return guardGatewayTool(async (args, execution, _operation, callId) => {
    if (!gateway.operate) throw new ActionError("actions.forbidden", "This role may only read.");
    const parsed = parseCapability(args);
    if (typeof authority === "function") return invokeGatewayAction(gateway.client, parsed, await authority(parsed), execution);
    const held = authority.forCall(callId, GATEWAY_TOOLS.change, args);
    await held.control.beforeEffect(); held.control.assertCurrent();
    return invokeGatewayAction(gateway.client, parsed, held.view, execution, held);
  }, runSignal, typeof authority === "function" ? undefined : authority, refused);
}

/** One pack for the Host capability directory, re-read for each operation. Every change keeps its exact review. */
export function prologueActionGateway(
  gateway: Gateway,
  timeoutMs = Number.MAX_SAFE_INTEGER,
  runSignal?: AbortSignal,
  reviews?: PrologueActionReviews,
  pinnedRevisions?: ReadonlyMap<string, string>,
  refused?: GatewayRefusalRecorder,
) {
  // Capability ids this round has seen offered (found or used), which the round's replies do not show the person.
  const reader = globalThis.crypto.randomUUID(); // The gateway and its authenticated client belong to this round.
  const known = new Set<string>();
  // Exact identities this round has seen offered: one missing later was taken away, not guessed.
  const offered = new Set<string>();
  const declared = declaredCapabilities(gateway);
  const guarded = (run: GatewayToolRun) => guardGatewayTool(run, runSignal, reviews, refused);
  const current = async (args: CapabilityArgs, write: boolean): Promise<ActionView> => {
    const view = await exactBoundActionView(gateway.client, { capability_id: args.capability_id, provider_id: args.provider_id });
    if (!view || !view.action.audiences.includes("agent")) {
      const views = await gateway.client.discover();
      throw notOffered(views, args, offered);
    }
    known.add(view.capability_id); offered.add(offeredKey(view)); declared.note(view);
    if (!view.availability.available) throw new ActionError(view.availability.code, view.availability.reason);
    const reads = actionReads(view);
    if (write && reads) throw new ActionError("actions.gateway_mismatch", `This capability only reads; call it with ${GATEWAY_TOOLS.read}.`);
    if (!write && !reads) throw new ActionError("actions.gateway_mismatch", `This capability changes data; call it with ${GATEWAY_TOOLS.change}, which asks the person first.`);
    return view;
  };
  const executors: Record<string, ToolRunner> = {
    [GATEWAY_TOOLS.find]: guarded(async args => {
      const page = findCapabilityPage(await gateway.client.discover(), args, reader);
      const capabilities: ReturnType<typeof describe>[] = [];
      const candidates = new Map<string, {
        plugin_uuid?: string;
        provider_id: string;
        name: string;
        summary?: string;
        capabilities: Array<{ capability_id: string; title: string; available: boolean }>;
      }>();
      for (const view of page.items) {
        known.add(view.capability_id); offered.add(offeredKey(view)); declared.note(view);
        const item = describe(view, mayRunDirect(view, gateway.client.direct?.(view)));
        capabilities.push(item);
        let group = candidates.get(view.provider.provider_id);
        if (!group) {
          group = {
            ...(view.provider.plugin_id ? { plugin_uuid: view.provider.plugin_id } : {}),
            provider_id: view.provider.provider_id,
            name: view.provider.title,
            ...(view.provider.summary ? { summary: view.provider.summary } : {}),
            capabilities: [],
          };
          candidates.set(view.provider.provider_id, group);
        }
        group.capabilities.push({
          capability_id: view.capability_id,
          title: view.action.title,
          available: view.availability.available,
        });
      }
      return JSON.stringify({
        found: page.total,
        shown: page.items.length,
        next_cursor: page.next_cursor,
        candidates: [...candidates.values()],
        capabilities,
        ...(page.total === 0 ? { note: "Nothing matches; try the provider's name or a shorter word from the capability directory." } : {}),
      });
    }),
    [GATEWAY_TOOLS.read]: guarded(async (args, execution) => {
      const parsed = parseCapability(args);
      return invokeGatewayAction(gateway.client, parsed, await current(parsed, false), execution, undefined, pinnedRevisions);
    }),
    // A proposal for the person: recorded by the caller, checked against the capability as it is now; runs nothing.
    [GATEWAY_TOOLS.suggest]: guarded(async (args, { signal, dispatchWrite }) => {
      if (!gateway.client.offer) throw new ActionError("actions.forbidden", "This round cannot offer actions.");
      // The button's own words sit beside the identity; anything else there is refused with the capability's contract.
      const { title: _title, summary: _summary, editable: _editable, missing: _missing, ...call } = args;
      const parsed = parseCapability(call);
      const view = await exactBoundActionView(gateway.client, { capability_id: parsed.capability_id, provider_id: parsed.provider_id });
      if (!view || !view.action.audiences.includes("agent") || !view.availability.available) throw new ActionError("actions.unavailable", "That capability is not available here; nothing was suggested. Search again with find-capabilities.");
      try {
        const recorded = await dispatchWrite(GATEWAY_TOOLS.suggest, () => gateway.client.offer!({ ...offerWords(args),
          reference: { capability_id: view.capability_id, provider_id: view.provider.provider_id }, input: gatewayInput(view, parsed) }, signal));
        return JSON.stringify({ offered: recorded.offer_id, note: "Shown to the person as a button; nothing has run. Do not call change-capability for the same thing unless they ask you to." });
      } catch (error) { throw await inputRefusal(error, view.action.input_schema, fitsContract(gateway.client, view, parsed)); }
    }),
    ...delegationExecutors(gateway.client.delegate, guarded),
    ...deliveryExecutors(gateway.client.deliver, guarded),
    ...memoryExecutors(reader, gateway.client.memory, guarded),
    [GATEWAY_TOOLS.change]: changeExecutor(gateway, runSignal, reviews ?? (args => current(args, true)), refused),
    // A change that says how it is undone, which the person lets run without asking: it runs now and can be taken back.
    [GATEWAY_TOOLS.direct]: guarded(async (args, execution, _operation, callId) => {
      if (!gateway.operate) throw new ActionError("actions.forbidden", "This role may only read.");
      const parsed = parseCapability(args);
      const held = reviews?.forCall(callId, GATEWAY_TOOLS.direct, args);
      const view = held?.view ?? await current(parsed, true);
      if (!mayRunDirect(view, gateway.client.direct?.(view))) throw new ActionError("actions.gateway_mismatch", `This change is not one the person lets run without asking; call it with ${GATEWAY_TOOLS.change}, which asks them first.`);
      await held?.control.beforeEffect();
      held?.control.assertCurrent();
      const output = await invokeGatewayAction(gateway.client, parsed, view, execution, held);
      return JSON.stringify({ result: JSON.parse(output), note: "It can be undone. Tell the person what changed and that they can undo it from this work's panel." });
    }),
  };
  const tools = gatewayToolDefinitions(timeoutMs);
  const report = gateway.report;
  if (report) {
    const { input_schema, description, execution } = report.view.action;
    const wrapped = input_schema.type !== "object";
    tools.push({ executor: ROUND_REPORT_TOOL, registration: { name: ROUND_REPORT_TOOL, description: `${report.view.capability_id}: ${description}`,
      parameters: wrapped ? { type: "object", properties: { input: input_schema }, required: ["input"] } : structuredClone(input_schema),
      effectKind: "external_send", timeoutMs: Math.min(timeoutMs, execution?.timeout_ms ?? timeoutMs) } });
    executors[ROUND_REPORT_TOOL] = guarded(async (args, { signal, dispatchWrite }) =>
      JSON.stringify(await dispatchWrite(ROUND_REPORT_TOOL, () => report.submit(wrapped ? args.input : args, signal))) ?? "null");
  }
  // Dynamic tools belong to this session. Its read and change gateway tools still enforce their own role restrictions.
  const all = tools.map(one => one.registration.name);
  const names = all.filter(name => toolOffered(name, gateway));
  const pack: ScenarioPack = { id: PACK_ID, source: { kind: "inline" }, needs: { hostCapabilities: [] },
    permissions: { tools: all, network: [], paths: [] }, memory: { scope: "session", write: "deny" },
    roster: [{ role: "assistant", skills: [], writes: true }], planning: { plannedBy: "assistant", planFirst: false }, config: {}, tools };
  return { pack, executors, names, known, offered, declare: declared.note, parameterBranches: declared.parameterBranches };
}

/** What a sub-task's result must satisfy, item by item (specs/proactive-assistant §7.3.1): hung on the sub-task's own object where the work has a project. */
const DELEGATE_REQUIREMENTS = {
  requirements: { type: "array", description: "Optional: what the result must satisfy, one item each, when the person asked for several things or will want to go through the result item by item. The sub-task reports against each, the platform records which were verified, and the person can accept or return them one by one. Set requires_person only on an item the person said they want to look at themselves.",
    items: { type: "object", required: ["statement"], properties: { statement: { type: "string", description: "One requirement, in one sentence." }, expected: { type: "string", description: "What should be seen when it holds." }, requires_person: { type: "boolean" } } } },
} as const;

/** The delivery report's declaration: no field names the object, the version or the round (S-assistant-delivery-own-object). */
const DELIVERY_REPORT = {
  description: "Record what you deliver against the requirements you were handed, once your part is done and before your last reply: what you made or changed, and for each requirement what you checked, how, and what you saw. It is saved as it is and shown to the person; whether an item counts as verified is the platform's finding, not yours, so report an item that falls short as contradicts. After a follow-up, report again and name the requirements this round touched.",
  input: { type: "object", required: ["summary", "checks"], properties: {
    summary: { type: "string", description: "What this delivery is, and from the second one on what changed." },
    touched: { type: "array", items: { type: "string" }, description: "From the second delivery on: the ids of the requirements this round changed anything for." },
    checks: { type: "array", minItems: 1, items: { type: "object", required: ["requirement_id", "verdict", "method", "observed"], properties: {
      requirement_id: { type: "string" }, verdict: { enum: ["supports", "contradicts"] }, method: { type: "string", description: "How it was checked." }, observed: { type: "string", description: "What was seen." },
      hands_on: { type: "boolean", description: "True when the product was tried by hand, as opposed to an engineering check." },
      artifacts: { type: "array", items: ARTIFACT_REFERENCE_SCHEMA, description: "Exact versions in the 成果库 that show it." },
      command_call_ids: { type: "array", items: { type: "string" }, description: "Commands the platform ran in this round that show it." } } } },
  } },
};

/** Where a sub-task belongs on the work line (specs/work-line §5): an event there, an event of its own, or neither. */
const DELEGATE_PLACEMENT = {
  for_event: { type: "object", required: ["kind", "id"], properties: { kind: { type: "string" }, id: { type: "string" } }, description: "Optional: the event on the work line this sub-task is done for, exactly as the line read gave its subject. Leave it out when it belongs to no event on the line." },
  track: { type: "boolean", description: "Optional: true puts this sub-task on the work line as an event of its own, for work the person will want to follow (it makes something, or they said to keep an eye on it). Not together with for_event; leave both out for a passing errand, which then shows only in the background task panel." },
} as const;

function requiredToolText(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ActionError("actions.reference_invalid", `"${field}" must be nonempty text.`);
  return value.trim();
}

/** A delegated work's delivery report: a thin call into the caller's own record of it (which names the object, the version and the round). */
function deliveryExecutors(given: Gateway["client"]["deliver"], guarded: (run: GatewayToolRun) => ToolRunner): Record<string, ToolRunner> {
  const ids = (value: unknown, field: string) => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) throw new ActionError("actions.reference_invalid", `"${field}" must be a list of ids.`);
    return value.map((item, index) => requiredToolText(item, `${field}[${index}]`));
  };
  return {
    [DELIVERY_TOOLS.report]: guarded(async (args, { signal, dispatchWrite }) => {
      if (!given) throw new ActionError("actions.forbidden", "This work was handed no requirements to report against; say what you did in your reply.");
      // The object, the version and the round are the Host's to name (S-assistant-delivery-own-object): the tool's declared input has no
      // field for any of them, the runtime refuses a call that carries one, and nothing below reads one.
      if (!Array.isArray(args.checks) || !args.checks.length) throw new ActionError("actions.reference_invalid", "\"checks\" must list at least one requirement.");
      const checks = args.checks.map((raw, index) => {
        const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>, at = `checks[${index}]`;
        if (item.verdict !== "supports" && item.verdict !== "contradicts") throw new ActionError("actions.reference_invalid", `"${at}.verdict" must be supports or contradicts.`);
        const artifacts = item.artifacts === undefined ? undefined : Array.isArray(item.artifacts) ? item.artifacts.map((one, place) => {
          const artifact = (one && typeof one === "object" ? one : {}) as Record<string, unknown>;
          if (!isUuid(artifact.version_uuid)) throw new ActionError("actions.reference_invalid", `"${at}.artifacts[${place}].version_uuid" must be the exact version UUID.`);
          return { version_uuid: artifact.version_uuid };
        }) : (() => { throw new ActionError("actions.reference_invalid", `"${at}.artifacts" must be a list.`); })();
        const calls = ids(item.command_call_ids, `${at}.command_call_ids`);
        return { requirement_id: requiredToolText(item.requirement_id, `${at}.requirement_id`), verdict: item.verdict as "supports" | "contradicts", method: requiredToolText(item.method, `${at}.method`), observed: requiredToolText(item.observed, `${at}.observed`),
          ...(item.hands_on === true ? { hands_on: true } : {}), ...(artifacts?.length ? { artifacts } : {}), ...(calls?.length ? { command_call_ids: calls } : {}) };
      });
      const touched = ids(args.touched, "touched");
      return JSON.stringify({ delivery: await dispatchWrite(DELIVERY_TOOLS.report, () => given.report({ summary: requiredToolText(args.summary, "summary"), ...(touched ? { touched } : {}), checks }, signal)) });
    }),
  };
}

/** The delegation tools, each a thin call into the caller's delegation (which owns limits and the works themselves). */
function delegationExecutors(given: Gateway["client"]["delegate"], guarded: (run: GatewayToolRun) => ToolRunner): Record<string, ToolRunner> {
  const available = () => { if (!given) throw new ActionError("actions.forbidden", "This work cannot hand out sub-tasks (a delegated work does not delegate further)."); return given; };
  const delegate = { start: (...args: Parameters<NonNullable<typeof given>["start"]>) => available().start(...args), status: (...args: Parameters<NonNullable<typeof given>["status"]>) => available().status(...args),
    follow_up: (...args: Parameters<NonNullable<typeof given>["follow_up"]>) => available().follow_up(...args), stop: (...args: Parameters<NonNullable<typeof given>["stop"]>) => available().stop(...args) };
  return {
    [DELEGATION_TOOLS.start]: guarded(async (args, { signal, dispatchWrite }) => {
      // Passed whole: the delegation says when there are too many, and each text keeps the rule for brought text where it lands.
      const materials = Array.isArray(args.materials) ? args.materials.flatMap(item => item && typeof item === "object" && typeof (item as { title?: unknown }).title === "string" && typeof (item as { text?: unknown }).text === "string"
        ? [{ title: (item as { title: string }).title, text: (item as { text: string }).text }] : []) : [];
      const character = typeof args.character === "string" && args.character.trim() ? args.character.trim() : undefined;
      const event = args.for_event as { kind?: unknown; id?: unknown } | undefined;
      const for_event = event && typeof event === "object" ? { kind: requiredToolText(event.kind, "for_event.kind"), id: requiredToolText(event.id, "for_event.id") } : undefined;
      if (for_event && args.track === true) throw new ActionError("actions.reference_invalid", "Give for_event or track, not both.");
      if (args.requirements !== undefined && !Array.isArray(args.requirements)) throw new ActionError("actions.reference_invalid", "\"requirements\" must be a list.");
      const requirements = ((args.requirements as unknown[] | undefined) ?? []).map((raw, index) => {
        const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        return { statement: requiredToolText(item.statement, `requirements[${index}].statement`), ...(item.expected === undefined ? {} : { expected: requiredToolText(item.expected, `requirements[${index}].expected`) }), ...(item.requires_person === true ? { requires_person: true } : {}) };
      });
      const started = await dispatchWrite(DELEGATION_TOOLS.start, () => delegate.start({ title: requiredToolText(args.title, "title"), brief: requiredToolText(args.brief, "brief"), acceptance: requiredToolText(args.acceptance, "acceptance"), ...(materials.length ? { materials } : {}), ...(character ? { character } : {}),
        ...(for_event ? { for_event } : {}), ...(args.track === true ? { track: true } : {}), ...(requirements.length ? { requirements } : {}) }, signal));
      return JSON.stringify({ delegated: started, note: "It runs in the background now and you will be told when it ends or needs the person: answer the person now and end this round; do not wait for it with check-delegated-work, and do not redo its part yourself meanwhile." });
    }),
    [DELEGATION_TOOLS.check]: guarded(async (args, { signal }) => {
      if (args.report !== undefined) {
        const report = args.report as { work_id?: unknown; request_id?: unknown; run_id?: unknown; offset?: unknown; length?: unknown } | null;
        if (!report || typeof report.work_id !== "string" || typeof report.request_id !== "string" || typeof report.run_id !== "string" || typeof report.offset !== "number" || report.length !== undefined && typeof report.length !== "number") throw new ActionError("actions.input_invalid", "Invalid report range");
        const port = available();
        if (!port.readReport) throw new ActionError("actions.unavailable", "Report unavailable");
        return JSON.stringify(await port.readReport({ work_id: report.work_id, request_id: report.request_id, run_id: report.run_id, offset: report.offset, length: report.length ?? TEXT_READ_UNITS }, signal));
      }
      const ids = Array.isArray(args.work_ids) ? args.work_ids.filter((id): id is string => typeof id === "string") : undefined;
      const wait = typeof args.wait_seconds === "number" ? Math.max(0, Math.min(50, Math.floor(args.wait_seconds))) * 1000 : 0;
      return JSON.stringify({ works: await delegate.status({ ...(ids ? { work_ids: ids } : {}), wait_ms: wait }, signal) });
    }),
    [DELEGATION_TOOLS.follow]: guarded(async (args, { signal, dispatchWrite }) => JSON.stringify({ work: await dispatchWrite(DELEGATION_TOOLS.follow,
      () => delegate.follow_up(requiredToolText(args.work_id, "work_id"), requiredToolText(args.text, "text"), signal)) })),
    [DELEGATION_TOOLS.stop]: guarded(async (args, { signal, dispatchWrite }) => JSON.stringify({ work: await dispatchWrite(DELEGATION_TOOLS.stop,
      () => delegate.stop(requiredToolText(args.work_id, "work_id"), signal)) })),
  };
}

/** A suggestion's own words beside its action: the button, what clicking does, what the person may adjust and what is still missing. */
export function offerWords(args: Record<string, unknown>): Pick<AgentActionOffer, "title" | "summary" | "editable" | "missing"> {
  const text = (value: unknown, field: string, max: number) => { if (typeof value !== "string" || !value.trim() || value.length > max) throw new ActionError("actions.reference_invalid", `"${field}" must be 1–${max} characters.`); return value.trim(); };
  const editable = Array.isArray(args.editable) ? args.editable.filter((item): item is string => typeof item === "string").slice(0, 20) : undefined;
  const missing = Array.isArray(args.missing) ? args.missing.flatMap(item => item && typeof item === "object" && typeof (item as { field?: unknown }).field === "string" && typeof (item as { question?: unknown }).question === "string"
    ? [{ field: (item as { field: string }).field, question: (item as { question: string }).question.slice(0, 300) }] : []).slice(0, 10) : undefined;
  return { title: text(args.title, "title", 40), summary: text(args.summary, "summary", 600), ...(editable?.length ? { editable } : {}), ...(missing?.length ? { missing } : {}) };
}

/**
 * The input a capability receives: exactly the value the model wrote, which the capability's contract judges (a string
 * of JSON, a number written as text or plain text for an object is refused, with the contract, not read as what it might
 * mean). Only an input left out entirely is `{}` for an object contract: the tools declare `input` optional. The person
 * still reviews exactly this before a change.
 */
export function capabilityInput(view: ActionView, input: unknown): unknown {
  const schema = view.action.input_schema;
  return input !== undefined ? input : schema.type === "object" ? {} : schema.type === "array" && schema.maxItems === 0 ? [] : input;
}

/** A refusal of the input's shape: the SDK reports every hook refusal as not authorized, so the words say what it really is. */
const INVALID_INPUT = "Invalid input, not a permission problem; nothing ran. ";

/** A refusal as the hook gives it to the runtime: its platform code first, then its words, so the step keeps the code it failed with. */
/** A gateway refusal: its code as a field, and the words the model reads (code first). */
export interface GatewayRefusal { code: string; why: string }
const refusal = (code: string, message: string): GatewayRefusal => ({ code, why: `${code}: ${message}` });

/**
 * Why a gateway call cannot go ahead, checked before any review: the capability is gone, switched off, unavailable,
 * or asked for through the wrong tool. Null when it may proceed (a change then still waits for the person). Each reason
 * starts with its platform code (`<code>: `), which the runtime carries in its refusal and the step records as its own.
 */
export async function gatewayProblem(gateway: Gateway, toolName: string, input: unknown, known?: Set<string>, offered?: Set<string>, review?: { calls: PrologueActionReviews; origin?: EffectOrigin }, report?: (reason: AgentToolActivity["failure_reason"] | null) => void): Promise<GatewayRefusal | null> {
  if (toolName !== GATEWAY_TOOLS.read && !isGatewayChange(toolName)) return null;
  if (isGatewayChange(toolName) && !gateway.operate) return refusal("actions.forbidden", "This role may only read.");
  let parsed: CapabilityArgs;
  try { parsed = parseCapability((input ?? {}) as Record<string, unknown>); } catch (error) {
    return refusal(error instanceof ActionError ? error.code : "actions.reference_invalid", INVALID_INPUT + (error as Error).message);
  }
  const views = await gateway.client.discover();
  const view = views.find(row => row.capability_id === parsed.capability_id && row.provider.provider_id === parsed.provider_id);
  if (!view || !view.action.audiences.includes("agent")) { report?.("unavailable"); const gone = notOffered(views, parsed, offered ?? new Set()); return refusal(gone.code, gone.message); }
  known?.add(view.capability_id); offered?.add(offeredKey(view));
  if (!view.availability.available) { report?.("unavailable"); return refusal(view.availability.code, `${view.availability.reason}; nothing was done.`); }
  gateway.declare?.(view);
  const reads = actionReads(view);
  if (isGatewayChange(toolName) && reads && !(toolName === GATEWAY_TOOLS.change && review && accountPostQuery(view)))
    return refusal("actions.gateway_mismatch", `This capability only reads; call it with ${GATEWAY_TOOLS.read}.`);
  if (toolName === GATEWAY_TOOLS.direct && !mayRunDirect(view, gateway.client.direct?.(view))) return refusal("actions.gateway_mismatch", `This change is not one the person lets run without asking; call it with ${GATEWAY_TOOLS.change}, which asks them first.`);
  if (toolName === GATEWAY_TOOLS.read && !reads) return refusal("actions.gateway_mismatch", `This capability changes data; call it with ${GATEWAY_TOOLS.change}, which asks the person first.`);
  // The same validation dispatch will do, before anyone is asked to approve an input that cannot run.
  const sent = capabilityInput(view, parsed.input);
  try {
    if (isGatewayChange(toolName) && review) await review.calls.prepare(review.origin, toolName, input, view, gatewayInput(view, parsed), gateway.client, toolName === GATEWAY_TOOLS.direct);
    else await gateway.client.check?.({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, gatewayInput(view, parsed));
  }
  catch (error) {
    if (error instanceof ActionError && ["assistant.action_revoked", "actions.missing"].includes(error.code)) report?.("unavailable");
    if (error instanceof ActionError && error.code === "actions.gateway_mismatch") return refusal(error.code, error.message);
    const kind = sent === null ? "null" : Array.isArray(sent) ? "array" : typeof sent;
    // What arrived, briefly, so the next attempt corrects the shape instead of repeating it.
    const excerpt = JSON.stringify(sent)?.slice(0, 160) ?? "undefined";
    const message = error instanceof Error ? error.message : String(error);
    // The value at the place the contract names: the excerpt alone may stop before it, and the model then blames the transport.
    const at = error instanceof ActionError && error.code === "actions.input_invalid" ? error.details?.instance_path : undefined;
    const found = typeof at === "string" && at.startsWith("/") ? at.split("/").slice(1).reduce<unknown>((inner, segment) => {
      const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
      return inner && typeof inner === "object" && Object.hasOwn(inner, key) ? (inner as Record<string, unknown>)[key] : undefined;
    }, sent) : undefined;
    const named = at && found !== undefined ? ` At ${at} you sent ${Array.isArray(found) ? "an array" : typeof found === "string" ? "the text" : typeof found} ${JSON.stringify(found)?.slice(0, 120)}.` : "";
    return refusal(error instanceof ActionError ? error.code : "actions.input_invalid",
      `${INVALID_INPUT}${message}.${named} (you sent ${kind}: ${excerpt}). The input must be a JSON value matching this schema: ${JSON.stringify(view.action.input_schema).slice(0, 2000)}`);
  }
  return null;
}

/** The input as a person reads it: each field by its declared title, text as text; the exact JSON stays separate. */
export function readableInput(schema: Record<string, unknown>, input: unknown): Array<{ label: string; value: string }> {
  return inputFields(schema, input).map(({ label, value }) => ({ label, value }));
}

interface ReadableProperty { title?: string; description?: string; properties?: Record<string, ReadableProperty> }

function valuePresentation(value: unknown) {
  if (typeof value === "boolean") return { value: [{ owner: "workbench", key: value ? "common.generated.yes" : "common.generated.no" }] };
  if (Array.isArray(value) && value.every(item => typeof item === "string")) {
    return { value: [{ owner: "workbench", key: "common.generated.formatted", args: textArgs({ value: listArg(value) }) }] };
  }
  return {};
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

function inputField(key: string, value: unknown, declared?: ReadableProperty): ToolReviewField {
  const label = actionFieldLabelSource(key, declared), words = reviewValue(key, value, declared);
  return { key: label.defaultKey ?? key, label: label.label, value: cutWithEllipsis(words, 4000, { prefixLength: 4000 }), presentation: {
    ...(label.defaultKey ? { label: [reviewText(INPUT_KEYS[label.defaultKey])] } : {}),
    ...valuePresentation(value),
    ...(typeof value === "string" ? { subject: true } : {}),
  } };
}

/** Bookkeeping a person does not decide: the card itself is the confirmation, and the retry key means nothing to them. */
const BOOKKEEPING_FIELDS = new Set(["idempotency_key", "user_confirmed"]);

function inputFields(schema: Record<string, unknown>, input: unknown): ToolReviewField[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return [reviewField("内容", reviewValue("", input), "content", valuePresentation(input))];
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
  const parsed = parseCapability(args);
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
  return presentToolReview({ kind: "tool-operation", tool, summary: [view.provider.title, view.action.title, accountSelection?.label].filter(Boolean).join(" · "), ...(pluginReview ? { plugin_review: pluginReview } : {}) }, [
    effect === "read" ? reviewField("效果", "使用已追加授权的账号查询", "effect",
      { value: [reviewText("workbench.assistant-review.value.scoped-query")] }) : reviewField("效果", isIrreversible(effect) ? "修改数据，不可撤回" : "修改数据，可在原处修改或撤回", "effect",
      { value: [reviewText(isIrreversible(effect) ? "workbench.assistant-review.value.irreversible" : "workbench.assistant-review.value.reversible")] }),
    ...delivery ? [
      reviewField("Site", [delivery.method + " " + delivery.url,
        ...Object.entries(delivery.headers ?? {}).map(([key, value]) => key + ": " + value)].join("\n"), "site", { format: "exact" }),
      reviewField("Content", typeof delivery.content === "string" ? delivery.content : JSON.stringify(delivery.content, null, 2), "content", { format: "exact" }),
    ] : inputFields(view.action.input_schema, sent),
    reviewField("完整参数", JSON.stringify(sent, null, 2), "exact-arguments", { format: "exact" }),
    reviewField("能力", `${view.action.description}（${view.capability_id}，${view.provider.provider_id}）`, "capability", { format: "exact" }),
  ]);
}

