import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { randomUUID } from "node:crypto";
import { createPrologueError, DEFAULT_TOOL_LIMITS, type EffectOrigin, type ScenarioPack, type ToolRunner } from "@prologue/sdk";
import { isIrreversible, ActionError, actionFieldLabelSource, actionFieldValue, exactBoundActionView, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/materials";
import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { SKILL_ROUND_AUTO_LIMIT, SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { agentErrors } from "../errors.js";
import { presentToolReview, reviewField, reviewText, type ToolReviewField } from "../review-presentation.js";
import type { AgentActionClient, AgentActionOffer, AgentFrozenRole } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";
import { actionReads, mayRunDirect, scenarioDescription, CAPABILITY_PARAMETERS, declaredCapabilities, declaredVersion, SUGGEST_PARAMETERS } from "./prologue-gateway-declared.js";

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
/** The person's memory, present only where the caller lets this round form memories. */
export const MEMORY_TOOLS = { remember: "remember", list: "list-memories", forget: "forget-memory", propose: "suggest-memory" } as const;
const PACK_ID = "molis-action-gateway";
/**
 * Tools that record something (a suggestion, a work, a memory) under the Host's own rules and limits, so the person is
 * not asked again for each call. They are not reads: the runtime may start a read before the model has finished
 * speaking and may later fold its old output into "call it again", and neither is right for something that happened.
 * The Runtime lets exactly these run with an allow rule (prologue-node.ts); every capability change still asks.
 */
export const HOST_GOVERNED_TOOLS: readonly string[] = [GATEWAY_TOOLS.suggest, DELEGATION_TOOLS.start, DELEGATION_TOOLS.follow, DELEGATION_TOOLS.stop, DELIVERY_TOOLS.report,
  MEMORY_TOOLS.remember, MEMORY_TOOLS.forget, MEMORY_TOOLS.propose];
/**
 * How many capabilities one find-capabilities page holds. A page never splits one capability's providers: every provider
 * of a name it shows comes with it, and next_cursor reads on from there.
 */
const FIND_PAGE = 8;
/** Bound the amount of stored memory returned to the model by an explicit lookup. */
const LIST_LIMIT = 40;
const LIST_CHARS = 6_000;

function listed<T extends { text: string }>(memories: readonly T[]) {
  const shown: T[] = [];
  let chars = 0;
  for (const memory of memories) {
    if (shown.length === LIST_LIMIT || chars + memory.text.length > LIST_CHARS) break;
    shown.push(memory);
    chars += memory.text.length;
  }
  const more = memories.length - shown.length;
  return { memories: shown, ...(more ? { more, note: `还有 ${more} 条没有列出：在设置的记忆页里看全部` } : {}) };
}

export const isGatewayChange = (name: string) => name === GATEWAY_TOOLS.change || name === GATEWAY_TOOLS.direct;

type Gateway = NonNullable<AgentFrozenRole["action_gateway"]> & { declare?(view: ActionView): void };
/** `beside`: any other fields written next to the identity, which are not the capability's input. No `version` is the provider's current one. */
interface CapabilityArgs { capability_id: string; version?: number; provider_id: string; input?: unknown; beside: string[] }

const describe = (view: ActionView, direct = false) => {
  // There but not usable now: its owner's reason, and nothing to call it with (the call would be refused).
  if (!view.availability.available) return { capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id, provider: view.provider.title,
    title: view.action.title, available: false, reason: view.availability.reason };
  const effect = view.action.effect;
  return { capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id, provider: view.provider.title,
    title: view.action.title, effect: actionReads(view) ? "read" : isIrreversible(effect) ? "irreversible-change" : effect === "exec" ? (direct ? "runs-program-reversible" : "runs-program") : direct ? "reversible-change" : "change",
    use: actionReads(view) ? GATEWAY_TOOLS.read : direct ? GATEWAY_TOOLS.direct : GATEWAY_TOOLS.change, description: view.action.description.slice(0, 600), ...(view.action.agent_scenario ? { scenario: { title: view.action.agent_scenario.title, instructions: view.action.agent_scenario.instructions } } : {}), input_schema: view.action.input_schema };
};

/** A memory tool is offered where the round was given memory, and remember, forget and suggest-memory only where it was given that one. */
const memoryToolOffered = (name: string, memory: AgentActionClient["memory"]): boolean => !(Object.values(MEMORY_TOOLS) as string[]).includes(name)
  || (!!memory && (name !== MEMORY_TOOLS.remember || !!memory.remember) && (name !== MEMORY_TOOLS.forget || !!memory.forget) && (name !== MEMORY_TOOLS.propose || !!memory.propose));
/** Whether a round of this gateway may call the tool: each is offered only where the caller gave what it calls into. */
const toolOffered = (name: string, gateway: Gateway): boolean => Boolean((name !== GATEWAY_TOOLS.suggest || gateway.client.offer) && (name !== GATEWAY_TOOLS.direct || (gateway.operate && gateway.client.direct))
  && (!(Object.values(DELEGATION_TOOLS) as string[]).includes(name) || gateway.client.delegate) && (name !== DELIVERY_TOOLS.report || gateway.client.deliver) && memoryToolOffered(name, gateway.client.memory));

/** The person's memory tools; each refuses when the round was not given memory, or not that tool. */
type GatewayToolRun = (args: Record<string, unknown>, signal: AbortSignal, operationId: string, callId?: string) => Promise<string>;
function memoryExecutors(given: AgentActionClient["memory"], guarded: (run: GatewayToolRun) => ToolRunner): Record<string, ToolRunner> {
  const available = () => { if (!given) throw new ActionError("actions.forbidden", "Forming memories is switched off here; tell the person you did not keep it."); return given; };
  const without = (tool: string): never => { throw new ActionError("actions.forbidden", `This work has no ${tool} tool (a work handed to you by another work cannot keep or forget memories); tell the person or the work that handed it to you that nothing was kept or forgotten.`); };
  const text = (value: unknown, field: string, max: number) => { if (typeof value !== "string" || !value.trim() || value.length > max) throw new ActionError("actions.reference_invalid", `"${field}" must be 1–${max} characters.`); return value.trim(); };
  return {
    [MEMORY_TOOLS.remember]: guarded(async (args, signal, operation_id) => {
      const scope = args.scope === "project" ? "project" : args.scope === "personal" ? "personal" : args.scope === "character" ? "character" : null;
      if (!scope) throw new ActionError("actions.reference_invalid", "\"scope\" must be personal, project or character.");
      const kind = args.kind === undefined ? undefined : ["preference", "convention", "fact", "experience"].includes(String(args.kind)) ? args.kind as "preference" | "convention" | "fact" | "experience" : null;
      if (kind === null) throw new ActionError("actions.reference_invalid", "\"kind\" must be preference, convention, fact or experience.");
      const expires = args.expires_at === undefined ? undefined : typeof args.expires_at === "string" ? Date.parse(args.expires_at) : Number.NaN;
      if (expires !== undefined && (!Number.isFinite(expires) || expires <= Date.now()))
        throw new ActionError("actions.reference_invalid", "\"expires_at\" must be a future ISO 8601 time with its offset, e.g. the end of today in the person's time zone.");
      const remember = available().remember ?? without(MEMORY_TOOLS.remember);
      return JSON.stringify(await remember({ text: text(args.text, "text", 400), scope, said: text(args.said, "said", 400),
        ...(kind ? { kind } : {}), ...(args.replaces !== undefined ? { replaces: text(args.replaces, "replaces", 200) } : {}),
        ...(expires === undefined ? {} : { expires_at: new Date(expires).toISOString() }) }, { signal, operation_id }));
    }),
    // What is kept comes back as this tool's output only: it is not put into the Run's memory Context, so listing never counts as using them.
    [MEMORY_TOOLS.list]: guarded(async (_args, signal, operation_id) => JSON.stringify(listed(await available().list({ signal, operation_id })))),
    [MEMORY_TOOLS.forget]: guarded(async (args, signal, operation_id) => { const forget = available().forget ?? without(MEMORY_TOOLS.forget); return JSON.stringify(await forget(text(args.memory_id, "memory_id", 200), { signal, operation_id })); }),
    [MEMORY_TOOLS.propose]: guarded(async (args, signal, operation_id) => {
      const scope = args.scope === "project" ? "project" : args.scope === "personal" ? "personal" : null;
      if (!scope) throw new ActionError("actions.reference_invalid", "\"scope\" must be personal or project.");
      const propose = available().propose;
      if (!propose) throw new ActionError("actions.forbidden", "The person has not allowed suggestions to keep things; do not suggest, and do not say you kept anything.");
      return JSON.stringify(await propose({ text: text(args.text, "text", 400), scope, why: text(args.why, "why", 300), applies: text(args.applies, "applies", 200) }, { signal, operation_id }));
    }),
  };
}

type Identity = Pick<CapabilityArgs, "capability_id" | "version" | "provider_id">;

/**
 * Why a named capability cannot run now, and what the round may do about it. Upgraded: the same capability at another
 * version may be used, with a fresh confirmation. A provider that offers nothing under that name is said as such, with
 * where the capability is offered. Nothing here depends on what the round looked up before: a call names its exact
 * identity, and what the caller may use is decided when it runs.
 */
function notOffered(views: readonly ActionView[], args: Identity): string {
  const agents = views.filter(row => row.capability_id === args.capability_id && row.action.audiences.includes("agent"));
  const other = agents.find(row => row.provider.provider_id === args.provider_id && row.version !== args.version);
  if (other && args.version !== undefined) return `That capability is not offered here at version ${args.version}; nothing ran. Its provider now offers version ${other.version}: read its input_schema with find-capabilities and, if the person still wants this, submit it again (they will be asked to confirm).`;
  const providers = [...new Set(agents.map(row => JSON.stringify(row.provider.provider_id)))];
  if (providers.length) return `Provider ${JSON.stringify(args.provider_id.slice(0, 120))} offers no capability with that id; nothing ran. It is offered here by provider ${providers.slice(0, 3).join(", ")}, which is a different capability of the same name. If you used this one earlier in this work, do not switch to another provider to do the same thing: tell the person it was not done and why. Otherwise look it up with find-capabilities and use the exact identity (capability_id, version, provider_id) it returns.`;
  return "No capability with that exact identity is offered here (it may not exist under that name, or it was switched off for you or removed); nothing ran. If you used it earlier in this work, do not use a different capability to do the same thing: tell the person it was not done and why. Otherwise look it up with find-capabilities and use the identity it returns.";
}

/**
 * The exact identity a call means. A call without a version means the provider's current one: the one version it offers
 * agents now, or, when it offers several, none of them picked for the round.
 */
function exactIdentity(views: readonly ActionView[], args: Identity): ExactActionReference | string {
  if (args.version !== undefined) return { capability_id: args.capability_id, version: args.version, provider_id: args.provider_id };
  const versions = [...new Set(views.filter(row => row.capability_id === args.capability_id && row.provider.provider_id === args.provider_id
    && row.action.audiences.includes("agent")).map(row => row.version))].sort((left, right) => left - right);
  if (versions.length === 1) return { capability_id: args.capability_id, version: versions[0]!, provider_id: args.provider_id };
  if (versions.length) return `Provider ${JSON.stringify(args.provider_id.slice(0, 120))} offers this capability at versions ${versions.join(", ")}; nothing ran. Say which one with version.`;
  return notOffered(views, args);
}

const abortedBy = (signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
  if (signal.aborted) reject(signal.reason);
  else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
});

function parseCapability(args: Record<string, unknown>): CapabilityArgs {
  for (const field of ["capability_id", "provider_id"] as const) {
    if (typeof args[field] !== "string" || !args[field]) throw new ActionError("actions.reference_invalid", `${field} must be a non-empty string from find-capabilities. Nothing ran.`);
  }
  const version = declaredVersion(args.version);
  if (version === null) throw new ActionError("actions.reference_invalid", "version must be a whole number of at least 1 from find-capabilities, or left out for the provider's current one. Nothing ran.");
  const { capability_id: _id, version: _version, provider_id: _provider, input, ...beside } = args;
  return { capability_id: args.capability_id as string, ...(version === undefined ? {} : { version }), provider_id: args.provider_id as string, input, beside: Object.keys(beside) };
}

/**
 * What a gateway call gives the capability: its `input` as written. Fields written beside the identity are not read
 * into it; the call is refused with the capability's contract instead, as any other input that does not match it.
 */
function gatewayInput(view: ActionView, args: CapabilityArgs): unknown {
  if (args.beside.length) throw new ActionError("actions.input_invalid", `输入不符合能力合同：${args.beside.join(", ")} written beside the capability's identity, not inside input`);
  return capabilityInput(view, args.input);
}

/** Whether the input as the gateway sends it passes the capability's own contract (the check dispatch does), running nothing. */
function fitsContract(client: AgentActionClient, view: ActionView, args: CapabilityArgs): () => Promise<boolean> {
  return async () => {
    if (!client.check) return false;
    try { await client.check({ capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id }, gatewayInput(view, args)); return true; }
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
  if (code !== "actions.input_invalid" && !/输入不符合能力合同|input schema|does not match/i.test(message)) return error;
  if (error instanceof ActionError && await fits()) {
    return new ActionError(error.code, `${message.slice(0, 600)} (The input matches this capability's contract; its owner refused it for this reason.)`);
  }
  // Unknown Host exceptions are clipped to 240 characters by the SDK. Use its declared argument error so the
  // current contract survives into the next model turn; carry no user values or arbitrary exception text.
  return createPrologueError("TOOL_ARGUMENTS_INVALID", `输入不符合能力合同。The input must be a JSON value matching this schema: ${JSON.stringify(schema).slice(0, 2000)}. For object schemas, put every required capability field inside input, not in the button title or summary. Correct the arguments before calling again; do not repeat the same invalid input.`);
}

function guardGatewayTool(run: GatewayToolRun, runSignal?: AbortSignal): ToolRunner {
  return async call => {
    const abort = new AbortController();
    const stop = () => abort.abort(new ActionError("actions.cancelled", "Agent action cancelled"));
    const unsubscribe = call.abort?.subscribe(stop);
    call.signal?.addEventListener("abort", stop, { once: true });
    runSignal?.addEventListener("abort", stop, { once: true });
    if (runSignal?.aborted || call.signal?.aborted || call.abort?.requested()) stop();
    try { abort.signal.throwIfAborted(); return await run(call.args as Record<string, unknown>, abort.signal, randomUUID(), call.callId); }
    catch (error) {
      if (error instanceof ActionError && error.code === "actions.outcome_unknown") {
        throw createPrologueError("EFFECT_RECONCILE_REQUIRED", `${error.code}: ${error.message}`);
      }
      if (error instanceof ActionError && !abort.signal.aborted) {
        throw createPrologueError("HOST_RESPONSE_INVALID", `${error.code}: ${error.message}`);
      }
      throw error;
    }
    finally { unsubscribe?.(); call.signal?.removeEventListener("abort", stop); runSignal?.removeEventListener("abort", stop); }
  };
}

/** Wait for the original action owner, keeping an interrupted write eligible for receipt reconciliation. */
async function invokeGatewayAction(client: AgentActionClient, args: CapabilityArgs, view: ActionView, signal: AbortSignal, timeoutMs: number, write = false,
  review?: ReturnType<PrologueActionReviews["forCall"]>, pinnedRevisions?: ReadonlyMap<string, string>): Promise<string> {
  // A change stops being waited on before the SDK deadline, so the original uncertainty reaches the ledger.
  const local = new AbortController();
  const follow = () => local.abort(signal.reason);
  if (signal.aborted) follow(); else signal.addEventListener("abort", follow, { once: true });
  const deadline = write && timeoutMs > 10_000 ? setTimeout(() => local.abort(new ActionError("actions.timeout", "ran out of time")), timeoutMs - 5_000) : undefined;
  let call: Promise<unknown> | undefined;
  try {
    const reference = { capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id };
    const rawInput = gatewayInput(view, args);
    const preparedInput = write ? rawInput : withPinnedKnowledgeRevision(reference, rawInput, pinnedRevisions);
    call = client.invoke(reference, preparedInput, local.signal, undefined, review?.control);
    call.catch(() => undefined);
    const result = write ? await Promise.race([call, abortedBy(local.signal)]) : await call;
    local.signal.throwIfAborted();
    if (!write) assertPinnedMaterialResult(reference, preparedInput, result, pinnedRevisions);
    return JSON.stringify(result) ?? "null";
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (write && (local.signal.aborted || code === "actions.output_invalid_after_effect")) {
      if (call && local.signal.aborted) review?.keepLateResult?.(call);
      throw new ActionError("actions.outcome_unknown", `"${view.provider.title} · ${view.action.title}" was sent but did not finish (${local.signal.aborted ? "it ran out of time or was stopped" : "its result was invalid"}); it may or may not have taken effect. Do not submit it again: first read the object back with ${GATEWAY_TOOLS.read} and tell the person what actually happened.`);
    }
    throw await inputRefusal(error, view.action.input_schema, fitsContract(client, view, args));
  } finally { clearTimeout(deadline); signal.removeEventListener("abort", follow); }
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
 * Translate per-round compact skill handles (`s1`..`sN`) into their frozen exact 8-field `SkillRef`s
 * ONLY at the Host/Gateway boundary for `system.skills` reads (`skills.body.read` and `skills.resource.read`).
 * Full 8-field `SkillRef` objects pass through unchanged; unknown string handles are rejected immediately
 * so the closed `SkillRef` contract schema is never weakened and unlisted/manual skills can never be guessed.
 */
export function resolveSkillHandleInput(
  reference: ExactActionReference,
  input: unknown,
  handles: ReadonlyMap<string, SkillRef> | undefined,
): unknown {
  if (!handles?.size || reference.provider_id !== SKILLS_PROVIDER_ID || !input || typeof input !== "object" || Array.isArray(input)) return input;
  const record = input as Record<string, unknown>;
  const resolveOne = (value: unknown): unknown => {
    if (typeof value !== "string") return value;
    const found = handles.get(value);
    if (!found) {
      throw new ActionError("actions.input_invalid", `Unknown skill handle "${value.slice(0, 40)}". Use a handle (s1..sN) from this round's methods catalog or a complete SkillRef.`);
    }
    return structuredClone(found);
  };
  if (reference.capability_id === skillCatalogActions.readBodies.capability_id
    && reference.version === skillCatalogActions.readBodies.version
    && Array.isArray(record.refs)) {
    return { ...record, refs: record.refs.map(resolveOne) };
  }
  if (reference.capability_id === skillCatalogActions.readResource.capability_id
    && reference.version === skillCatalogActions.readResource.version
    && typeof record.ref === "string") {
    return { ...record, ref: resolveOne(record.ref) };
  }
  return input;
}

/**
 * Wrap an `AgentActionClient` with round-scoped skill handle translation on `check` and `invoke` ONLY
 * (never `offer`, so ephemeral per-round `sN` handles cannot persist into suggestion cards).
 */
export function withRoundSkillHandles(client: AgentActionClient, handles: ReadonlyMap<string, SkillRef>): AgentActionClient {
  if (!handles.size) return client;
  const frozen = new Map<string, SkillRef>([...handles].map(([handle, ref]) => [handle, structuredClone(ref)]));
  return {
    ...client,
    ...(client.check ? { check: (reference, input) => client.check!(reference, resolveSkillHandleInput(reference, input, frozen)) } : {}),
    invoke: (reference, input, signal, origin, control) => client.invoke(reference, resolveSkillHandleInput(reference, input, frozen), signal, origin, control),
  };
}

function gatewayToolDefinitions(timeoutMs: number) {
  const tool = (name: string, description: string, parameters: Record<string, unknown>, effectKind: "safe-read" | "mutate-external") => ({
    executor: name,
    registration: { name, version: "1", description, parameters, effectKind, gate: "broker" as const, timeoutMs, idempotency: "none" as const },
  });
  return [
    tool(GATEWAY_TOOLS.find, "Search available capabilities in this scope by provider or name (e.g. \"Pages 新建\"). Returns exact identity, read/change effect, and input schema; unavailable matches come after usable ones with their reason. Several providers may offer the same capability_id: all of them are listed together, so pick by provider. When next_cursor is not null, call again with the same query and that cursor for more.",
      { type: "object", properties: { query: { type: "string", description: "Words from the provider or capability name, separated by spaces." },
        cursor: { type: "string", description: "The next_cursor of the previous page for this query; leave out for the first page." } }, required: ["query"] }, "safe-read"),
    tool(GATEWAY_TOOLS.read, `Run a read-only capability with its exact identity from find-capabilities or a catalog. For auto skills listed in the methods catalog, call ${SKILLS_PROVIDER_ID} / ${skillCatalogActions.readBodies.capability_id}@${skillCatalogActions.readBodies.version} with {"refs":["s1"]} (or complete SkillRef) and ${skillCatalogActions.readResource.capability_id}@${skillCatalogActions.readResource.version} with {"ref":"s1","path":"..."}; weigh description, when_to_use, and when_not_to_use, read only what fits this task (at most ${SKILL_ROUND_AUTO_LIMIT} auto skills per round; user-named skills are already loaded and do not count).`, CAPABILITY_PARAMETERS, "safe-read"),
    tool(GATEWAY_TOOLS.change, "Run a capability that changes data with its exact identity. The person reviews the exact capability and input before execution; do not ask separately.", CAPABILITY_PARAMETERS, "mutate-external"),
    tool(GATEWAY_TOOLS.direct, "Run a change marked 可撤销 (use: change-reversible) directly without confirmation when the person asked for that exact effect; it can be undone from the work. Use change-capability for all other changes.", CAPABILITY_PARAMETERS, "mutate-external"),
    tool(GATEWAY_TOOLS.suggest, "Offer a ready-to-run action button with its exact capability and prepared input when suggesting work the person has not asked to run yet. Nothing runs until clicked.", SUGGEST_PARAMETERS, "mutate-external"),
    tool(DELEGATION_TOOLS.start, "Delegate one independent sub-task to a separate work (same person and scope, own session, cannot delegate further). Its changes still wait for confirmation; do small tasks yourself.",
      { type: "object", required: ["title", "brief", "acceptance"], properties: {
        title: { type: "string", description: "Short name of the sub-task, as the person would recognise it." },
        brief: { type: "string", description: "What to do, with the context it needs. It does not see this conversation." },
        acceptance: { type: "string", description: "How to tell it is done and right: what must exist and hold." },
        materials: { type: "array", items: { type: "object", properties: { title: { type: "string" }, text: { type: "string" } }, required: ["title", "text"] }, description: `Only the text it needs (at most ${CONVERSATION_ATTACHMENT_LIMITS.round_materials}; a longer text brings its beginning).` },
        character: { type: "string", description: "Optional: the id of one professional role from \"可委托的专业角色\" when this part needs that role; omit to run as the Assistant." }, ...DELEGATE_REQUIREMENTS, ...DELEGATE_PLACEMENT,
      } }, "mutate-external"),
    tool(DELEGATION_TOOLS.check, "Read the delegated works (all, or given work_ids): state, latest reply, objects they produced. With wait_seconds (≤50) it waits for them to finish or to need the person. A work's own report is not proof: check its results against the acceptance bar before relying on them.",
      { type: "object", properties: { work_ids: { type: "array", items: { type: "string" } }, wait_seconds: { type: "integer", minimum: 0, maximum: 50 } } }, "safe-read"),
    tool(DELEGATION_TOOLS.follow, "Tell a delegated work exactly what to fix or add (its next round). Only a few follow-ups per work are allowed; if it still falls short, stop it and report to the person.",
      { type: "object", required: ["work_id", "text"], properties: { work_id: { type: "string" }, text: { type: "string" } } }, "mutate-external"),
    tool(DELEGATION_TOOLS.stop, "Stop a delegated work that is no longer needed or keeps falling short.",
      { type: "object", required: ["work_id"], properties: { work_id: { type: "string" } } }, "mutate-external"),
    tool(DELIVERY_TOOLS.report, DELIVERY_REPORT.description, DELIVERY_REPORT.input, "mutate-external"),
    tool(MEMORY_TOOLS.remember, "Store a preference, project background, fact summary, or experience the person explicitly asked to keep as reference data (not standing project rules, procedures, one-off choices, or secrets). Pass expires_at for time-limited items and replaces to supersede an existing memory id. Report what was actually saved, its scope, or that it stayed a pending suggestion.",
      { type: "object", required: ["text", "scope", "said"], properties: {
        text: { type: "string", description: "What to keep. Recorded directly as the person's own words only when it matches one whole message they sent in this work verbatim (case, width, whitespace, quote style, and one trailing period may differ); any rewrite or summary becomes a suggestion awaiting approval." },
        scope: { type: "string", enum: ["personal", "project", "character"], description: "personal: all their work; project: this project only; character: work carried by the current Character only." },
        said: { type: "string", description: "The person's exact message this rests on (pointer only; verified against the Host's saved copy)." },
        kind: { type: "string", enum: ["preference", "convention", "fact", "experience"], description: "preference | convention (reference practice, not a project rule) | fact | experience. Default: preference (personal) or convention (project)." },
        replaces: { type: "string", description: "Existing memory id to supersede, from list-memories or memory Context (Context scope user maps to personal)." },
        expires_at: { type: "string", description: "Future ISO 8601 timestamp with offset for time-limited items (today = 23:59:59 today, this week = Sunday 23:59:59, this month = month-end 23:59:59 in the situation's time zone). Omit for long-term." },
      } }, "mutate-external"),
    tool(MEMORY_TOOLS.list, "List kept memories (personal, project, Character) with id, scope, and text. Reference data only; listing does not mean applying. Use before forgetting or replacing, or when asked what is remembered.",
      { type: "object", properties: {} }, "safe-read"),
    tool(MEMORY_TOOLS.forget, "Switch off one memory by id (from list-memories) when asked or outdated. It stops being used but stays in memory settings (not deleted); report it as switched off. Use remember with replaces to correct an existing memory.",
      { type: "object", required: ["memory_id"], properties: { memory_id: { type: "string" } } }, "mutate-external"),
    tool(MEMORY_TOOLS.propose, "Suggest keeping reference data the person did not ask to store (recurring preference, project background, or experience). Never for one-off choices, secrets, standing rules, procedures, or items already kept, pending, or declined. At most one per round; report it as a suggestion awaiting approval, not saved.",
      { type: "object", required: ["text", "scope", "why", "applies"], properties: {
        text: { type: "string", description: "What would be kept, one short self-contained sentence in the person's language." },
        scope: { type: "string", enum: ["personal", "project"], description: "personal: all their work; project: this project only." },
        why: { type: "string", description: "What in this work it rests on (e.g. they corrected the same thing twice)." },
        applies: { type: "string", description: "When it applies (situation, kind of work), so it is not used outside that." },
      } }, "mutate-external"),
  ];
}

/** One pack for the Host capability directory, re-read for each operation. Every change keeps its exact review. */
export function prologueActionGateway(
  gateway: Gateway,
  timeoutMs = DEFAULT_TOOL_LIMITS.maxTimeoutMs,
  runSignal?: AbortSignal,
  reviews?: PrologueActionReviews,
  pinnedRevisions?: ReadonlyMap<string, string>,
) {
  const declared = declaredCapabilities(gateway);
  const guarded = (run: GatewayToolRun) => guardGatewayTool(run, runSignal);
  /** The view a call names, as offered now: a call needs no lookup before it, only the exact provider and capability. */
  const named = async (args: CapabilityArgs): Promise<ActionView | string> => {
    const views = args.version === undefined ? await gateway.client.discover() : undefined;
    const identity = views ? exactIdentity(views, args) : { capability_id: args.capability_id, version: args.version!, provider_id: args.provider_id };
    if (typeof identity === "string") return identity;
    const view = await exactBoundActionView(gateway.client, identity);
    return view && view.action.audiences.includes("agent") ? view : notOffered(views ?? await gateway.client.discover(), args);
  };
  const current = async (args: CapabilityArgs, write: boolean): Promise<ActionView> => {
    const view = await named(args);
    if (typeof view === "string") throw new ActionError("actions.missing", view);
    declared.note(view);
    if (!view.availability.available) throw new ActionError(view.availability.code, view.availability.reason);
    const reads = actionReads(view);
    if (write && reads) throw new ActionError("actions.gateway_mismatch", `This capability only reads; call it with ${GATEWAY_TOOLS.read}.`);
    if (!write && !reads) throw new ActionError("actions.gateway_mismatch", `This capability changes data; call it with ${GATEWAY_TOOLS.change}, which asks the person first.`);
    return view;
  };
  const executors: Record<string, ToolRunner> = {
    [GATEWAY_TOOLS.find]: guarded(async args => {
      const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
      const terms = query.split(/\s+/).filter(Boolean);
      const from = args.cursor === undefined ? 0 : typeof args.cursor === "string" && /^(0|[1-9][0-9]*)$/.test(args.cursor) ? Number(args.cursor) : Number.NaN;
      if (!Number.isSafeInteger(from)) throw new ActionError("actions.reference_invalid", "cursor must be the next_cursor find-capabilities returned for this query. Nothing ran.");
      const views = (await gateway.client.discover()).filter(view => view.action.audiences.includes("agent"));
      const scored = views.map(view => {
        const hay = `${view.provider.title} ${view.action.title} ${view.capability_id} ${view.action.description} ${scenarioDescription(view)}`.toLowerCase();
        const head = `${view.provider.title} ${view.action.title}`.toLowerCase();
        const hits = terms.filter(term => hay.includes(term)).length;
        return { view, score: hits * 10 + terms.filter(term => head.includes(term)).length * 5 };
      }).filter(row => terms.length === 0 || row.score > 0);
      if (!scored.length) return JSON.stringify({ found: 0, next_cursor: null, note: "Nothing matches; try the provider's name or a shorter word from the capability directory." });
      // One name's providers stay together, in provider order (no source or label ranks one above another); names rank by their best match.
      const groups = new Map<string, typeof scored>();
      for (const row of scored) {
        const name = JSON.stringify([row.view.capability_id, row.view.version]);
        groups.set(name, [...(groups.get(name) ?? []), row]);
      }
      const usable = (rows: typeof scored) => rows.some(row => row.view.availability.available);
      const best = (rows: typeof scored) => Math.max(...rows.map(row => row.score));
      const ordered = [...groups.entries()].sort(([leftName, left], [rightName, right]) => Number(usable(right)) - Number(usable(left)) || best(right) - best(left)
        || (leftName < rightName ? -1 : leftName > rightName ? 1 : 0)).flatMap(([, rows]) => rows.sort((left, right) =>
        left.view.provider.provider_id < right.view.provider.provider_id ? -1 : left.view.provider.provider_id > right.view.provider.provider_id ? 1 : 0));
      // A page ends at a name's last provider, never between two providers of one name.
      let to = Math.min(from + FIND_PAGE, ordered.length);
      const nameAt = (at: number) => `${ordered[at]!.view.capability_id}@${ordered[at]!.view.version}`;
      while (to > from && to < ordered.length && nameAt(to) === nameAt(to - 1)) to++;
      const page = ordered.slice(from, to);
      for (const row of page) declared.note(row.view);
      return JSON.stringify({ found: scored.length, next_cursor: to < ordered.length ? String(to) : null,
        capabilities: page.map(row => describe(row.view, mayRunDirect(row.view, gateway.client.direct?.(row.view)))) });
    }),
    [GATEWAY_TOOLS.read]: guarded(async (args, signal) => {
      const parsed = parseCapability(args);
      return invokeGatewayAction(gateway.client, parsed, await current(parsed, false), signal, timeoutMs, false, undefined, pinnedRevisions);
    }),
    // A proposal for the person: recorded by the caller, checked against the capability as it is now; runs nothing.
    [GATEWAY_TOOLS.suggest]: guarded(async args => {
      if (!gateway.client.offer) throw new ActionError("actions.forbidden", "This round cannot offer actions.");
      // The button's own words sit beside the identity; anything else there is refused with the capability's contract.
      const { title: _title, summary: _summary, editable: _editable, missing: _missing, ...call } = args;
      const parsed = parseCapability(call);
      const view = await named(parsed);
      if (typeof view === "string" || !view.availability.available) throw new ActionError("actions.missing", "That capability is not available here; nothing was suggested. Search again with find-capabilities.");
      try {
        const recorded = await gateway.client.offer!({ ...offerWords(args),
          reference: { capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id }, input: gatewayInput(view, parsed) });
        return JSON.stringify({ offered: recorded.offer_id, note: "Shown to the person as a button; nothing has run. Do not call change-capability for the same thing unless they ask you to." });
      } catch (error) { throw await inputRefusal(error, view.action.input_schema, fitsContract(gateway.client, view, parsed)); }
    }),
    ...delegationExecutors(gateway.client.delegate, guarded),
    ...deliveryExecutors(gateway.client.deliver, guarded),
    ...memoryExecutors(gateway.client.memory, guarded),
    [GATEWAY_TOOLS.change]: guarded(async (args, signal, _operation, callId) => {
      if (!gateway.operate) throw new ActionError("actions.forbidden", "This role may only read.");
      const parsed = parseCapability(args);
      const held = reviews?.forCall(callId, GATEWAY_TOOLS.change, args);
      try {
        await held?.control.beforeEffect(); held?.control.assertCurrent();
        return await invokeGatewayAction(gateway.client, parsed, held?.view ?? await current(parsed, true), signal, timeoutMs, true, held);
      } finally { reviews?.release(callId); }
    }),
    // A change that says how it is undone, which the person lets run without asking: it runs now and can be taken back.
    [GATEWAY_TOOLS.direct]: guarded(async (args, signal, _operation, callId) => {
      if (!gateway.operate) throw new ActionError("actions.forbidden", "This role may only read.");
      const parsed = parseCapability(args);
      const held = reviews?.forCall(callId, GATEWAY_TOOLS.direct, args);
      try {
        const view = held?.view ?? await current(parsed, true);
        if (!mayRunDirect(view, gateway.client.direct?.(view))) throw new ActionError("actions.gateway_mismatch", `This change is not one the person lets run without asking; call it with ${GATEWAY_TOOLS.change}, which asks them first.`);
        await held?.control.beforeEffect();
        held?.control.assertCurrent();
        const output = await invokeGatewayAction(gateway.client, parsed, view, signal, timeoutMs, true, held);
        return JSON.stringify({ result: JSON.parse(output), note: "It can be undone. Tell the person what changed and that they can undo it from this work's panel." });
      } finally { reviews?.release(callId); }
    }),
  };
  const tools = gatewayToolDefinitions(timeoutMs);
  // The runtime keeps one declaration per pack and one per tool name, so every session declares the same full set;
  // what a round may call is its own list of names (and a tool outside it refuses in its executor anyway).
  const all = tools.map(one => one.registration.name);
  const names = all.filter(name => toolOffered(name, gateway));
  const pack: ScenarioPack = { id: PACK_ID, version: "1.1.0", source: { kind: "app-embedded" }, needs: { hostCapabilities: [], executors: all },
    permissions: { tools: all, network: [], paths: [] }, memory: { scope: "session", write: "deny" },
    roster: [{ role: "assistant", skills: [], writes: true }], planning: { plannedBy: "assistant", planFirst: false }, config: {}, tools };
  return { pack, executors, names, declare: declared.note, parameterBranches: declared.parameterBranches };
}

/** What a sub-task's result must satisfy, item by item (specs/proactive-assistant §7.3.1): hung on the sub-task's own object where the work has a project. */
const DELEGATE_REQUIREMENTS = {
  requirements: { type: "array", maxItems: 20, description: "Optional: what the result must satisfy, one item each, when the person asked for several things or will want to go through the result item by item. The sub-task reports against each, the platform records which were verified, and the person can accept or return them one by one. Set requires_person only on an item the person said they want to look at themselves.",
    items: { type: "object", required: ["statement"], properties: { statement: { type: "string", description: "One requirement, in one sentence." }, expected: { type: "string", description: "What should be seen when it holds." }, requires_person: { type: "boolean" } } } },
} as const;

/** The delivery report's declaration: no field names the object, the version or the round (S-assistant-delivery-own-object). */
const DELIVERY_REPORT = {
  description: "Record what you deliver against the requirements you were handed, once your part is done and before your last reply: what you made or changed, and for each requirement what you checked, how, and what you saw. It is saved as it is and shown to the person; whether an item counts as verified is the platform's finding, not yours, so report an item that falls short as contradicts. After a follow-up, report again and name the requirements this round touched.",
  input: { type: "object", required: ["summary", "checks"], properties: {
    summary: { type: "string", description: "What this delivery is, and from the second one on what changed." },
    touched: { type: "array", items: { type: "string" }, description: "From the second delivery on: the ids of the requirements this round changed anything for." },
    checks: { type: "array", minItems: 1, maxItems: 40, items: { type: "object", required: ["requirement_id", "verdict", "method", "observed"], properties: {
      requirement_id: { type: "string" }, verdict: { enum: ["supports", "contradicts"] }, method: { type: "string", description: "How it was checked." }, observed: { type: "string", description: "What was seen." },
      hands_on: { type: "boolean", description: "True when the product was tried by hand, as opposed to an engineering check." },
      artifacts: { type: "array", maxItems: 8, items: { type: "object", required: ["artifact_id", "version"], properties: { artifact_id: { type: "string" }, version: { type: "integer", minimum: 1 } } }, description: "Exact versions in the 成果库 that show it." },
      command_call_ids: { type: "array", maxItems: 8, items: { type: "string" }, description: "Commands the platform ran in this round that show it." } } } },
  } },
};

/** Where a sub-task belongs on the work line (specs/work-line §5): an event there, an event of its own, or neither. */
const DELEGATE_PLACEMENT = {
  for_event: { type: "object", required: ["kind", "id"], properties: { kind: { type: "string" }, id: { type: "string" } }, description: "Optional: the event on the work line this sub-task is done for, exactly as the line read gave its subject. Leave it out when it belongs to no event on the line." },
  track: { type: "boolean", description: "Optional: true puts this sub-task on the work line as an event of its own, for work the person will want to follow (it makes something, or they said to keep an eye on it). Not together with for_event; leave both out for a passing errand, which then shows only in the background task panel." },
} as const;

/** A delegated work's delivery report: a thin call into the caller's own record of it (which names the object, the version and the round). */
function deliveryExecutors(given: Gateway["client"]["deliver"], guarded: (run: (args: Record<string, unknown>, signal: AbortSignal) => Promise<string>) => ToolRunner): Record<string, ToolRunner> {
  const text = (value: unknown, field: string, max: number) => {
    if (typeof value !== "string" || !value.trim() || value.length > max) throw new ActionError("actions.reference_invalid", `"${field}" must be 1–${max} characters.`);
    return value.trim();
  };
  const ids = (value: unknown, field: string) => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length > 40) throw new ActionError("actions.reference_invalid", `"${field}" must be a list of at most 40 ids.`);
    return value.map((item, index) => text(item, `${field}[${index}]`, 200));
  };
  return {
    [DELIVERY_TOOLS.report]: guarded(async (args, signal) => {
      if (!given) throw new ActionError("actions.forbidden", "This work was handed no requirements to report against; say what you did in your reply.");
      // The object, the version and the round are the Host's to name (S-assistant-delivery-own-object): the tool's declared input has no
      // field for any of them, the runtime refuses a call that carries one, and nothing below reads one.
      if (!Array.isArray(args.checks) || !args.checks.length || args.checks.length > 40) throw new ActionError("actions.reference_invalid", "\"checks\" must list 1–40 requirements.");
      const checks = args.checks.map((raw, index) => {
        const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>, at = `checks[${index}]`;
        if (item.verdict !== "supports" && item.verdict !== "contradicts") throw new ActionError("actions.reference_invalid", `"${at}.verdict" must be supports or contradicts.`);
        const artifacts = item.artifacts === undefined ? undefined : Array.isArray(item.artifacts) && item.artifacts.length <= 8 ? item.artifacts.map((one, place) => {
          const artifact = (one && typeof one === "object" ? one : {}) as Record<string, unknown>;
          if (!Number.isInteger(artifact.version) || (artifact.version as number) < 1) throw new ActionError("actions.reference_invalid", `"${at}.artifacts[${place}].version" must be the exact version number.`);
          return { artifact_id: text(artifact.artifact_id, `${at}.artifacts[${place}].artifact_id`, 200), version: artifact.version as number };
        }) : (() => { throw new ActionError("actions.reference_invalid", `"${at}.artifacts" must be a list of at most 8.`); })();
        const calls = ids(item.command_call_ids, `${at}.command_call_ids`);
        return { requirement_id: text(item.requirement_id, `${at}.requirement_id`, 200), verdict: item.verdict as "supports" | "contradicts", method: text(item.method, `${at}.method`, 1000), observed: text(item.observed, `${at}.observed`, 2000),
          ...(item.hands_on === true ? { hands_on: true } : {}), ...(artifacts?.length ? { artifacts } : {}), ...(calls?.length ? { command_call_ids: calls } : {}) };
      });
      const touched = ids(args.touched, "touched");
      return JSON.stringify({ delivery: await given.report({ summary: text(args.summary, "summary", 2000), ...(touched ? { touched } : {}), checks }, signal) });
    }),
  };
}

/** The delegation tools, each a thin call into the caller's delegation (which owns limits and the works themselves). */
function delegationExecutors(given: Gateway["client"]["delegate"], guarded: (run: (args: Record<string, unknown>, signal: AbortSignal) => Promise<string>) => ToolRunner): Record<string, ToolRunner> {
  const available = () => { if (!given) throw new ActionError("actions.forbidden", "This work cannot hand out sub-tasks (a delegated work does not delegate further)."); return given; };
  const delegate = { start: (...args: Parameters<NonNullable<typeof given>["start"]>) => available().start(...args), status: (...args: Parameters<NonNullable<typeof given>["status"]>) => available().status(...args),
    follow_up: (...args: Parameters<NonNullable<typeof given>["follow_up"]>) => available().follow_up(...args), stop: (...args: Parameters<NonNullable<typeof given>["stop"]>) => available().stop(...args) };
  const text = (value: unknown, field: string, max: number) => {
    if (typeof value !== "string" || !value.trim() || value.length > max) throw new ActionError("actions.reference_invalid", `"${field}" must be 1–${max} characters.`);
    return value.trim();
  };
  return {
    [DELEGATION_TOOLS.start]: guarded(async args => {
      // Passed whole: the delegation says when there are too many, and each text keeps the rule for brought text where it lands.
      const materials = Array.isArray(args.materials) ? args.materials.flatMap(item => item && typeof item === "object" && typeof (item as { title?: unknown }).title === "string" && typeof (item as { text?: unknown }).text === "string"
        ? [{ title: (item as { title: string }).title, text: (item as { text: string }).text }] : []) : [];
      const character = typeof args.character === "string" && args.character.trim() ? args.character.trim().slice(0, 200) : undefined;
      const event = args.for_event as { kind?: unknown; id?: unknown } | undefined;
      const for_event = event && typeof event === "object" ? { kind: text(event.kind, "for_event.kind", 120), id: text(event.id, "for_event.id", 256) } : undefined;
      if (for_event && args.track === true) throw new ActionError("actions.reference_invalid", "Give for_event or track, not both.");
      if (args.requirements !== undefined && (!Array.isArray(args.requirements) || args.requirements.length > 20)) throw new ActionError("actions.reference_invalid", "\"requirements\" must be a list of at most 20 items.");
      const requirements = ((args.requirements as unknown[] | undefined) ?? []).map((raw, index) => {
        const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        return { statement: text(item.statement, `requirements[${index}].statement`, 1000), ...(item.expected === undefined ? {} : { expected: text(item.expected, `requirements[${index}].expected`, 1000) }), ...(item.requires_person === true ? { requires_person: true } : {}) };
      });
      const started = await delegate.start({ title: text(args.title, "title", 80), brief: text(args.brief, "brief", 8000), acceptance: text(args.acceptance, "acceptance", 2000), ...(materials.length ? { materials } : {}), ...(character ? { character } : {}),
        ...(for_event ? { for_event } : {}), ...(args.track === true ? { track: true } : {}), ...(requirements.length ? { requirements } : {}) });
      return JSON.stringify({ delegated: started, note: "It runs in the background now and you will be told when it ends or needs the person: answer the person now and end this round; do not wait for it with check-delegated-work, and do not redo its part yourself meanwhile." });
    }),
    [DELEGATION_TOOLS.check]: guarded(async (args, signal) => {
      const ids = Array.isArray(args.work_ids) ? args.work_ids.filter((id): id is string => typeof id === "string").slice(0, 20) : undefined;
      const wait = typeof args.wait_seconds === "number" ? Math.max(0, Math.min(50, Math.floor(args.wait_seconds))) * 1000 : 0;
      return JSON.stringify({ works: await delegate.status({ ...(ids ? { work_ids: ids } : {}), wait_ms: wait }, signal) });
    }),
    [DELEGATION_TOOLS.follow]: guarded(async args => JSON.stringify({ work: await delegate.follow_up(text(args.work_id, "work_id", 200), text(args.text, "text", 8000)) })),
    [DELEGATION_TOOLS.stop]: guarded(async args => JSON.stringify({ work: await delegate.stop(text(args.work_id, "work_id", 200)) })),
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

/**
 * Why a gateway call cannot go ahead, checked before any review: the capability is gone, switched off, unavailable,
 * or asked for through the wrong tool. Null when it may proceed (a change then still waits for the person).
 */
export async function gatewayProblem(gateway: Gateway, toolName: string, input: unknown, review?: { calls: PrologueActionReviews; origin?: EffectOrigin }): Promise<string | null> {
  if (toolName !== GATEWAY_TOOLS.read && !isGatewayChange(toolName)) return null;
  if (isGatewayChange(toolName) && !gateway.operate) return "This role may only read.";
  let parsed: CapabilityArgs;
  try { parsed = parseCapability((input ?? {}) as Record<string, unknown>); } catch (error) { return INVALID_INPUT + (error as Error).message; }
  const views = await gateway.client.discover();
  const identity = exactIdentity(views, parsed);
  if (typeof identity === "string") return identity;
  const view = views.find(row => row.capability_id === identity.capability_id && row.version === identity.version && row.provider.provider_id === identity.provider_id);
  if (!view || !view.action.audiences.includes("agent")) return notOffered(views, parsed);
  if (!view.availability.available) return `${view.availability.code}: ${view.availability.reason}; nothing was done.`;
  gateway.declare?.(view);
  const reads = actionReads(view);
  if (isGatewayChange(toolName) && reads) return `This capability only reads; call it with ${GATEWAY_TOOLS.read}.`;
  if (toolName === GATEWAY_TOOLS.direct && !mayRunDirect(view, gateway.client.direct?.(view))) return `This change is not one the person lets run without asking; call it with ${GATEWAY_TOOLS.change}, which asks them first.`;
  if (toolName === GATEWAY_TOOLS.read && !reads) return `This capability changes data; call it with ${GATEWAY_TOOLS.change}, which asks the person first.`;
  // The same validation dispatch will do, before anyone is asked to approve an input that cannot run.
  const sent = capabilityInput(view, parsed.input);
  try {
    if (isGatewayChange(toolName) && review) await review.calls.prepare(review.origin, toolName, input, view, gatewayInput(view, parsed), gateway.client, toolName === GATEWAY_TOOLS.direct);
    else await gateway.client.check?.({ capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id }, gatewayInput(view, parsed));
  }
  catch (error) {
    const kind = sent === null ? "null" : Array.isArray(sent) ? "array" : typeof sent;
    // What arrived, briefly, so the next attempt corrects the shape instead of repeating it.
    const excerpt = JSON.stringify(sent)?.slice(0, 160) ?? "undefined";
    const message = error instanceof Error ? error.message : String(error);
    // The value at the place the contract names: the excerpt alone may stop before it, and the model then blames the transport.
    const at = /(?:^|[\s：:])(\/[\w/-]+)/.exec(message)?.[1];
    const found = at ? at.split("/").slice(1).reduce<unknown>((inner, key) => inner && typeof inner === "object" ? (inner as Record<string, unknown>)[key] : undefined, sent) : undefined;
    const named = at && found !== undefined ? ` At ${at} you sent ${Array.isArray(found) ? "an array" : typeof found === "string" ? "the text" : typeof found} ${JSON.stringify(found)?.slice(0, 120)}.` : "";
    return `${INVALID_INPUT}${error instanceof ActionError ? error.code + ": " : ""}${message}.${named} (you sent ${kind}: ${excerpt}). The input must be a JSON value matching this schema: ${JSON.stringify(view.action.input_schema).slice(0, 2000)}`;
  }
  return null;
}

/** The input as a person reads it: each field by its declared title, text as text; the exact JSON stays separate. */
export function readableInput(schema: Record<string, unknown>, input: unknown): Array<{ label: string; value: string }> {
  return inputFields(schema, input).map(({ label, value }) => ({ label, value }));
}

interface ReadableProperty { title?: string; description?: string; properties?: Record<string, ReadableProperty> }

const booleanWords = (value: boolean) => [{ owner: "workbench", key: value ? "common.generated.yes" : "common.generated.no" }] as const;
const reviewValue = (key: string, value: unknown, declared?: ReadableProperty) =>
  actionFieldValue(key, value, declared) || JSON.stringify(value) || "";

function inputField(key: string, value: unknown, declared?: ReadableProperty): ToolReviewField {
  const label = actionFieldLabelSource(key, declared), words = reviewValue(key, value, declared);
  return { label: label.label, value: cutWithEllipsis(words, 4000, { prefixLength: 4000 }), presentation: {
    ...(label.defaultKey ? { label: [reviewText("field." + label.defaultKey)] } : {}),
    ...(typeof value === "boolean" ? { value: booleanWords(value) } : {}),
    ...(typeof value === "string" ? { subject: true } : {}),
  } };
}

/** Bookkeeping a person does not decide: the card itself is the confirmation, and the retry key means nothing to them. */
const BOOKKEEPING_FIELDS = new Set(["idempotency_key", "user_confirmed"]);

function inputFields(schema: Record<string, unknown>, input: unknown): ToolReviewField[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return [reviewField("内容", reviewValue("", input), "content", typeof input === "boolean" ? { value: booleanWords(input) } : {})];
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
export function gatewayReview(input: string, view: ActionView, tool: string = GATEWAY_TOOLS.change) {
  const args = JSON.parse(input) as Record<string, unknown>;
  const parsed = parseCapability(args);
  return actionToolReview(view, tool, gatewayInput(view, parsed));
}

/** Both the round's fixed tools and its searchable gateway present the view held for the original proposal. */
export function actionToolReview(view: ActionView, tool: string, sent: unknown) {
  const effect = view.action.effect;
  const review = view.action.agent_scenario?.review;
  const proposal = sent && typeof sent === 'object' && !Array.isArray(sent) ? sent as Record<string, unknown> : {};
  const pluginReview = review && { kind: review.kind, title: review.title, fields: review.fields.flatMap(({ field, label }) =>
    typeof proposal[field] === 'string' ? [{ label, value: proposal[field] }] : []) };
  return presentToolReview({ kind: "tool-operation", tool, summary: `${view.provider.title} · ${view.action.title}`, ...(pluginReview ? { plugin_review: pluginReview } : {}) }, [
    reviewField("效果", isIrreversible(effect) ? "修改数据，不可撤回" : "修改数据，可在原处修改或撤回", "effect",
      { value: [reviewText(isIrreversible(effect) ? "value.irreversible" : "value.reversible")] }),
    ...inputFields(view.action.input_schema, sent),
    reviewField("完整参数", JSON.stringify(sent, null, 2), "exact-arguments", { format: "exact" }),
    reviewField("能力", `${view.action.description}（${view.capability_id}@${view.version}，${view.provider.provider_id}）`, "capability", { format: "exact" }),
  ]);
}

