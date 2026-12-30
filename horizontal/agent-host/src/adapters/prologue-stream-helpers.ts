import type { AgentCapabilityWords, AgentRunOffer, AgentStopCategory, AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { TokenCount as PrologueTokenCount } from "@prologue/sdk";
import { combineAgentUsageCoverage, type AgentListedText, type AgentUsageCoverage, type AgentFrozenStart } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PrologueUsageReceipt } from "../inference.js";
import { closeInputs } from "./prologue-inputs.js";
import type { PrologueApprovalWaiting, PrologueEvent, PrologueStreamState } from "./prologue-stream.js";
import { isDeepStrictEqual } from "node:util";
import { materialsActions, MATERIALS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { knowledgeActions, KNOWLEDGE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/knowledge";
import { actionToolRefs } from "./prologue-action-tools.js";
import { identityKey } from "./prologue-action-invocation.js";
import { GATEWAY_TOOLS } from "../gateway-prompts.js";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { onlyReads } from "../tool-catalog.js";

/**
 * The Run's usage as its receipts say it: a number the provider never reported is never presented as one it did, and a
 * receipt already counted is not counted again on replay.
 */

export function updateUsage(state: PrologueStreamState): void {
  const compaction = state.compaction_receipts.size || state.compaction_unaccounted
    ? { recorded_calls: state.compaction_receipts.size, incomplete: state.compaction_unaccounted > 0 } : undefined;
  const receipts = [...state.compaction_receipts.values(), ...state.usage_receipts.values(), ...(state.usage_preview ? [state.usage_preview] : [])];
  if (!receipts.length) {
    if (compaction) state.usage = { ...state.usage, compaction };
    return;
  }
  const aggregate = (values: Array<{ source: AgentUsageCoverage; value: number | undefined }>) => {
    let sum = 0;
    const coverage = combineAgentUsageCoverage(values.map(({ source, value }) => {
      if (source === "unknown" || value === undefined || !Number.isFinite(value) || value < 0) return "unknown";
      sum += value;
      return source;
    }));
    return { value: coverage === "unknown" ? undefined : sum, coverage };
  };
  const token = (field: "input" | "output" | "cacheRead" | "cacheWrite") => aggregate(receipts.map(r => ({ source: r[field].source, value: r[field].tokens })));
  const input = token("input"), output = token("output"), read = token("cacheRead"), write = token("cacheWrite");
  // Currencies never mix: each subtotal only aggregates receipts reported in that currency.
  const cost = aggregate(receipts.map(r => ({ source: r.cost.currency === "USD" ? r.cost.source : "unknown", value: r.cost.amount })));
  const costCny = aggregate(receipts.map(r => ({ source: r.cost.currency === "CNY" ? r.cost.source : "unknown", value: r.cost.amount })));
  const unknown = [input, output].some(item => ["unknown", "partial", "partial-estimated"].includes(item.coverage));
  const estimated = [input, output].some(item => item.coverage.includes("estimated"));
  // The window in use is the latest main call's whole prompt; compaction calls size a different request.
  const latest = state.usage_preview ?? [...state.usage_receipts.values()].at(-1);
  const prompt = latest && latest.input.source !== "unknown" && latest.input.tokens !== undefined
    ? aggregate([latest.input, ...(latest.promptIncludesCache ? [] : [latest.cacheRead, latest.cacheWrite])].map(count => ({ source: count.source, value: count.tokens })))
    : undefined;
  const context = prompt?.value === undefined ? undefined : { tokens: prompt.value, coverage: prompt.coverage };
  state.usage = {
    ...(context ? { context } : {}),
    ...(compaction ? { compaction } : {}),
    tokens: {
      input: input.value ?? 0, output: output.value ?? 0,
      ...(read.value === undefined ? {} : { cached_input: read.value }),
      ...(write.value === undefined ? {} : { cache_creation: write.value }),
    },
    ...(cost.value === undefined ? {} : { cost_usd: cost.value }),
    ...(costCny.value === undefined ? {} : { cost_cny: costCny.value }),
    coverage: { input: input.coverage, output: output.coverage, cached_input: read.coverage, cache_creation: write.coverage, cost_usd: cost.coverage },
    ...(unknown ? { unavailable_reason: "partial" }
      : estimated ? { unavailable_reason: "estimated" } : {}),
  };
}

function sameCount(before: PrologueUsageReceipt["input"], after: PrologueUsageReceipt["input"]): boolean {
  return before.source === after.source && before.tokens === after.tokens;
}

function sameReceipt(before: PrologueUsageReceipt, after: PrologueUsageReceipt): boolean {
  return sameCount(before.input, after.input) && sameCount(before.output, after.output)
    && sameCount(before.cacheRead, after.cacheRead) && sameCount(before.cacheWrite, after.cacheWrite)
    && before.cost.source === after.cost.source && before.cost.amount === after.cost.amount
    && before.cost.currency === after.cost.currency && before.promptIncludesCache === after.promptIncludesCache;
}

/** Attempt/request keys already accounted for, so a late duplicate receipt never adds a second charge. */
const countedAttempts = new WeakMap<PrologueStreamState, Set<string>>();

function receiptAttemptKey(receipt: PrologueUsageReceipt): string | undefined {
  const raw = receipt as PrologueUsageReceipt & { requestId?: unknown; attemptId?: unknown; callId?: unknown };
  for (const value of [raw.requestId, raw.attemptId, raw.callId]) {
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

function alreadyCounted(state: PrologueStreamState, receipt: PrologueUsageReceipt): boolean {
  const key = receiptAttemptKey(receipt);
  if (!key) return false;
  const seen = countedAttempts.get(state);
  if (seen?.has(key)) return true;
  return false;
}

function rememberAttempt(state: PrologueStreamState, receipt: PrologueUsageReceipt): void {
  const key = receiptAttemptKey(receipt);
  if (!key) return;
  const seen = countedAttempts.get(state) ?? new Set<string>();
  seen.add(key);
  countedAttempts.set(state, seen);
}

/** A provider may stream partial cumulative snapshots for a single call. */
function mergeUsage(previous: PrologueUsageReceipt | undefined, next: PrologueUsageReceipt): PrologueUsageReceipt {
  if (!previous) return next;
  const known = (before: PrologueTokenCount, after: PrologueTokenCount) =>
    after.source === "unknown" || after.tokens === undefined ? before : after;
  const promptIncludesCache = next.promptIncludesCache ?? previous.promptIncludesCache;
  return {
    input: known(previous.input, next.input),
    output: known(previous.output, next.output),
    cacheRead: known(previous.cacheRead, next.cacheRead),
    cacheWrite: known(previous.cacheWrite, next.cacheWrite),
    cost: next.cost.source === "unknown" || next.cost.amount === undefined ? previous.cost : next.cost,
    ...(promptIncludesCache === undefined ? {} : { promptIncludesCache }),
  };
}

/** A call's running snapshot: shown until its final receipt arrives. */
function applyUsage(state: PrologueStreamState, event: PrologueEvent): boolean {
  const receipt = (event as Extract<PrologueEvent, { type: "usage" }>).receipt;
  const merged = mergeUsage(state.usage_preview, receipt);
  const recorded = [...state.usage_receipts.values(), ...state.compaction_receipts.values()];
  // A late snapshot for a call already finalized is the same attempt, not a second charge.
  if (alreadyCounted(state, receipt) || recorded.some(item => sameReceipt(item, merged))) {
    const changed = state.usage_preview !== undefined;
    state.usage_preview = undefined;
    if (changed) updateUsage(state);
    return changed;
  }
  state.usage_preview = merged;
  updateUsage(state);
  return true;
}

function applyUsageRecorded(state: PrologueStreamState, event: PrologueEvent): boolean {
  const usage = event as Extract<PrologueEvent, { type: "usage-recorded" }>;
  if (state.usage_receipts.has(usage.callId) || alreadyCounted(state, usage.receipt)) return false;
  state.usage_receipts.set(usage.callId, usage.receipt);
  rememberAttempt(state, usage.receipt);
  state.usage_preview = undefined;
  updateUsage(state);
  return true;
}

function applyCompactionUsageRecorded(state: PrologueStreamState, event: PrologueEvent): boolean {
  const usage = event as Extract<PrologueEvent, { type: "compaction-usage-recorded" }>;
  if (state.compaction_receipts.has(usage.callId) || alreadyCounted(state, usage.receipt)) return false;
  state.compaction_receipts.set(usage.callId, usage.receipt);
  rememberAttempt(state, usage.receipt);
  updateUsage(state);
  return true;
}

/** The usage events' handlers, keyed by event type. */
export const USAGE_HANDLERS = {
  usage: applyUsage,
  "usage-recorded": applyUsageRecorded,
  "compaction-usage-recorded": applyCompactionUsageRecorded,
} as const;

/** Retrieval and final dispatch are separate facts; all three reading strategies retain their receipts. */
export function applyMemoryRecalled(state: PrologueStreamState, event: PrologueEvent, _at: string | null): boolean {
  const recalled = event as Extract<PrologueEvent, { type: "memory-recalled" }>;
  const previous = state.memory_recalled;
  const retrieval = recalled.retrieval, cost = retrieval?.cost;
  const unique = (items: Array<{ memory_id: string; version: number }>) => [...new Map(items.map(item => [`${item.memory_id}:${item.version}`, item])).values()];
  state.memory_recalled = { ...previous, method: recalled.method === "recall" ? "recall" : "pinned",
    injected: previous?.injected ?? [], contexts: previous?.contexts ?? [],
    selected: unique([...(previous?.selected ?? []), ...(recalled.injected ?? []).map(one => ({ memory_id: one.id, version: one.version }))]),
    omitted: unique([...(previous?.omitted ?? []), ...(recalled.omitted ?? []).map(one => ({ memory_id: one.id, version: one.version }))]),
    unavailable: [...new Set([...(previous?.unavailable ?? []), ...(recalled.unavailable ?? [])])],
    retrievals: [...(previous?.retrievals ?? []), ...(retrieval ? [{ receipt_id: retrieval.receiptId, outcome: retrieval.outcome,
      ...(retrieval.errorCode !== undefined ? { error_code: retrieval.errorCode } : {}),
      ...(retrieval.attempts !== undefined ? { attempts: retrieval.attempts.map(attempt => ({ algorithm: attempt.algorithm, outcome: attempt.outcome,
        ...(attempt.fallbackFrom !== undefined ? { fallback_from: attempt.fallbackFrom } : {}),
        ...(attempt.errorCode !== undefined ? { error_code: attempt.errorCode } : {}) })) } : {}),
      ...(cost !== undefined ? { cost: { recaller_calls: cost.recallerCalls,
        ...(cost.recallerUsage !== undefined ? { recaller_usage: {
          ...(cost.recallerUsage.inputTokens !== undefined ? { input_tokens: cost.recallerUsage.inputTokens } : {}),
          ...(cost.recallerUsage.outputTokens !== undefined ? { output_tokens: cost.recallerUsage.outputTokens } : {}),
          ...(cost.recallerUsage.cachedInputTokens !== undefined ? { cached_input_tokens: cost.recallerUsage.cachedInputTokens } : {}),
        } } : {}),
        directory_entries: cost.directoryEntries, directory_enumerations: cost.directoryEnumerations, directory_traversal: cost.directoryTraversal,
        metadata_reads: cost.metadataReads, body_reads: cost.bodyReads, records_scanned: cost.recordsScanned,
        candidates_exposed: cost.candidatesExposed, ...(cost.elapsedMs !== undefined ? { elapsed_ms: cost.elapsedMs } : {}), complete: cost.complete } } : {}) }] : [])] };
  return true;
}

export function applyMemoryContext(state: PrologueStreamState, event: PrologueEvent, _at: string | null): boolean {
  const context = event as Extract<PrologueEvent, { type: "memory-context" }>;
  const previous = state.memory_recalled ?? { method: "recall" as const, injected: [], omitted: [], unavailable: [], selected: [], retrievals: [], contexts: [] };
  const projected = { call_id: context.callId, status: context.status, tokens: context.tokens, budget_tokens: context.budgetTokens, basis: context.basis,
    references: context.references.map(one => ({ receipt_id: one.receiptId, memory_id: one.id, version: one.version })),
    parts: context.parts.map(one => ({ ...one })) };
  const contexts = [...previous.contexts.filter(one => one.call_id !== projected.call_id), projected];
  const dispatched = contexts.filter(one => one.status === "dispatched-or-unknown" || one.status === "response-observed").flatMap(one => one.references);
  state.memory_recalled = { ...previous, contexts,
    injected: [...new Map(dispatched.map(({ memory_id, version }) => [`${memory_id}:${version}`, { memory_id, version }])).values()] };
  return true;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Project only a completed content read of an exact frozen material, or of a text one of them lists. Never put general tool arguments in activity. */
export function roundMaterialReads(frozen: Pick<AgentFrozenStart, "text_materials" | "action_tools">) {
  const materials = frozen.text_materials.flatMap(item => [item, ...(item.overflow_materials ?? [])]);
  const tools = frozen.action_tools?.length ? actionToolRefs(frozen.action_tools) : undefined;
  type Receipt = Record<string, unknown>;
  type Match = (receipt: Receipt) => string | undefined;
  const pending = new Map<number, string | AgentListedText | Match>();

  function materialRead(input: Receipt, receipt: Receipt): string | undefined {
    if (input.mode !== "text" || receipt.state !== "ok" || typeof receipt.text !== "string") return;
    const ref = record(input.ref);
    if (!ref) return;
    return materials.find(item => isDeepStrictEqual(item.material_ref, receipt.ref)
      && isDeepStrictEqual(item.material_ref?.subject, ref.subject) && isDeepStrictEqual(item.material_ref?.range, ref.range)
      && item.read_revision === receipt.read_revision)?.material_id;
  }

  function knowledgeRead(input: Receipt, receipt: Receipt): string | undefined {
    if (typeof receipt.text !== "string" || !receipt.subject || !receipt.revision) return;
    const matches = typeof input.subject === "string" ? input.subject === receipt.ref : isDeepStrictEqual(input.subject, receipt.subject);
    if (!matches) return;
    return materials.find(item => !item.material_ref?.range && isDeepStrictEqual(item.material_ref?.subject ?? item.subject, receipt.subject)
      && item.read_revision === receipt.revision)?.material_id;
  }

  return {
    start(sequence: number, name: string, args?: Receipt) {
      if (!args) return;
      if (name === ROUND_TEXT_READER) {
        const material = materials.find(item => item.material_id === args.id);
        const read = material?.material_id ?? frozen.text_materials.flatMap(item => item.listed_texts ?? []).find(item => item.id === args.id);
        if (read) pending.set(sequence, read);
        return;
      }
      const gateway = name === GATEWAY_TOOLS.read;
      const action = gateway ? args : tools?.get(name);
      const input = gateway ? record(args.input) : args;
      if (!action || !input) return;
      if (action.provider_id === MATERIALS_PROVIDER_ID && action.capability_id === materialsActions.read.capability_id) {
        pending.set(sequence, receipt => materialRead(input, receipt));
      } else if (action.provider_id === KNOWLEDGE_PROVIDER_ID && action.capability_id === knowledgeActions.read.capability_id) {
        pending.set(sequence, receipt => knowledgeRead(input, receipt));
      }
    },
    finish(sequence: number, content: string, completed: boolean): Pick<AgentToolActivity, "read_material_id" | "read_listed"> {
      const read = pending.get(sequence);
      pending.delete(sequence);
      if (!read || !completed) return {};
      if (typeof read === "string") return { read_material_id: read };
      if (typeof read !== "function") return { read_listed: { ...read } };
      // Owner reads identify the exact reference and revision in their JSON receipt.
      try {
        const receipt = record(JSON.parse(content));
        const read_material_id = receipt && read(receipt);
        return read_material_id ? { read_material_id } : {};
      } catch { return {}; }
    },
  };
}

/**
 * The kind of stop a runtime code says when the provider is not why (that is `modelFailureReason`, the same reason a single call
 * gets). Read from the code. 兜底（决定 90）：只有 `*_BUDGET_EXCEEDED` 用完的是轮数、时长还是用量，运行时没有字段，只读它自己的英文原句判断，
 * 结果只决定怎么向人说明这次停止。
 */
export function runtimeStopCategory(code: string, safeMessage = "", budgetKind?: "turns" | "duration" | "budget"): AgentStopCategory | null {
  switch (code) {
    case "EFFECT_RECONCILE_REQUIRED": case "EFFECT_PAUSED_FOR_RECONCILE": case "STORAGE_RECONCILE_REQUIRED": return "outcome-unknown";
    case "ROOT_PATH_PROTECTED": return "path-protected";
    case "STORAGE_UNAVAILABLE": return "storage-unavailable";
    // What this Home is handling at once has filled the pool: not the model, and not this round's own limit.
    case "RESOURCE_CAPACITY_FULL": return "room-full";
    case "MEMORY_SCOPE_DENIED": return "memory-permission";
    // A round ends with the second when the Host's own check refused its next model request: nothing was sent, and no model is to blame.
    case "RUN_INTERRUPTED": case "EFFECT_NOT_AUTHORIZED": return "interrupted";
    case "GUARDRAIL_FAILED": return "guardrail-error";
    case "CANCELLED": return "cancelled";
    case "SESSION_OBJECTIVE_STALLED": return "no-progress";
    case "AGENT_BUDGET_EXCEEDED": case "MODEL_BUDGET_EXCEEDED":
      if (budgetKind === "turns") return "turn-limit";
      if (budgetKind === "duration") return "time-limit";
      if (budgetKind === "budget") return "budget";
      return /\bturns?\b|maxTurns/iu.test(safeMessage) ? "turn-limit" : /wall.?clock|duration|timed.?out/iu.test(safeMessage) ? "time-limit" : "budget";
    default: return code.startsWith("CONTEXT_COMPACTION") ? "compaction-failed" : null;
  }
}

/**
 * The structured failure of a tool result as the runtime reports it: its own code and, for a declined effect, so. A refusal the Host
 * raised is recorded by the Host under the call id when it refuses (`tool_refusals`) and put on the step by `applyToolFailures`;
 * its words crossing the runtime are never read back for it (decision 90).
 */
export function failureOf(event: Extract<PrologueEvent, { type: "tool-result" }>): Pick<AgentToolActivity, "error_code" | "ended_by"> {
  const code = event.errorCode;
  return { ...(code ? { error_code: code } : {}), ...(event.deniedBy === "person" ? { ended_by: "person-declined" as const } : {}) };
}

/** What people call each capability the round used, by the identity its calls name (`identityKey`). */
export type CapabilityWords = Record<string, AgentCapabilityWords>;

/** The object each capability call was asked to act on, by SDK call id. */
export type StepSubjects = Record<string, NonNullable<AgentToolActivity["subject"]>>;

/** What a search of the round looked for and found, by SDK call id. */
export type StepLooks = Record<string, NonNullable<AgentToolActivity["looked"]>>;

/** Names each capability step once the Host has found its capability; a step named already stays the very same entry (`agentRunPatch`). */
export function nameCapabilitySteps({ activity, capability_words: words, step_subjects: subjects, step_looks: looks }: Pick<PrologueStreamState, "activity" | "capability_words" | "step_subjects" | "step_looks">): void {
  // A provider may reuse a call id: then the record does not say which of the steps it was.
  if (subjects) for (const item of [...activity]) {
    const subject = item.provider_id !== undefined && !item.subject && Object.hasOwn(subjects, item.call_id) ? subjects[item.call_id] : undefined;
    if (subject && activity.filter(other => other.call_id === item.call_id).length === 1) replaceActivity(activity, item, { subject });
  }
  if (looks) for (const item of [...activity]) {
    const looked = item.provider_id !== undefined && !item.looked && Object.hasOwn(looks, item.call_id) ? looks[item.call_id] : undefined;
    if (looked && activity.filter(other => other.call_id === item.call_id).length === 1) replaceActivity(activity, item, { looked });
  }
  if (words) for (const item of [...activity]) {
    const capability = item.provider_id !== undefined && !item.capability && words[identityKey({ provider_id: item.provider_id, capability_id: item.target })];
    if (capability) replaceActivity(activity, item, { capability });
  }
}

/** What the Host recorded about its own refusals of this run's calls, by SDK call id. */
export type ToolFailureRecords = Record<string, {
  /** A null reason means an input/tool mismatch with no permission label. */
  reason?: AgentToolActivity["failure_reason"] | null;
  code?: string;
  kind?: AgentToolActivity["error_kind"];
  fields?: AgentToolActivity["error_fields"];
}>;

/** Put each refusal on its unique failed call. Duplicate ids do not attest which event was refused. */
export function applyToolFailures(activity: AgentToolActivity[], records: ToolFailureRecords): void {
  const slots = new Map<string, number | null>();
  activity.forEach(({ call_id }, index) => {
    if (Object.hasOwn(records, call_id)) slots.set(call_id, slots.has(call_id) ? null : index);
  });
  for (const [id, index] of slots) {
    if (index === null) continue;
    const { failure_reason, ...rest } = activity[index]!;
    const { reason = failure_reason, code, kind, fields } = records[id]!;
    // The person said no, and the Host has it on record: it did not happen, and nothing went wrong. A browser or desktop action they
    // declined comes back as an ordinary result ("0 actions performed").
    const declined = reason === "declined" && (rest.state === "failed" || rest.state === "completed" && rest.activity_kind === "surface");
    if (rest.state !== "failed" && !declined) continue;
    activity[index] = { ...rest, ...(declined && { state: "failed", ended_by: rest.ended_by ?? "person-declined", output: "", output_truncated: false }), ...(code && { error_code: code }), ...(kind && { error_kind: kind }), ...(fields?.length && { error_fields: fields }),
      ...(reason && { failure_reason: reason }) };
  }
}

/**
 * Steps and turns are never changed in place: a change is a new entry in the same position. A published view shares the entries it
 * was built from, so a later change can never reach into a view a listener already holds.
 */
export function replaceActivity(activity: AgentToolActivity[], item: AgentToolActivity, change: Partial<AgentToolActivity>): void {
  activity[activity.indexOf(item)] = { ...item, ...change };
}

/** What is known since of a step that ended with nobody knowing: the person said it, or the board. An id the round used for two calls names neither of them. */
export function settleActivity(state: Pick<PrologueStreamState, "activity">, { call_id, settled }: import("./prologue-node-kit.js").SettledStep): void {
  const [item, twice] = state.activity.filter(one => one.call_id === call_id);
  if (item?.state === "unknown" && !twice) state.activity = state.activity.map(one => one === item ? { ...one, settled } : one);
}

/** A suggestion the round's own suggest tool recorded: its result carries the offer exactly as checked, once per id. */
export function rememberOffer(state: PrologueStreamState, text: string): void {
  let offer: AgentRunOffer | undefined;
  try { offer = (JSON.parse(text) as { offer?: AgentRunOffer }).offer; } catch { return; /* not a record the tool wrote */ }
  if (!offer || typeof offer.offer_id !== "string" || state.offers.some(held => held.offer_id === offer!.offer_id)) return;
  state.offers = [...state.offers, offer];
}


/** Keep the questions the person saw. A questionnaire's `why` is the model's reason for asking. */
export function askedOf(input: Record<string, unknown> | undefined): string | undefined {
  const prompts = Array.isArray(input?.questions)
    ? input.questions.flatMap(item => typeof item?.prompt === "string" && item.prompt.trim() ? [item.prompt] : [])
    : [];
  return prompts.join("\n") || (typeof input?.why === "string" ? input.why : undefined);
}

/** Clear one pending from the waiting list once it has been answered. */
/** Reasoning ends when anything else begins: text, a tool call, a prompt, a stop. */
export function closeReasoning(state: PrologueStreamState): void {
  const index = state.reasoning_index;
  if (index === undefined) return;
  delete state.reasoning_index;
  const entry = state.activity[index];
  if (entry?.state === "started") state.activity[index] = { ...entry, state: "completed" };
}

export function closeStreaming(state: PrologueStreamState): void {
  closeReasoning(state);
  if (state.streaming === "") return;
  state.turns.push({
    turn_id: `assistant-${state.turns.length + 1}`,
    kind: "assistant",
    text: state.streaming,
    at: state.streaming_at,
    sequence: state.streaming_sequence,
  });
  state.streaming = "";
  state.streaming_at = null;
  delete state.streaming_sequence;
}

/** Close the open assistant text without touching reasoning, so text and reasoning keep their order. */
export function closeStreamingText(state: PrologueStreamState): void {
  const reasoning = state.reasoning_index;
  delete state.reasoning_index;
  closeStreaming(state);
  if (reasoning !== undefined) state.reasoning_index = reasoning;
}

/**
 * Only the original SDK approval records can prove that a specific call never dispatched. Read them at closure,
 * because a waiting event may have been answered since it was emitted. Missing or ambiguous origins stay unknown.
 */
export type ApprovalCallReader = (waiting: PrologueApprovalWaiting) => string | undefined;

export function closeAwaitingApproval(state: PrologueStreamState, readCall?: ApprovalCallReader): void {
  for (const waiting of state.awaiting_approval) {
    const callId = readCall?.(waiting);
    if (callId === undefined) continue;
    // SDK call ids may repeat. An ambiguous association cannot prove which activity never ran.
    const matches = state.activity.filter(activity => activity.call_id === callId);
    const activity = matches.length === 1 ? matches[0] : undefined;
    if (activity?.state !== "started") continue;
    replaceActivity(state.activity, activity, { state: "failed", summary: `${activity.name} · ended-awaiting-approval`, ended_by: "round-ended" });
  }
}

/**
 * A call the round ended on before its answer came. One that only reads did nothing; of any other nobody knows here whether it did, and the execution record says so
 * once it is settled (`settleActivity`). A child goes on by itself and has its own end.
 */
export function closeOpenCalls(state: PrologueStreamState): void {
  for (const activity of state.activity) if (activity.state === "started" && activity.name !== "subagent" && !activity.compaction)
    replaceActivity(state.activity, activity, onlyReads(activity.name) ? { state: "failed", ended_by: "round-ended" } : { state: "unknown" });
}

/** A restored prefix is readable history, not a live stream or a tool receipt. */
export function closeInterruptedPrologueStream(state: PrologueStreamState, readCall?: ApprovalCallReader): void {
  delete state.tool_previews;
  delete state.command_preview;
  closeStreaming(state);
  closeInputs(state);
  closeSleep(state);
  closeAwaitingApproval(state, readCall);
  for (const activity of state.activity) {
    if (activity.state === "started") replaceActivity(state.activity, activity, { state: "unknown", summary: `${activity.name} · interrupted` });
  }
  // `usage` is shared with views already published (frozen), so it is replaced, never changed in place.
  state.usage = { ...state.usage, unavailable_reason: "interrupted" };
}

/** A Run that ended is not asleep any more: a wait it was in ends with it. */
export function closeSleep(state: PrologueStreamState): void {
  if (state.sleeping_until === undefined) return;
  delete state.sleeping_until;
  const asleep = state.activity.find(item => item.name === "sleep-wait" && item.state === "started");
  if (asleep) replaceActivity(state.activity, asleep, { state: "completed", summary: "sleep-wait · run-ended" });
}

/** The round stands still until the person decides. */
export function waitForApproval(state: PrologueStreamState, waiting: PrologueApprovalWaiting): boolean {
  closeStreaming(state);
  state.awaiting_approval.push(waiting);
  state.phase = "awaiting-review";
  return true;
}

export function settleProloguePending(state: PrologueStreamState, pendingId: string): boolean {
  const before = state.awaiting_approval.length + state.awaiting_input.length;
  state.awaiting_approval = state.awaiting_approval
    .filter((item) => item.pending_id !== pendingId);
  state.awaiting_input = state.awaiting_input.filter((item) => item.pending_id !== pendingId);
  const after = state.awaiting_approval.length + state.awaiting_input.length;
  if (after === before) return false;
  if (state.phase === "awaiting-review" || state.phase === "awaiting-input") {
    state.phase = state.awaiting_approval.length > 0 ? "awaiting-review"
      : state.awaiting_input.length > 0 ? "awaiting-input" : "running";
  }
  return true;
}
